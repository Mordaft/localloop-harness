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
  node_phase2_design_component,
  node_phase2_coordinate_designs,
  node_phase2_coordination_hitl,
  node_phase2_implement_component,
  node_phase2_build_hitl,
  node_phase3_qa_builder,
  node_phase3_assisted_execution,
  node_phase4_e2e_runner,
  node_phase4_business_compile,
  node_phase4_business_decision,
  node_phase4_manual_resolution_hitl,
  node_phase5_resilience,
  node_phase6_doc_projection,
} from './sdlc'

/**
 * CONSTRUCCIÓN DEL GRAFO DE ESTADOS SDLC (LANGGRAPH)
 * Orquesta el ciclo de vida completo de ingeniería de software (Fases 0 a 6):
 * - Fase 2 (Implementación por Componente): diseño + despacho asíncrono de `sub_agent` + `sub_agent_working` (timeout 30s).
 * - Fase 3 (QA Tester & Builder global): resolución de dependencias en manifiestos vía Tether, build limpio y suite completa de pruebas unitarias.
 * - Fase 4 (Evaluación, E2E y Decisión): Camino 1 HITL cierre -> Fase 6; Camino 2 (<= 2 ciclos) -> Fase 5 RCA; Camino 3 (> 2 ciclos) -> HITL resolución manual -> Fase 3.
 * - Fase 5 (RCA & Resolución): equivalente a Fase 2 en modo `fix` -> retorna a Fase 3 QA & Builder.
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

  // Despachador de Componentes (Fin-Inicio) y Fase 2 en 3 etapas:
  // 2.1 Contrato JSON (.spec.json / .fix.spec.json) -> 2.2 Coordinación Determinista (+ pausa HITL si persisten errores) -> 2.3 Construcción determinista en coding desde disco (+ pausa HITL de construcción si agota rondas, sin mutar diseño)
  .addNode('component_scheduler', withActivityTimeline('component_scheduler', node_component_scheduler))
  .addNode('phase2_design_component', withActivityTimeline('phase2_design_component', node_phase2_design_component))
  .addNode('phase2_coordinate_designs', withActivityTimeline('phase2_coordinate_designs', node_phase2_coordinate_designs))
  .addNode('phase2_coordination_hitl', withActivityTimeline('phase2_coordination_hitl', node_phase2_coordination_hitl))
  .addNode('phase2_implement_component', withActivityTimeline('phase2_implement_component', node_phase2_implement_component))
  .addNode('phase2_build_hitl', withActivityTimeline('phase2_build_hitl', node_phase2_build_hitl))

  // Fase 3: QA Tester & Builder (global, post-Fase 2) y Ejecución Asistida HITL (Fase 1.5 / Fase 3)
  .addNode('phase3_qa_builder', withActivityTimeline('phase3_qa_builder', node_phase3_qa_builder))
  .addNode('phase3_assisted_execution', withActivityTimeline('phase3_assisted_execution', node_phase3_assisted_execution))

  // Nodos Fase 4: Evaluación QA/E2E, Decisión Formal de Negocio (HITL) y Resolución Manual (HITL)
  .addNode('phase4_e2e_runner', withActivityTimeline('phase4_e2e_runner', node_phase4_e2e_runner))
  .addNode('phase4_business_compile', withActivityTimeline('phase4_business_compile', node_phase4_business_compile))
  .addNode('phase4_business_decision', withActivityTimeline('phase4_business_decision', node_phase4_business_decision))
  .addNode(
    'phase4_manual_resolution_hitl',
    withActivityTimeline('phase4_manual_resolution_hitl', node_phase4_manual_resolution_hitl),
  )

  // Nodo Fase 5: Resiliencia y RCA (Resolución de Errores simétrica a Fase 2)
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

  // Scheduler de Componentes: Fase 1.5 -> Fase 2.1 Diseño (.spec.md) -> Fase 2.2 Coordinación Global -> Fase 2.3 Construcción (sub-agentes) -> Fase 3 QA -> Fase 4
  .addConditionalEdges('component_scheduler', (state) => {
    if (state.currentPhase === '1_5_PROJECT_SCAFFOLDING') {
      return 'phase1_5_scaffolding'
    }
    const comps = Object.values(state.componentsGraph || {})
    const hasUnimplemented = comps.length > 0 && comps.some((c) => c.status !== 'VERIFIED')
    if (state.currentPhase === '4_E2E_BUSINESS_AUDIT' && !hasUnimplemented) {
      return 'phase4_e2e_runner'
    }
    if (state.currentPhase === '3_COMPONENT_CONSTRUCTION' && !state.activeComponentId && !hasUnimplemented) {
      return 'phase3_qa_builder'
    }
    if (state.pendingPhase2BuildHitl) {
      return 'phase2_build_hitl'
    }
    if (state.phase2CoordinationPending) {
      return 'phase2_coordinate_designs'
    }
    if (state.activeComponentId) {
      const activeComp = state.componentsGraph?.[state.activeComponentId]
      if (activeComp?.status === 'IN_DESIGN') {
        return 'phase2_design_component'
      }
      return 'phase2_implement_component'
    }
    return END
  })

  // Fase 2.1 Especificación (+ pausa HITL si agota validación en modo LLM en vivo), 2.2 Coordinación Determinista y 2.3 Construcción (+ pausa HITL de construcción si agota rondas, sin escalar a Fase 5 ni mutar diseño)
  .addConditionalEdges('phase2_design_component', (state) => {
    if (state.pendingPhase2GatekeeperHitl) {
      return 'phase2_coordination_hitl'
    }
    return 'component_scheduler'
  })
  .addConditionalEdges('phase2_coordinate_designs', (state) => {
    if (state.pendingPhase2GatekeeperHitl) {
      return 'phase2_coordination_hitl'
    }
    return 'component_scheduler'
  })
  .addConditionalEdges('phase2_coordination_hitl', (state) => {
    if (state.pendingPhase2GatekeeperHitl) {
      return 'phase2_coordination_hitl'
    }
    if (state.phase2CoordinationPending) {
      return 'phase2_coordinate_designs'
    }
    return 'component_scheduler'
  })
  .addConditionalEdges('phase2_implement_component', (state) => {
    if (state.pendingPhase2BuildHitl) {
      return 'phase2_build_hitl'
    }
    return 'component_scheduler'
  })
  .addConditionalEdges('phase2_build_hitl', (state) => {
    if (state.pendingPhase2BuildHitl) {
      return 'phase2_build_hitl'
    }
    if (state.activeComponentId) {
      return 'phase2_implement_component'
    }
    return 'component_scheduler'
  })

  // Fase 3 QA Tester & Builder -> Fase 4 (o HITL resolución manual si se estancó / retorno a scheduler si faltan componentes / pausa HITL asistida). Nunca deriva a Fase 5 ni reabre Fase 2.1.
  .addConditionalEdges('phase3_qa_builder', (state) => {
    if (state.pendingAssistedExecution) {
      return 'phase3_assisted_execution'
    }
    if (state.pendingManualResolutionHitl) {
      return 'phase4_manual_resolution_hitl'
    }
    if (state.currentPhase === '2_TECHNICAL_DESIGN_GATE') {
      return 'component_scheduler'
    }
    return 'phase4_e2e_runner'
  })

  .addConditionalEdges('phase3_assisted_execution', (state) => {
    if (state.pendingAssistedExecution) {
      return 'phase3_assisted_execution'
    }
    if (!state.phase1_5ScaffoldingCompleted && !state.activeComponentId) {
      return 'phase1_5_scaffolding'
    }
    const comps = Object.values(state.componentsGraph || {})
    const hasUnimplemented = comps.length > 0 && comps.some((c) => c.status !== 'VERIFIED')
    if (hasUnimplemented) {
      return 'component_scheduler'
    }
    return 'phase3_qa_builder'
  })

  // Flujo Fase 4: Evaluación QA & E2E -> 3 Caminos
  .addEdge('phase4_e2e_runner', 'phase4_business_compile')
  .addConditionalEdges('phase4_business_compile', (state) => {
    if (state.pendingManualResolutionHitl) {
      return 'phase4_manual_resolution_hitl'
    }
    if (state.currentPhase === '5_STRATEGIC_RESILIENCE') {
      return 'phase5_resilience'
    }
    return 'phase4_business_decision'
  })

  // Camino 1: Decisión Formal de Negocio (HITL)
  .addConditionalEdges('phase4_business_decision', (state) => {
    if (state.currentPhase === '4_E2E_BUSINESS_AUDIT') {
      return 'phase4_business_decision'
    }
    return state.currentPhase === '5_STRATEGIC_RESILIENCE' ? 'phase5_resilience' : 'phase6_doc_projection'
  })

  // Camino 3: HITL de Resolución Manual -> tras confirmación del usuario vuelve a Fase 3 QA & Builder
  .addConditionalEdges('phase4_manual_resolution_hitl', (state) => {
    if (state.pendingManualResolutionHitl) {
      return 'phase4_manual_resolution_hitl'
    }
    return 'phase3_qa_builder'
  })

  // Camino 2: Fase 5 RCA & Resolución -> HITL si se bloqueó sin ficheros reparables, o scheduler (Fase 2) / Fase 3 QA & Builder / Fase 1
  .addConditionalEdges('phase5_resilience', (state) => {
    if (state.pendingManualResolutionHitl) {
      return 'phase4_manual_resolution_hitl'
    }
    if (state.currentPhase === '2_TECHNICAL_DESIGN_GATE') {
      return 'component_scheduler'
    }
    if (state.currentPhase === '3_COMPONENT_CONSTRUCTION') {
      const comps = Object.values(state.componentsGraph || {})
      const hasUnimplemented = comps.length > 0 && comps.some((c) => c.status !== 'VERIFIED')
      return hasUnimplemented ? 'component_scheduler' : 'phase3_qa_builder'
    }
    return 'phase1_strategy_and_plan'
  })

  // Cierre
  .addEdge('phase6_doc_projection', END)

/**
 * Grafo compilado con puntos de interrupción Human-in-the-Loop (HITL):
 * 1. Fase 0: respuestas de descubrimiento.
 * 2. Fase 1: confirmación formal del plan/DAG.
 * 3. Fase 1.5 / Fase 3: ejecución asistida cuando Tether no está disponible o requiere confirmación CLI.
 * 4. Fase 4 (Camino 1): aprobación formal de cierre de negocio.
 * 5. Fase 4 (Camino 3): resolución manual cuando persisten errores tras agotar los 2 ciclos de Fase 5 RCA.
 */
export const compiledSDLCGraph = workflow.compile({
  checkpointer: getSharedIndexedDBSaver(),
  interruptBefore: [
    'phase0_process_discovery',
    'phase1_confirm_framework',
    'phase2_coordination_hitl',
    'phase2_build_hitl',
    'phase3_assisted_execution',
    'phase4_business_decision',
    'phase4_manual_resolution_hitl',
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
