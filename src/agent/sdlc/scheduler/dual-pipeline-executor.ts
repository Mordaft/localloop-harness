import { trace } from '../../../diagnostics'
import type { ComponentNode, SDLCStateType } from '../../sdlc-state'
import { node_phase2_gatekeeper, node_phase2_technical_design } from '../nodes/phase2-design'
import { node_phase3_implement_component, node_phase3_unit_tests } from '../nodes/phase3-construction'
import { withActivityTimeline } from '../timeline/live-timeline-projector'

function applyLocalStatePatch(
  base: SDLCStateType,
  patch: Partial<SDLCStateType>,
): SDLCStateType {
  return {
    ...base,
    ...patch,
    componentsGraph: patch.componentsGraph
      ? { ...(base.componentsGraph || {}), ...patch.componentsGraph }
      : base.componentsGraph,
    technicalDesigns: patch.technicalDesigns
      ? { ...(base.technicalDesigns || {}), ...patch.technicalDesigns }
      : base.technicalDesigns,
    technicalSpecArtifacts: patch.technicalSpecArtifacts
      ? { ...(base.technicalSpecArtifacts || {}), ...patch.technicalSpecArtifacts }
      : base.technicalSpecArtifacts,
    gatekeeperDecisions: patch.gatekeeperDecisions
      ? { ...(base.gatekeeperDecisions || {}), ...patch.gatekeeperDecisions }
      : base.gatekeeperDecisions,
    phase2RedesignCounts: patch.phase2RedesignCounts
      ? { ...(base.phase2RedesignCounts || {}), ...patch.phase2RedesignCounts }
      : base.phase2RedesignCounts,
    unitEvidences: patch.unitEvidences
      ? { ...(base.unitEvidences || {}), ...patch.unitEvidences }
      : base.unitEvidences,
    componentRepairCounts: patch.componentRepairCounts
      ? { ...(base.componentRepairCounts || {}), ...patch.componentRepairCounts }
      : base.componentRepairCounts,
    coverageEvaluations: patch.coverageEvaluations
      ? { ...(base.coverageEvaluations || {}), ...patch.coverageEvaluations }
      : base.coverageEvaluations,
    componentInterfaceDigests: patch.componentInterfaceDigests
      ? { ...(base.componentInterfaceDigests || {}), ...patch.componentInterfaceDigests }
      : base.componentInterfaceDigests,
    learnedGuardrails: [
      ...(base.learnedGuardrails || []),
      ...(patch.learnedGuardrails || []),
    ],
    technicalDebtList: [
      ...(base.technicalDebtList || []),
      ...(patch.technicalDebtList || []),
    ],
    progressEvents: [
      ...(base.progressEvents || []),
      ...(patch.progressEvents || []),
    ],
    activityTimeline: [
      ...(base.activityTimeline || []),
      ...(patch.activityTimeline || []),
    ],
  }
}

/**
 * NODO DE PIPELINE DUAL (`primary` Fase 2 + `coding` Fase 3):
 * Ejecuta en paralelo el diseño + validación Gatekeeper de un componente (en el modelo `primary`)
 * junto con la implementación + pruebas unitarias de otro componente ya aprobado (en el modelo `coding` dedicado).
 *
 * Ambos componentes son estrictamente disjuntos (`designCompId !== buildCompId`) y comparten el mismo
 * prefijo inmutable MESSAGE 0 (`systemPrefixFingerprint`), permitiendo mantener cachés K/V calientes
 * en ambos runtimes independientes sin interferencia ni cache thrashing.
 */
export async function node_dual_pipeline_design_and_build(
  state: SDLCStateType,
): Promise<Partial<SDLCStateType>> {
  const designCompId = state.parallelDesignComponentId
  const buildCompId = state.parallelBuildComponentId

  if (!designCompId || !buildCompId || designCompId === buildCompId) {
    return {
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
    }
  }

  trace('sdlc.dual_pipeline.start', {
    designComponentId: designCompId,
    buildComponentId: buildCompId,
  })

  const timedDesign = withActivityTimeline('phase2_technical_design', node_phase2_technical_design)
  const timedGatekeeper = withActivityTimeline('phase2_gatekeeper', node_phase2_gatekeeper)
  const timedImplement = withActivityTimeline('phase3_implement_component', node_phase3_implement_component)
  const timedUnitTests = withActivityTimeline('phase3_unit_tests', node_phase3_unit_tests)

  const designBranch = async () => {
    const branchBase: SDLCStateType = {
      ...state,
      activeComponentId: designCompId,
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
    }
    const p2DesignPatch = await timedDesign(branchBase)
    const afterDesign = applyLocalStatePatch(branchBase, p2DesignPatch)
    const p2GatePatch = await timedGatekeeper(afterDesign)
    const afterGate = applyLocalStatePatch(afterDesign, p2GatePatch)
    return { p2DesignPatch, p2GatePatch, finalState: afterGate }
  }

  const buildBranch = async () => {
    const branchBase: SDLCStateType = {
      ...state,
      activeComponentId: buildCompId,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
    }
    const p3ImplPatch = await timedImplement(branchBase)
    const afterImpl = applyLocalStatePatch(branchBase, p3ImplPatch)
    const p3TestPatch = await timedUnitTests(afterImpl)
    const afterTests = applyLocalStatePatch(afterImpl, p3TestPatch)
    return { p3ImplPatch, p3TestPatch, finalState: afterTests }
  }

  const [designOutcome, buildOutcome] = await Promise.all([designBranch(), buildBranch()])

  // Fusionar de forma determinista el grafo de componentes (claves disjuntas: designCompId vs buildCompId)
  const mergedGraph: Record<string, ComponentNode> = { ...(state.componentsGraph || {}) }
  if (designOutcome.finalState.componentsGraph?.[designCompId]) {
    mergedGraph[designCompId] = designOutcome.finalState.componentsGraph[designCompId]
  }
  if (buildOutcome.finalState.componentsGraph?.[buildCompId]) {
    mergedGraph[buildCompId] = buildOutcome.finalState.componentsGraph[buildCompId]
  }

  // Combinar colecciones append-only y mapas disjuntos
  const combinedTimeline = [
    ...(designOutcome.p2DesignPatch.activityTimeline || []),
    ...(designOutcome.p2GatePatch.activityTimeline || []),
    ...(buildOutcome.p3ImplPatch.activityTimeline || []),
    ...(buildOutcome.p3TestPatch.activityTimeline || []),
  ]
  const combinedGuardrails = [
    ...(designOutcome.p2DesignPatch.learnedGuardrails || []),
    ...(designOutcome.p2GatePatch.learnedGuardrails || []),
    ...(buildOutcome.p3ImplPatch.learnedGuardrails || []),
    ...(buildOutcome.p3TestPatch.learnedGuardrails || []),
  ]
  const combinedProgress = [
    ...(designOutcome.p2DesignPatch.progressEvents || []),
    ...(designOutcome.p2GatePatch.progressEvents || []),
    ...(buildOutcome.p3ImplPatch.progressEvents || []),
    ...(buildOutcome.p3TestPatch.progressEvents || []),
  ]
  const combinedDebt = [
    ...(designOutcome.p2DesignPatch.technicalDebtList || []),
    ...(designOutcome.p2GatePatch.technicalDebtList || []),
  ]

  const pendingAssisted = buildOutcome.p3TestPatch.pendingAssistedExecution ?? null
  const pendingGatekeeperHitl = designOutcome.p2GatePatch.pendingPhase2GatekeeperHitl ?? null
  const buildFailedWithUnitRemediation =
    mergedGraph[buildCompId]?.status === 'FAILED' &&
    Boolean((buildOutcome.p3TestPatch.phaseEphemeralContext as Record<string, unknown> | undefined)?.unitFailureRemediation)
  const buildEscalatedToRca = buildOutcome.p3TestPatch.currentPhase === '5_STRATEGIC_RESILIENCE'

  // Priorizar qué componente queda activo para el enrutamiento posterior a este nodo:
  // 1) HITL asistido de Fase 3, 2) HITL Gatekeeper de Fase 2, 3) RCA Fase 5, 4) Remediación unitaria Fase 3, 5) Scheduler
  let nextActiveComponentId: string | null = null
  let nextPhase: SDLCStateType['currentPhase'] = '3_COMPONENT_CONSTRUCTION'
  if (pendingAssisted) {
    nextActiveComponentId = buildCompId
    nextPhase = '3_COMPONENT_CONSTRUCTION'
  } else if (pendingGatekeeperHitl) {
    nextActiveComponentId = designCompId
    nextPhase = '2_TECHNICAL_DESIGN_GATE'
  } else if (buildEscalatedToRca) {
    nextActiveComponentId = buildCompId
    nextPhase = '5_STRATEGIC_RESILIENCE'
  } else if (buildFailedWithUnitRemediation) {
    nextActiveComponentId = buildCompId
    nextPhase = '3_COMPONENT_CONSTRUCTION'
  }

  trace('sdlc.dual_pipeline.complete', {
    designComponentId: designCompId,
    designStatus: mergedGraph[designCompId]?.status,
    buildComponentId: buildCompId,
    buildStatus: mergedGraph[buildCompId]?.status,
    nextActiveComponentId,
    nextPhase,
  })

  return {
    componentsGraph: mergedGraph,
    activeComponentId: nextActiveComponentId,
    parallelDesignComponentId: null,
    parallelBuildComponentId: null,
    currentPhase: nextPhase,
    // Artefactos de la rama Fase 2 (`primary`)
    ...(designOutcome.finalState.technicalDesigns?.[designCompId]
      ? { technicalDesigns: { [designCompId]: designOutcome.finalState.technicalDesigns[designCompId] } }
      : {}),
    ...(designOutcome.finalState.technicalSpecArtifacts?.[designCompId]
      ? { technicalSpecArtifacts: { [designCompId]: designOutcome.finalState.technicalSpecArtifacts[designCompId] } }
      : {}),
    ...(designOutcome.finalState.gatekeeperDecisions?.[designCompId]
      ? { gatekeeperDecisions: { [designCompId]: designOutcome.finalState.gatekeeperDecisions[designCompId] } }
      : {}),
    ...(typeof designOutcome.finalState.phase2RedesignCounts?.[designCompId] === 'number'
      ? { phase2RedesignCounts: { [designCompId]: designOutcome.finalState.phase2RedesignCounts[designCompId] } }
      : {}),
    ...(pendingGatekeeperHitl ? { pendingPhase2GatekeeperHitl: pendingGatekeeperHitl } : {}),
    ...(combinedDebt.length > 0 ? { technicalDebtList: combinedDebt } : {}),
    // Artefactos de la rama Fase 3 (`coding`)
    ...(buildOutcome.finalState.unitEvidences?.[buildCompId]
      ? { unitEvidences: { [buildCompId]: buildOutcome.finalState.unitEvidences[buildCompId] } }
      : {}),
    ...(typeof buildOutcome.finalState.componentRepairCounts?.[buildCompId] === 'number'
      ? { componentRepairCounts: { [buildCompId]: buildOutcome.finalState.componentRepairCounts[buildCompId] } }
      : {}),
    ...(buildOutcome.finalState.coverageEvaluations?.[buildCompId]
      ? { coverageEvaluations: { [buildCompId]: buildOutcome.finalState.coverageEvaluations[buildCompId] } }
      : {}),
    ...(buildOutcome.finalState.componentInterfaceDigests?.[buildCompId]
      ? { componentInterfaceDigests: { [buildCompId]: buildOutcome.finalState.componentInterfaceDigests[buildCompId] } }
      : {}),
    ...(pendingAssisted ? { pendingAssistedExecution: pendingAssisted } : {}),
    ...(buildOutcome.p3TestPatch.rcaDiagnosis ? { rcaDiagnosis: buildOutcome.p3TestPatch.rcaDiagnosis } : {}),
    ...(buildOutcome.p3TestPatch.phaseEphemeralContext
      ? { phaseEphemeralContext: buildOutcome.p3TestPatch.phaseEphemeralContext }
      : {}),
    // Telemetría y colecciones compartidas
    ...(combinedGuardrails.length > 0 ? { learnedGuardrails: combinedGuardrails } : {}),
    ...(combinedProgress.length > 0 ? { progressEvents: combinedProgress } : {}),
    ...(combinedTimeline.length > 0 ? { activityTimeline: combinedTimeline } : {}),
  }
}
