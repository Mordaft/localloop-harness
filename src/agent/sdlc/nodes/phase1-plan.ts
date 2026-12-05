import { trace } from '../../../diagnostics'
import {
  getPersistentEngram,
  saveSdlcPhaseArtifact,
  upsertScopedEngramArtifact,
} from '../../../memory/engram-memory'
import { SessionStatus } from '../../../enums'
import { updateSessionMetrics } from '../../../memory/app-db'
import { generateMermaidDag } from '../../../mermaid'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import {
  assemblePhaseContext,
  buildGlobalPhase1Anchor,
} from '../../context/context-assembler'
import type {
  ComponentNode,
  GatekeeperDecision,
  ProjectFrameworkConfig,
  ProjectWorkspaceSpec,
  SDLCStateType,
  TechnicalDebtRecord,
  TechnicalDesignProposal,
  UniversalProjectScaffold,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { messageContentToString, streamChatCompletion } from '../../../llm/llm-client'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { generateComponentDesign } from '../codegen/component-design'
import { resolveLocalloopDocPath } from '../guardrails'
import { writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import { extractComponentsFromText, UniqueComponentRegistry } from '../scaffold/scaffold-engine'
import { normalizeProjectRootDir } from '../scaffold/phase1-5-runner'

/**
 * Reemplaza por completo el `componentsGraph` provisional heredado de Fase 0 con el
 * catálogo autoritativo de Fase 1 (sin duplicados y sin inferencia de nodos ajenos),
 * purgando también diseños técnicos y decisiones de gatekeeper huérfanas.
 */
function replaceComponentsGraphWithPhase1Authority(params: {
  componentsGraph: Record<string, ComponentNode>
  incomingComponents: ComponentNode[]
  initialTechnicalDesigns?: Record<string, TechnicalDesignProposal[]>
  initialGatekeeperDecisions?: Record<string, GatekeeperDecision>
  marketArchStandard?: string
}): void {
  const registry = new UniqueComponentRegistry()
  for (const comp of params.incomingComponents) {
    registry.add(comp)
  }
  const authoritativeList = registry.toArray()
  if (authoritativeList.length === 0) return

  // Reemplazo limpio: Fase 1 es la autoridad de diseño sobre cualquier esbozo previo de Fase 0
  for (const existingId of Object.keys(params.componentsGraph)) {
    delete params.componentsGraph[existingId]
  }

  const authoritativeIds = new Set(authoritativeList.map((c) => c.id))
  if (params.initialTechnicalDesigns) {
    for (const designId of Object.keys(params.initialTechnicalDesigns)) {
      if (!authoritativeIds.has(designId)) {
        delete params.initialTechnicalDesigns[designId]
      }
    }
  }
  if (params.initialGatekeeperDecisions) {
    for (const gkId of Object.keys(params.initialGatekeeperDecisions)) {
      if (!authoritativeIds.has(gkId)) {
        delete params.initialGatekeeperDecisions[gkId]
      }
    }
  }

  for (const comp of authoritativeList) {
    params.componentsGraph[comp.id] = comp
    if (params.initialTechnicalDesigns && !params.initialTechnicalDesigns[comp.id]) {
      const gen = generateComponentDesign(comp, params.marketArchStandard || 'Clean Architecture')
      params.initialTechnicalDesigns[comp.id] = [
        {
          componentId: comp.id,
          approachName: gen.approachName,
          isChosen: true,
          description: gen.description,
          contracts: gen.contracts,
          dependencies: comp.dependsOn,
          tradeOffAnalysis: gen.tradeOffAnalysis,
        },
      ]
    }
  }
}

function parseDeclaredSolutionProjects(
  rawProjects: unknown,
  componentsGraph: Record<string, ComponentNode>,
): ProjectWorkspaceSpec[] {
  if (!Array.isArray(rawProjects)) return []
  const allCompIds = Object.keys(componentsGraph)
  const parsed: ProjectWorkspaceSpec[] = []
  for (let i = 0; i < rawProjects.length; i++) {
    const item = rawProjects[i] as Record<string, unknown> | null
    if (!item || typeof item !== 'object') continue
    const projectId = String(item.projectId || `project_${i + 1}`).trim()
    if (!projectId) continue
    const name = String(item.name || projectId).trim()
    const rootDir = normalizeProjectRootDir(
      typeof item.rootDir === 'string' ? item.rootDir : projectId,
      projectId,
    )
    const frameworkTitle = String(item.frameworkTitle || item.stack || 'Proyecto Principal').trim()
    const componentIds = Array.isArray(item.componentIds)
      ? item.componentIds.map(String).filter(Boolean)
      : rawProjects.length === 1
        ? allCompIds
        : []
    parsed.push({
      projectId,
      name,
      rootDir,
      sourceDirectory:
        typeof item.sourceDirectory === 'string' && item.sourceDirectory.trim()
          ? item.sourceDirectory.trim()
          : undefined,
      testDirectory:
        typeof item.testDirectory === 'string' && item.testDirectory.trim()
          ? item.testDirectory.trim()
          : undefined,
      runtime: typeof item.runtime === 'string' && item.runtime.trim() ? item.runtime.trim() : 'generic',
      archetype: typeof item.archetype === 'string' && item.archetype.trim() ? item.archetype.trim() : 'MODULAR_SOLUTION',
      frameworkTitle,
      hasUI: typeof item.hasUI === 'boolean' ? item.hasUI : false,
      packageManager: typeof item.packageManager === 'string' && item.packageManager.trim() ? item.packageManager.trim() : undefined,
      standardGeneratorCmd:
        typeof item.standardGeneratorCmd === 'string' && item.standardGeneratorCmd.trim()
          ? item.standardGeneratorCmd.trim()
          : undefined,
      suggestedStructure:
        typeof item.suggestedStructure === 'string' && item.suggestedStructure.trim()
          ? item.suggestedStructure.trim()
          : undefined,
      componentIds,
      buildCmd: typeof item.buildCmd === 'string' && item.buildCmd.trim() ? item.buildCmd.trim() : undefined,
      testCmd: typeof item.testCmd === 'string' && item.testCmd.trim() ? item.testCmd.trim() : undefined,
    })
  }
  return parsed
}

/** Marcador determinista enviado por el botón de aprobación directa del HITL de Fase 1 */
export const PHASE1_DIRECT_APPROVAL_MARKER = '[LOCALLOOP_PHASE1_APPROVE]'

function extractExplicitProjectSlugFromText(...texts: Array<string | undefined | null>): string | null {
  const combined = texts.filter(Boolean).join('\n')
  if (!combined) return null
  // Buscar patrones explícitos como: nombre del proyecto: `workboard-ai-app`, proyecto `workboard-ai-app`, rootDir: `apps/web`
  const explicitMatch = combined.match(
    /(?:nombre\s+del\s+proyecto|proyecto|paquete|package|carpeta\s+ra[ií]z|rootDir|directorio\s+ra[ií]z|repositorio)\s*[:=]\s*`?([a-z][a-z0-9]*(?:[-_][a-z0-9]+){1,4})`?/i,
  )
  if (explicitMatch?.[1] && explicitMatch[1].length <= 40) {
    return explicitMatch[1].toLowerCase()
  }
  // Buscar slugs explícitos en backticks que parezcan nombres de app/proyecto (ej. `workboard-ai-app`)
  const backtickMatches = combined.matchAll(/`([a-z][a-z0-9]+(?:-[a-z0-9]+){1,3})`/g)
  for (const m of backtickMatches) {
    const candidate = m[1]
    if (
      candidate.length >= 4 &&
      candidate.length <= 36 &&
      !candidate.startsWith('fase-') &&
      !candidate.startsWith('data-') &&
      !candidate.startsWith('vite-plugin') &&
      !candidate.startsWith('aria-')
    ) {
      return candidate
    }
  }
  return null
}

/**
 * Si Fase 1 redactó `ARQUITECTURA_SOLUCION.md` pero agotó iteraciones de investigación sin invocar
 * `declare_solution_projects`, realiza 1 única llamada JSON silenciosa (`streamChatCompletion`, sin
 * `streamLlmPhase` ni segunda ejecución de Fase 1) para extraer los 1..N proyectos con su slug corto real.
 */
async function formalizeSolutionProjectsWithLlm(params: {
  state: SDLCStateType
  architectureText: string
  componentsGraph: Record<string, ComponentNode>
}): Promise<ProjectWorkspaceSpec[]> {
  const rawRequirements = params.state.phase0Data?.step1?.rawBusinessLanguageText || ''
  const featureTitle = params.state.phase0Data?.step1?.featureTitle || ''
  const compIds = Object.keys(params.componentsGraph)

  try {
    const res = await streamChatCompletion({
      scopeId: `p1_projects_extract_${params.state.sessionId || 'adhoc'}_${Date.now().toString(36)}`,
      messages: [
        {
          role: 'system',
          content:
            'Extraes la lista formal de 1..N proyectos a partir de la arquitectura de Fase 1. ' +
            'REGLA CRÍTICA: `projectId` y `rootDir` DEBEN ser el nombre corto/slug real del proyecto (ej. "workboard-ai-app", "apps/web", "services/api"), NUNCA la descripción larga. ' +
            'Responde ÚNICAMENTE con JSON válido: { "projects": [{ "projectId": "...", "name": "...", "rootDir": "...", "sourceDirectory": "src", "testDirectory": "tests", "frameworkTitle": "...", "runtime": "...", "archetype": "...", "hasUI": true, "packageManager": "...", "standardGeneratorCmd": "...", "suggestedStructure": "...", "componentIds": ["..."], "buildCmd": "...", "testCmd": "..." }] }.',
        },
        {
          role: 'user',
          content:
            `Requisitos / Título Fase 0:\n${featureTitle}\n${rawRequirements.slice(0, 1500)}\n\n` +
            `Componentes del DAG: ${compIds.join(', ') || 'ninguno'}\n\n` +
            `Extracto de Arquitectura de Solución (Fase 1):\n${params.architectureText.slice(0, 4500)}`,
        },
      ],
      tools: [],
      requestTimeoutMs: 25000,
    })

    const raw = res.contentBuffer.trim()
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
    const candidate = fence ? fence[1].trim() : raw
    const objMatch = candidate.match(/\{[\s\S]*\}/)
    if (!objMatch) return []
    const parsed = JSON.parse(objMatch[0]) as { projects?: unknown }
    if (Array.isArray(parsed.projects)) {
      return parseDeclaredSolutionProjects(parsed.projects, params.componentsGraph)
    }
  } catch (err) {
    trace('phase1.projects_extract.error', {
      error: err instanceof Error ? err.message : String(err),
    })
  }
  return []
}

function ensureSolutionProjects(
  candidateProjects: ProjectWorkspaceSpec[],
  state: SDLCStateType,
  componentsGraph: Record<string, ComponentNode>,
  architectureText?: string,
): ProjectWorkspaceSpec[] {
  const detectedSlug =
    extractExplicitProjectSlugFromText(
      state.phase0Data?.step1?.rawBusinessLanguageText,
      state.phase0Data?.step1?.featureTitle,
      architectureText,
      state.phase1ProposalDraft,
    ) || 'app'

  const base =
    candidateProjects.length > 0
      ? candidateProjects
      : state.projects && state.projects.length > 0
        ? state.projects
        : [
            {
              projectId: detectedSlug,
              name: detectedSlug,
              rootDir: normalizeProjectRootDir(detectedSlug, detectedSlug),
              runtime: state.frameworkConfig?.runtime || 'generic',
              archetype: state.frameworkConfig?.archetype || 'MODULAR_SOLUTION',
              frameworkTitle:
                state.frameworkConfig?.framework || state.marketArchStandard || 'Proyecto Principal',
              hasUI: Boolean(state.frameworkConfig?.hasUI),
              componentIds: Object.keys(componentsGraph),
            },
          ]

  return base.map((p, idx) => {
    const projectId = (p.projectId || `project_${idx + 1}`).trim()
    return {
      ...p,
      projectId,
      name: (p.name || projectId).trim(),
      rootDir: normalizeProjectRootDir(p.rootDir, projectId),
    }
  })
}

/**
 * NODO 1: Estrategia, Fundamentos & Planificación con Dependencias Fin-Inicio
 * Mapea la necesidad con componentes y genera el DAG con dependencias estrictas.
 */
export async function node_phase1_strategy_and_plan(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  trace('[SDLCGraph] Generando el Grafo de Dependencias Fin-Inicio (DAG)...')
  const engram = await getPersistentEngram()

  // Generamos o actualizamos los componentes con sus dependencias Fin-Inicio (dependsOn)
  const existingComps = state.componentsGraph || {}
  const componentsGraph: Record<string, ComponentNode> = { ...existingComps }

  if (Object.keys(componentsGraph).length === 0) {
    if (state.phase0Data?.step3?.featureComponentMappings && state.phase0Data.step3.featureComponentMappings.length > 0) {
      for (const comp of state.phase0Data.step3.featureComponentMappings) {
        const rawDeps = Array.isArray(comp.dependsOn)
          ? comp.dependsOn
          : typeof comp.dependsOn === 'string'
            ? (comp.dependsOn as string).split(',')
            : []
        const cleanDeps = rawDeps
          .map((d: string) => String(d).trim().replace(/^[`'"]+|[`'"]+$/g, ''))
          .filter(Boolean)

        componentsGraph[comp.componentId] = {
          id: comp.componentId,
          name: comp.name,
          description: comp.description,
          targetState: comp.targetState,
          dependsOn: cleanDeps,
          status: cleanDeps.length > 0 ? 'BLOCKED' : 'READY',
        }
      }
    } else {
      // Ejemplo de descomposición canónica: Core -> Service -> UI/Integration
      componentsGraph['comp_core'] = {
        id: 'comp_core',
        name: 'Módulo Core / Dominio',
        description: 'Entidades y contratos centrales de negocio.',
        targetState: 'DESIRED',
        dependsOn: [], // Raíz: no depende de nadie
        status: 'READY',
      }
      componentsGraph['comp_service'] = {
        id: 'comp_service',
        name: 'Servicio de Aplicación & Orquestación',
        description: 'Lógica de orquestación de casos de uso.',
        targetState: 'DESIRED',
        dependsOn: ['comp_core'], // Fin-Inicio: solo inicia tras verificar comp_core
        status: 'BLOCKED',
      }
      componentsGraph['comp_integration'] = {
        id: 'comp_integration',
        name: 'Adaptador de Integración / Interfaz',
        description: 'Exposición externa y manejo de eventos.',
        targetState: 'TRANSITION',
        dependsOn: ['comp_service'], // Fin-Inicio: solo inicia tras verificar comp_service
        status: 'BLOCKED',
      }
    }
  }

  const projectPlan = {
    milestones: [
      { id: 'M1', target: 'Definición de Arquitectura & Dependencias', completed: true },
      { id: 'M2', target: 'Ingeniería de Componentes y Tests Unitarios', completed: false },
      { id: 'M3', target: 'Verificación E2E y Aprobación Formal de Negocio', completed: false },
    ],
    backlog: state.projectPlan?.backlog || [
      { id: 'BL-1', title: 'Implementación de Funcionalidad Base', priority: 1, status: 'IN_PROGRESS' },
    ],
  }

  await engram.save({
    title: 'Grafo de Componentes y Dependencias Fin-Inicio',
    type: 'project_planning',
    project: 'localloop',
    tags: ['project_planning', 'wbs', 'dependencies'],
    records: [
      {
        title: 'components_dag',
        content: JSON.stringify(componentsGraph, null, 2),
      },
    ],
  })

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '1_STRATEGY_AND_PLAN',
        artifactTitle: 'Grafo de Componentes y Dependencias Fin-Inicio (DAG)',
        artifactType: 'project_planning',
        payload: {
          componentsGraph,
          projectPlan,
        },
        tags: ['wbs', 'dag', 'dependencies'],
      })
    } catch {
      // ignore
    }
  }

  // Elaborar la Propuesta de Solución Técnica inicial por componente (contratos, trade-offs, deuda técnica y modo de construcción)
  const initialTechnicalDesigns: Record<string, TechnicalDesignProposal[]> = {
    ...(state.technicalDesigns || {}),
  }
  const initialGatekeeperDecisions: Record<string, GatekeeperDecision> = {
    ...(state.gatekeeperDecisions || {}),
  }
  const initialDebtList: TechnicalDebtRecord[] = [...(state.technicalDebtList || [])]

  for (const comp of Object.values(componentsGraph)) {
    if (!initialTechnicalDesigns[comp.id] || initialTechnicalDesigns[comp.id].length === 0) {
      const design = generateComponentDesign(comp, state.marketArchStandard)
      initialTechnicalDesigns[comp.id] = [
        {
          componentId: comp.id,
          approachName: design.approachName,
          isChosen: true,
          description: design.description,
          contracts: design.contracts,
          dependencies: comp.dependsOn || [],
          tradeOffAnalysis: design.tradeOffAnalysis,
        },
      ]
    }

    if (!initialGatekeeperDecisions[comp.id]) {
      const isTransition =
        comp.targetState === 'TRANSITION' ||
        comp.id.includes('adapter') ||
        comp.name.toLowerCase().includes('adapter') ||
        comp.name.toLowerCase().includes('transic')
      const chosen = initialTechnicalDesigns[comp.id][0]
      let debtRecord: TechnicalDebtRecord | undefined
      if (isTransition) {
        debtRecord = {
          id: `DEBT-${comp.id.toUpperCase()}`,
          componentId: comp.id,
          title: `Deuda Técnica Transicional de Convivencia: ${comp.name}`,
          description:
            'Fachada temporal de adaptación para convivencia gradual con sistemas existentes.',
          riskLevel: 'MEDIO',
          mitigationPlan: `Desacoplar progresivamente y retirar ${comp.id} al completar la transición.`,
          syncedToMcp: Boolean(state.mcpServerConfig?.connected),
          createdAt: new Date().toISOString(),
        }
        if (!initialDebtList.some((d) => d.id === debtRecord!.id)) {
          initialDebtList.push(debtRecord)
        }
      }
      initialGatekeeperDecisions[comp.id] = {
        componentId: comp.id,
        status: isTransition ? 'APPROVED_WITH_DEBT' : 'APPROVED',
        chosenApproachName: chosen.approachName,
        feedback: isTransition
          ? 'Propuesta técnica con registro de deuda técnica por componente de transición.'
          : `Propuesta técnica alineada con ${state.marketArchStandard}.`,
        debtRecord,
      }
    }
  }

  // Si el marco de referencia y propuesta técnica ya fueron aprobados previamente, avanzamos a Fase 1.5 (o Fase 2 si ya se completó)
  if (state.phase1FrameworkAgreed) {
    return {
      componentsGraph,
      projectPlan,
      technicalDesigns: initialTechnicalDesigns,
      gatekeeperDecisions: initialGatekeeperDecisions,
      technicalDebtList: initialDebtList,
      currentPhase: state.phase1_5ScaffoldingCompleted ? '2_TECHNICAL_DESIGN_GATE' : '1_5_PROJECT_SCAFFOLDING',
    }
  }

  const initiativeTitle =
    state.phase0Data?.step1?.featureTitle ||
    state.useCases?.[0]?.title ||
    'Desarrollo de Funcionalidad Empresarial'
  const initiativeNarrative =
    state.phase0Data?.step1?.rawBusinessLanguageText ||
    state.useCases?.[0]?.expectedBusinessOutcome ||
    'Especificación funcional capturada en Fase 0.'
  const capturedNeedsMd =
    state.phase0Data?.step1?.needsList && state.phase0Data.step1.needsList.length > 0
      ? state.phase0Data.step1.needsList
        .map((n) => `  - **${n.id}:** ${n.description} *(Impacto: ${n.expectedImpact || 'Directo'})*`)
        .join('\n')
      : state.useCases
        .map((u) => `  - **${u.id} (${u.title}):** ${u.expectedBusinessOutcome}`)
        .join('\n')

  const generateProposalMarkdown = (
    comps: Record<string, ComponentNode> = componentsGraph,
    designs: Record<string, TechnicalDesignProposal[]> = initialTechnicalDesigns,
    resolvedScaffold?: UniversalProjectScaffold,
  ) => {
    const presetTitle = resolvedScaffold?.frameworkTitle || 'A determinar por el Arquitecto Técnico (LLD)'
    const presetManifests =
      resolvedScaffold && resolvedScaffold.manifestFiles.length > 0
        ? resolvedScaffold.manifestFiles.map((m) => `\`${m.path}\``).join(', ')
        : 'Manifiestos definidos por el LLD'

    const cList = Object.values(comps)
      .map((c) => {
        const prop = designs[c.id]?.[0]
        const contractSummary =
          prop?.contracts
            .map((ct: { name: string; schema: string }) => `\`${ct.name}\``)
            .join(', ') || 'Contrato estándar'
        const requiresDecomp =
          c.dependsOn.length > 0 ||
          c.description.length > 90 ||
          /ui|interfaz|portal|motor|engine|service|orquest/i.test(`${c.name} ${c.description}`)
        const buildStrategy = requiresDecomp
          ? 'Descomposición previa en subtareas verificables (`plan_and_delegate_tasks`)'
          : 'Construcción directa atómica (`fs_write_file` + test unitario)'
        return (
          `* **\`${c.id}\`** (${c.name}): *Estado inicial:* \`${c.status}\` | *Depende de:* ${c.dependsOn.length > 0
            ? c.dependsOn.map((d) => `\`${d}\``).join(', ')
            : 'Ninguno (Componente Raíz)'
          }\n` +
          `  > *Responsabilidad:* ${c.description}\n` +
          `  > *Enfoque Técnico y Contratos:* ${prop?.approachName || 'Modular'} (${contractSummary})\n` +
          `  > *Estrategia de Construcción:* ${buildStrategy}`
        )
      })
      .join('\n')

    const cMarkdown = Object.values(comps)
      .map((c) => {
        const prop = designs[c.id]?.[0]
        const schemas = prop?.contracts.map((ct: { name: string; schema: string }) => ct.schema).join('\n\n') || ''
        return `##### Componente \`${c.id}\` (${c.name})\n* **Enfoque:** ${prop?.approachName || 'Modular'}\n* **Trade-offs:** ${prop?.tradeOffAnalysis || 'Equilibrio entre extensibilidad y simplicidad'}\n\`\`\`yaml\n${schemas}\n\`\`\``
      })
      .join('\n\n')

    return (
      `### 📋 Fase 1: Evaluación de Requerimientos y Propuesta de Solución Técnica (DAG Fin-Inicio)\n\n` +
      `He procesado tu definición de la **Fase 0** para **${initiativeTitle}** y he diseñado la **Propuesta de Solución Técnica** que servirá de base para el bucle iterativo de construcción:\n\n` +
      `#### 0. Síntesis de tu Definición y Requerimientos Capturados (Fase 0)\n` +
      `* **Iniciativa:** ${initiativeTitle}\n` +
      `* **Narrativa / Objetivo:** ${initiativeNarrative}\n` +
      `* **Requerimientos de Negocio Incorporados:**\n${capturedNeedsMd}\n\n` +
      `#### 1. Plan de Hitos de Negocio (WBS)\n` +
      `* **Hito 1 (Diseño de Solución Técnica & Contratos):** Modelado de contratos de interfaz y arquitectura limpia conforme a \`${state.marketArchStandard}\`.\n` +
      `* **Hito 2 (Bucle Iterativo de Construcción de Componentes):** Construcción por componente (directa o mediante descomposición previa en subtareas) y validación unitaria en Sandbox.\n` +
      `* **Hito 3 (Transición & Auditoría E2E):** Convivencia con sistemas existentes, verificación E2E y auditoría de resultados de negocio.\n\n` +
      `#### 2. Diseño de Componentes, Estrategia de Construcción y Dependencias Fin-Inicio (DAG)\n` +
      `${cList}\n\n` +
      `#### 3. Topología Visual del Grafo (Diagrama Mermaid)\n` +
      `${generateMermaidDag(comps)}\n\n` +
      `#### 4. Contratos Técnicos Base Propuestos\n` +
      `${cMarkdown}\n\n` +
      `#### 5. Marco de Referencia del Desarrollo y Estructura Propuesta\n` +
      `Para enmarcar el desarrollo propongo el siguiente marco de trabajo estándar:\n` +
      `* **Framework / Stack sugerido:** \`${presetTitle}\`\n` +
      `* **Manifiestos y scripts previstos:** ${presetManifests}\n\n` +
      `💬 **Iteración con el Usuario (Fase 1 - Marco de Referencia y Aprobación de Propuesta Técnica):**\n` +
      `Por favor, revisa esta **Propuesta de Solución Técnica** e indícame en el chat si la apruebas o si deseas ajustar algún componente, contrato o el marco tecnológico.\n` +
      `Con tu aprobación:\n` +
      `1. Generaré los scripts de ciclo de vida (\`setup.cmd\` y \`setup.sh\`) y archivos base en la raíz del workspace.\n` +
      `2. Entraremos en el **bucle autónomo de construcción de componentes** siguiendo el DAG Fin-Inicio sin interrupciones innecesarias hasta completar la solución integrable.\n\n` +
      `> ⚙️ **Pausa de Fase 1 (HITL):** Esperando tu aprobación o ajustes de la propuesta técnica en el chat para formalizar el setup e iniciar el bucle de construcción.`
    )
  }

  const fallbackPlan = () => ({
    content: generateProposalMarkdown(),
    thought:
      'Evaluando requerimientos técnicos junto a los componentes de alto nivel, diseñando contratos de solución técnica y preparando propuesta para aprobación HITL...',
  })

  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'GovernanceProject_Planner',
  })

  const designDoc = state.designDocument || state.phase0Data?.step1?.designDocument

  const phase1Assembled = assemblePhaseContext({
    state,
    sdlcPhase: '1_STRATEGY_AND_PLAN',
    roleId: 'GovernanceProject_Planner',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum:
      `GUARDRAIL ESTRICTO FASE 1 (ARQUITECTURA DE SOLUCIÓN — 0 LÍNEAS DE CÓDIGO Y SIN SCAFFOLDING FÍSICO): Está TERMINANTEMENTE PROHIBIDO emitir código fuente (ts/js/py/go/cs/java/html/css) o manifiestos de scaffolding en esta fase (el scaffolding con generadores automáticos y creación de carpetas WBS se ejecuta en Fase 1.5 inmediatamente tras aprobar Fase 1, antes del Diseño Técnico). Tu entrega principal y obligatoria es un documento de Arquitectura de Solución EXHAUSTIVO, DETALLADO Y RIGUROSO en Markdown (secciones 1 a 6) que servirá como base fundamental de todo el proyecto. NUNCA sustituyas la redacción del análisis arquitectónico completo por llamadas a herramientas. REGLA DE IDENTIFICADORES DE COMPONENTES (SIN DUPLICADOS): Para cada componente de cada proyecto debes definir un identificador único compuesto en PascalCase con separador "." para espacios de nombres (ej. \`Workboard.DomainCore\`, \`Workboard.Application.UseCases\`, \`Workboard.Persistence.Dexie\`, \`Workboard.Ui.Kanban\`). Está PROHIBIDO duplicar componentes (ni por ID ni con alias diferentes) y el proyecto contenedor (\`declare_solution_projects\`) NO debe listarse como un componente más del DAG. Usa exactamente esos mismos identificadores únicos en el listado de componentes (sección 3), en el diagrama Mermaid \`graph TD\` (sección 4) y en \`create_components_dag\`. Incluye obligatoriamente: (1) análisis detallado de requerimientos funcionales/no funcionales y WBS con los módulos a desarrollar, (2) arquitectura de solución, topología de proyecto(s), estructura inicial de carpetas adaptada al WBS y stack tecnológico con el generador automático oficial previsto para Fase 1.5 (vía Tether), (3) diseño arquitectónico detallado por componente con su identificador único \`Namespace.Component\` y trade-offs, (4) diagramas Mermaid de secuencia (\`\`\`mermaid\nsequenceDiagram\n...\`\`\`) y relaciones/DAG (\`\`\`mermaid\ngraph TD\n...\`\`\`), y (5) interfaces externas anotadas exclusivamente en \`\`\`yaml o \`\`\`json según estándares de mercado (OpenAPI, AsyncAPI, JSON Schema).`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: resolvedSkill.tools.map((t) => t.function.name),
    ephemeralTaskPrompt: `Propuesta Inicial de Componentes de Alto Nivel:
${Object.values(componentsGraph).map((c) => `- ${c.name} (${c.id}) [Estado: ${c.targetState || 'DESIRED'} | Depende de: ${c.dependsOn.join(', ') || 'Ninguno'}]: ${c.description}`).join('\n')}
${designDoc ? `\nNota Visual: Se adjunta el documento gráfico conceptual (${designDoc.name}, ${designDoc.mimeType}). Úsalo para dimensionar la interfaz, los componentes visuales y la arquitectura de solución.\n` : ''}
Redacta la **Arquitectura de Solución completa y detallada** en Markdown (sin código fuente) para aprobación del usuario incluyendo obligatoriamente:
1. **Evaluación de Requerimientos y Plan de Hitos (WBS):** análisis profundo de los requisitos funcionales, no funcionales, módulos a desarrollar, riesgos arquitectónicos y criterios de calidad.
2. **Arquitectura de Solución, Topología de Proyectos y Estructura de Carpetas WBS:** describe con claridad el funcionamiento global, indica si es mono-proyecto o multi-proyecto (con sus carpetas raíz), especifica para cada proyecto el stack tecnológico seleccionado, el generador automático oficial que se ejecutará en **Fase 1.5** (vía Tether) y la estructura inicial de carpetas adaptada al WBS que se creará por comando de línea.
3. **Diseño Arquitectónico por Componente:** lista explícitamente **cada componente con un identificador único compuesto en \`PascalCase\` con separador \`.\`** para espacios de nombres (ej. \`Proyecto.DomainCore\`, \`Proyecto.Application.UseCases\`, \`Proyecto.Ui.Kanban\`), responsabilidades exactas, límites de dominio (DDD), relaciones con otros componentes, análisis de trade-offs y estrategia de evolución. **No puede existir ningún componente duplicado** ni incluir el proyecto contenedor como componente del DAG.
4. **Diagramas de Secuencia y Grafo de Dependencias Fin-Inicio (DAG):**
   - Un diagrama \`\`\`mermaid\nsequenceDiagram\n...\`\`\` explicando el orden de actividades y flujos clave.
   - Un diagrama \`\`\`mermaid\ngraph TD\n...\`\`\` detallando la secuencia lógica de construcción (dependencias Fin-Inicio) usando **exactamente los mismos identificadores únicos \`Namespace.Component\`** declarados en la sección 3, sin introducir nodos ni alias nuevos (y formalízalo con \`create_components_dag\` usando exactamente esos mismos IDs sin omitir el diagrama ni la descripción).
5. **Interfaces y Contratos Estándar (YAML / JSON — 0 código):** define las interfaces externas y contratos entre componentes en bloques \`\`\`yaml o \`\`\`json (OpenAPI 3.1, AsyncAPI o JSON Schema).
    6. ** Solicitud explícita de aprobación al usuario(HITL Fase 1):** pide confirmación para pasar a ** Fase 1.5(Scaffolding por Proyecto con Generador Automático y Build Base) ** y posteriormente a Fase 2(Diseño Técnico y Diseño Externo), recordando que puede indicar * "solo detener en caso de decisiones críticas" * para acelerar el ciclo.`,
  })

  const llmPlan = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: `Fase 1: Propuesta de Solución Técnica y DAG —[Skill: ${ resolvedSkill.skill.name }]`,
    sdlcPhase: '1_STRATEGY_AND_PLAN',
    roleId: 'GovernanceProject_Planner',
    maxToolIterations: 5,
    images: designDoc?.dataUrl ? [{ dataUrl: designDoc.dataUrl, mimeType: designDoc.mimeType }] : undefined,
    assembledContext: phase1Assembled,
    systemPrompt: phase1Assembled.systemPrompt,
    userPrompt: phase1Assembled.userPrompt,
    tools: resolvedSkill.tools,
    defaultFallback: fallbackPlan,
  })

  // Procesar herramientas invocadas por el LLM
  let declaredDependencies: Record<string, string> = { ...(state.declaredDependencies || {}) }
  let declaredDevDependencies: Record<string, string> = { ...(state.declaredDevDependencies || {}) }
  let declaredProjects: ProjectWorkspaceSpec[] = []

  for (const tc of llmPlan.toolCalls) {
    if (tc.name === 'declare_project_dependencies') {
      if (tc.args.dependencies && typeof tc.args.dependencies === 'object') {
        declaredDependencies = {
          ...declaredDependencies,
          ...(tc.args.dependencies as Record<string, string>),
        }
      }
      if (tc.args.devDependencies && typeof tc.args.devDependencies === 'object') {
        declaredDevDependencies = {
          ...declaredDevDependencies,
          ...(tc.args.devDependencies as Record<string, string>),
        }
      }
    } else if (tc.name === 'declare_solution_projects' && Array.isArray(tc.args.projects)) {
      declaredProjects = parseDeclaredSolutionProjects(tc.args.projects, componentsGraph)
    } else if (tc.name === 'create_components_dag' && Array.isArray(tc.args.components)) {
      const validComps = tc.args.components.filter((c: any) => c && typeof c === 'object' && c.id)
      if (validComps.length > 0) {
        const incomingNodes: ComponentNode[] = []
        for (const rawComp of validComps) {
          const rc = rawComp as Record<string, unknown>
          const cid = String(rc.id || '').trim()
          if (!cid) continue
          const deps = Array.isArray(rc.dependsOn) ? rc.dependsOn.map(String) : []
          incomingNodes.push({
            id: cid,
            name: String(rc.name || componentsGraph[cid]?.name || cid),
            description: String(rc.description || componentsGraph[cid]?.description || ''),
            ...(typeof rc.projectId === 'string' && rc.projectId.trim()
              ? { projectId: rc.projectId.trim() }
              : componentsGraph[cid]?.projectId
                ? { projectId: componentsGraph[cid].projectId }
                : {}),
            targetState: componentsGraph[cid]?.targetState || 'DESIRED',
            dependsOn: deps,
            status: deps.length > 0 ? 'BLOCKED' : 'READY',
          })
        }
        replaceComponentsGraphWithPhase1Authority({
          componentsGraph,
          incomingComponents: incomingNodes,
          initialTechnicalDesigns,
          initialGatekeeperDecisions,
          marketArchStandard: state.marketArchStandard,
        })
      }
    } else if (tc.name === 'propose_design_options' && Array.isArray(tc.args.approaches)) {
      const targetCompId = String(
        tc.args.componentId || Object.keys(componentsGraph)[0] || '',
      ).trim()
      if (targetCompId && componentsGraph[targetCompId] && tc.args.approaches.length > 0) {
        const firstApp = tc.args.approaches[0] as Record<string, unknown>
        const baseGen = generateComponentDesign(
          componentsGraph[targetCompId],
          state.marketArchStandard,
        )
        initialTechnicalDesigns[targetCompId] = [
          {
            componentId: targetCompId,
            approachName: String(firstApp.approachName || baseGen.approachName),
            isChosen: true,
            description: String(firstApp.description || baseGen.description),
            contracts: baseGen.contracts,
            dependencies: componentsGraph[targetCompId].dependsOn || [],
            tradeOffAnalysis: String(firstApp.tradeOffs || baseGen.tradeOffAnalysis),
          },
        ]
      }
    }
  }

  // Respaldo de componentes: si el LLM no ejecutó create_components_dag pero detalló el DAG en Mermaid o texto
  const calledCreateDag = llmPlan.toolCalls.some(
    (tc) => tc.name === 'create_components_dag' && Array.isArray(tc.args.components) && tc.args.components.length > 0,
  )
  if (!calledCreateDag && llmPlan.content) {
    const parsedComponents = extractComponentsFromText(llmPlan.content)
    if (parsedComponents.length > 0) {
      replaceComponentsGraphWithPhase1Authority({
        componentsGraph,
        incomingComponents: parsedComponents,
        initialTechnicalDesigns,
        initialGatekeeperDecisions,
        marketArchStandard: state.marketArchStandard,
      })
    }
  }

  // Fase 1 (Arquitectura de Solución — 0 líneas de código y 0 scaffolding físico):
  // Fase 1.5 es el único responsable de materializar el scaffolding de los 1..N proyectos declarados.
  // Sanitizar cualquier fragmento residual de <tool_call>, <function=...>, <parameter=...> del texto del LLM
  const sanitizedPlanContent = llmPlan.content
    ? llmPlan.content
      .replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/gi, '')
      .replace(/<\/?function(?:=[^>]+)?>/gi, '')
      .replace(/<\/?parameter(?:=[^>]+)?>/gi, '')
      .trim()
    : ''

  const isToolOnlyStub = /^Herramientas ejecutadas:/i.test(sanitizedPlanContent)
  const isCompleteProposal =
    sanitizedPlanContent.length >= 120 && !isToolOnlyStub

  const effectiveProposalContent = isCompleteProposal
    ? sanitizedPlanContent
    : generateProposalMarkdown(componentsGraph, initialTechnicalDesigns)

  // Si el LLM redactó la arquitectura pero agotó iteraciones sin llamar a `declare_solution_projects`,
  // formalizar los 1..N proyectos con 1 sola llamada focalizada (sin tools de investigación)
  // para garantizar que `projectId` y `rootDir` sean el nombre corto real (ej. `workboard-ai-app`).
  if (declaredProjects.length === 0 && !llmPlan.usedFallback) {
    const formalized = await formalizeSolutionProjectsWithLlm({
      state,
      architectureText: effectiveProposalContent,
      componentsGraph,
    })
    if (formalized.length > 0) {
      declaredProjects = formalized
    }
  }

  const solutionProjects = ensureSolutionProjects(
    declaredProjects,
    state,
    componentsGraph,
    effectiveProposalContent,
  )

  const combinedThought = llmPlan.thought?.trim() || undefined
  const combinedTokenUsage = llmPlan.tokenUsage

  const projectsSummarySection =
    `\n\n---\n### 📐 Fase 1: Arquitectura de Solución y Encargo de Proyectos (${solutionProjects.length})\n` +
    solutionProjects
      .map((p) => `- **${p.name}** (\`${p.projectId}\`) → carpeta \`${p.rootDir}/\` | Stack: \`${p.frameworkTitle}\``)
      .join('\n') +
    `\n* **Documento Revisable:** \`.localloop/doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md\`\n` +
    `* **Scaffolding (Fase 1.5):** Se ejecutará tras tu aprobación proyecto por proyecto vía Tether CLI + HITL.`

  const proposalWithSummary = `${effectiveProposalContent}${projectsSummarySection}`

  const phase1Msg = {
    role: 'assistant' as const,
    content:
      proposalWithSummary.includes('Pausa de Fase 1') ||
        proposalWithSummary.includes('Iteración con el Usuario (Fase 1')
        ? proposalWithSummary
        : `${proposalWithSummary}\n\n---\n💬 **Iteración con el Usuario (Fase 1 - Aprobación de Arquitectura):** Revisa la Arquitectura de Solución y la lista de proyectos (guardada en \`.localloop/doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md\`). Responde aprobando o indicando ajustes. Puedes indicar *"solo detener en caso de decisiones críticas"* para acelerar el resto del flujo.\n> ⚙️ **Pausa de Fase 1 (HITL):** Esperando tu confirmación para iniciar **Fase 1.5 (Scaffolding por Proyecto)**.`,
    thought: combinedThought,
  }

  // Persistir documento revisable de Arquitectura de Solución bajo .localloop/
  try {
    const archDocPath = resolveLocalloopDocPath('doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md')
    await writeWorkspaceFileDirect(archDocPath, proposalWithSummary)
  } catch (archWriteErr) {
    trace(`[SDLCGraph] Aviso guardando documento de arquitectura en .localloop/: ${archWriteErr}`)
  }

  if (state.sessionId) {
    try {
      await updateSessionMetrics(state.sessionId, {
        currentPhase: '1_STRATEGY_AND_PLAN',
        status: SessionStatus.WAITING_APPROVAL,
      })
    } catch {
      // ignore
    }
  }

  await emitSDLCProgress(
    state.sessionId,
    phase1Msg,
    'Propuesta de Solución Técnica y Proyectos (Esperando Aprobación HITL)',
    '1_STRATEGY_AND_PLAN',
    combinedTokenUsage,
    'Fase 1: Propuesta de Solución Técnica',
  )

  return {
    componentsGraph,
    projects: solutionProjects,
    projectPlan,
    technicalDesigns: initialTechnicalDesigns,
    gatekeeperDecisions: initialGatekeeperDecisions,
    technicalDebtList: initialDebtList,
    currentPhase: '1_STRATEGY_AND_PLAN',
    phase1FrameworkAgreed: false,
    phase1_5ScaffoldingCompleted: false,
    scaffoldingCursor: null,
    phase1ProposalDraft: proposalWithSummary,
    declaredDependencies,
    declaredDevDependencies,
    phaseEphemeralContext: {},
    messages: [...state.messages, phase1Msg],
  }
}

/**
 * NODO 1.2: Confirmación de Arquitectura de Solución y Encargo de Proyectos (HITL Fase 1)
 *
 * Fase 1 NO materializa ni valida scaffolding físico (responsabilidad única de Fase 1.5).
 * Procesa la aprobación/ajustes del usuario, congela el GlobalPhase1Anchor en Engram y
 * entrega la lista explícita de 1..N proyectos (`state.projects`) a Fase 1.5.
 */
export async function node_phase1_confirm_framework(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  // Salvaguarda anti-regresión: si Fase 1 ya fue aprobada y Fase 1.5 está en curso (cursor activo o fase 1.5),
  // nunca repetir Fase 1 ni resetear `scaffoldingCursor`; continuar directamente en Fase 1.5.
  if (
    state.phase1FrameworkAgreed &&
    !state.phase1_5ScaffoldingCompleted &&
    (state.currentPhase === '1_5_PROJECT_SCAFFOLDING' || Boolean(state.scaffoldingCursor))
  ) {
    trace('[SDLCGraph] Fase 1 ya aprobada y Fase 1.5 en curso; continuando directamente sin repetir Fase 1.')
    return {
      phase1FrameworkAgreed: true,
      currentPhase: '1_5_PROJECT_SCAFFOLDING',
      activeSkill: 'Project_Scaffolder',
    }
  }

  trace('[SDLCGraph] Confirmando Arquitectura de Solución de Fase 1 y delegando scaffolding a Fase 1.5...')

  const userMessages = state.messages.filter((m) => m.role === 'user')
  const lastUserText = messageContentToString(userMessages[userMessages.length - 1]?.content) || ''

  const isDirectButtonApproval = lastUserText.includes(PHASE1_DIRECT_APPROVAL_MARKER)
  const cleanUserText = lastUserText.replace(PHASE1_DIRECT_APPROVAL_MARKER, '').trim()
  const userDecisionSummary =
    cleanUserText || 'Aprobación directa de la propuesta de arquitectura de solución'
  const requestedCriticalOnlyHitl =
    /solo\s+detener|decisiones?\s+cr[ií]ticas?|critical_only|reducir\s+asistencia/i.test(userDecisionSummary)
  const resolvedHitlMode = requestedCriticalOnlyHitl ? 'critical_only' : (state.hitlMode || 'full')

  const updatedComponents: Record<string, ComponentNode> = {}
  for (const [id, comp] of Object.entries(state.componentsGraph || {})) {
    updatedComponents[id] = { ...comp, dependsOn: [...(comp.dependsOn || [])] }
  }
  let declaredDependencies: Record<string, string> = { ...(state.declaredDependencies || {}) }
  let declaredDevDependencies: Record<string, string> = { ...(state.declaredDevDependencies || {}) }
  let declaredProjects: ProjectWorkspaceSpec[] = []
  let llmConfirmContent = ''
  let llmConfirmThought: string | undefined =
    'Aprobación de Fase 1 confirmada. Delegando el encargo de 1..N proyectos directamente a Fase 1.5...'
  let llmConfirmTokenUsage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined

  // Cortocircuito: si el usuario pulsó el botón de aprobación directa, NO volver a ejecutar el LLM de Fase 1.
  // Si el usuario escribió ajustes en el chat, invocar SOLO las herramientas de formalización (sin Tether/Context7/web_guidance).
  if (!isDirectButtonApproval && cleanUserText.length > 0) {
    const resolvedSkill = RuntimeSkillLoader.resolveContext({
      ...state,
      activeSkill: 'GovernanceProject_Planner',
    })
    const formalizationToolNames = new Set([
      'declare_solution_projects',
      'create_components_dag',
      'declare_project_dependencies',
    ])
    const confirmTools = resolvedSkill.tools.filter((t) =>
      formalizationToolNames.has(t.function.name),
    )

    const currentProjectsSummary =
      state.projects && state.projects.length > 0
        ? state.projects
            .map((p) => `- ${p.name} (${p.projectId}) -> carpeta "${p.rootDir}", stack: ${p.frameworkTitle}`)
            .join('\n')
        : '- Proyecto único por defecto'

    const confirmAssembled = assemblePhaseContext({
      state,
      sdlcPhase: '1_STRATEGY_AND_PLAN',
      roleId: 'GovernanceProject_Planner',
      rolePrologue: resolvedSkill.rolePrologue,
      roleAddendum:
        `FASE 1 (AJUSTES HITL — SIN INVESTIGACIÓN NI SCAFFOLDING FÍSICO): Aplica únicamente los ajustes indicados por el usuario. ` +
        `Usa \`declare_solution_projects\` (con \`projectId\` y \`rootDir\` cortos reales), \`create_components_dag\` o \`declare_project_dependencies\` si corresponde. ` +
        `NO reescribas el documento completo de arquitectura: devuelve solo una confirmación breve de los cambios aplicados.`,
      allowedToolNames: confirmTools.map((t) => t.function.name),
      ephemeralTaskPrompt:
        `Proyectos propuestos en Fase 1:\n${currentProjectsSummary}\n\n` +
        `Componentes actuales del DAG:\n${Object.values(updatedComponents).map((c) => `- ${c.name} (${c.id}) [Depende de: ${c.dependsOn.join(', ') || 'Ninguno'}]`).join('\n')}\n\n` +
        `Ajuste solicitado por el usuario:\n"${userDecisionSummary}"\n\n` +
        `Aplica los ajustes con las herramientas disponibles y responde en máximo 5 líneas confirmando el paso a Fase 1.5.`,
    })

    const llmConfirm = await streamLlmPhase({
      sessionId: state.sessionId,
      phaseName: `Fase 1: Aplicación de Ajustes HITL — [Skill: ${resolvedSkill.skill.name}]`,
      sdlcPhase: '1_STRATEGY_AND_PLAN',
      roleId: 'GovernanceProject_Planner',
      maxToolIterations: 1,
      assembledContext: confirmAssembled,
      systemPrompt: confirmAssembled.systemPrompt,
      userPrompt: confirmAssembled.userPrompt,
      tools: confirmTools,
      defaultFallback: () => ({
        content: '',
        thought: 'Aplicando ajustes solicitados y delegando el encargo de proyectos a Fase 1.5...',
      }),
    })

    llmConfirmContent = llmConfirm.content
    llmConfirmThought = llmConfirm.thought || llmConfirmThought
    llmConfirmTokenUsage = llmConfirm.tokenUsage

    for (const tc of llmConfirm.toolCalls) {
      if (tc.name === 'declare_solution_projects' && Array.isArray(tc.args.projects)) {
        declaredProjects = parseDeclaredSolutionProjects(tc.args.projects, updatedComponents)
      } else if (tc.name === 'declare_project_dependencies') {
        if (tc.args.dependencies && typeof tc.args.dependencies === 'object') {
          declaredDependencies = { ...declaredDependencies, ...(tc.args.dependencies as Record<string, string>) }
        }
        if (tc.args.devDependencies && typeof tc.args.devDependencies === 'object') {
          declaredDevDependencies = { ...declaredDevDependencies, ...(tc.args.devDependencies as Record<string, string>) }
        }
      } else if (tc.name === 'create_components_dag' && Array.isArray(tc.args.components)) {
        const incomingNodes: ComponentNode[] = []
        for (const rawComp of tc.args.components) {
          if (!rawComp || typeof rawComp !== 'object') continue
          const rc = rawComp as Record<string, unknown>
          const cid = String(rc.id || '').trim()
          if (!cid) continue
          const deps = Array.isArray(rc.dependsOn) ? rc.dependsOn.map(String) : []
          incomingNodes.push({
            id: cid,
            name: String(rc.name || updatedComponents[cid]?.name || cid),
            description: String(rc.description || updatedComponents[cid]?.description || ''),
            ...(typeof rc.projectId === 'string' && rc.projectId.trim()
              ? { projectId: rc.projectId.trim() }
              : updatedComponents[cid]?.projectId
                ? { projectId: updatedComponents[cid].projectId }
                : {}),
            targetState: updatedComponents[cid]?.targetState || 'DESIRED',
            dependsOn: deps,
            status: deps.length > 0 ? 'BLOCKED' : 'READY',
          })
        }
        if (incomingNodes.length > 0) {
          replaceComponentsGraphWithPhase1Authority({
            componentsGraph: updatedComponents,
            incomingComponents: incomingNodes,
          })
        }
      }
    }
  }

  const finalProjects = ensureSolutionProjects(
    declaredProjects,
    state,
    updatedComponents,
    state.phase1ProposalDraft || undefined,
  )

  // Asociar cada componente del DAG a su proyecto y carpeta raíz
  const defaultProj = finalProjects[0]
  for (const comp of Object.values(updatedComponents)) {
    const owner =
      finalProjects.find((p) => p.projectId === comp.projectId) ||
      finalProjects.find((p) => p.componentIds?.includes(comp.id)) ||
      defaultProj
    comp.projectId = owner.projectId
    comp.projectRootDir = owner.rootDir
  }

  const confirmedFrameworkConfig: ProjectFrameworkConfig = {
    framework: defaultProj.frameworkTitle || state.frameworkConfig?.framework || state.marketArchStandard || 'Arquitectura aprobada en Fase 1',
    packageManager: defaultProj.packageManager || state.frameworkConfig?.packageManager,
    buildCommand: defaultProj.buildCmd || state.frameworkConfig?.buildCommand,
    testCommand: defaultProj.testCmd || state.frameworkConfig?.testCommand,
    runtime: defaultProj.runtime,
    archetype: defaultProj.archetype,
    hasUI: defaultProj.hasUI,
    projectStructureSummary: finalProjects
      .map((p) => `${p.name} (${p.projectId}): ./${p.rootDir} [${p.frameworkTitle}]`)
      .join(' | '),
    setupScriptsGenerated: false,
    startScriptsGenerated: false,
  }

  const anchorScaffoldPlaceholder: UniversalProjectScaffold = {
    runtime: defaultProj.runtime || 'generic',
    archetype: defaultProj.archetype || 'MODULAR_SOLUTION',
    frameworkTitle: confirmedFrameworkConfig.framework,
    hasUI: Boolean(defaultProj.hasUI),
    componentDirectory: `${defaultProj.rootDir}/src`,
    serviceDirectory: `${defaultProj.rootDir}/src`,
    testDirectory: `${defaultProj.rootDir}/tests`,
    fileExtension: '',
    manifestFiles: [],
    configFiles: [],
    skeletonFiles: [],
    dependencies: { runtime: declaredDependencies, devOrTest: declaredDevDependencies },
    testing: { unitTestRunner: 'tbd_phase1_5', unitTestDir: `${defaultProj.rootDir}/tests`, e2eTestRunner: 'tbd_phase1_5', e2eTestDir: `${defaultProj.rootDir}/tests` },
    lifecycle: { setupCmd: '', setupSh: '', startCmd: '', startSh: '', testCmd: defaultProj.testCmd || '', testSh: defaultProj.testCmd || '' },
  }

  const globalPhase1Anchor = buildGlobalPhase1Anchor({
    proposalDraft: state.phase1ProposalDraft,
    userHitlDirectives: userDecisionSummary,
    frameworkConfig: confirmedFrameworkConfig,
    scaffold: anchorScaffoldPlaceholder,
    componentsGraph: updatedComponents,
    declaredDependencies,
    declaredDevDependencies,
    technicalDesigns: state.technicalDesigns,
  })

  try {
    await upsertScopedEngramArtifact({
      sessionId: state.sessionId,
      scope: 'global',
      artifactType: 'phase1_design_anchor',
      title: `Arquitectura de Solución Aprobada (Fase 1): ${confirmedFrameworkConfig.framework}`,
      payload: globalPhase1Anchor,
      tags: ['phase:1_STRATEGY_AND_PLAN', 'global_anchor', 'approved_architecture'],
    })
  } catch {
    // ignore
  }

  const projectsListMd = finalProjects
    .map((p) => `- **${p.name}** (\`${p.projectId}\`) → carpeta \`${p.rootDir}/\` | Stack: \`${p.frameworkTitle}\``)
    .join('\n')

  const confirmContent =
    llmConfirmContent && llmConfirmContent.trim().length > 0
      ? llmConfirmContent
      : `### ✅ Fase 1: Arquitectura de Solución Aprobada\n\n` +
        `> 💬 **Directriz Aplicada:** *"${userDecisionSummary}"*\n\n` +
        `**Encargo para Fase 1.5 (${finalProjects.length} proyecto(s)):**\n${projectsListMd}\n\n` +
        `Avanzando a **Fase 1.5 (Scaffolding por Proyecto)** (modo HITL: \`${resolvedHitlMode}\`).`

  const confirmMsg = {
    role: 'assistant' as const,
    content: confirmContent,
    thought: llmConfirmThought,
  }

  await emitSDLCProgress(
    state.sessionId,
    confirmMsg,
    'Arquitectura de Solución aprobada. Iniciando Fase 1.5 (Scaffolding por Proyecto)...',
    '1_STRATEGY_AND_PLAN',
    llmConfirmTokenUsage,
    'Fase 1: Arquitectura Aprobada',
  )

  return {
    projects: finalProjects,
    frameworkConfig: confirmedFrameworkConfig,
    globalPhase1Anchor,
    declaredDependencies,
    declaredDevDependencies,
    hitlMode: resolvedHitlMode,
    phase1FrameworkAgreed: true,
    phase1_5ScaffoldingCompleted: false,
    scaffoldingCursor: null,
    currentPhase: '1_5_PROJECT_SCAFFOLDING',
    activeSkill: 'Project_Scaffolder',
    componentsGraph: updatedComponents,
    phaseEphemeralContext: {},
    messages: [...state.messages, confirmMsg],
  }
}
