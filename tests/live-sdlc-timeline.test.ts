import assert from 'node:assert'
import {
  buildLiveSdlcTimeline,
  withActivityTimeline,
} from '../src/agent/sdlc/timeline/live-timeline-projector'
import { compiledSDLCGraph } from '../src/agent/sdlc-graph'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import {
  createDefaultTimelineUiState,
  formatDurationCompact,
  renderSdlcTimelineView,
} from '../src/screens/sdlc-timeline-view'

async function runLiveSdlcTimelineTests(): Promise<void> {
  console.log('=== Iniciando Pruebas del Mapa Vivo & Timeline SDLC con Pastillas Expandibles ===\n')

  // ---------------------------------------------------------------------------
  // Test 1: Expansión progresiva (Fase 0 esqueleto genérico -> Fase 1 DAG real)
  // ---------------------------------------------------------------------------
  console.log('[Test 1] Verificando expansión progresiva de Fase 0 genérico a Fase 1 DAG completo...')
  const phase0Timeline = buildLiveSdlcTimeline(
    {
      currentPhase: '0_DISCOVERY_RIGOR',
      discoveryCompleted: false,
      componentsGraph: {},
      activityTimeline: [],
    },
    ['phase0_process_discovery'],
  )
  assert.strictEqual(phase0Timeline.summary.isGenericSkeleton, true, 'En Fase 0 sin componentes debe marcar esqueleto genérico')
  assert(
    phase0Timeline.iterations[0].lanes.some((l) => l.id.includes('components-placeholder')),
    'Debe proyectar el carril genérico "Componentes por planificar"',
  )

  const phase1Expanded = buildLiveSdlcTimeline(
    {
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      discoveryCompleted: true,
      phase1FrameworkAgreed: true,
      activeComponentId: 'c2',
      componentsGraph: {
        c1: {
          id: 'c1',
          name: 'Dominio Core',
          description: 'Entidades base',
          dependsOn: [],
          status: 'VERIFIED',
          targetPath: 'src/components/c1.ts',
        },
        c2: {
          id: 'c2',
          name: 'Motor de Reglas',
          description: 'Lógica de negocio',
          dependsOn: ['c1'],
          status: 'IN_BUILD',
          targetPath: 'src/components/c2.ts',
        },
        c3: {
          id: 'c3',
          name: 'Vista Dashboard',
          description: 'UI',
          dependsOn: ['c2'],
          status: 'BLOCKED',
          targetPath: 'src/components/c3.ts',
        },
      },
      activityTimeline: [],
    },
    [],
  )
  assert.strictEqual(phase1Expanded.summary.isGenericSkeleton, false, 'Con DAG real ya no debe ser esqueleto genérico')
  assert.strictEqual(phase1Expanded.summary.componentsTotal, 3)
  assert.strictEqual(phase1Expanded.summary.componentsVerified, 1)
  const lanesIter1 = phase1Expanded.iterations[0].lanes
  const c1DesignIdx = lanesIter1.findIndex((l) => l.stageGroup === 'phase2_1_design' && l.componentId === 'c1')
  const c2DesignIdx = lanesIter1.findIndex((l) => l.stageGroup === 'phase2_1_design' && l.componentId === 'c2')
  const c3DesignIdx = lanesIter1.findIndex((l) => l.stageGroup === 'phase2_1_design' && l.componentId === 'c3')
  const coordIdx = lanesIter1.findIndex((l) => l.stageGroup === 'phase2_2_coordination')
  const c1BuildIdx = lanesIter1.findIndex((l) => l.stageGroup === 'phase2_3_build' && l.componentId === 'c1')
  const c2BuildIdx = lanesIter1.findIndex((l) => l.stageGroup === 'phase2_3_build' && l.componentId === 'c2')
  const c3BuildIdx = lanesIter1.findIndex((l) => l.stageGroup === 'phase2_3_build' && l.componentId === 'c3')
  assert(
    c1DesignIdx >= 0 &&
      c1DesignIdx < c2DesignIdx &&
      c2DesignIdx < c3DesignIdx &&
      c3DesignIdx < coordIdx &&
      coordIdx < c1BuildIdx &&
      c1BuildIdx < c2BuildIdx &&
      c2BuildIdx < c3BuildIdx,
    `El orden de carriles DEBE reflejar la ejecución real 2.1 (DAG) -> 2.2 (Certificación) -> 2.3 (DAG) (índices: 2.1=[${c1DesignIdx},${c2DesignIdx},${c3DesignIdx}], 2.2=${coordIdx}, 2.3=[${c1BuildIdx},${c2BuildIdx},${c3BuildIdx}])`,
  )
  const c2BuildLane = lanesIter1[c2BuildIdx]
  assert.strictEqual(c2BuildLane?.isActiveComponent, true, 'c2 en Fase 2.3 debe marcarse como componente activo')
  assert.deepStrictEqual(c2BuildLane?.dependsOn, ['c1'], 'Debe conservar dependencias Fin-Inicio')
  console.log('✓ Expansión progresiva en orden cronológico real (2.1 -> 2.2 -> 2.3 DAG) verificada.')

  // ---------------------------------------------------------------------------
  // Test 2: Tiempos reales, paralelismo (solapamiento) y renderizado de pastillas colapsadas por defecto
  // ---------------------------------------------------------------------------
  console.log('[Test 2] Verificando cálculo temporal, detección de paralelismo y colapsado por defecto...')
  const t0 = Date.parse('2026-11-29T10:00:00.000Z')
  const parallelTimeline = buildLiveSdlcTimeline(
    {
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      discoveryCompleted: true,
      phase1FrameworkAgreed: true,
      activeComponentId: 'c2',
      componentsGraph: {
        c1: { id: 'c1', name: 'Comp A', description: 'A', dependsOn: [], status: 'VERIFIED' },
        c2: { id: 'c2', name: 'Comp B', description: 'B', dependsOn: [], status: 'IN_BUILD' },
      },
      activityTimeline: [
        {
          id: 'c1_build',
          nodeName: 'phase3_implement_component',
          label: 'Construcción de Código',
          phase: '3_COMPONENT_CONSTRUCTION',
          iteration: 1,
          kind: 'planned',
          status: 'completed',
          componentId: 'c1',
          parentId: 'comp:c1',
          startedAt: new Date(t0).toISOString(),
          endedAt: new Date(t0 + 20_000).toISOString(),
          durationMs: 20_000,
        },
        {
          id: 'c2_build',
          nodeName: 'phase3_implement_component',
          label: 'Construcción de Código',
          phase: '3_COMPONENT_CONSTRUCTION',
          iteration: 1,
          kind: 'planned',
          status: 'running',
          componentId: 'c2',
          parentId: 'comp:c2',
          startedAt: new Date(t0 + 10_000).toISOString(),
          endedAt: new Date(t0 + 30_000).toISOString(),
          durationMs: 20_000,
        },
      ],
    },
    [],
    { nowMs: t0 + 30_000 },
  )
  assert.strictEqual(parallelTimeline.summary.hasParallelOverlap, true, 'Debe detectar solapamiento paralelo entre c1 y c2')
  assert.strictEqual(parallelTimeline.summary.totalDurationMs, 30_000, 'Duración global debe ser 30s')
  assert.strictEqual(formatDurationCompact(65_000), '1m 5s')

  // Verificar HTML: c1 colapsado (`aria-expanded="false"`), c2 (activo) expandido (`aria-expanded="true"`)
  const uiState = createDefaultTimelineUiState()
  const html = renderSdlcTimelineView(parallelTimeline, uiState)
  assert(
    html.includes('data-toggle-lane="iter1:comp:c1"') && html.includes('aria-expanded="false"'),
    'c1 (no activo) debe renderizarse colapsado por defecto',
  )
  assert(
    html.includes('data-toggle-lane="iter1:comp:c2"') && html.includes('aria-expanded="true"'),
    'c2 (componente activo en ejecución) debe renderizarse expandido por defecto',
  )
  assert(
    html.includes('Fases 2 y 3 · Diseño Técnico, Gatekeeper, Construcción y Pruebas Unitarias'),
    'Debe renderizar la cabecera explícita de Fases 2 y 3 antes de los componentes',
  )
  assert(
    html.includes('F2 Diseño') && html.includes('F2 Gate') && html.includes('F3 Código') && html.includes('F3 Test'),
    'Cada pastilla de componente debe mostrar los 4 hitos planificados (F2 Diseño, F2 Gate, F3 Código, F3 Test)',
  )
  assert(
    html.includes('Fase 5 · RCA de Cobertura de Negocio (Post-Fase 4)'),
    'Debe incluir explícitamente Fase 5 (RCA post-Fase 4) en el mapa SDLC',
  )
  assert(html.includes('∥ Paralelo'), 'Debe mostrar badge de paralelismo en carriles solapados')
  console.log('✓ Tiempos, detección de paralelismo y colapsado por defecto verificados.')

  // ---------------------------------------------------------------------------
  // Test 3: Auto-remediación en Fase 3, reconducción Tether/HITL e iteraciones multi-fase (Fase 5 RCA)
  // ---------------------------------------------------------------------------
  console.log('[Test 3] Verificando auto-remediación, reconducción HITL/Tether e iteraciones multi-fase RCA...')
  const multiIterTimeline = buildLiveSdlcTimeline(
    {
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      discoveryCompleted: true,
      phase1FrameworkAgreed: true,
      iterationNumber: 2,
      activeComponentId: 'c7',
      componentRepairCounts: { c7: 1 },
      unitEvidences: {
        c7: {
          ejecutada: true,
          exito: true,
          modo: 'tether_cli',
          logs: ['PASS'],
          returnValue: '0',
          resumen: 'Verificado vía Tether CLI',
        },
      },
      rcaHistory: [
        {
          failureSummary: 'Error de integración E2E en c7',
          rootCauseCategory: 'TECH_DEFECT',
          detail: 'Mismatch de contrato',
          remedyRecommendation: 'Ajustar contrato de c7 y revalidar',
        },
      ],
      componentsGraph: {
        c7: { id: 'c7', name: 'Panel C7', description: 'UI TS', dependsOn: [], status: 'IN_BUILD' },
      },
      activityTimeline: [
        {
          id: 'p3_test_fail',
          nodeName: 'phase3_unit_tests',
          label: 'Pruebas Unitarias',
          phase: '3_COMPONENT_CONSTRUCTION',
          iteration: 1,
          kind: 'planned',
          status: 'failed',
          componentId: 'c7',
          startedAt: new Date(t0).toISOString(),
          endedAt: new Date(t0 + 5_000).toISOString(),
          durationMs: 5_000,
        },
        {
          id: 'p3_repair_1',
          nodeName: 'phase3_implement_component',
          label: 'Auto-reparación #1',
          phase: '3_COMPONENT_CONSTRUCTION',
          iteration: 1,
          kind: 'remediation',
          status: 'completed',
          componentId: 'c7',
          startedAt: new Date(t0 + 5_000).toISOString(),
          endedAt: new Date(t0 + 12_000).toISOString(),
          durationMs: 7_000,
        },
        {
          id: 'p5_rca_1',
          nodeName: 'phase5_resilience',
          label: 'Resiliencia y Análisis RCA',
          phase: '5_STRATEGIC_RESILIENCE',
          iteration: 1,
          kind: 'rca',
          status: 'completed',
          startedAt: new Date(t0 + 15_000).toISOString(),
          endedAt: new Date(t0 + 18_000).toISOString(),
          durationMs: 3_000,
        },
        {
          id: 'p3_iter2_fix',
          nodeName: 'phase3_implement_component',
          label: 'Auto-reparación #1',
          phase: '3_COMPONENT_CONSTRUCTION',
          iteration: 2,
          kind: 'remediation',
          status: 'completed',
          componentId: 'c7',
          startedAt: new Date(t0 + 20_000).toISOString(),
          endedAt: new Date(t0 + 28_000).toISOString(),
          durationMs: 8_000,
        },
      ],
    },
    [],
    { nowMs: t0 + 30_000 },
  )
  assert.strictEqual(multiIterTimeline.iterations.length, 2, 'Debe agrupar en 2 rondas/iteraciones')
  assert.strictEqual(multiIterTimeline.iterations[1].triggerReason, 'Error de integración E2E en c7')
  assert(
    multiIterTimeline.iterations[1].lanes.some((l) => l.laneType === 'remediation_bridge'),
    'La iteración #2 debe incluir una pastilla puente de origen RCA',
  )
  assert(
    multiIterTimeline.summary.remediationActivities >= 3,
    `Debe contabilizar actividades de remediación y RCA (obtenido: ${multiIterTimeline.summary.remediationActivities})`,
  )
  console.log('✓ Auto-remediación y rondas multi-fase con puente RCA verificadas.')

  // ---------------------------------------------------------------------------
  // Test 4: Wrapper `withActivityTimeline` en ejecución real de `compiledSDLCGraph`
  // ---------------------------------------------------------------------------
  console.log('[Test 4] Verificando captura automática de `activityTimeline` en el grafo SDLC compilado...')
  const wrappedRca = withActivityTimeline('phase5_resilience', async () => ({
    currentPhase: '3_COMPONENT_CONSTRUCTION',
    rcaDiagnosis: {
      failureSummary: 'Defecto simulado',
      rootCauseCategory: 'TECH_DEFECT',
      detail: 'Detalle',
      remedyRecommendation: 'Corregir',
    },
  }))
  const rcaOut = await wrappedRca({
    iterationNumber: 1,
    activityTimeline: [],
  } as unknown as SDLCStateType)
  assert.strictEqual(rcaOut.iterationNumber, 2, 'Ejecutar phase5_resilience debe incrementar iterationNumber a 2')
  assert.strictEqual(rcaOut.activityTimeline?.length, 1, 'Debe registrar la entrada temporal de RCA')
  assert.strictEqual(rcaOut.activityTimeline?.[0].kind, 'rca')
  assert(typeof rcaOut.activityTimeline?.[0].durationMs === 'number', 'Debe medir durationMs')

  // Ejecutar un flujo real en compiledSDLCGraph y comprobar que activityTimeline se puebla automáticamente
  const threadId = `thread-timeline-live-${Date.now()}`
  const threadConfig = { configurable: { thread_id: threadId } }
  const runState = await compiledSDLCGraph.invoke(
    {
      sessionId: 888,
      threadId,
      workspacePath: process.cwd().replace(/\\/g, '/'),
      discoveryInputValid: true,
      discoveryCompleted: true,
      phase1FrameworkAgreed: true,
      phase1_5ScaffoldingCompleted: true,
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      componentsGraph: {
        comp_alpha: {
          id: 'comp_alpha',
          name: 'Módulo Alpha',
          description: 'Lógica pura de dominio',
          dependsOn: [],
          status: 'READY',
          targetPath: 'src/components/comp_alpha.ts',
        },
      },
      useCases: [
        {
          id: 'UC-TL',
          title: 'Caso Timeline',
          actor: 'Usuario',
          happyPath: ['Ejecutar'],
          exceptions: [],
          expectedBusinessOutcome: 'OK',
          acceptanceCriteriaGherkin: 'Given alpha, When run, Then OK.',
        },
      ],
    },
    threadConfig,
  )
  assert(
    Array.isArray(runState.activityTimeline) && runState.activityTimeline.length >= 4,
    `El grafo SDLC debe poblar automáticamente activityTimeline (entradas: ${runState.activityTimeline?.length ?? 0})`,
  )
  const projectedLive = buildLiveSdlcTimeline(runState, [])
  assert(projectedLive.summary.completedActivities >= 4, 'Debe proyectar actividades completadas con tiempos reales')
  console.log('✓ Captura automática de timeline en grafo SDLC real verificada.')

  // ---------------------------------------------------------------------------
  // Test 5: Compatibilidad retroactiva para sesiones antiguas sin `activityTimeline`
  // ---------------------------------------------------------------------------
  console.log('[Test 5] Verificando reconstrucción retroactiva desde progressEvents sin activityTimeline...')
  const legacyTimeline = buildLiveSdlcTimeline(
    {
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      componentsGraph: {
        c1: { id: 'c1', name: 'Legacy C1', description: 'C1', dependsOn: [], status: 'VERIFIED' },
      },
      progressEvents: [
        {
          id: 'ev-1',
          timestamp: '2026-11-28T18:00:00.000Z',
          type: 'UNIT_TEST_PASS',
          componentId: 'c1',
          evidenceSummary: 'Test pasado en sesión anterior',
        },
      ],
    },
    [],
  )
  assert(legacyTimeline.summary.completedActivities >= 1, 'Debe reconstruir actividad completada desde progressEvents')
  console.log('✓ Compatibilidad retroactiva verificada.')

  // ---------------------------------------------------------------------------
  // Test 6: Transición de estado HITL (no quedarse en 'waiting' tras contestar)
  // ---------------------------------------------------------------------------
  console.log('[Test 6] Verificando que al responder un flujo HITL el estado pasa de waiting a completed...')
  const phase1StillWaiting = buildLiveSdlcTimeline(
    {
      currentPhase: '1_STRATEGY_AND_PLAN',
      discoveryCompleted: true,
      phase1FrameworkAgreed: false,
      activityTimeline: [
        {
          id: 'phase1_strategy_and_plan::iter1::a1',
          nodeName: 'phase1_strategy_and_plan',
          label: 'Plan WBS, DAG y Scaffolding',
          phase: '1_STRATEGY_AND_PLAN',
          iteration: 1,
          kind: 'planned',
          status: 'waiting',
          startedAt: new Date(t0).toISOString(),
          endedAt: new Date(t0 + 5_000).toISOString(),
          durationMs: 5_000,
        },
      ],
    },
    ['phase1_confirm_framework'],
    { nowMs: t0 + 10_000 },
  )
  const p1LaneWaiting = phase1StillWaiting.iterations[0].lanes.find((l) => l.phase === '1_STRATEGY_AND_PLAN')
  assert.strictEqual(p1LaneWaiting?.status, 'waiting', 'Mientras el usuario no responde Fase 1 debe permanecer en waiting')

  // Escenario de sesión ya persistida donde phase1_strategy_and_plan quedó 'waiting' pero el usuario ya confirmó y Fase 2 está en curso
  const phase1Answered = buildLiveSdlcTimeline(
    {
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      discoveryCompleted: true,
      phase1FrameworkAgreed: true,
      activeComponentId: 'comp_ui',
      componentsGraph: {
        comp_ui: { id: 'comp_ui', name: 'UI', description: 'UI', dependsOn: [], status: 'IN_DESIGN' },
      },
      activityTimeline: [
        {
          id: 'phase1_strategy_and_plan::iter1::a1',
          nodeName: 'phase1_strategy_and_plan',
          label: 'Plan WBS, DAG y Scaffolding',
          phase: '1_STRATEGY_AND_PLAN',
          iteration: 1,
          kind: 'planned',
          status: 'waiting',
          startedAt: new Date(t0).toISOString(),
          endedAt: new Date(t0 + 5_000).toISOString(),
          durationMs: 5_000,
        },
        {
          id: 'phase1_confirm_framework::iter1::a1',
          nodeName: 'phase1_confirm_framework',
          label: 'Confirmación Marco y Scaffolding (HITL)',
          phase: '1_STRATEGY_AND_PLAN',
          iteration: 1,
          kind: 'hitl',
          status: 'completed',
          startedAt: new Date(t0 + 6_000).toISOString(),
          endedAt: new Date(t0 + 7_000).toISOString(),
          durationMs: 1_000,
        },
      ],
    },
    [],
    { nowMs: t0 + 20_000 },
  )
  const p1LaneAnswered = phase1Answered.iterations[0].lanes.find((l) => l.phase === '1_STRATEGY_AND_PLAN')
  assert.strictEqual(
    p1LaneAnswered?.status,
    'completed',
    'Tras contestar HITL de Fase 1, la fase debe pasar a completed y no quedarse en waiting',
  )
  assert.strictEqual(
    phase1Answered.summary.waitingActivities,
    0,
    'No deben quedar actividades en waiting tras responder HITL de Fase 1',
  )

  // Verificar que withActivityTimeline también cierra entradas previas en waiting al completar phase1_confirm_framework
  const wrappedConfirm = withActivityTimeline('phase1_confirm_framework', async () => ({
    phase1FrameworkAgreed: true,
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
  }))
  const confirmOut = await wrappedConfirm({
    iterationNumber: 1,
    activityTimeline: [
      {
        id: 'phase1_strategy_and_plan::iter1::a1',
        nodeName: 'phase1_strategy_and_plan',
        label: 'Plan WBS, DAG y Scaffolding',
        phase: '1_STRATEGY_AND_PLAN',
        iteration: 1,
        kind: 'planned',
        status: 'waiting',
        startedAt: new Date(t0).toISOString(),
        endedAt: new Date(t0 + 5_000).toISOString(),
        durationMs: 5_000,
      },
    ],
  } as unknown as SDLCStateType)
  const updatedPrevWaiting = confirmOut.activityTimeline?.find((e) => e.id === 'phase1_strategy_and_plan::iter1::a1')
  assert.strictEqual(
    updatedPrevWaiting?.status,
    'completed',
    'withActivityTimeline debe actualizar la entrada previa en waiting a completed al confirmar HITL',
  )
  console.log('✓ Transición de estado HITL (waiting -> completed) verificada.')

  console.log('\n=== ¡Todas las pruebas del Mapa Vivo & Timeline SDLC pasaron con éxito! ===')
}

void runLiveSdlcTimelineTests().catch((err) => {
  console.error('Error en live-sdlc-timeline.test.ts:', err)
  process.exit(1)
})
