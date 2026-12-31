import assert from 'node:assert/strict'
import {
  node_component_scheduler,
  node_phase3_qa_builder,
  node_phase5_resilience,
  setQaBuilderRunnerOverride,
} from '../src/agent/sdlc'
import {
  buildLiveSdlcTimeline,
  compiledSDLCGraph,
  withActivityTimeline,
} from '../src/agent/sdlc-graph'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { setRequireLiveLlm } from '../src/agent/sdlc/execution/llm-phase-streamer'
import { SessionStatus } from '../src/enums'
import { computeSdlcPhasesState } from '../src/screens/workspace'
import { resolveStalledSdlcRecovery } from '../src/worker/session-runner'

function makeIncompleteGraphState(): SDLCStateType {
  return {
    sessionId: 303,
    threadId: `thread-phase3-guard-${Date.now()}`,
    workspacePath: '/tmp/ws-billiards',
    currentPhase: '3_COMPONENT_CONSTRUCTION',
    activeSkill: 'QA_Tester_Builder',
    discoveryCompleted: true,
    discoveryInputValid: true,
    useCases: [
      {
        id: 'UC-1',
        title: 'Jugar partida de billar',
        actor: 'Jugador',
        happyPath: ['Iniciar partida', 'Golpear bola'],
        exceptions: [],
        expectedBusinessOutcome: 'Partida completa',
        acceptanceCriteriaGherkin: 'Given mesa lista When juega Then resultado',
      },
    ],
    marketArchStandard: 'Clean Architecture',
    phase0Data: null,
    designDocument: null,
    mcpServerConfig: null,
    enterpriseLandscape: null,
    componentsGraph: {
      'PrecisionBilliards.BootScene': {
        id: 'PrecisionBilliards.BootScene',
        name: 'BootScene',
        description: 'Escena de arranque',
        dependsOn: [],
        status: 'VERIFIED',
        targetPath: 'src/scenes/BootScene.ts',
        files: [{ path: 'src/scenes/BootScene.ts', content: 'export class BootScene {}' }],
      },
      'PrecisionBilliards.PreloadScene': {
        id: 'PrecisionBilliards.PreloadScene',
        name: 'PreloadScene',
        description: 'Escena de precarga',
        dependsOn: ['PrecisionBilliards.BootScene'],
        status: 'IN_BUILD',
        targetPath: 'src/scenes/PreloadScene.ts',
      },
      'PrecisionBilliards.ResultScene': {
        id: 'PrecisionBilliards.ResultScene',
        name: 'ResultScene',
        description: 'Escena de resultado',
        dependsOn: ['PrecisionBilliards.BootScene'],
        status: 'FAILED',
        targetPath: 'src/scenes/ResultScene.ts',
      },
      'PrecisionBilliards.GameShell': {
        id: 'PrecisionBilliards.GameShell',
        name: 'GameShell',
        description: 'Composición principal',
        dependsOn: ['PrecisionBilliards.PreloadScene', 'PrecisionBilliards.ResultScene'],
        status: 'READY',
        targetPath: 'src/scenes/GameShell.ts',
      },
    },
    projectPlan: { milestones: [], backlog: [] },
    frameworkConfig: {
      framework: 'TypeScript + Vite',
      runtime: 'node',
      projectStructureSummary: 'src/',
      setupScriptsGenerated: true,
    },
    projectScaffold: null,
    declaredDependencies: {},
    declaredDevDependencies: {},
    phase1FrameworkAgreed: true,
    hitlMode: 'critical_only',
    projects: [],
    phase2DesignApproved: true,
    phase1_5ScaffoldingCompleted: true,
    scaffoldingCursor: null,
    technicalSpecArtifacts: {},
    coverageWaivers: {},
    coverageEvaluations: {},
    activeComponentId: null,
    parallelDesignComponentId: null,
    parallelBuildComponentId: null,
    technicalDesigns: {},
    gatekeeperDecisions: {},
    phase2RedesignCounts: {},
    pendingPhase2GatekeeperHitl: null,
    phase2GatekeeperHitlResponse: null,
    technicalDebtList: [],
    unitEvidences: {},
    componentRepairCounts: { 'PrecisionBilliards.ResultScene': 2 },
    pendingAssistedExecution: null,
    assistedExecutionResponse: null,
    qaBuildReport: null,
    phase5RcaCycles: 1,
    pendingManualResolutionHitl: null,
    manualResolutionHitlResponse: null,
    e2eEvidences: null,
    businessApproval: null,
    rcaDiagnosis: null,
    rcaHistory: [],
    initialGlobalLessons: [],
    globalPhase0Anchor: null,
    phase1ProposalDraft: null,
    globalPhase1Anchor: null,
    projectCodingRules: {},
    componentInterfaceDigests: {},
    learnedGuardrails: [],
    phaseEphemeralContext: {},
    progressEvents: [],
    iterationNumber: 1,
    activityTimeline: [],
    messages: [],
    pendingToolCalls: [],
    turnsUsed: 0,
    maxTurns: 20,
  }
}

async function runTests() {
  console.log('=== Test: Phase 3 Guard, Timeline Attribution & Stalled Resume Recovery ===')
  setRequireLiveLlm(false)

  // 1. node_phase3_qa_builder NO debe ejecutarse ni marcar QA aprobado si hay componentes sin implementar
  let qaRunnerCalled = false
  setQaBuilderRunnerOverride(async () => {
    qaRunnerCalled = true
    return {
      installedDependencies: [],
      modifiedManifests: [],
      buildOk: true,
      buildOutput: 'OK',
      testsOk: true,
      testOutput: 'OK',
      usedTether: false,
    }
  })
  try {
    const incompleteState = makeIncompleteGraphState()
    const qaRes = await node_phase3_qa_builder(incompleteState)
    assert.equal(qaRunnerCalled, false, 'Fase 3 QA no debe ejecutarse mientras haya componentes no VERIFIED')
    assert.equal(qaRes.qaBuildReport, null, 'No debe emitir qaBuildReport cuando faltan componentes')
    assert.equal(
      qaRes.currentPhase,
      '2_TECHNICAL_DESIGN_GATE',
      'Fase 3 debe redirigir de vuelta a Fase 2 cuando hay componentes pendientes',
    )

    // El wrapper withActivityTimeline no debe registrar Fase 3 como completada cuando redirige a Fase 2
    const wrappedQa = withActivityTimeline('phase3_qa_builder', node_phase3_qa_builder)
    const wrappedQaOut = await wrappedQa(incompleteState)
    assert.equal(
      wrappedQaOut.activityTimeline,
      undefined,
      'Una redirección de Fase 3 -> Fase 2 por componentes pendientes no debe registrar una pastilla completada de Fase 3',
    )

    // Cuando Fase 3 SÍ se ejecuta (todos VERIFIED) y falla, withActivityTimeline debe marcar status='failed'
    const wrappedFailQa = withActivityTimeline('phase3_qa_builder', async () => ({
      currentPhase: '4_E2E_BUSINESS_AUDIT',
      qaBuildReport: {
        passed: false,
        cycleNumber: 1,
        executedAt: new Date().toISOString(),
        usedTether: true,
        summaryMarkdown: 'FAIL',
        projects: [],
        allImplicatedPaths: ['src/a.ts'],
        allErrors: ['Build error'],
      },
    }))
    const failTimelineOut = await wrappedFailQa({
      ...incompleteState,
      activityTimeline: [],
    })
    assert.equal(
      failTimelineOut.activityTimeline?.[0]?.status,
      'failed',
      'Fase 3 fallida debe quedar con status failed y nunca completed',
    )
  } finally {
    setQaBuilderRunnerOverride(null)
  }

  // 2. Inmutabilidad del diseño: ante un fallo técnico de construcción sin déficit de negocio de Fase 4,
  //    node_phase5_resilience JAMÁS reabre Fase 2.1 ni resetea el componente a READY.
  const p5State = makeIncompleteGraphState()
  p5State.phase5RcaCycles = 0
  const p5Out = await node_phase5_resilience(p5State)
  assert.notEqual(
    p5Out.componentsGraph?.['PrecisionBilliards.ResultScene']?.status,
    'READY',
    'Un fallo técnico sin déficit de negocio de Fase 4 NUNCA debe resetear un componente a READY ni reabrir Fase 2.1',
  )
  assert.notEqual(
    p5Out.phase5RemediationPlan?.strategy,
    'replan_phase2_then_phase3',
    'Fase 5 no debe autorizar replan_phase2_then_phase3 sin un déficit de cobertura de negocio desde Fase 4',
  )

  // 3. component_scheduler debe poder recuperar un componente huérfano en IN_BUILD cuando activeComponentId=null
  const orphanState = makeIncompleteGraphState()
  const schedOut = await node_component_scheduler(orphanState)
  assert.equal(
    schedOut.activeComponentId,
    'PrecisionBilliards.PreloadScene',
    'El scheduler debe despachar el componente en IN_BUILD huérfano cuando activeComponentId es null',
  )
  assert.equal(schedOut.currentPhase, '2_TECHNICAL_DESIGN_GATE')

  // 4. Timeline: una entrada legacy de `phase3_assisted_execution` de Fase 1.5 NO debe marcar Fase 3 como Completado ni Paralelo
  const t0 = Date.parse('2026-12-14T09:00:00.000Z')
  const timelineModel = buildLiveSdlcTimeline(
    {
      ...makeIncompleteGraphState(),
      currentPhase: '5_STRATEGIC_RESILIENCE',
      activityTimeline: [
        {
          id: 'phase1_5_scaffolding::iter1::a1',
          nodeName: 'phase1_5_scaffolding',
          label: 'Scaffolding por Proyecto',
          phase: '1_5_PROJECT_SCAFFOLDING',
          iteration: 1,
          kind: 'planned',
          status: 'completed',
          startedAt: new Date(t0).toISOString(),
          endedAt: new Date(t0 + 20_000).toISOString(),
          durationMs: 20_000,
        },
        {
          // Simula sesión antigua donde phase3_assisted_execution de Fase 1.5 se guardó con phase='3_COMPONENT_CONSTRUCTION'
          id: 'phase3_assisted_execution::iter1::a1',
          nodeName: 'phase3_assisted_execution',
          label: 'Ejecución Asistida / Tether (HITL)',
          phase: '3_COMPONENT_CONSTRUCTION',
          iteration: 1,
          kind: 'hitl',
          status: 'completed',
          startedAt: new Date(t0 + 5_000).toISOString(),
          endedAt: new Date(t0 + 6_000).toISOString(),
          durationMs: 1_000,
        },
        {
          id: 'phase2_implement_component::iter1::PrecisionBilliards.BootScene::a1',
          nodeName: 'phase2_implement_component',
          label: 'Fase 2: Implementación (Sub-Agentes)',
          phase: '2_TECHNICAL_DESIGN_GATE',
          iteration: 1,
          kind: 'planned',
          status: 'completed',
          componentId: 'PrecisionBilliards.BootScene',
          startedAt: new Date(t0 + 30_000).toISOString(),
          endedAt: new Date(t0 + 90_000).toISOString(),
          durationMs: 60_000,
        },
        {
          id: 'phase5_resilience::iter1::a1',
          nodeName: 'phase5_resilience',
          label: 'Fase 5: RCA & Resolución de Errores',
          phase: '5_STRATEGIC_RESILIENCE',
          iteration: 1,
          kind: 'rca',
          status: 'completed',
          startedAt: new Date(t0 + 400_000).toISOString(),
          endedAt: new Date(t0 + 407_000).toISOString(),
          durationMs: 7_000,
        },
      ],
    },
    [],
    { nowMs: t0 + 410_000 },
  )

  const p3Lane = timelineModel.iterations[0].lanes.find((l) => l.id === 'iter1:phase3-qa')
  assert.ok(p3Lane, 'Debe existir el carril de Fase 3 QA Tester & Builder')
  assert.equal(
    p3Lane.status,
    'planned',
    'Fase 3 NO debe aparecer como Completado cuando quedan componentes sin implementar y la entrada de 1s era de Fase 1.5',
  )
  assert.equal(
    p3Lane.isParallelOverlap,
    false,
    'Fase 3 no debe heredar solapamiento paralelo de Fase 1.5',
  )
  const p15Lane = timelineModel.iterations[0].lanes.find((l) => l.id === 'iter1:phase1_5')
  assert.ok(
    p15Lane?.children.some((c) => c.nodeName === 'phase3_assisted_execution'),
    'La asistencia HITL ejecutada durante Fase 1.5 debe proyectarse en el carril de Fase 1.5',
  )

  // 5. resolveStalledSdlcRecovery debe recuperar IN_BUILD y FAILED a READY incluso si existen otros READY,
  //    y reanudar realmente el grafo completando todos los componentes pendientes antes de Fase 3/4.
  const brokenState = makeIncompleteGraphState()
  const recovery = resolveStalledSdlcRecovery(
    brokenState as unknown as Record<string, any>,
    '5_STRATEGIC_RESILIENCE',
    { sessionId: 303, threadId: brokenState.threadId },
  )
  assert.equal(recovery.asNode, 'phase1_confirm_framework')
  assert.equal(recovery.patch.currentPhase, '2_TECHNICAL_DESIGN_GATE')
  assert.equal(recovery.patch.qaBuildReport, null)
  assert.equal(recovery.patch.phase5RcaCycles, 0)
  assert.equal(
    recovery.patch.componentsGraph['PrecisionBilliards.BootScene'].status,
    'VERIFIED',
    'Debe conservar los componentes ya VERIFIED',
  )
  assert.equal(
    recovery.patch.componentsGraph['PrecisionBilliards.PreloadScene'].status,
    'READY',
    'Debe recuperar el componente IN_BUILD a READY',
  )
  assert.equal(
    recovery.patch.componentsGraph['PrecisionBilliards.ResultScene'].status,
    'READY',
    'Debe recuperar el componente FAILED a READY aunque existan otros componentes en READY',
  )
  assert.equal(
    recovery.patch.componentsGraph['PrecisionBilliards.GameShell'].status,
    'READY',
  )

  // Reanudación real en compiledSDLCGraph desde un checkpoint dañado
  const threadId = `thread-recover-e2e-${Date.now()}`
  const threadConfig = { configurable: { thread_id: threadId } }
  await compiledSDLCGraph.updateState(
    threadConfig,
    {
      ...brokenState,
      threadId,
    },
    'phase5_resilience',
  )
  const stored = await compiledSDLCGraph.getState(threadConfig)
  const liveRecovery = resolveStalledSdlcRecovery(
    stored.values as Record<string, any>,
    (stored.values as any).currentPhase,
    { sessionId: 303, threadId },
  )
  await compiledSDLCGraph.updateState(threadConfig, liveRecovery.patch, liveRecovery.asNode)
  const afterResume = await compiledSDLCGraph.invoke(null, threadConfig)

  for (const compId of Object.keys(brokenState.componentsGraph)) {
    assert.equal(
      afterResume.componentsGraph[compId]?.status,
      'VERIFIED',
      `Al reanudar el grafo, el componente ${compId} debe quedar implementado y VERIFIED`,
    )
  }
  assert.equal(
    afterResume.currentPhase,
    '4_E2E_BUSINESS_AUDIT',
    'Solo tras implementar todos los componentes y superar Fase 3 debe avanzar a Fase 4',
  )

  // 6. Stepper UI: con componentes sin implementar, Fase 2 y Fase 3 no pueden marcarse como completed
  const phasesUi = computeSdlcPhasesState({
    sessionStatus: SessionStatus.ERROR,
    currentPhase: '5_STRATEGIC_RESILIENCE',
    turnsUsed: 4,
    messages: [
      { id: 1, sessionId: 303, role: 'assistant', content: '### 🔄 Fase 5: RCA', createdAt: new Date().toISOString() },
    ],
    running: false,
    hasUnimplementedComponents: true,
  })
  assert.notEqual(phasesUi[2].status, 'completed', 'Fase 2 no puede estar completed si faltan componentes')
  assert.notEqual(phasesUi[3].status, 'completed', 'Fase 3 no puede estar completed si faltan componentes')
  assert.notEqual(phasesUi[4].status, 'completed', 'Fase 4 no puede estar completed si faltan componentes')

  // 7. Regresión Prueba 42: si Fase 2.2 ya aprobó los contratos (`phase2DesignApproved: true`) y
  //    los componentes tienen `specFilePath`, `FAILED` / `IN_DESIGN` / `READY` / `IN_BUILD` deben
  //    recuperarse directamente a `DESIGN_APPROVED` (Fase 2.3) sin relanzar Fase 2.1 desde cero.
  const approvedPausedState = {
    ...makeIncompleteGraphState(),
    phase2DesignApproved: true,
    componentsGraph: {
      'Kawaii.TableGeometry': {
        id: 'Kawaii.TableGeometry',
        name: 'TableGeometry',
        description: 'Geometría',
        dependsOn: [],
        status: 'FAILED',
        specFilePath: '.localloop/kawaii/doc/fase-2-diseno-tecnico/Kawaii.TableGeometry.spec.json',
      },
      'Kawaii.AppSettings': {
        id: 'Kawaii.AppSettings',
        name: 'AppSettings',
        description: 'Ajustes',
        dependsOn: [],
        status: 'IN_DESIGN',
        specFilePath: '.localloop/kawaii/doc/fase-2-diseno-tecnico/Kawaii.AppSettings.spec.json',
      },
      'Kawaii.Typography': {
        id: 'Kawaii.Typography',
        name: 'Typography',
        description: 'Tipografía',
        dependsOn: [],
        status: 'READY',
        specFilePath: '.localloop/kawaii/doc/fase-2-diseno-tecnico/Kawaii.Typography.spec.json',
      },
      'Kawaii.Done': {
        id: 'Kawaii.Done',
        name: 'Done',
        description: 'Ya verificado',
        dependsOn: [],
        status: 'VERIFIED',
        specFilePath: '.localloop/kawaii/doc/fase-2-diseno-tecnico/Kawaii.Done.spec.json',
      },
    },
  }
  const approvedRecovery = resolveStalledSdlcRecovery(
    approvedPausedState as unknown as Record<string, any>,
    '2_TECHNICAL_DESIGN_GATE',
    { sessionId: 303, threadId: 'thread-approved-p23' },
  )
  assert.equal(
    approvedRecovery.patch.componentsGraph['Kawaii.TableGeometry'].status,
    'DESIGN_APPROVED',
    'FAILED con spec aprobado debe volver directamente a DESIGN_APPROVED (Fase 2.3)',
  )
  assert.equal(
    approvedRecovery.patch.componentsGraph['Kawaii.AppSettings'].status,
    'DESIGN_APPROVED',
    'IN_DESIGN accidental tras pausa con phase2DesignApproved=true debe volver a DESIGN_APPROVED',
  )
  assert.equal(
    approvedRecovery.patch.componentsGraph['Kawaii.Typography'].status,
    'DESIGN_APPROVED',
    'READY con spec aprobado y phase2DesignApproved=true debe volver a DESIGN_APPROVED',
  )
  assert.equal(
    approvedRecovery.patch.componentsGraph['Kawaii.Done'].status,
    'VERIFIED',
    'VERIFIED debe conservarse intacto',
  )

  console.log('✅ phase3-guard-and-resume-recovery.test.ts PASSED')
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err)
  process.exit(1)
})
