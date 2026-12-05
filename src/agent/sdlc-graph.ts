import { END, START, StateGraph } from '@langchain/langgraph'
import { getSharedIndexedDBSaver } from '../memory/indexeddb-saver'
import { SDLCState } from './sdlc-state'
import {
  buildLiveSdlcTimeline,
  withActivityTimeline,
} from './sdlc/timeline/live-timeline-projector'
import {
  node_phase0_assess,
  node_phase0_ask_discovery,
  node_phase0_process_discovery,
  node_phase1_strategy_and_plan,
  node_phase1_confirm_framework,
  node_phase1_5_scaffolding,
  node_component_scheduler,
  node_dual_pipeline_design_and_build,
  node_phase2_technical_design,
  node_phase2_gatekeeper,
  node_phase2_gatekeeper_hitl,
  node_phase3_implement_component,
  node_phase3_unit_tests,
  node_phase3_assisted_execution,
  node_phase4_e2e_runner,
  node_phase4_business_compile,
  node_phase4_business_decision,
  node_phase5_resilience,
  node_phase6_doc_projection,
} from './sdlc'

/**
 * CONSTRUCCIÓN DEL GRAFO DE ESTADOS SDLC (LANGGRAPH)
 * Orquesta el ciclo de vida completo de ingeniería de software (Fases 0 a 6)
 * con dependencias Fin-Inicio en componentes y 4 puntos de interrupción HITL.
 */
const workflow = new StateGraph(SDLCState)
  // Nodos Fase 0: Descubrimiento & Rigor Arquitectónico
  .addNode('phase0_assess', withActivityTimeline('phase0_assess', node_phase0_assess))
  .addNode('phase0_ask_discovery', withActivityTimeline('phase0_ask_discovery', node_phase0_ask_discovery))
  .addNode('phase0_process_discovery', withActivityTimeline('phase0_process_discovery', node_phase0_process_discovery))

  // Nodos Fase 1: Planificación WBS, DAG y Framework
  .addNode('phase1_strategy_and_plan', withActivityTimeline('phase1_strategy_and_plan', node_phase1_strategy_and_plan))
  .addNode('phase1_confirm_framework', withActivityTimeline('phase1_confirm_framework', node_phase1_confirm_framework))

  // Nodo Fase 1.5: Scaffolding por Proyecto (Generador Automático, Estructura WBS y Build Base)
  .addNode('phase1_5_scaffolding', withActivityTimeline('phase1_5_scaffolding', node_phase1_5_scaffolding))

  // Despachador de Componentes (Fin-Inicio) y Pipeline Dual (`primary` Fase 2 + `coding` Fase 3)
  .addNode('component_scheduler', withActivityTimeline('component_scheduler', node_component_scheduler))
  .addNode('dual_pipeline_design_and_build', node_dual_pipeline_design_and_build)

  // Nodos Fase 2 (Diseño Técnico + Gatekeeper + HITL) y Fase 3 (Construcción y Pruebas por Componente)
  .addNode('phase2_technical_design', withActivityTimeline('phase2_technical_design', node_phase2_technical_design))
  .addNode('phase2_gatekeeper', withActivityTimeline('phase2_gatekeeper', node_phase2_gatekeeper))
  .addNode('phase2_gatekeeper_hitl', withActivityTimeline('phase2_gatekeeper_hitl', node_phase2_gatekeeper_hitl))
  .addNode('phase3_implement_component', withActivityTimeline('phase3_implement_component', node_phase3_implement_component))
  .addNode('phase3_unit_tests', withActivityTimeline('phase3_unit_tests', node_phase3_unit_tests))
  .addNode('phase3_assisted_execution', withActivityTimeline('phase3_assisted_execution', node_phase3_assisted_execution))

  // Nodos Fase 4: Integración E2E y Auditoría de Negocio
  .addNode('phase4_e2e_runner', withActivityTimeline('phase4_e2e_runner', node_phase4_e2e_runner))
  .addNode('phase4_business_compile', withActivityTimeline('phase4_business_compile', node_phase4_business_compile))
  .addNode('phase4_business_decision', withActivityTimeline('phase4_business_decision', node_phase4_business_decision))

  // Nodo Fase 5: Resiliencia y RCA
  .addNode('phase5_resilience', withActivityTimeline('phase5_resilience', node_phase5_resilience))

  // Nodo Fase 6: Proyección Documental y Cierre
  .addNode('phase6_doc_projection', withActivityTimeline('phase6_doc_projection', node_phase6_doc_projection))

  // BORDES Y RUTAS CONDICIONALES
  .addEdge(START, 'phase0_assess')

  // Bifurcación Fase 0
  .addConditionalEdges('phase0_assess', (state) => {
    return state.discoveryInputValid ? 'phase1_strategy_and_plan' : 'phase0_ask_discovery'
  })

  .addEdge('phase0_ask_discovery', 'phase0_process_discovery')
  .addEdge('phase0_process_discovery', 'phase1_strategy_and_plan')
  .addConditionalEdges('phase1_strategy_and_plan', (state) => {
    if (!state.phase1FrameworkAgreed) {
      return 'phase1_confirm_framework'
    }
    return state.phase1_5ScaffoldingCompleted ? 'component_scheduler' : 'phase1_5_scaffolding'
  })
  .addConditionalEdges('phase1_confirm_framework', (state) => {
    if (!state.phase1FrameworkAgreed) {
      return 'phase1_confirm_framework'
    }
    return state.phase1_5ScaffoldingCompleted ? 'component_scheduler' : 'phase1_5_scaffolding'
  })
  .addConditionalEdges('phase1_5_scaffolding', (state) => {
    if (state.pendingAssistedExecution) {
      return 'phase3_assisted_execution'
    }
    return 'component_scheduler'
  })

  // Enrutamiento del Scheduler de Componentes (Fase 1.5 Scaffolding -> Pipeline Dual primary+coding -> Oleada Diseño Fase 2 -> Oleada Construcción Fase 3 -> Fase 4)
  .addConditionalEdges('component_scheduler', (state) => {
    if (state.currentPhase === '1_5_PROJECT_SCAFFOLDING') {
      return 'phase1_5_scaffolding'
    }
    if (state.currentPhase === '4_E2E_BUSINESS_AUDIT') {
      return 'phase4_e2e_runner'
    }
    if (state.parallelDesignComponentId && state.parallelBuildComponentId) {
      return 'dual_pipeline_design_and_build'
    }
    if (state.currentPhase === '3_COMPONENT_CONSTRUCTION' && state.activeComponentId) {
      return 'phase3_implement_component'
    }
    if (state.activeComponentId) {
      return 'phase2_technical_design'
    }
    // Red de seguridad: si ningún componente está READY pero existe un componente en FAILED sin haber pasado por RCA,
    // reconducir a phase5_resilience en vez de cortar silenciosamente en END.
    const unresolvedFailed = Object.values(state.componentsGraph || {}).find(
      (c) => c.status === 'FAILED' && (state.componentRepairCounts?.[c.id] ?? 0) < 2,
    )
    if (unresolvedFailed) {
      return 'phase5_resilience'
    }
    return END
  })

  // Enrutamiento tras Pipeline Dual (`primary` Fase 2 + `coding` Fase 3):
  // Respeta todas las interrupciones HITL y remediaciones antes de volver al scheduler.
  .addConditionalEdges('dual_pipeline_design_and_build', (state) => {
    if (state.pendingAssistedExecution) {
      return 'phase3_assisted_execution'
    }
    if (state.pendingPhase2GatekeeperHitl) {
      return 'phase2_gatekeeper_hitl'
    }
    if (state.currentPhase === '5_STRATEGIC_RESILIENCE') {
      return 'phase5_resilience'
    }
    if (
      state.activeComponentId &&
      state.componentsGraph[state.activeComponentId]?.status === 'FAILED' &&
      Boolean((state.phaseEphemeralContext as Record<string, unknown> | undefined)?.unitFailureRemediation)
    ) {
      return 'phase3_implement_component'
    }
    return 'component_scheduler'
  })

  // Fase 2 (Diseño Técnico 2.1 + Gatekeeper 2.2 + Realimentación/HITL) desacoplada de Fase 3:
  // - Si 2.2 rechaza dentro del límite de reintentos -> vuelve a 2.1 (phase2_technical_design).
  // - Si 2.2 alcanza el límite de reintentos -> pausa HITL en phase2_gatekeeper_hitl.
  // - Si 2.2 aprueba -> vuelve a component_scheduler (o pasa a Fase 3 en remediación transversal).
  .addEdge('phase2_technical_design', 'phase2_gatekeeper')
  .addConditionalEdges('phase2_gatekeeper', (state) => {
    if (state.pendingPhase2GatekeeperHitl) {
      return 'phase2_gatekeeper_hitl'
    }
    const activeId = state.activeComponentId
    if (activeId && state.gatekeeperDecisions?.[activeId]?.status === 'REJECTED_NEEDS_REDESIGN') {
      return 'phase2_technical_design'
    }
    const activeComp = activeId ? state.componentsGraph?.[activeId] : undefined
    if (activeComp?.remediationScope === 'cross_component_integration') {
      return 'phase3_implement_component'
    }
    return 'component_scheduler'
  })
  .addConditionalEdges('phase2_gatekeeper_hitl', (state) => {
    if (state.pendingPhase2GatekeeperHitl) {
      return 'phase2_gatekeeper_hitl'
    }
    const activeId = state.activeComponentId
    const activeComp = activeId ? state.componentsGraph?.[activeId] : undefined
    if (activeComp?.status === 'IN_DESIGN') {
      return 'phase2_technical_design'
    }
    if (activeComp?.remediationScope === 'cross_component_integration') {
      return 'phase3_implement_component'
    }
    return 'component_scheduler'
  })
  .addEdge('phase3_implement_component', 'phase3_unit_tests')
  .addConditionalEdges('phase3_unit_tests', (state) => {
    if (state.pendingAssistedExecution) {
      return 'phase3_assisted_execution'
    }
    if (state.currentPhase === '5_STRATEGIC_RESILIENCE') {
      return 'phase5_resilience'
    }
    if (
      state.activeComponentId &&
      state.componentsGraph[state.activeComponentId]?.status === 'FAILED' &&
      Boolean((state.phaseEphemeralContext as Record<string, unknown> | undefined)?.unitFailureRemediation)
    ) {
      return 'phase3_implement_component'
    }
    return 'component_scheduler'
  })
  .addConditionalEdges('phase3_assisted_execution', (state) => {
    if (state.pendingAssistedExecution) {
      return 'phase3_assisted_execution'
    }
      if (!state.phase1_5ScaffoldingCompleted && !state.activeComponentId) {
        return 'phase1_5_scaffolding'
      }
      if (state.activeComponentId) {
        return 'phase3_unit_tests'
      }
      return 'component_scheduler'
    })

  // Flujo Fase 4 (E2E & HITL)
  .addEdge('phase4_e2e_runner', 'phase4_business_compile')
  .addConditionalEdges('phase4_business_compile', (state) => {
    if (state.currentPhase === '5_STRATEGIC_RESILIENCE') {
      return 'phase5_resilience'
    }
    return 'phase4_business_decision'
  })

  // Bifurcación Decisión Formal de Negocio (HITL)
  .addConditionalEdges('phase4_business_decision', (state) => {
    if (state.currentPhase === '4_E2E_BUSINESS_AUDIT') {
      return 'phase4_business_decision'
    }
    return state.currentPhase === '5_STRATEGIC_RESILIENCE' ? 'phase5_resilience' : 'phase6_doc_projection'
  })

  // Enrutamiento tras el bucle de resiliencia:
  // - Modo 2 (Iteración transversal de integración Fase 2 + Fase 3): entra en phase2_technical_design sin resetear el DAG
  // - Modo 1 (Remediación localizada de un componente): salto directo a phase3_implement_component
  // - Re-planificación global: retorno a phase1_strategy_and_plan
  .addConditionalEdges('phase5_resilience', (state) => {
    if (state.currentPhase === '2_TECHNICAL_DESIGN_GATE' && state.activeComponentId) {
      return 'phase2_technical_design'
    }
    if (state.currentPhase === '3_COMPONENT_CONSTRUCTION' && state.activeComponentId) {
      return 'phase3_implement_component'
    }
    return 'phase1_strategy_and_plan'
  })

  // Cierre
  .addEdge('phase6_doc_projection', END)

/**
 * Grafo compilado con los 4 puntos de interrupción Human-in-the-Loop (HITL):
 * 1. Antes de procesar las respuestas de descubrimiento en Fase 0 (espera respuesta del usuario & MCP).
 * 2. Antes de confirmar el marco de referencia en Fase 1 (espera feedback del usuario sobre framework y estructura).
 * 3. Antes de procesar la ejecución asistida / reconexión Tether en Fase 3 cuando el sandbox no es viable.
 * 4. Antes de evaluar la decisión de negocio tras la compilación de evidencias E2E en Fase 4.
 */
export const compiledSDLCGraph = workflow.compile({
  checkpointer: getSharedIndexedDBSaver(),
  interruptBefore: [
    'phase0_process_discovery',
    'phase1_confirm_framework',
    'phase2_gatekeeper_hitl',
    'phase3_assisted_execution',
    'phase4_business_decision',
  ],
})
compiledSDLCGraph.config = {
  ...(compiledSDLCGraph.config || {}),
  recursionLimit: 250,
}

// Re-exportaciones de compatibilidad pública
export {
  streamLlmPhase,
  setRequireLiveLlm,
  getRequireLiveLlm,
  type SubagentComponentDeliverable,
  buildUniversalScaffold,
  materializeUniversalScaffold,
  registerScaffoldPresetProvider,
  ScaffoldViabilityError,
  ScaffoldAssistanceRequiredError,
  generateComponentCode,
  type GeneratedComponentArtifacts,
} from './sdlc'
export { buildLiveSdlcTimeline, withActivityTimeline }
