import { trace } from '../../../diagnostics'
import { getSessionCallbacks } from '../../agent-graph'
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
  buildComponentScaffoldContract,
  buildGlobalPhase1Anchor,
} from '../../context/context-assembler'
import type {
  ComponentNode,
  GatekeeperDecision,
  LearnedGuardrail,
  ProjectFrameworkConfig,
  SDLCStateType,
  TechnicalDebtRecord,
  TechnicalDesignProposal,
  UniversalProjectScaffold,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { messageContentToString } from '../../../llm/llm-client'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { generateComponentDesign } from '../codegen/component-design'
import { resolveLocalloopDocPath } from '../guardrails'
import { writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import {
  buildUniversalScaffold,
  cleanupObsoleteScaffoldFiles,
  extractComponentsFromText,
  extractExplicitScaffoldToolPayloadFromText,
  materializeUniversalScaffold,
  ScaffoldAssistanceRequiredError,
  syncScaffoldFromWorkspaceDisk,
} from '../scaffold/scaffold-engine'

/**
 * Determina el bundler exclusivamente a partir de los ficheros y dependencias
 * declarados por el LLD en el scaffolding (sin imponer ningún bundler por defecto).
 */
function detectDeclaredBundler(scaffold: UniversalProjectScaffold): string {
  const allPaths = [
    ...scaffold.manifestFiles.map((m) => m.path.toLowerCase()),
    ...scaffold.configFiles.map((c) => c.path.toLowerCase()),
  ]
  const allDepKeys = [
    ...Object.keys(scaffold.dependencies?.runtime || {}),
    ...Object.keys(scaffold.dependencies?.devOrTest || {}),
  ].map((k) => k.toLowerCase())

  if (allPaths.some((p) => p.includes('vite.config')) || allDepKeys.includes('vite')) return 'vite'
  if (allPaths.some((p) => p.includes('next.config')) || allDepKeys.includes('next')) return 'next'
  if (allPaths.some((p) => p.includes('webpack.config')) || allDepKeys.includes('webpack')) return 'webpack'
  if (allPaths.some((p) => p.includes('rspack.config')) || allDepKeys.includes('@rspack/core')) return 'rspack'
  if (allPaths.some((p) => p.includes('rollup.config')) || allDepKeys.includes('rollup')) return 'rollup'
  if (allDepKeys.includes('esbuild')) return 'esbuild'
  if (allDepKeys.includes('parcel')) return 'parcel'
  return 'none'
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
      `GUARDRAIL ESTRICTO FASE 1 (ARQUITECTURA DE SOLUCIÓN — 0 LÍNEAS DE CÓDIGO Y SIN SCAFFOLDING FÍSICO): Está TERMINANTEMENTE PROHIBIDO emitir código fuente (ts/js/py/go/cs/java/html/css) o manifiestos de scaffolding en esta fase (el scaffolding con generadores automáticos y creación de carpetas WBS se ejecuta en Fase 1.5 inmediatamente tras aprobar Fase 1, antes del Diseño Técnico). Tu entrega principal y obligatoria es un documento de Arquitectura de Solución EXHAUSTIVO, DETALLADO Y RIGUROSO en Markdown (secciones 1 a 6) que servirá como base fundamental de todo el proyecto. NUNCA sustituyas la redacción del análisis arquitectónico completo por llamadas a herramientas. Incluye obligatoriamente: (1) análisis detallado de requerimientos funcionales/no funcionales y WBS con los módulos a desarrollar, (2) arquitectura de solución, topología de proyecto(s), estructura inicial de carpetas adaptada al WBS y stack tecnológico con el generador automático oficial previsto para Fase 1.5 (vía Tether), (3) diseño arquitectónico detallado por componente con trade-offs, (4) diagramas Mermaid de secuencia (\`\`\`mermaid\nsequenceDiagram\n...\`\`\`) y relaciones/DAG (\`\`\`mermaid\ngraph TD\n...\`\`\`), y (5) interfaces externas anotadas exclusivamente en \`\`\`yaml o \`\`\`json según estándares de mercado (OpenAPI, AsyncAPI, JSON Schema).`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: resolvedSkill.tools.map((t) => t.function.name),
    ephemeralTaskPrompt: `Propuesta Inicial de Componentes de Alto Nivel:
${Object.values(componentsGraph).map((c) => `- ${c.name} (${c.id}) [Estado: ${c.targetState || 'DESIRED'} | Depende de: ${c.dependsOn.join(', ') || 'Ninguno'}]: ${c.description}`).join('\n')}
${designDoc ? `\nNota Visual: Se adjunta el documento gráfico conceptual (${designDoc.name}, ${designDoc.mimeType}). Úsalo para dimensionar la interfaz, los componentes visuales y la arquitectura de solución.\n` : ''}
Redacta la **Arquitectura de Solución completa y detallada** en Markdown (sin código fuente) para aprobación del usuario incluyendo obligatoriamente:
1. **Evaluación de Requerimientos y Plan de Hitos (WBS):** análisis profundo de los requisitos funcionales, no funcionales, módulos a desarrollar, riesgos arquitectónicos y criterios de calidad.
2. **Arquitectura de Solución, Topología de Proyectos y Estructura de Carpetas WBS:** describe con claridad el funcionamiento global, indica si es mono-proyecto o multi-proyecto (con sus carpetas raíz), especifica para cada proyecto el stack tecnológico seleccionado, el generador automático oficial que se ejecutará en **Fase 1.5** (vía Tether) y la estructura inicial de carpetas adaptada al WBS que se creará por comando de línea.
3. **Diseño Arquitectónico por Componente:** responsabilidades exactas, límites de dominio (DDD), relaciones con otros componentes, análisis de trade-offs y estrategia de evolución.
4. **Diagramas de Secuencia y Grafo de Dependencias Fin-Inicio (DAG):**
   - Un diagrama \`\`\`mermaid\nsequenceDiagram\n...\`\`\` explicando el orden de actividades y flujos clave.
   - Un diagrama \`\`\`mermaid\ngraph TD\n...\`\`\` detallando todos los componentes, IDs únicos y dependencias Fin-Inicio (puedes acompañarlo con \`create_components_dag\` sin omitir el diagrama ni la descripción).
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
  let rawProposedScaffold: Partial<UniversalProjectScaffold> | undefined = undefined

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
    } else if (tc.name === 'propose_project_scaffold') {
      rawProposedScaffold = tc.args as Record<string, any>
    } else if (tc.name === 'create_components_dag' && Array.isArray(tc.args.components)) {
      const validComps = tc.args.components.filter((c: any) => c && typeof c === 'object' && c.id)
      if (validComps.length > 0) {
        // Purgar los componentes canónicos de plantilla inicial si el modelo proporciona componentes específicos
        const hasNonCanonical = validComps.some(
          (c: any) => !['comp_core', 'comp_service', 'comp_integration'].includes(String(c.id).trim()),
        )
        if (hasNonCanonical) {
          for (const existingId of Object.keys(componentsGraph)) {
            if (
              ['comp_core', 'comp_service', 'comp_integration'].includes(existingId) ||
              existingId.endsWith('_core') ||
              existingId.endsWith('_service') ||
              existingId.endsWith('_ui')
            ) {
              delete componentsGraph[existingId]
              delete initialTechnicalDesigns[existingId]
              delete initialGatekeeperDecisions[existingId]
            }
          }
        }
        for (const rawComp of validComps) {
          const rc = rawComp as Record<string, unknown>
          const cid = String(rc.id || '').trim()
          if (!cid) continue
          const deps = Array.isArray(rc.dependsOn) ? rc.dependsOn.map(String) : []
          componentsGraph[cid] = {
            id: cid,
            name: String(rc.name || componentsGraph[cid]?.name || cid),
            description: String(rc.description || componentsGraph[cid]?.description || ''),
            targetState: componentsGraph[cid]?.targetState || 'DESIRED',
            dependsOn: deps,
            status: deps.length > 0 ? 'BLOCKED' : 'READY',
          }
          if (!initialTechnicalDesigns[cid]) {
            const gen = generateComponentDesign(componentsGraph[cid], state.marketArchStandard)
            initialTechnicalDesigns[cid] = [
              {
                componentId: cid,
                approachName: gen.approachName,
                isChosen: true,
                description: gen.description,
                contracts: gen.contracts,
                dependencies: deps,
                tradeOffAnalysis: gen.tradeOffAnalysis,
              },
            ]
          }
        }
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
      const hasNonCanonical = parsedComponents.some(
        (c) => !['comp_core', 'comp_service', 'comp_integration'].includes(c.id),
      )
      if (hasNonCanonical) {
        for (const existingId of Object.keys(componentsGraph)) {
          if (
            ['comp_core', 'comp_service', 'comp_integration'].includes(existingId) ||
            existingId.endsWith('_core') ||
            existingId.endsWith('_service') ||
            existingId.endsWith('_ui')
          ) {
            delete componentsGraph[existingId]
            delete initialTechnicalDesigns[existingId]
            delete initialGatekeeperDecisions[existingId]
          }
        }
      }
      for (const comp of parsedComponents) {
        componentsGraph[comp.id] = comp
        if (!initialTechnicalDesigns[comp.id]) {
          const gen = generateComponentDesign(comp, state.marketArchStandard)
          initialTechnicalDesigns[comp.id] = [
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
  }

  // Si el LLD no invocó la tool propose_project_scaffold pero incluyó su JSON explícito en el texto, extraerlo sin inferir nada
  if (!rawProposedScaffold && llmPlan.content) {
    rawProposedScaffold = extractExplicitScaffoldToolPayloadFromText(llmPlan.content) ?? undefined
  }

  // Fase 1 (Arquitectura de Solución — 0 líneas de código):
  // El scaffolding físico con generadores automáticos se ejecuta en Fase 1.5 (tras aprobar Fase 1, antes de Fase 2).
  // Solo si se suministró explícitamente una propuesta de scaffolding válida o un preset de test,
  // se procesa de forma opcional; nunca invalida la Fase 1 por ausencia de manifiestos.
  const callbacks = state.sessionId ? getSessionCallbacks(state.sessionId) : undefined
  const phase1LearnedGuardrails: LearnedGuardrail[] = []
  let proposedScaffold: UniversalProjectScaffold | undefined = undefined
  let assistancePreservedScaffold: UniversalProjectScaffold | undefined = undefined
  let scaffoldViabilityFailure: string | null = null
  let scaffoldRequiresAssistance = false

  if (rawProposedScaffold || llmPlan.usedFallback) {
    try {
      proposedScaffold = await buildUniversalScaffold({
        proposedScaffold: rawProposedScaffold,
        declaredDependencies,
        declaredDevDependencies,
        initiativeTitle,
        userText: initiativeNarrative,
        contextInitiative: initiativeTitle,
        sessionId: state.sessionId,
        workspacePath: state.workspacePath,
        onProposalCreated: callbacks?.onProposalCreated,
        componentsGraph,
        sdlcState: state,
        onLearnedGuardrail: (g) => phase1LearnedGuardrails.push(g),
      })
    } catch (err) {
      if (err instanceof ScaffoldAssistanceRequiredError) {
        scaffoldRequiresAssistance = true
        assistancePreservedScaffold = err.scaffold
        scaffoldViabilityFailure = `Validación iterativa de scaffolding fallida tras 3 intentos.Se requiere asistencia del usuario: ${ err.message }`
        trace(`[SDLCGraph] Asistencia requerida en scaffolding: ${ scaffoldViabilityFailure }`)
      } else {
        // En Fase 1 el scaffolding se ejecuta en Fase 1.5 (post-aprobación Fase 1); no invalidar la arquitectura
        trace(`[SDLCGraph] Scaffolding diferido a Fase 1.5(post - aprobación Fase 1): ${ err instanceof Error ? err.message : String(err) }`)
      }
    }
  }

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
    : generateProposalMarkdown(componentsGraph, initialTechnicalDesigns, proposedScaffold ?? assistancePreservedScaffold)

  const combinedThought = llmPlan.thought?.trim() || undefined
  const combinedTokenUsage = llmPlan.tokenUsage

  // Solo pausar por asistencia de scaffolding si explícitamente se ejecutó y agotó 3 intentos CLI
  if (!proposedScaffold && scaffoldRequiresAssistance) {
    const isAssistanceRequired = scaffoldRequiresAssistance || scaffoldViabilityFailure?.includes('asistencia del usuario')
    const preservedFilePaths = assistancePreservedScaffold
      ? [
          ...assistancePreservedScaffold.manifestFiles.map((m) => `\`${m.path}\``),
          ...assistancePreservedScaffold.configFiles.map((c) => `\`${c.path}\``),
          ...assistancePreservedScaffold.skeletonFiles.map((s) => `\`${s.path}\``),
    '`setup.cmd`',
    '`setup.sh`',
    '`start.cmd`',
    '`start.sh`',
        ]
      : []

  const proposalContentToPersist =
    isAssistanceRequired && assistancePreservedScaffold && !effectiveProposalContent.includes('Scaffolding Consolidado en el Workspace')
      ? `${effectiveProposalContent}\n\n---\n### 📦 Scaffolding Consolidado en el Workspace (LLD — Pendiente de Validación)\n` +
      `* **Stack / Marco Tecnológico:** \`${assistancePreservedScaffold.frameworkTitle}\` (Runtime: \`${assistancePreservedScaffold.runtime}\`, Arquetipo: \`${assistancePreservedScaffold.archetype}\`${assistancePreservedScaffold.packageManager ? `, Gestor: \`${assistancePreservedScaffold.packageManager}\`` : ''})\n` +
      `* **Archivos Consolidados (${preservedFilePaths.length}):** ${preservedFilePaths.join(', ')}\n` +
      `* **Estado:** ⚠️ Pausado esperando asistencia manual del usuario para completar la validación.`
      : effectiveProposalContent

  const failureContent = isAssistanceRequired
    ? `### ⚠️ Validación de Scaffolding: Se Requiere Asistencia del Usuario\n\n` +
    `El proceso iterativo del LLD ha consolidado los archivos del scaffolding en el workspace y ejecutado los comandos de validación durante 3 iteraciones sin conseguir un resultado exitoso.\n\n` +
    `> 🛑 **Detalle de la Validación:** ${scaffoldViabilityFailure}\n\n` +
    `> ✅ **Definición y Scaffolding Conservados:** Toda la arquitectura propuesta (${assistancePreservedScaffold?.frameworkTitle || 'stack definido por el LLD'}) y los archivos copiados en tu workspace se mantienen intactos. **No se reiniciará la Fase 1.**\n\n` +
    `💬 **Solicitud de Asistencia al Usuario:** Soluciona el bloqueo en tu entorno local (p. ej. aprobando builds con \`pnpm approve-builds\`, instalando dependencias del sistema o ajustando archivos locales) y responde aquí en el chat o pulsa **Revalidar Scaffolding y Continuar** para reanudar exactamente desde este punto.`
    : `### ❌ Detención Inmediata del SDLC — Viabilidad del Proyecto Invalidada\n\n` +
    `El Arquitecto de Solución Técnica (LLM) no ha podido detallar la propuesta formal de arquitectura y scaffolding para la iniciativa.\n\n` +
    `> 🛑 **Motivo de Invalidación:** ${scaffoldViabilityFailure || 'La herramienta `propose_project_scaffold` no fue invocada con los manifiestos y estructura requeridos.'}\n\n` +
    `**Regla de Integridad de LocalLoop:** Sin una arquitectura y ciclo de vida formalmente especificados por el modelo, **la viabilidad del proyecto queda completamente invalidada**. El flujo se detiene inmediatamente para evitar construir componentes sobre asunciones o marcos no fundamentados.\n\n` +
    `Por favor, verifica la disponibilidad del modelo o reformula los requerimientos funcionales de la iniciativa para reintentar la planificación técnica.`

  const proposalMsg = {
    role: 'assistant' as const,
    content: proposalContentToPersist,
    thought: combinedThought,
  }

  const failureMsg = {
    role: 'assistant' as const,
    content: failureContent,
    thought: isAssistanceRequired
      ? 'Se completaron 3 intentos de validación del scaffolding sin éxito; preservando scaffolding en el estado y esperando asistencia del usuario (HITL).'
      : 'Viabilidad técnica invalidada: no se definió la arquitectura y scaffolding formal requerido.',
  }

  if (state.sessionId) {
    try {
      await updateSessionMetrics(state.sessionId, {
        currentPhase: '1_STRATEGY_AND_PLAN',
        status: isAssistanceRequired ? SessionStatus.WAITING_APPROVAL : SessionStatus.ERROR,
      })
    } catch {
      // ignore
    }
  }

  // Preservar siempre la propuesta redactada por el LLM en el historial para que no desaparezca de la vista
  if (proposalContentToPersist.trim()) {
    await emitSDLCProgress(
      state.sessionId,
      proposalMsg,
      'Fase 1: Propuesta Técnica y Scaffolding Consolidado',
      '1_STRATEGY_AND_PLAN',
      combinedTokenUsage,
      'Fase 1: Propuesta de Solución Técnica y Scaffolding',
    )
  }

  await emitSDLCProgress(
    state.sessionId,
    failureMsg,
    isAssistanceRequired
      ? 'Validación de Scaffolding: Esperando Asistencia del Usuario'
      : 'Fase 1: Viabilidad Técnica Invalidada (Flujo Detenido)',
    '1_STRATEGY_AND_PLAN',
  )

  return {
    componentsGraph,
    projectPlan,
    technicalDesigns: initialTechnicalDesigns,
    gatekeeperDecisions: initialGatekeeperDecisions,
    technicalDebtList: initialDebtList,
    currentPhase: '1_STRATEGY_AND_PLAN',
    phase1FrameworkAgreed: false,
    phase1ProposalDraft: proposalContentToPersist,
    declaredDependencies,
    declaredDevDependencies,
    projectScaffold: isAssistanceRequired ? assistancePreservedScaffold : undefined,
    ...(phase1LearnedGuardrails.length > 0 ? { learnedGuardrails: phase1LearnedGuardrails } : {}),
    messages: proposalContentToPersist.trim()
      ? [...state.messages, proposalMsg, failureMsg]
      : [...state.messages, failureMsg],
  }
}

// Construir bloque verificable de resumen (scaffolding consolidado si existe, o aviso de ejecución en Fase 1.5)
const consolidatedFilePaths = proposedScaffold
  ? [
    ...proposedScaffold.manifestFiles.map((m) => `\`${m.path}\``),
    ...proposedScaffold.configFiles.map((c) => `\`${c.path}\``),
    ...proposedScaffold.skeletonFiles.map((s) => `\`${s.path}\``),
    '`setup.cmd`',
    '`setup.sh`',
    '`start.cmd`',
    '`start.sh`',
  ]
  : []
const validationNote = proposedScaffold?.validationResult
  ? `${proposedScaffold.validationResult.ok ? '✅ Validado' : '⚠️ Con incidencias'} (${proposedScaffold.validationResult.attempts} intento(s)${proposedScaffold.validationResult.validationCommand ? ` — comando: \`${proposedScaffold.validationResult.validationCommand}\`` : ''})`
  : '✅ Consolidado en workspace'

const scaffoldConsolidatedSection = proposedScaffold
  ? `\n\n---\n### 📦 Scaffolding Consolidado en el Workspace (LLD)\n` +
  `* **Stack / Marco Tecnológico:** \`${proposedScaffold.frameworkTitle}\` (Runtime: \`${proposedScaffold.runtime}\`, Arquetipo: \`${proposedScaffold.archetype}\`${proposedScaffold.packageManager ? `, Gestor: \`${proposedScaffold.packageManager}\`` : ''})\n` +
  `* **Directorios Canónicos:** Componentes \`${proposedScaffold.componentDirectory}/\`, Servicios \`${proposedScaffold.serviceDirectory}/\`, Tests \`${proposedScaffold.testDirectory}/\`\n` +
  `* **Archivos Consolidados en Workspace (${consolidatedFilePaths.length}):** ${consolidatedFilePaths.join(', ')}\n` +
  `* **Validación del Scaffolding:** ${validationNote}`
  : `\n\n---\n### 📐 Fase 1: Arquitectura de Solución (0 líneas de código)\n` +
  `* **Documento Revisable:** \`.localloop/doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md\`\n` +
    `* **Scaffolding por Proyecto:** Se ejecutará en **Fase 1.5** (inmediatamente tras aprobar Fase 1, antes del Diseño Técnico) proyecto por proyecto usando el generador automático oficial, creando las carpetas WBS por CLI y verificando estructura + build básico vía Tether/HITL.`

const proposalWithScaffoldSummary = effectiveProposalContent.includes('Scaffolding Consolidado en el Workspace')
  ? effectiveProposalContent
  : `${effectiveProposalContent}${scaffoldConsolidatedSection}`

const phase1Msg = {
  role: 'assistant' as const,
  content:
    proposalWithScaffoldSummary.includes('Pausa de Fase 1') ||
      proposalWithScaffoldSummary.includes('Iteración con el Usuario (Fase 1')
      ? proposalWithScaffoldSummary
      : `${proposalWithScaffoldSummary}\n\n---\n💬 **Iteración con el Usuario (Fase 1 - Aprobación de Arquitectura):** Revisa la Arquitectura de Solución (guardada en \`.localloop/doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md\`). Responde aprobando o indicando ajustes. Puedes indicar *"solo detener en caso de decisiones críticas"* para acelerar el resto del flujo.\n> ⚙️ **Pausa de Fase 1 (HITL):** Esperando tu confirmación para pasar al Diseño Técnico y Scaffolding.`,
  thought: combinedThought,
}

// Persistir documento revisable de Arquitectura de Solución bajo .localloop/
try {
  const archDocPath = resolveLocalloopDocPath('doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md')
  await writeWorkspaceFileDirect(archDocPath, proposalWithScaffoldSummary)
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
  'Propuesta de Solución Técnica y Scaffolding Consolidado (Esperando Aprobación HITL)',
  '1_STRATEGY_AND_PLAN',
  combinedTokenUsage,
  'Fase 1: Propuesta de Solución Técnica y Scaffolding',
)

return {
  componentsGraph,
  projectPlan,
  technicalDesigns: initialTechnicalDesigns,
  gatekeeperDecisions: initialGatekeeperDecisions,
  technicalDebtList: initialDebtList,
  currentPhase: '1_STRATEGY_AND_PLAN',
  phase1FrameworkAgreed: false,
  phase1ProposalDraft: proposalWithScaffoldSummary,
  projectScaffold: proposedScaffold,
  declaredDependencies,
  declaredDevDependencies,
  ...(phase1LearnedGuardrails.length > 0 ? { learnedGuardrails: phase1LearnedGuardrails } : {}),
  phaseEphemeralContext: {},
  messages: [...state.messages, phase1Msg],
}
}

/**
 * NODO 1.2: Confirmación del Marco de Referencia y Generación de Scripts de Setup (HITL 1.5)
 * Procesa la respuesta en conversación abierta del usuario, genera setup.cmd / setup.sh y archivos base,
 * e instruye a los agentes de Fase 2 y 3 sobre la ubicación canónica del código.
 */
export async function node_phase1_confirm_framework(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  trace('[SDLCGraph] Confirmando marco de referencia del desarrollo y generando scripts de setup...')
  const engram = await getPersistentEngram()
  const callbacks = state.sessionId ? getSessionCallbacks(state.sessionId) : undefined

  // Recuperar la última respuesta del usuario en la conversación abierta
  const userMessages = state.messages.filter((m) => m.role === 'user')
  const lastUserText = messageContentToString(userMessages[userMessages.length - 1]?.content) || ''

  const initiativeTitle =
    state.phase0Data?.step1?.featureTitle ||
    state.useCases?.[0]?.title ||
    'LocalLoop Project'
  const contextInitiative =
    state.phase0Data?.step1?.rawBusinessLanguageText ||
    state.useCases?.[0]?.expectedBusinessOutcome ||
    ''

  const userDecisionSummary = lastUserText.trim() || 'Aprobación de la propuesta de solución técnica estándar'
  const requestedCriticalOnlyHitl =
    /solo\s+detener|decisiones?\s+cr[ií]ticas?|critical_only|reducir\s+asistencia/i.test(userDecisionSummary)
  const resolvedHitlMode = requestedCriticalOnlyHitl ? 'critical_only' : (state.hitlMode || 'full')
  const updatedComponents: Record<string, ComponentNode> = { ...state.componentsGraph }
  let declaredDependencies: Record<string, string> = { ...(state.declaredDependencies || {}) }
  let declaredDevDependencies: Record<string, string> = { ...(state.declaredDevDependencies || {}) }
  const previousScaffold = state.projectScaffold
  let scaffold: Partial<UniversalProjectScaffold> | UniversalProjectScaffold | null = state.projectScaffold
  const scaffoldLearnedGuardrails: LearnedGuardrail[] = []

  const isAssistanceRecovery = Boolean(
    scaffold &&
    scaffold.validationResult &&
    !scaffold.validationResult.ok &&
    scaffold.validationResult.requiresUserAssistance,
  )

  let syncedDiskFiles: string[] = []
  if (isAssistanceRecovery && scaffold && 'manifestFiles' in scaffold && Array.isArray(scaffold.manifestFiles)) {
    // Absorber cualquier modificación manual hecha por el usuario o por comandos externos (ej. `pnpm approve-builds` actualizando `package.json`)
    const synced = await syncScaffoldFromWorkspaceDisk(scaffold as UniversalProjectScaffold)
    scaffold = synced.scaffold
    syncedDiskFiles = synced.syncedFiles
  }

  // 1. Primero el LLD procesa la respuesta HITL del usuario:
  //    - En recuperación tras asistencia manual: NO reinicia la definición de Fase 1; respeta el scaffolding existente salvo que el usuario pida explícitamente cambiar stack/comandos.
  //    - En aprobación normal: si el usuario solicita cambiar tecnología/stack/dependencias/estructura, el LLD emite un nuevo `propose_project_scaffold`.
  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'GovernanceProject_Planner',
  })

  const currentScaffoldSummary = scaffold
    ? `- Marco Tecnológico Propuesto: ${scaffold.frameworkTitle || `${scaffold.runtime} (${scaffold.archetype})`}\n` +
    `- Runtime: ${scaffold.runtime} | Arquetipo: ${scaffold.archetype} | UI: ${scaffold.hasUI ? 'Sí' : 'No'}${scaffold.packageManager ? ` | Gestor: ${scaffold.packageManager}` : ''}\n` +
    `- Directorios: componentes=${scaffold.componentDirectory || 'N/D'}, servicios=${scaffold.serviceDirectory || 'N/D'}, tests=${scaffold.testDirectory || 'N/D'}\n` +
    `- Manifiestos: ${(scaffold.manifestFiles || []).map((m) => m.path).join(', ')}\n` +
    `- Comando setup: ${scaffold.lifecycle?.setupCmd || 'N/D'}` +
    (syncedDiskFiles.length > 0 ? `\n- Cambios manuales detectados en disco y sincronizados: ${syncedDiskFiles.join(', ')}` : '')
    : 'Ningún scaffolding previo definido (DEBE invocarse propose_project_scaffold).'

  const confirmAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '1_STRATEGY_AND_PLAN',
    roleId: 'GovernanceProject_Planner',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: isAssistanceRecovery
      ? `Reanudación tras Asistencia del Usuario en Validación de Scaffolding (Fase 1):
El scaffolding ya está formalizado y consolidado en el workspace, pero se pausó porque falló la validación previa (${scaffold?.validationResult?.validationCommand || 'setup'}): ${scaffold?.validationResult?.error || 'error externo'}.
Analiza la respuesta del usuario ("${userDecisionSummary}"):
- Si el usuario indica que ya resolvió el problema manualmente en su entorno (ej. ejecutó \`pnpm approve-builds\`, instaló herramientas, corrigió permisos o editó archivos locales) SIN pedir cambiar el stack, **NO reinicies la definición de Fase 1 ni invoques \`propose_project_scaffold\`**: confirma brevemente la reanudación para revalidar el scaffolding existente preservando sus cambios locales.
- SOLO si el usuario solicita explícitamente cambiar de stack, gestor de paquetes, dependencias, archivos o comandos del scaffolding, invoca \`propose_project_scaffold\` con la versión completa y actualizada.
IMPORTANTE: No hagas nuevas preguntas ni vuelvas a redactar todo el plan desde cero.`
      : `Cierre y Formalización HITL de Fase 1 (gobernado íntegramente por LLD):
Analiza la respuesta exacta del usuario ("${userDecisionSummary}").
- Si el usuario aprueba la propuesta actual sin cambios tecnológicos, confírmala y formaliza el paso a construcción autónoma.
- Si el usuario solicita cambiar el stack, framework, lenguaje, gestor de paquetes, dependencias o estructura de carpetas, DEBES invocar "propose_project_scaffold" con el scaffolding completo y actualizado conforme a su decisión (y "create_components_dag" si cambian los componentes).
IMPORTANTE: No hagas nuevas preguntas al usuario; aplica su directriz y da paso a la construcción autónoma.`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: resolvedSkill.tools.map((t) => t.function.name),
    ephemeralTaskPrompt: isAssistanceRecovery
      ? `Respuesta del usuario tras resolver la asistencia manual en Fase 1: "${userDecisionSummary}"

Scaffolding existente preservado en el workspace:
${currentScaffoldSummary}

Fallo previo que solicitó asistencia:
${scaffold?.validationResult?.error || 'Fallo de validación previo'}

Componentes actuales del DAG:
${Object.values(updatedComponents).map((c) => `- ${c.name} (${c.id}) [Depende de: ${c.dependsOn.join(', ') || 'Ninguno'}]`).join('\n')}

Si el usuario solo confirmó que resolvió el problema externo/manual, redacta una confirmación breve de reanudación y revalidación SIN invocar propose_project_scaffold. Solo invoca propose_project_scaffold si el usuario pidió cambiar stack, gestor o archivos.`
      : `Respuesta exacta del usuario en el HITL de Fase 1: "${userDecisionSummary}"

Scaffolding propuesto actualmente:
${currentScaffoldSummary}

Componentes actuales del DAG:
${Object.values(updatedComponents).map((c) => `- ${c.name} (${c.id}) [Depende de: ${c.dependsOn.join(', ') || 'Ninguno'}]`).join('\n')}

Aplica cualquier ajuste solicitado por el usuario invocando propose_project_scaffold (y/o create_components_dag / declare_project_dependencies) si corresponde, y redacta el informe de formalización reflejando explícitamente su respuesta.`,
  })

  const llmConfirm = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: isAssistanceRecovery
      ? `Fase 1: Reanudación y Revalidación de Scaffolding — [Skill: ${resolvedSkill.skill.name}]`
      : `Fase 1: Marco de Referencia — [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '1_STRATEGY_AND_PLAN',
    roleId: 'GovernanceProject_Planner',
    assembledContext: confirmAssembled,
    systemPrompt: confirmAssembled.systemPrompt,
    userPrompt: confirmAssembled.userPrompt,
    tools: resolvedSkill.tools,
    defaultFallback: () => ({
      content: '',
      thought: isAssistanceRecovery
        ? 'Reanudando validación del scaffolding preservado tras la asistencia del usuario...'
        : 'Formalizando marco de referencia con la respuesta del usuario, generando scripts setup.cmd / setup.sh y sincronizando estructura...',
    }),
  })

  // Procesar decisiones emitidas por el LLD en respuesta al HITL
  let lldProposedNewScaffold: Partial<UniversalProjectScaffold> | undefined
  for (const tc of llmConfirm.toolCalls) {
    if (tc.name === 'propose_project_scaffold' && tc.args && typeof tc.args === 'object') {
      lldProposedNewScaffold = tc.args as Partial<UniversalProjectScaffold>
    } else if (tc.name === 'declare_project_dependencies') {
      if (tc.args.dependencies && typeof tc.args.dependencies === 'object') {
        declaredDependencies = { ...declaredDependencies, ...(tc.args.dependencies as Record<string, string>) }
      }
      if (tc.args.devDependencies && typeof tc.args.devDependencies === 'object') {
        declaredDevDependencies = { ...declaredDevDependencies, ...(tc.args.devDependencies as Record<string, string>) }
      }
    } else if (tc.name === 'create_components_dag' && Array.isArray(tc.args.components)) {
      for (const rawComp of tc.args.components) {
        if (!rawComp || typeof rawComp !== 'object') continue
        const rc = rawComp as Record<string, unknown>
        const cid = String(rc.id || '').trim()
        if (!cid) continue
        const deps = Array.isArray(rc.dependsOn) ? rc.dependsOn.map(String) : []
        updatedComponents[cid] = {
          id: cid,
          name: String(rc.name || updatedComponents[cid]?.name || cid),
          description: String(rc.description || updatedComponents[cid]?.description || ''),
          targetState: updatedComponents[cid]?.targetState || 'DESIRED',
          dependsOn: deps,
          status: deps.length > 0 ? 'BLOCKED' : 'READY',
        }
      }
    }
  }

  if (!lldProposedNewScaffold && llmConfirm.content) {
    lldProposedNewScaffold = extractExplicitScaffoldToolPayloadFromText(llmConfirm.content) ?? undefined
  }

  if (lldProposedNewScaffold) {
    const isFullReplacement = Boolean(
      lldProposedNewScaffold.runtime &&
      lldProposedNewScaffold.archetype &&
      Array.isArray(lldProposedNewScaffold.manifestFiles) &&
      lldProposedNewScaffold.manifestFiles.length > 0,
    )
    // Si es un reemplazo completo del LLD usarlo íntegro; si es un ajuste parcial, fusionarlo sobre el scaffold preservado
    scaffold = isFullReplacement || !scaffold
      ? { ...lldProposedNewScaffold, validationResult: undefined }
      : { ...scaffold, ...lldProposedNewScaffold, validationResult: undefined }
  } else if (llmConfirm.usedFallback && !isAssistanceRecovery && (lastUserText.trim() || !scaffold)) {
    // Exclusivamente en modo offline de pruebas unitarias (sin LLM vivo) con fixture de test registrado
    try {
      const fixtureScaffold = await buildUniversalScaffold({
        userText: lastUserText || contextInitiative,
        contextInitiative,
        initiativeTitle,
        declaredDependencies,
        declaredDevDependencies,
        sessionId: state.sessionId,
        workspacePath: state.workspacePath,
        onProposalCreated: callbacks?.onProposalCreated,
        componentsGraph: updatedComponents,
        sdlcState: state,
        onLearnedGuardrail: (g) => scaffoldLearnedGuardrails.push(g),
      })
      if (fixtureScaffold) {
        scaffold = fixtureScaffold
      }
    } catch {
      // Sin fixture registrado: mantener el scaffolding propuesto por el LLD
    }
  }

  // Si el scaffolding se ejecuta en Fase 1.5 (inmediatamente tras aprobar Fase 1, antes de Fase 2),
  // no exigir manifiestos ni bloquear Fase 1, pero SÍ congelar el GlobalPhase1Anchor para que Fase 1.5 y Fase 2 dispongan del ancla arquitectónica.
  if (!scaffold) {
    const deferredFrameworkConfig: ProjectFrameworkConfig = {
      framework: state.frameworkConfig?.framework || state.marketArchStandard || 'Arquitectura aprobada en Fase 1',
      projectStructureSummary:
      'Arquitectura de Solución aprobada en Fase 1 (0 líneas de código). El scaffolding proyecto por proyecto con generadores automáticos, carpetas WBS por CLI y verificación de build básico se ejecutará en Fase 1.5 antes del Diseño Técnico.',
      setupScriptsGenerated: false,
      startScriptsGenerated: false,
    }
    const placeholderScaffoldForAnchor: UniversalProjectScaffold = {
      runtime: state.frameworkConfig?.runtime || 'deferred_to_phase1_5',
      archetype: state.frameworkConfig?.archetype || 'MODULAR_SOLUTION',
      frameworkTitle: deferredFrameworkConfig.framework,
      hasUI: Boolean(state.frameworkConfig?.hasUI),
      componentDirectory: 'src/components',
      serviceDirectory: 'src/services',
      testDirectory: 'tests',
      fileExtension: '',
      manifestFiles: [],
      configFiles: [],
      skeletonFiles: [],
      dependencies: { runtime: declaredDependencies, devOrTest: declaredDevDependencies },
      testing: { unitTestRunner: 'tbd_phase1_5', unitTestDir: 'tests', e2eTestRunner: 'tbd_phase1_5', e2eTestDir: 'tests' },
      lifecycle: { setupCmd: '', setupSh: '', startCmd: '', startSh: '', testCmd: '', testSh: '' },
    }
    const deferredGlobalPhase1Anchor = buildGlobalPhase1Anchor({
      proposalDraft: state.phase1ProposalDraft,
      userHitlDirectives: userDecisionSummary,
      frameworkConfig: deferredFrameworkConfig,
      scaffold: placeholderScaffoldForAnchor,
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
        title: `Arquitectura de Solución Aprobada (Fase 1): ${deferredFrameworkConfig.framework}`,
        payload: deferredGlobalPhase1Anchor,
        tags: ['phase:1_STRATEGY_AND_PLAN', 'global_anchor', 'approved_architecture'],
      })
    } catch {
      // ignore
    }
    const deferredConfirmContent =
      llmConfirm.content && llmConfirm.content.trim().length > 0
        ? llmConfirm.content
        : `### ✅ Fase 1: Arquitectura de Solución Aprobada\n\n` +
        `> 💬 **Directriz Aplicada:** *"${userDecisionSummary}"*\n\n` +
        `La Arquitectura de Solución ha sido aprobada (modo HITL: \`${resolvedHitlMode}\`). ` +
          `Avanzando a **Fase 1.5 (Scaffolding por Proyecto)** para ejecutar el generador automático, crear la estructura de carpetas WBS por CLI y verificar la construcción básica antes de **Fase 2 (Diseño Técnico)**.`
    const deferredConfirmMsg = {
      role: 'assistant' as const,
      content: deferredConfirmContent,
      thought: llmConfirm.thought,
    }
    await emitSDLCProgress(
      state.sessionId,
      deferredConfirmMsg,
      'Arquitectura de Solución aprobada. Iniciando Fase 1.5 (Scaffolding por Proyecto)...',
      '1_STRATEGY_AND_PLAN',
      llmConfirm.tokenUsage,
      'Fase 1: Arquitectura Aprobada',
    )
    return {
      frameworkConfig: deferredFrameworkConfig,
      globalPhase1Anchor: deferredGlobalPhase1Anchor,
      declaredDependencies,
      declaredDevDependencies,
      hitlMode: resolvedHitlMode,
      phase1FrameworkAgreed: true,
      phase1_5ScaffoldingCompleted: false,
      currentPhase: '1_5_PROJECT_SCAFFOLDING',
      activeSkill: 'Project_Scaffolder',
      componentsGraph: updatedComponents,
      phaseEphemeralContext: {},
      messages: [...state.messages, deferredConfirmMsg],
    }
  }

  // 2. Validación iterativa gobernada por LLD y materialización física del scaffolding en el workspace
  let validatedScaffold: UniversalProjectScaffold
  const needsValidation = !scaffold.validationResult || !scaffold.validationResult.ok
  try {
    if (needsValidation) {
      validatedScaffold = await buildUniversalScaffold({
        proposedScaffold: { ...scaffold, validationResult: undefined },
        declaredDependencies,
        declaredDevDependencies,
        initiativeTitle,
        userText: contextInitiative,
        sessionId: state.sessionId,
        workspacePath: state.workspacePath,
        onProposalCreated: callbacks?.onProposalCreated,
        componentsGraph: updatedComponents,
        sdlcState: state,
        preserveExistingDiskFilesOnFirstAttempt: isAssistanceRecovery && !lldProposedNewScaffold,
        onLearnedGuardrail: (g) => scaffoldLearnedGuardrails.push(g),
      })
    } else {
      validatedScaffold = scaffold as UniversalProjectScaffold
      await materializeUniversalScaffold(validatedScaffold, {
        sessionId: state.sessionId,
        onProposalCreated: callbacks?.onProposalCreated,
      })
    }
    if (previousScaffold && previousScaffold !== validatedScaffold && (!isAssistanceRecovery || Boolean(lldProposedNewScaffold))) {
      await cleanupObsoleteScaffoldFiles(previousScaffold, validatedScaffold)
    }
  } catch (err) {
    if (err instanceof ScaffoldAssistanceRequiredError) {
      const preservedForRetry = err.scaffold || (scaffold as UniversalProjectScaffold)
      const assistanceMsg = {
        role: 'assistant' as const,
        content:
          `### ⚠️ Validación de Scaffolding: Se Requiere Asistencia del Usuario\n\n` +
          `El proceso iterativo del LLD ha reintentado la validación del scaffolding (\`${preservedForRetry.frameworkTitle || preservedForRetry.runtime}\`) durante 3 iteraciones sin conseguir un resultado exitoso.\n\n` +
          `> 🛑 **Detalle de la Validación:** ${err.message}\n\n` +
          `> ✅ **Definición y Scaffolding Conservados:** Tu propuesta y los archivos en el workspace permanecen intactos. Soluciona el bloqueo manual en tu entorno y responde en el chat o pulsa **Revalidar Scaffolding y Continuar** para reintentar sin perder la definición.`,
        thought:
          'Se han completado 3 intentos de validación del scaffolding sin éxito. Preservando scaffolding y solicitando asistencia al usuario (HITL).',
      }
      if (state.sessionId) {
        await updateSessionMetrics(state.sessionId, {
          currentPhase: '1_STRATEGY_AND_PLAN',
          status: SessionStatus.WAITING_APPROVAL,
        }).catch(() => { })
      }
      await emitSDLCProgress(
        state.sessionId,
        assistanceMsg,
        'Validación de Scaffolding: Esperando Asistencia del Usuario',
        '1_STRATEGY_AND_PLAN',
      )
      return {
        messages: [...state.messages, assistanceMsg],
        currentPhase: '1_STRATEGY_AND_PLAN',
        phase1FrameworkAgreed: false,
        projectScaffold: preservedForRetry,
        declaredDependencies,
        declaredDevDependencies,
        componentsGraph: updatedComponents,
        ...(scaffoldLearnedGuardrails.length > 0 ? { learnedGuardrails: scaffoldLearnedGuardrails } : {}),
      }
    }
    throw err
  }

  // 3. Registrar frameworkConfig en memoria persistente Engram
  const detectedBundler = detectDeclaredBundler(validatedScaffold)
  const frameworkConfig: ProjectFrameworkConfig = {
    framework: validatedScaffold.frameworkTitle,
    packageManager: validatedScaffold.packageManager,
    bundler: detectedBundler,
    testRunner: validatedScaffold.testing.unitTestRunner,
    devCommand: validatedScaffold.lifecycle.startCmd,
    buildCommand: validatedScaffold.lifecycle.setupCmd,
    testCommand: validatedScaffold.lifecycle.testCmd,
    projectStructureSummary:
      `- Marco Tecnológico: \`${validatedScaffold.frameworkTitle}\` (Runtime: \`${validatedScaffold.runtime}\`, Arquetipo: \`${validatedScaffold.archetype}\`)\n` +
      `- Directorio de componentes: \`${validatedScaffold.componentDirectory}/\`\n` +
      `- Directorio de servicios: \`${validatedScaffold.serviceDirectory}/\`\n` +
      `- Directorio de tests: \`${validatedScaffold.testDirectory}/\`\n` +
      `- Manifiestos base: ${validatedScaffold.manifestFiles.map((m) => `\`${m.path}\``).join(', ')}\n` +
      `- Scripts de ciclo de vida: \`setup.cmd\`, \`setup.sh\`, \`start.cmd\`, \`start.sh\``,
    setupScriptsGenerated: true,
    setupInstructions: `Para inicializar el proyecto en tu máquina local:
1. Abre tu terminal en la raíz de la carpeta vinculada.
2. En Windows ejecuta: \`setup.cmd\`
3. En Linux/macOS ejecuta: \`chmod +x setup.sh && ./setup.sh\``,
    startScriptsGenerated: false,
    runtime: validatedScaffold.runtime,
    archetype: validatedScaffold.archetype,
    hasUI: validatedScaffold.hasUI,
  }

  await engram.save({
    title: 'Marco de Referencia del Desarrollo y Estructura del Proyecto',
    type: 'project_framework_and_structure',
    project: 'localloop',
    tags: ['framework', 'tech_stack', 'project_structure', 'setup_scripts'],
    records: [
      {
        title: 'framework_config',
        content: JSON.stringify(frameworkConfig, null, 2),
      },
      {
        title: 'project_scaffold',
        content: JSON.stringify(validatedScaffold, null, 2),
      },
    ],
  })

  // 4. Actualizar rutas en el grafo de componentes usando estrictamente los directorios y extensión definidos por el LLD
  const cleanFileExt = (validatedScaffold.fileExtension || '').replace(/^\./, '').trim()
  const extSuffix = cleanFileExt ? `.${cleanFileExt}` : ''
  const baseDir = (validatedScaffold.componentDirectory || 'src').replace(/\/+$/, '')
  const servDir = (validatedScaffold.serviceDirectory || baseDir).replace(/\/+$/, '')

  for (const compId of Object.keys(updatedComponents)) {
    const comp = updatedComponents[compId]
    const isService = comp.id.includes('service') || comp.name.toLowerCase().includes('servicio')
    const dir = isService ? servDir : baseDir
    const prefix = dir && dir !== '.' ? `${dir}/` : ''
    comp.targetPath = `${prefix}${comp.id}${extSuffix}`
    comp.targetPaths = [comp.targetPath]
  }

  const compSummaryList =
    Object.values(updatedComponents).length > 0
      ? Object.values(updatedComponents)
        .map(
          (c) =>
            `  - **\`${c.id}\`** (${c.name}): *Estado:* \`${c.status}\` | *Depende de:* ${c.dependsOn.length > 0 ? c.dependsOn.map((d) => `\`${d}\``).join(', ') : 'Ninguno (Raíz)'
            }`,
        )
        .join('\n')
      : '  - Ningún componente pendiente.'

  const fallbackConfirmMarkdown =
    `### 🛠️ Fase 1: Marco de Referencia Formalizado y Setup Inicial\n\n` +
    `He procesado tu respuesta en el paso HITL y he formalizado el marco de desarrollo del proyecto:\n\n` +
    `> 💬 **Tu Respuesta / Directriz Aplicada:** *"${userDecisionSummary}"*\n\n` +
    `* **Marco Tecnológico Acordado:** \`${validatedScaffold.frameworkTitle}\` (Runtime: \`${validatedScaffold.runtime}\`, Arquetipo: \`${validatedScaffold.archetype}\`)\n` +
    `* **Gestor de Paquetes & Herramientas:** ${validatedScaffold.packageManager ? `\`${validatedScaffold.packageManager}\` (Bundler: \`${frameworkConfig.bundler}\`, Tests: \`${validatedScaffold.testing.unitTestRunner}\`)` : `Herramientas nativas de \`${validatedScaffold.runtime}\` (Tests: \`${validatedScaffold.testing.unitTestRunner}\`)`}\n` +
    `* **Estructura Canónica del Proyecto:**\n` +
    `  - Directorio de Componentes: \`${validatedScaffold.componentDirectory}/\`\n` +
    `  - Directorio de Servicios y Lógica: \`${validatedScaffold.serviceDirectory}/\`\n` +
    `  - Directorio de Tests: \`${validatedScaffold.testDirectory}/\`\n` +
    `  - Manifiestos y Configuración: ${validatedScaffold.manifestFiles.map((m) => `\`${m.path}\``).join(', ')}${validatedScaffold.configFiles.length > 0 ? ', ' + validatedScaffold.configFiles.map((c) => `\`${c.path}\``).join(', ') : ''}\n\n` +
    `#### 🧩 Componentes del DAG Formalizados para Construcción:\n` +
    `${compSummaryList}\n\n` +
    `#### 🚀 Scripts de Setup Generados en la Raíz del Workspace\n` +
    `Se han creado los scripts de inicialización en la raíz de tu proyecto:\n` +
    `* 🪟 **Windows:** \`setup.cmd\`\n` +
    `* 🐧 **Linux / macOS:** \`setup.sh\`\n\n` +
    `**Instrucciones de uso para el usuario:**\n` +
    `1. Abre una terminal en la raíz de tu carpeta de workspace.\n` +
    `2. Ejecuta según tu sistema operativo:\n` +
    `   - En Windows: \`setup.cmd\`\n` +
    `   - En Linux / macOS: \`chmod +x setup.sh && ./setup.sh\`\n` +
    `3. El script creará la estructura de directorios y sincronizará las dependencias necesarias.\n\n` +
    `> 📍 **Alineamiento de Agentes:** Los agentes de las siguientes fases (Fase 2 de Diseño Técnico y Fase 3 de Construcción) ejecutarán el bucle de construcción de forma autónoma respetando tu directriz y las carpetas fijadas.\n\n` +
    `Procediendo con el despacho autónomo de componentes...`

  const rawConfirmContent =
    llmConfirm.content && llmConfirm.content.trim().length > 0
      ? llmConfirm.content
      : fallbackConfirmMarkdown

  const finalConfirmContent =
    rawConfirmContent.includes(userDecisionSummary.slice(0, 25)) || !lastUserText.trim()
      ? rawConfirmContent
      : `> 💬 **Respuesta del Usuario Aplicada (HITL Fase 1):** *"${userDecisionSummary}"*\n\n${rawConfirmContent}`

  const confirmMsg = {
    role: 'assistant' as const,
    content: finalConfirmContent,
    thought: llmConfirm.thought,
  }

  await emitSDLCProgress(
    state.sessionId,
    confirmMsg,
    'Marco de Referencia y Scripts de Setup Formalizados',
    '1_STRATEGY_AND_PLAN',
    llmConfirm.tokenUsage,
    'Fase 1: Marco de Referencia Formalizado',
  )

  // 5. Congelar Ancla Global de Fase 1 (Diseño de Alto Nivel Aprobado) y persistir Scaffolding por Componente en Engram
  const globalPhase1Anchor = buildGlobalPhase1Anchor({
    proposalDraft: state.phase1ProposalDraft,
    userHitlDirectives: userDecisionSummary,
    frameworkConfig,
    scaffold: validatedScaffold,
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
      title: `Diseño Detallado de Alto Nivel Aprobado (Fase 1): ${frameworkConfig.framework}`,
      payload: globalPhase1Anchor,
      tags: ['phase:1_STRATEGY_AND_PLAN', 'global_anchor', 'approved_design'],
    })

    for (const comp of Object.values(updatedComponents)) {
      const scaffoldContract = buildComponentScaffoldContract({
        component: comp,
        phaseOrigin: '1_STRATEGY_AND_PLAN',
        scaffold: validatedScaffold,
        frameworkConfig,
        declaredDependencies,
        chosenDesign: state.technicalDesigns?.[comp.id]?.[0],
        gatekeeperDecision: state.gatekeeperDecisions?.[comp.id],
      })
      await upsertScopedEngramArtifact({
        sessionId: state.sessionId,
        scope: `component_${comp.id}`,
        artifactType: 'component_scaffold_contract',
        title: `Scaffolding y Restricciones (Fase 1): ${comp.name} (${comp.id})`,
        payload: scaffoldContract,
        tags: [`comp:${comp.id}`, 'scaffold_constraints', 'phase:1_STRATEGY_AND_PLAN'],
      })
    }
  } catch (engramErr) {
    trace(`[SDLCGraph] Aviso guardando ancla Fase 1 / scaffolding por componente en Engram: ${engramErr}`)
  }

  return {
    frameworkConfig,
    projectScaffold: validatedScaffold,
    declaredDependencies,
    declaredDevDependencies,
    globalPhase1Anchor,
    hitlMode: resolvedHitlMode,
    ...(scaffoldLearnedGuardrails.length > 0 ? { learnedGuardrails: scaffoldLearnedGuardrails } : {}),
    phase1FrameworkAgreed: true,
    phase1_5ScaffoldingCompleted: true,
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    componentsGraph: updatedComponents,
    phaseEphemeralContext: {},
    messages: [...state.messages, confirmMsg],
  }
}