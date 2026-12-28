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
  ComponentDataUsageSpec,
  ComponentDependencyJustification,
  ComponentFunctionalitySpec,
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
import { messageContentToString, streamChatCompletion, type OpenAiToolSpec } from '../../../llm/llm-client'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { generateComponentDesign } from '../codegen/component-design'
import { resolveLocalloopDocPath } from '../guardrails'
import { readWorkspaceFile, writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import { extractComponentsFromText, UniqueComponentRegistry } from '../scaffold/scaffold-engine'
import {
  PHASE1_PLAN_JSON_RELATIVE_PATH,
  SUBMIT_PHASE1_PLAN_TOOL_NAME,
  buildPhase1SolutionPlanFromState,
  parsePhase1SolutionPlan,
  phase1PlanToComponentsAndProjects,
  renderPhase1PlanToMarkdown,
  sanitizeRecoverablePhase1Plan,
  validatePhase1SolutionPlan,
  type Phase1SolutionPlan,
} from '../contracts'
import {
  alignProjectsWithComponentNamespaces,
  deriveProjectSlugFromComponents,
  normalizeProjectRootDir,
  pascalCaseToKebabCase,
} from '../scaffold/phase1-5-runner'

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
  }
}

function parseComponentFunctionalities(raw: unknown): ComponentFunctionalitySpec[] {
  if (!Array.isArray(raw)) return []
  const result: ComponentFunctionalitySpec[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as Record<string, unknown> | null
    if (!item || typeof item !== 'object') continue
    const id = String(item.id || `F${i + 1}`).trim()
    const name = String(item.name || '').trim()
    const description = String(item.description || '').trim()
    if (!name && !description) continue
    const validations = Array.isArray(item.validations)
      ? item.validations.map((v) => String(v || '').trim()).filter(Boolean)
      : []
    const dataUsage: ComponentDataUsageSpec[] = Array.isArray(item.dataUsage)
      ? item.dataUsage
          .map((du) => {
            if (!du || typeof du !== 'object') return null
            const rec = du as Record<string, unknown>
            const info = String(rec.info || '').trim()
            const howUsed = String(rec.howUsed || '').trim()
            const whyRequired = String(rec.whyRequired || '').trim()
            if (!info) return null
            return {
              info,
              howUsed: howUsed || 'Consumido durante el flujo funcional.',
              whyRequired: whyRequired || 'Necesario para completar la funcionalidad.',
            }
          })
          .filter((d): d is ComponentDataUsageSpec => Boolean(d))
      : []
    result.push({
      id: id || `F${i + 1}`,
      name: name || id || `Funcionalidad ${i + 1}`,
      description: description || name,
      validations,
      dataUsage,
    })
  }
  return result
}

function parseComponentDependencyJustifications(
  raw: unknown,
  dependsOn: string[],
): ComponentDependencyJustification[] {
  if (!Array.isArray(raw)) return []
  const depSetLower = new Set(dependsOn.map((d) => d.trim().toLowerCase()))
  const result: ComponentDependencyJustification[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const targetComponentId = String(rec.targetComponentId || '').trim()
    const whyUsed = String(rec.whyUsed || '').trim()
    const whenUsedCases = Array.isArray(rec.whenUsedCases)
      ? rec.whenUsedCases.map((c) => String(c || '').trim()).filter(Boolean)
      : typeof rec.whenUsedCases === 'string' && rec.whenUsedCases.trim()
        ? [rec.whenUsedCases.trim()]
        : []
    if (!targetComponentId || !whyUsed) continue
    if (depSetLower.size > 0 && !depSetLower.has(targetComponentId.toLowerCase())) continue
    result.push({
      targetComponentId,
      whyUsed,
      whenUsedCases: whenUsedCases.length > 0 ? whenUsedCases : ['Durante la ejecución del flujo principal del componente.'],
    })
  }
  return result
}

export function validatePhase1ComponentsCompleteness(
  components: Record<string, ComponentNode>,
): string[] {
  const issues: string[] = []
  for (const comp of Object.values(components)) {
    const funcs = comp.functionalities || []
    if (funcs.length === 0) {
      issues.push(
        `El componente "${comp.id}" no declara \`functionalities[]\` (debe incluir lista completa de funcionalidades con descripción, validaciones y uso de información).`,
      )
    } else {
      for (const f of funcs) {
        if (!f.description?.trim()) {
          issues.push(`La funcionalidad "${f.id}" de "${comp.id}" carece de descripción clara.`)
        }
      }
    }
    if (comp.dependsOn.length > 0) {
      const justifiedTargets = new Set(
        (comp.dependencyJustifications || []).map((j) => j.targetComponentId.trim().toLowerCase()),
      )
      for (const depId of comp.dependsOn) {
        if (!justifiedTargets.has(depId.trim().toLowerCase())) {
          issues.push(
            `El componente "${comp.id}" depende de "${depId}" pero no justifica en \`dependencyJustifications[]\` por qué se usa y en qué casos concretos.`,
          )
        }
      }
    }
  }
  return issues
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

import { PHASE1_DIRECT_APPROVAL_MARKER } from '../hitl-markers'
export { PHASE1_DIRECT_APPROVAL_MARKER }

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
            'Extraes la lista formal de 1..N proyectos a partir de la planificación de Fase 1. ' +
            'REGLA CRÍTICA DE NOMBRADO: `projectId` y `rootDir` DEBEN derivarse del namespace raíz PascalCase de los componentes de cada proyecto adaptado a minúsculas con guiones (kebab-case) — ej. componentes "PersonalWorkboard.Core" -> "personal-workboard", componentes "Workboard.Core" -> "workboard". NUNCA uses alias genéricos como "web", "app" o "api" ni descripciones largas. ' +
            'NO inventes estructura de carpetas ni comandos de scaffolding/build. Incluye `frameworkTitle` solo con la tecnología específica definida para cada proyecto. ' +
            'Responde ÚNICAMENTE con JSON válido: { "projects": [{ "projectId": "...", "name": "...", "rootDir": "...", "frameworkTitle": "...", "runtime": "...", "archetype": "...", "hasUI": true, "componentIds": ["..."] }] }.',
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
  const derivedFromComponents = deriveProjectSlugFromComponents(Object.keys(componentsGraph))
  const detectedSlug =
    derivedFromComponents?.slug ||
    extractExplicitProjectSlugFromText(
      state.phase0Data?.step1?.rawBusinessLanguageText,
      state.phase0Data?.step1?.featureTitle,
      architectureText,
      state.phase1ProposalDraft,
    ) ||
    'app'

  const base =
    candidateProjects.length > 0
      ? candidateProjects
      : state.projects && state.projects.length > 0
        ? state.projects
        : [
            {
              projectId: detectedSlug,
              name: derivedFromComponents?.namespace || detectedSlug,
              rootDir: normalizeProjectRootDir(detectedSlug, detectedSlug),
              runtime: state.frameworkConfig?.runtime || 'generic',
              archetype: state.frameworkConfig?.archetype || 'MODULAR_SOLUTION',
              frameworkTitle:
                state.frameworkConfig?.framework || state.marketArchStandard || 'Proyecto Principal',
              hasUI: Boolean(state.frameworkConfig?.hasUI),
              componentIds: Object.keys(componentsGraph),
            },
          ]

  const normalized = base.map((p, idx) => {
    const rawId = (p.projectId || `project_${idx + 1}`).trim()
    const projectId = pascalCaseToKebabCase(rawId) || `project-${idx + 1}`
    return {
      ...p,
      projectId,
      name: (p.name || rawId).trim(),
      rootDir: normalizeProjectRootDir(p.rootDir, projectId),
    }
  })

  return alignProjectsWithComponentNamespaces(normalized, componentsGraph)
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

  // En Fase 1 NO se pre-generan contratos ni diseños técnicos ni decisiones del Gatekeeper (responsabilidad de Fase 2).
  const initialTechnicalDesigns: Record<string, TechnicalDesignProposal[]> = {
    ...(state.technicalDesigns || {}),
  }
  const initialGatekeeperDecisions: Record<string, GatekeeperDecision> = {
    ...(state.gatekeeperDecisions || {}),
  }
  const initialDebtList: TechnicalDebtRecord[] = [...(state.technicalDebtList || [])]

  // Si la planificación de Fase 1 ya fue aprobada previamente, avanzamos a Fase 1.5 (o Fase 2 si ya se completó)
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
      : (state.useCases || [])
        .map((u) => `  - **${u.id} (${u.title}):** ${u.expectedBusinessOutcome}`)
        .join('\n')

  const generateProposalMarkdown = (
    comps: Record<string, ComponentNode> = componentsGraph,
  ) => {
    const projectSummary = ensureSolutionProjects([], state, comps)
    const projectsMd = projectSummary
      .map((p) => {
        const techDetail =
          p.frameworkTitle && p.frameworkTitle !== 'Proyecto Principal'
            ? ` — *Tecnología específica:* \`${p.frameworkTitle}\``
            : ''
        return `* **${p.name}** (\`${p.projectId}\`)${techDetail}`
      })
      .join('\n')

    const cList = Object.values(comps)
      .map((c) => {
        const depsText =
          c.dependsOn.length > 0
            ? c.dependsOn.map((d) => `\`${d}\``).join(', ')
            : 'Ninguno (Elemento raíz)'
        const funcsMd =
          c.functionalities && c.functionalities.length > 0
            ? `\n  > *Funcionalidades:*\n` +
              c.functionalities
                .map((f) => {
                  const vals =
                    f.validations.length > 0
                      ? `\n      - *Validaciones:* ${f.validations.join('; ')}`
                      : ''
                  const data =
                    f.dataUsage.length > 0
                      ? `\n      - *Uso de información:* ${f.dataUsage.map((d) => `**${d.info}** (cómo: ${d.howUsed}; por qué: ${d.whyRequired})`).join(' | ')}`
                      : ''
                  return `    - **${f.id} — ${f.name}:** ${f.description}${vals}${data}`
                })
                .join('\n')
            : ''
        const depsJustMd =
          c.dependencyJustifications && c.dependencyJustifications.length > 0
            ? `\n  > *Justificación de dependencias:*\n` +
              c.dependencyJustifications
                .map(
                  (dj) =>
                    `    - \`${dj.targetComponentId}\`: *por qué:* ${dj.whyUsed} — *en qué casos:* ${dj.whenUsedCases.join('; ')}`,
                )
                .join('\n')
            : ''
        return (
          `* **\`${c.id}\`** — **${c.name}**\n` +
          `  > *Para qué se define:* ${c.description || 'Responsabilidad modular dentro de la solución planificada.'}\n` +
          `  > *Relaciones / Depende de:* ${depsText}${funcsMd}${depsJustMd}`
        )
      })
      .join('\n')

    return (
      `### 📋 Fase 1: Planificación de Solución, Módulos, Componentes y Orden Lógico (DAG)\n\n` +
      `He procesado la definición de **Fase 0** para **${initiativeTitle}** con el alcance necesario para planificar las fases posteriores:\n\n` +
      `#### 0. Síntesis de Requerimientos (Fase 0)\n` +
      `* **Iniciativa:** ${initiativeTitle}\n` +
      `* **Objetivo:** ${initiativeNarrative}\n` +
      `* **Necesidades Incorporadas:**\n${capturedNeedsMd}\n\n` +
      `#### 1. Proyectos de la Solución\n` +
      `${projectsMd}\n\n` +
      `#### 2. Módulos y Componentes (Justificación de cada elemento)\n` +
      `${cList}\n\n` +
      `#### 3. Relaciones y Orden Lógico de Implementación (DAG Fin-Inicio)\n` +
      `${generateMermaidDag(comps)}\n\n` +
      `💬 **Iteración con el Usuario (Fase 1 - Aprobación Formal de Planificación):**\n` +
      `Por favor, revisa esta planificación de proyectos, módulos, componentes, relaciones y orden lógico de implementación, y confirma formalmente que la solución es **coherente y completa** (o indícame los ajustes que desees realizar).\n\n` +
      `> ⚙️ **Pausa de Fase 1 (HITL):** Esperando tu aprobación formal de coherencia y completitud de la solución planificada.`
    )
  }

  const fallbackPlan = () => ({
    content: generateProposalMarkdown(),
    thought:
      'Planificando proyectos, módulos, componentes con su justificación, relaciones y orden lógico de implementación (DAG) para aprobación formal HITL...',
  })

  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'GovernanceProject_Planner',
  })

  const designDoc = state.designDocument || state.phase0Data?.step1?.designDocument

  const buildPhase1Context = (
    repairDirective = '',
    options?: {
      includeRoleMcp?: boolean
      tools?: OpenAiToolSpec[]
    },
  ) => {
    const includeMcp = options?.includeRoleMcp ?? true
    const contextTools = options?.tools ?? resolvedSkill.tools
    return assemblePhaseContext({
      state,
      sdlcPhase: '1_STRATEGY_AND_PLAN',
      roleId: 'GovernanceProject_Planner',
      rolePrologue: resolvedSkill.rolePrologue,
      roleAddendum:
        `GUARDRAIL ESTRICTO FASE 1 (CONTRATO JSON DETERMINISTA DE PLANIFICACIÓN — 0 CÓDIGO, 0 PROSA EXTENSA): Define con máxima claridad funcional todo lo necesario para planificar las fases posteriores: Proyectos (añadiendo la tecnología específica de cada proyecto si aplica), Módulos y Componentes (con su **lista completa de funcionalidades \`F1..Fn\`**, descripción clara, **validaciones** y **uso funcional de la información** explicando qué dato requiere, cómo y por qué se usa), sus Relaciones (indicando **por qué se usa cada dependencia y en qué casos concretos**) y el Orden Lógico de Implementación (DAG Fin-Inicio). ` +
        `ESTÁ TERMINANTEMENTE PROHIBIDO en Fase 1: (1) definir contratos o interfaces técnicas (OpenAPI, AsyncAPI, JSON Schema, bloques YAML/JSON de contratos o firmas de código), (2) definir estructuras de datos técnicas, tipos de lenguaje o tablas de base de datos, (3) escribir código fuente o pseudocódigo, (4) crear o diseñar árboles de carpetas de proyectos o scripts de scaffolding, y (5) pedir al usuario cualquier ejecución de comandos. ` +
        `ENTREGA OBLIGATORIA MEDIANTE CONTRATO JSON: Invoca OBLIGATORIAMENTE \`${SUBMIT_PHASE1_PLAN_TOOL_NAME}\` entregando el contrato JSON completo (\`projects[]\` + \`components[]\` con \`purpose\`, \`functionalities[]\` completas \`F1..Fn\`, \`dependsOn[]\` acíclico y \`dependencyJustifications[]\` para cada dependencia). LocalLoop validará automáticamente el contrato con Zod y proyectará \`ARQUITECTURA_SOLUCION.md\` y el diagrama Mermaid exacto para aprobación humana HITL (no pierdas tokens redactando un Markdown kilométrico manual). ` +
        `REGLA DE IDENTIFICADORES DE COMPONENTES Y PROYECTOS (SIN DUPLICADOS): Para cada componente de cada proyecto define un identificador único compuesto en PascalCase con separador "." para espacios de nombres (ej. \`PersonalWorkboard.Core\`, \`PersonalWorkboard.Tasks\`, \`PersonalWorkboard.Ui\`). El identificador/nombre lógico del proyecto DEBE derivarse de ese mismo namespace raíz PascalCase adaptado a minúsculas con separador "-" (ej. \`PersonalWorkboard\` -> \`personal-workboard\`, \`Workboard\` -> \`workboard\`); NO uses alias genéricos como \`web\`, \`app\` o \`api\` cuando el proyecto tiene namespace propio. Está PROHIBIDO duplicar componentes ni incluir el proyecto contenedor como componente del DAG.`,
      validatedMcpSupplement: includeMcp ? resolvedSkill.mcpPromptSupplement : undefined,
      allowedToolNames: contextTools.map((t) => t.function.name),
      ephemeralTaskPrompt: `Propuesta Inicial de Componentes de Alto Nivel:
${Object.values(componentsGraph).map((c) => `- ${c.name} (${c.id}) [Estado: ${c.targetState || 'DESIRED'} | Depende de: ${c.dependsOn.join(', ') || 'Ninguno'}]: ${c.description}`).join('\n')}
${designDoc ? `\nNota Visual: Se adjunta el documento gráfico conceptual (${designDoc.name}, ${designDoc.mimeType}). Úsalo únicamente para identificar qué proyectos, módulos o componentes visuales deben planificarse.\n` : ''}
Formaliza la **Planificación de Solución de Fase 1** invocando OBLIGATORIAMENTE la herramienta \`${SUBMIT_PHASE1_PLAN_TOOL_NAME}\` con detalle funcional completo (0 código, 0 contratos técnicos, 0 tablas de datos):
1. **\`projects[]\`:** enumera los 1..N proyectos, justificando su \`purpose\` y añadiendo su \`frameworkTitle\` (tecnología específica). El \`projectId\` debe derivar directamente del **namespace raíz PascalCase** de sus componentes convertido a **minúsculas con separador \`-\`** (ej. \`WorkBoardApp.*\` → \`work-board-app\`; NO usar alias genéricos como \`web\` o \`app\`).
2. **\`components[]\`:** organiza cada proyecto en sus módulos (\`module\`) y componentes con identificador único \`PascalCase\` con separador \`.\` (ej. \`Proyecto.Core\`, \`Proyecto.Feature\`, \`Proyecto.Ui\`), alineados estrictamente con el rigor arquitectónico definido en Fase 0 (\`[S3]\`). Para **CADA componente**, detalla obligatoriamente:
   - **\`purpose\`:** para qué se define el componente y qué responsabilidad cubre.
   - **\`functionalities[]\` (\`F1\`, \`F2\`, ...):** lista completa de funcionalidades, indicando para cada una: \`id\`, \`name\`, \`description\` (qué hace y qué resultado funcional logra), \`validations[]\` (reglas de negocio obligatorias) y \`dataUsage[]\` (\`info\`, \`howUsed\`, \`whyRequired\` en lenguaje funcional, sin tipos técnicos ni tablas).
   - **\`dependsOn[]\` y \`dependencyJustifications[]\`:** DAG Fin-Inicio acíclico usando exactamente los mismos IDs \`Namespace.Component\`, y por cada dependencia explica \`whyUsed\` y \`whenUsedCases[]\`.
3. Tras ser aceptado \`${SUBMIT_PHASE1_PLAN_TOOL_NAME}\`, responde brevemente solicitando la **aprobación formal HITL** (LocalLoop proyecta automáticamente el documento completo \`ARQUITECTURA_SOLUCION.md\` y el diagrama Mermaid desde tu contrato JSON).

IMPORTANTE: NO incluyas contratos/interfaces técnicas, NO incluyas tipos de programación ni tablas SQL, NO incluyas árboles de carpetas, y NO escribas código fuente ni pseudocódigo.${repairDirective}`,
    })
  }

  let validatedPhase1Plan: Phase1SolutionPlan | null = null
  let lastParsedPhase1Plan: Phase1SolutionPlan | null = null
  let lastPhase1PlanErrors: string[] = []

  const applyPhase1ToolCalls = (
    toolCalls: Array<{ name: string; args: Record<string, unknown> }>,
    targetDeclaredProjects: ProjectWorkspaceSpec[],
  ): ProjectWorkspaceSpec[] => {
    let nextProjects = targetDeclaredProjects
    for (const tc of toolCalls) {
      if (tc.name === SUBMIT_PHASE1_PLAN_TOOL_NAME) {
        const parsedPlan = parsePhase1SolutionPlan(tc.args, {
          initiativeTitle,
          archStandard: state.marketArchStandard,
        })
        if (parsedPlan.ok) {
          lastParsedPhase1Plan = parsedPlan.data
          const planIssues = validatePhase1SolutionPlan(parsedPlan.data).filter(
            (i) => i.severity === 'ERROR',
          )
          if (planIssues.length === 0) {
            validatedPhase1Plan = parsedPlan.data
            lastPhase1PlanErrors = []
            const converted = phase1PlanToComponentsAndProjects(parsedPlan.data, componentsGraph)
            replaceComponentsGraphWithPhase1Authority({
              componentsGraph,
              incomingComponents: Object.values(converted.componentsGraph),
              initialTechnicalDesigns,
              initialGatekeeperDecisions,
              marketArchStandard: state.marketArchStandard,
            })
            nextProjects = converted.projects
          } else {
            lastPhase1PlanErrors = planIssues.map(
              (i) => `[${i.code}]${i.componentId ? ` (${i.componentId})` : ''} ${i.message}`,
            )
          }
        } else {
          lastPhase1PlanErrors = parsedPlan.errors
        }
      } else if (tc.name === 'declare_project_dependencies') {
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
        nextProjects = parseDeclaredSolutionProjects(tc.args.projects, componentsGraph)
      } else if (tc.name === 'create_components_dag' && Array.isArray(tc.args.components)) {
        const validComps = tc.args.components.filter((c: any) => c && typeof c === 'object' && c.id)
        if (validComps.length > 0) {
          const incomingNodes: ComponentNode[] = []
          for (const rawComp of validComps) {
            const rc = rawComp as Record<string, unknown>
            const cid = String(rc.id || '').trim()
            if (!cid) continue
            const deps = Array.isArray(rc.dependsOn) ? rc.dependsOn.map(String) : []
            const functionalities = parseComponentFunctionalities(rc.functionalities)
            const dependencyJustifications = parseComponentDependencyJustifications(
              rc.dependencyJustifications,
              deps,
            )
            incomingNodes.push({
              id: cid,
              name: String(rc.name || componentsGraph[cid]?.name || cid),
              description: String(rc.description || componentsGraph[cid]?.description || ''),
              ...(functionalities.length > 0
                ? { functionalities }
                : componentsGraph[cid]?.functionalities
                  ? { functionalities: componentsGraph[cid].functionalities }
                  : {}),
              ...(dependencyJustifications.length > 0
                ? { dependencyJustifications }
                : componentsGraph[cid]?.dependencyJustifications
                  ? { dependencyJustifications: componentsGraph[cid].dependencyJustifications }
                  : {}),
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
    return nextProjects
  }

  let declaredDependencies: Record<string, string> = { ...(state.declaredDependencies || {}) }
  let declaredDevDependencies: Record<string, string> = { ...(state.declaredDevDependencies || {}) }
  let declaredProjects: ProjectWorkspaceSpec[] = []

  const phase1Assembled = buildPhase1Context()
  let llmPlan = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: `Fase 1: Planificación de Solución y DAG —[Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '1_STRATEGY_AND_PLAN',
    roleId: 'GovernanceProject_Planner',
    maxToolIterations: 5,
    requiredTerminalToolName: SUBMIT_PHASE1_PLAN_TOOL_NAME,
    images: designDoc?.dataUrl ? [{ dataUrl: designDoc.dataUrl, mimeType: designDoc.mimeType }] : undefined,
    assembledContext: phase1Assembled,
    systemPrompt: phase1Assembled.systemPrompt,
    userPrompt: phase1Assembled.userPrompt,
    tools: resolvedSkill.tools,
    defaultFallback: fallbackPlan,
  })

  declaredProjects = applyPhase1ToolCalls(llmPlan.toolCalls, declaredProjects)

  // Respaldo de componentes: si el LLM no ejecutó submit_phase1_plan ni create_components_dag
  // pero detalló el DAG en Mermaid o texto (o JSON embebido)
  const calledStructuredDag = llmPlan.toolCalls.some(
    (tc) =>
      (tc.name === SUBMIT_PHASE1_PLAN_TOOL_NAME && Boolean(validatedPhase1Plan)) ||
      (tc.name === 'create_components_dag' && Array.isArray(tc.args.components) && tc.args.components.length > 0),
  )
  if (!calledStructuredDag && llmPlan.content) {
    // Intentar extraer primero un contrato Phase1SolutionPlan JSON si el modelo lo emitió en el texto
    const parsedFromText = parsePhase1SolutionPlan(llmPlan.content, {
      initiativeTitle,
      archStandard: state.marketArchStandard,
    })
    if (
      parsedFromText.ok &&
      validatePhase1SolutionPlan(parsedFromText.data).filter((i) => i.severity === 'ERROR').length === 0
    ) {
      validatedPhase1Plan = parsedFromText.data
      lastPhase1PlanErrors = []
      const converted = phase1PlanToComponentsAndProjects(parsedFromText.data, componentsGraph)
      replaceComponentsGraphWithPhase1Authority({
        componentsGraph,
        incomingComponents: Object.values(converted.componentsGraph),
        initialTechnicalDesigns,
        initialGatekeeperDecisions,
        marketArchStandard: state.marketArchStandard,
      })
      declaredProjects = converted.projects
    } else {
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
  }

  // Validación obligatoria de contrato JSON y completitud funcional de Fase 1:
  // Se ejecuta SIEMPRE en modo LLM en vivo (nunca se omite aunque el modelo no haya llamado a `create_components_dag`),
  // usando exclusivamente herramientas de formalización (sin MCP de investigación) para evitar agotar iteraciones.
  if (!llmPlan.usedFallback && !validatedPhase1Plan) {
    // Si ya tenemos un borrador Zod-válido (`lastParsedPhase1Plan`), reportar SOLO sus errores reales
    // (sin mezclar los errores del componente semilla de Fase 0 en `componentsGraph`).
    const completenessIssues = lastParsedPhase1Plan
      ? [...lastPhase1PlanErrors]
      : [
          ...lastPhase1PlanErrors,
          ...validatePhase1ComponentsCompleteness(componentsGraph),
        ]
    const shouldRetryForContract = completenessIssues.length > 0
    if (shouldRetryForContract) {
      trace('phase1.completeness_retry', {
        issuesCount: completenessIssues.length,
        hasDraftPlan: Boolean(lastParsedPhase1Plan),
        issues: completenessIssues,
      })
      const formalizationToolNames = new Set([
        SUBMIT_PHASE1_PLAN_TOOL_NAME,
        'declare_solution_projects',
        'create_components_dag',
      ])
      const retryTools = resolvedSkill.tools.filter((t) =>
        formalizationToolNames.has(t.function.name),
      )
      const effectiveRetryTools = retryTools.length > 0 ? retryTools : resolvedSkill.tools
      const retryIncludeRoleMcp = retryTools.length === 0
      const draftExcerpt = lastParsedPhase1Plan
        ? `\n\nBorrador JSON de Fase 1 que ya emitiste (consérvalo íntegro y corrige únicamente los puntos indicados arriba antes de volver a invocar \`${SUBMIT_PHASE1_PLAN_TOOL_NAME}\`):\n\`\`\`json\n${JSON.stringify(lastParsedPhase1Plan).slice(0, 18000)}\n\`\`\``
        : llmPlan.content && llmPlan.content.trim().length > 80
          ? `\n\nPlanificación en borrador que ya redactaste (formalízala íntegra en \`${SUBMIT_PHASE1_PLAN_TOOL_NAME}\` sin perder ninguna funcionalidad ni dependencia):\n${llmPlan.content.slice(0, 14000)}`
          : ''
      const repairDirective =
        `\n\n⛔ FORMALIZACIÓN OBLIGATORIA FASE 1 (Contrato JSON Determinista — 0 EXPLORACIÓN / SIN MCP): Tu turno anterior no superó todas las validaciones del contrato JSON. NO invoques herramientas externas ni MCP (Context7, búsquedas o memoria): en este ajuste SOLO están habilitadas ${effectiveRetryTools.map((t) => `\`${t.function.name}\``).join(', ')}. Corrige TODOS estos puntos e invoca AHORA \`${SUBMIT_PHASE1_PLAN_TOOL_NAME}\`:\n` +
        completenessIssues.map((i) => `- ${i}`).join('\n') +
        draftExcerpt
      const retryAssembled = buildPhase1Context(repairDirective, {
        includeRoleMcp: retryIncludeRoleMcp,
        tools: effectiveRetryTools,
      })
      const retryPlan = await streamLlmPhase({
        sessionId: state.sessionId,
        phaseName: `Fase 1: Formalización de Contrato JSON y Completitud (Ajuste #1)`,
        sdlcPhase: '1_STRATEGY_AND_PLAN',
        roleId: 'GovernanceProject_Planner',
        maxToolIterations: 3,
        requiredTerminalToolName: SUBMIT_PHASE1_PLAN_TOOL_NAME,
        images: designDoc?.dataUrl ? [{ dataUrl: designDoc.dataUrl, mimeType: designDoc.mimeType }] : undefined,
        assembledContext: retryAssembled,
        systemPrompt: retryAssembled.systemPrompt,
        userPrompt: retryAssembled.userPrompt,
        tools: effectiveRetryTools,
        includeRoleMcp: retryIncludeRoleMcp,
        stableToolCatalog: false,
        defaultFallback: () => ({ content: llmPlan.content, thought: llmPlan.thought }),
      })
      if (!retryPlan.usedFallback) {
        declaredProjects = applyPhase1ToolCalls(retryPlan.toolCalls, declaredProjects)
        if (!validatedPhase1Plan && retryPlan.content) {
          const parsedRetryText = parsePhase1SolutionPlan(retryPlan.content, {
            initiativeTitle,
            archStandard: state.marketArchStandard,
          })
          if (parsedRetryText.ok) {
            lastParsedPhase1Plan = parsedRetryText.data
            if (
              validatePhase1SolutionPlan(parsedRetryText.data).filter((i) => i.severity === 'ERROR').length === 0
            ) {
              validatedPhase1Plan = parsedRetryText.data
              const converted = phase1PlanToComponentsAndProjects(parsedRetryText.data, componentsGraph)
              replaceComponentsGraphWithPhase1Authority({
                componentsGraph,
                incomingComponents: Object.values(converted.componentsGraph),
                initialTechnicalDesigns,
                initialGatekeeperDecisions,
                marketArchStandard: state.marketArchStandard,
              })
              declaredProjects = converted.projects
            }
          }
        }
        // Solo sustituir `llmPlan` por la prosa de `retryPlan` si realmente es un documento estructurado
        // (evita que frases breves de transición como "Voy a recongelar el contrato..." sobrescriban ARQUITECTURA_SOLUCION.md)
        const retryHasStructuredMd =
          retryPlan.content &&
          /^#{1,4}\s+/m.test(retryPlan.content) &&
          retryPlan.content.trim().length >= 400
        if (retryHasStructuredMd) {
          llmPlan = retryPlan
        }
      }
    }
  }

  // Recuperación segura no destructiva: si el modelo emitió un contrato Zod-válido completo
  // (`lastParsedPhase1Plan`) pero aún faltaba alguna justificación de dependencia tras los reintentos,
  // saneamos y conservamos su plan real completo (NUNCA descartarlo para caer al componente semilla de Fase 0).
  let recoveredPlanNote = ''
  if (!validatedPhase1Plan && lastParsedPhase1Plan) {
    const recovered = sanitizeRecoverablePhase1Plan(lastParsedPhase1Plan)
    const remainingErrors = validatePhase1SolutionPlan(recovered.plan).filter(
      (i) => i.severity === 'ERROR',
    )
    if (remainingErrors.length === 0) {
      validatedPhase1Plan = recovered.plan
      const converted = phase1PlanToComponentsAndProjects(recovered.plan, componentsGraph)
      replaceComponentsGraphWithPhase1Authority({
        componentsGraph,
        incomingComponents: Object.values(converted.componentsGraph),
        initialTechnicalDesigns,
        initialGatekeeperDecisions,
        marketArchStandard: state.marketArchStandard,
      })
      declaredProjects = converted.projects
      if (recovered.autoCompletedJustifications > 0) {
        recoveredPlanNote =
          `\n\n> ℹ️ **Nota determinista (Fase 1):** Se conservaron íntegros todos los componentes y funcionalidades del contrato JSON y se completaron automáticamente ${recovered.autoCompletedJustifications} justificación(es) de dependencia faltante(s).`
      }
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

  const draftProposalContent = isCompleteProposal
    ? sanitizedPlanContent
    : generateProposalMarkdown(componentsGraph)

  // Si el LLM redactó la arquitectura pero agotó iteraciones sin llamar a `declare_solution_projects`,
  // formalizar los 1..N proyectos con 1 sola llamada focalizada (sin tools de investigación)
  // para garantizar que `projectId` y `rootDir` sean el nombre corto real (ej. `workboard-ai-app`).
  if (declaredProjects.length === 0 && !llmPlan.usedFallback && !validatedPhase1Plan) {
    const formalized = await formalizeSolutionProjectsWithLlm({
      state,
      architectureText: draftProposalContent,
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
    draftProposalContent,
  )

  const planJsonPath = resolveLocalloopDocPath(PHASE1_PLAN_JSON_RELATIVE_PATH)
  const effectivePhase1Plan: Phase1SolutionPlan =
    validatedPhase1Plan ||
    buildPhase1SolutionPlanFromState({
      initiativeTitle,
      archStandard: state.marketArchStandard,
      projects: solutionProjects,
      componentsGraph,
    })

  // Cuando disponemos de un contrato JSON validado (`submit_phase1_plan`), proyectamos
  // determinísticamente `ARQUITECTURA_SOLUCION.md` desde el JSON (garantizando 100% coherencia
  // entre lo que revisa el usuario en HITL y el contrato que recibirá Fase 2.1).
  const effectiveProposalContent = validatedPhase1Plan
    ? `${renderPhase1PlanToMarkdown(validatedPhase1Plan, {
        planJsonPath,
        capturedNeedsMd,
      })}${recoveredPlanNote}`
    : draftProposalContent

  const combinedThought = llmPlan.thought?.trim() || undefined
  const combinedTokenUsage = llmPlan.tokenUsage

  const projectsSummarySection =
    `\n\n---\n### 📐 Fase 1: Resumen de Proyectos Planificados (${solutionProjects.length})\n` +
    solutionProjects
      .map((p) => {
        const techDetail =
          p.frameworkTitle && p.frameworkTitle !== 'Proyecto Principal'
            ? ` | Tecnología: \`${p.frameworkTitle}\``
            : ''
        return `- **${p.name}** (\`${p.projectId}\`)${techDetail}`
      })
      .join('\n') +
    `\n* **Contrato JSON Determinista:** \`${planJsonPath}\`\n` +
    `* **Documento Revisable:** \`.localloop/doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md\`\n` +
    `* **Alcance de Fase 1:** Solo planificación de proyectos, módulos, componentes, relaciones y orden lógico (sin crear carpetas, sin contratos, sin estructuras de datos y sin código; la preparación física corresponde a fases posteriores como Fase 1.5 y el diseño detallado a Fase 2).`

  const proposalWithSummary = `${effectiveProposalContent}${projectsSummarySection}`

  const phase1Msg = {
    role: 'assistant' as const,
    content:
      proposalWithSummary.includes('Pausa de Fase 1') ||
        proposalWithSummary.includes('Iteración con el Usuario (Fase 1')
        ? proposalWithSummary
        : `${proposalWithSummary}\n\n---\n💬 **Iteración con el Usuario (Fase 1 - Aprobación Formal):** Revisa la planificación de proyectos, módulos, componentes, relaciones y orden lógico de implementación (guardada en \`.localloop/doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md\` y \`${planJsonPath}\`). Responde aprobando formalmente que la solución es **coherente y completa**, o indica los ajustes deseados.\n> ⚙️ **Pausa de Fase 1 (HITL):** Esperando únicamente tu aprobación formal de coherencia y completitud de la solución planificada.`,
    thought: combinedThought,
  }

  // Persistir contrato JSON determinista y documento revisable Markdown bajo .localloop/
  try {
    await writeWorkspaceFileDirect(planJsonPath, JSON.stringify(effectivePhase1Plan, null, 2))
  } catch (planJsonWriteErr) {
    trace(`[SDLCGraph] Aviso guardando contrato JSON de Fase 1 en .localloop/: ${planJsonWriteErr}`)
  }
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
    'Planificación de Solución y DAG lista (Esperando Aprobación Formal HITL)',
    '1_STRATEGY_AND_PLAN',
    combinedTokenUsage,
    'Fase 1: Planificación de Solución',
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
  let confirmedPhase1PlanJson: Phase1SolutionPlan | null = null
  if (!isDirectButtonApproval && cleanUserText.length > 0) {
    const resolvedSkill = RuntimeSkillLoader.resolveContext({
      ...state,
      activeSkill: 'GovernanceProject_Planner',
    })
    const formalizationToolNames = new Set([
      SUBMIT_PHASE1_PLAN_TOOL_NAME,
      'declare_solution_projects',
      'create_components_dag',
    ])
    const confirmTools = resolvedSkill.tools.filter((t) =>
      formalizationToolNames.has(t.function.name),
    )

    const currentProjectsSummary =
      state.projects && state.projects.length > 0
        ? state.projects
            .map((p) => `- ${p.name} (${p.projectId})${p.frameworkTitle ? ` — Tecnología: ${p.frameworkTitle}` : ''}`)
            .join('\n')
        : '- Proyecto único por defecto'

    const confirmAssembled = assemblePhaseContext({
      state,
      sdlcPhase: '1_STRATEGY_AND_PLAN',
      roleId: 'GovernanceProject_Planner',
      rolePrologue: resolvedSkill.rolePrologue,
      roleAddendum:
        `FASE 1 (AJUSTES HITL — SOLO PLANIFICACIÓN): Aplica únicamente los ajustes solicitados por el usuario sobre proyectos, tecnología específica, módulos, componentes, relaciones u orden lógico. ` +
        `Usa \`${SUBMIT_PHASE1_PLAN_TOOL_NAME}\` (preferido) o \`declare_solution_projects\` / \`create_components_dag\` si corresponde. ` +
        `NO definas contratos, estructuras de datos, carpetas ni código, y NO pidas ejecuciones. Devuelve solo una confirmación formal breve de que la planificación actualizada es coherente y completa.`,
      validatedMcpSupplement: undefined,
      allowedToolNames: confirmTools.map((t) => t.function.name),
      ephemeralTaskPrompt:
        `Proyectos planificados en Fase 1:\n${currentProjectsSummary}\n\n` +
        `Componentes actuales del DAG:\n${Object.values(updatedComponents).map((c) => `- ${c.name} (${c.id}) [Depende de: ${c.dependsOn.join(', ') || 'Ninguno'}]`).join('\n')}\n\n` +
        `Respuesta del usuario:\n"${userDecisionSummary}"\n\n` +
        `Aplica los ajustes con las herramientas disponibles (si los hay) y devuelve en máximo 4 líneas únicamente la confirmación formal de aprobación de Fase 1 (solución coherente y completa).`,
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
      includeRoleMcp: false,
      stableToolCatalog: false,
      defaultFallback: () => ({
        content: '',
        thought: 'Aplicando ajustes solicitados y delegando el encargo de proyectos a Fase 1.5...',
      }),
    })

    llmConfirmContent = llmConfirm.content
    llmConfirmThought = llmConfirm.thought || llmConfirmThought
    llmConfirmTokenUsage = llmConfirm.tokenUsage

    for (const tc of llmConfirm.toolCalls) {
      if (tc.name === SUBMIT_PHASE1_PLAN_TOOL_NAME) {
        const parsedPlan = parsePhase1SolutionPlan(tc.args, {
          initiativeTitle: state.phase0Data?.step1?.featureTitle || state.useCases?.[0]?.title,
          archStandard: state.marketArchStandard,
        })
        if (
          parsedPlan.ok &&
          validatePhase1SolutionPlan(parsedPlan.data).filter((i) => i.severity === 'ERROR').length === 0
        ) {
          confirmedPhase1PlanJson = parsedPlan.data
          const converted = phase1PlanToComponentsAndProjects(parsedPlan.data, updatedComponents)
          replaceComponentsGraphWithPhase1Authority({
            componentsGraph: updatedComponents,
            incomingComponents: Object.values(converted.componentsGraph),
          })
          declaredProjects = converted.projects
        }
      } else if (tc.name === 'declare_solution_projects' && Array.isArray(tc.args.projects)) {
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
          const functionalities = parseComponentFunctionalities(rc.functionalities)
          const dependencyJustifications = parseComponentDependencyJustifications(
            rc.dependencyJustifications,
            deps,
          )
          incomingNodes.push({
            id: cid,
            name: String(rc.name || updatedComponents[cid]?.name || cid),
            description: String(rc.description || updatedComponents[cid]?.description || ''),
            ...(functionalities.length > 0
              ? { functionalities }
              : updatedComponents[cid]?.functionalities
                ? { functionalities: updatedComponents[cid].functionalities }
                : {}),
            ...(dependencyJustifications.length > 0
              ? { dependencyJustifications }
              : updatedComponents[cid]?.dependencyJustifications
                ? { dependencyJustifications: updatedComponents[cid].dependencyJustifications }
                : {}),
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

  // Cargar o reconstruir el contrato JSON determinista de Fase 1 para congelarlo en GlobalPhase1Anchor
  const planJsonPath = resolveLocalloopDocPath(PHASE1_PLAN_JSON_RELATIVE_PATH)
  let diskPlanJson: Phase1SolutionPlan | null = confirmedPhase1PlanJson
  if (!diskPlanJson) {
    try {
      const rawDiskPlan = await readWorkspaceFile(planJsonPath)
      const parsedDisk = parsePhase1SolutionPlan(rawDiskPlan.content)
      if (parsedDisk.ok) {
        diskPlanJson = parsedDisk.data
      }
    } catch {
      // Sin contrato previo en disco: se sintetiza desde estado actual
    }
  }
  const finalPhase1PlanJson: Phase1SolutionPlan =
    confirmedPhase1PlanJson ||
    buildPhase1SolutionPlanFromState({
      initiativeTitle:
        diskPlanJson?.initiativeTitle ||
        state.phase0Data?.step1?.featureTitle ||
        state.useCases?.[0]?.title ||
        'Planificación de Solución',
      archStandard: diskPlanJson?.archStandard || state.marketArchStandard,
      architectureSummary: diskPlanJson?.architectureSummary,
      projects: finalProjects,
      componentsGraph: updatedComponents,
    })

  try {
    await writeWorkspaceFileDirect(planJsonPath, JSON.stringify(finalPhase1PlanJson, null, 2))
  } catch {
    // ignore
  }

  const globalPhase1Anchor = buildGlobalPhase1Anchor({
    proposalDraft: state.phase1ProposalDraft,
    phase1PlanJson: finalPhase1PlanJson,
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
    .map((p) => {
      const techDetail =
        p.frameworkTitle && p.frameworkTitle !== 'Proyecto Principal'
          ? ` | Tecnología: \`${p.frameworkTitle}\``
          : ''
      return `- **${p.name}** (\`${p.projectId}\`)${techDetail}`
    })
    .join('\n')

  const confirmContent =
    llmConfirmContent && llmConfirmContent.trim().length > 0
      ? llmConfirmContent
      : `### ✅ Fase 1: Aprobación Formal Registrada (Solución Coherente y Completa)\n\n` +
        `> 💬 **Confirmación del Usuario:** *"${userDecisionSummary}"*\n\n` +
        `**Proyectos planificados (${finalProjects.length}):**\n${projectsListMd}\n\n` +
        `Planificación de proyectos, módulos, componentes, relaciones y orden lógico aprobada formalmente como **coherente y completa** (modo HITL: \`${resolvedHitlMode}\`).`

  const confirmMsg = {
    role: 'assistant' as const,
    content: confirmContent,
    thought: llmConfirmThought,
  }

  await emitSDLCProgress(
    state.sessionId,
    confirmMsg,
    'Aprobación formal de Fase 1 registrada (solución coherente y completa).',
    '1_STRATEGY_AND_PLAN',
    llmConfirmTokenUsage,
    'Fase 1: Aprobación Formal',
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
