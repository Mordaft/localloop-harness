import assert from 'node:assert/strict'
import {
  buildLiveSdlcTimeline,
  formatPhase2BuildHitlSubmission,
  node_phase2_build_hitl,
  node_phase2_coordinate_designs,
  node_phase2_implement_component,
  parsePhase2BuildHitlUserResponse,
  purgeComponentGeneratedArtifacts,
  setPhase2IncrementalCheckRunnerOverride,
  setSubagentRunnerOverride,
  withActivityTimeline,
} from '../src/agent/sdlc'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { setRequireLiveLlm } from '../src/agent/sdlc/execution/llm-phase-streamer'
import {
  clearVirtualFiles,
  getVirtualFile,
  writeWorkspaceFileDirect,
} from '../src/fs/workspace-fs'
import {
  createDefaultTimelineUiState,
  renderSdlcTimelineView,
} from '../src/screens/sdlc-timeline-view'

function makeBaseState(): SDLCStateType {
  return {
    sessionId: 950,
    threadId: 'thread-p23-hitl-clean-slate',
    workspacePath: '/tmp/ws-p23',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    activeSkill: 'ComponentTechnical_Designer',
    discoveryInputValid: true,
    discoveryCompleted: true,
    useCases: [
      {
        id: 'UC-1',
        title: 'Calcular totales',
        actor: 'Usuario',
        happyPath: ['Calcular', 'Mostrar'],
        exceptions: [],
        expectedBusinessOutcome: 'Cálculo exacto',
        acceptanceCriteriaGherkin: 'Given entradas When calcula Then devuelve total',
      },
    ],
    marketArchStandard: 'Clean Architecture',
    mcpServerConfig: { connected: false },
    phase0Data: null,
    designDocument: null,
    componentsGraph: {
      'App.Math': {
        id: 'App.Math',
        name: 'Math Core',
        description: 'Operaciones matemáticas',
        projectId: 'demo-app',
        projectRootDir: 'demo-app',
        dependsOn: [],
        status: 'IN_BUILD',
        specFilePath: '.localloop/demo-app/doc/fase-2-diseno-tecnico/App.Math.spec.json',
        files: [],
      },
      'App.Other': {
        id: 'App.Other',
        name: 'Other Healthy',
        description: 'Componente hermano sano',
        projectId: 'demo-app',
        projectRootDir: 'demo-app',
        dependsOn: [],
        status: 'VERIFIED',
        targetPaths: ['demo-app/src/other.ts'],
        files: [{ path: 'demo-app/src/other.ts', content: 'export const OTHER = 42\n' }],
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
    projects: [
      {
        projectId: 'demo-app',
        name: 'Demo App',
        rootDir: 'demo-app',
        sourceDirectory: 'src',
        testDirectory: 'tests',
        runtime: 'node',
        archetype: 'WEB_APP',
        frameworkTitle: 'TypeScript + Vite',
        hasUI: false,
        packageManager: 'pnpm',
        componentIds: ['App.Math', 'App.Other'],
        checkCmd: 'npx tsc --noEmit',
        buildCmd: 'pnpm build',
        testCmd: 'pnpm test',
      },
    ],
    phase2DesignApproved: true,
    phase2CoordinationPending: false,
    phase2CoordinationReportPath: null,
    phase1_5ScaffoldingCompleted: true,
    scaffoldingCursor: null,
    technicalSpecArtifacts: {
      'App.Math': {
        componentId: 'App.Math',
        projectId: 'demo-app',
        specFilePath: '.localloop/demo-app/doc/fase-2-diseno-tecnico/App.Math.spec.json',
        specJson: {
          schemaVersion: '2.0',
          componentId: 'App.Math',
          projectId: 'demo-app',
          projectRootDir: 'demo-app',
          archStandard: 'CLEAN_ARCHITECTURE',
          dependsOnComponents: [],
          summary: { purpose: 'Operaciones', approachName: 'Modular', invariants: ['Determinista'] },
          externalDependencies: [],
          files: [
            {
              path: 'demo-app/src/math-add.ts',
              kind: 'source',
              layer: 'domain',
              responsibility: 'Suma determinista',
              pairedTestPath: 'demo-app/tests/math-add.test.ts',
              dependsOnFiles: [],
              imports: [],
              exports: [
                {
                  name: 'add',
                  kind: 'function',
                  dataRole: 'service_or_logic',
                  signature: 'export function add(a: number, b: number): number',
                  functionBehavior: {
                    implementsFeatures: ['F1'],
                    purpose: 'Sumar dos números',
                    behaviorSteps: ['Sumar a + b y retornar el resultado numérico'],
                    usedDataEntities: [],
                    validations: ['Validar entradas numéricas finitas'],
                    failureModes: [{ condition: 'a o b es NaN', behavior: 'Lanzar RangeError' }],
                    sideEffects: [],
                  },
                },
              ],
              businessConstants: [],
            },
            {
              path: 'demo-app/tests/math-add.test.ts',
              kind: 'test',
              layer: 'test',
              responsibility: 'Pruebas unitarias de suma',
              sutPath: 'demo-app/src/math-add.ts',
              dependsOnFiles: ['demo-app/src/math-add.ts'],
              imports: [
                {
                  from: '../src/math-add',
                  sourceType: 'internal_same_component',
                  resolvedPath: 'demo-app/src/math-add.ts',
                  symbols: [{ name: 'add', typeOnly: false }],
                },
              ],
              exports: [],
              businessConstants: [],
              testCases: [
                {
                  id: 'TC-1',
                  name: 'suma dos enteros',
                  targetSymbol: 'add',
                  expectedBehavior: 'add(2, 3) devuelve 5',
                },
              ],
            },
          ],
        },
        fileInventory: [],
        updatedAt: new Date().toISOString(),
      },
    },
    coverageWaivers: {},
    coverageEvaluations: {},
    activeComponentId: 'App.Math',
    parallelDesignComponentId: null,
    parallelBuildComponentId: null,
    technicalDesigns: {},
    gatekeeperDecisions: {},
    phase2RedesignCounts: {},
    pendingPhase2GatekeeperHitl: null,
    phase2GatekeeperHitlResponse: null,
    pendingPhase2BuildHitl: null,
    phase2BuildHitlResponse: null,
    technicalDebtList: [],
    unitEvidences: {},
    componentRepairCounts: {},
    pendingAssistedExecution: null,
    assistedExecutionResponse: null,
    qaBuildReport: null,
    phase5RcaCycles: 0,
    pendingManualResolutionHitl: null,
    manualResolutionHitlResponse: null,
    e2eEvidences: null,
    businessApproval: null,
    rcaDiagnosis: null,
    phase5RemediationPlan: null,
    rcaHistory: [],
    initialGlobalLessons: [],
    globalPhase0Anchor: null,
    phase1ProposalDraft: null,
    globalPhase1Anchor: null,
    projectCodingRules: {},
    componentInterfaceDigests: {},
    fileTaskSpecsByPath: {},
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

async function runTests(): Promise<void> {
  console.log('=== Tests: Fase 2.3 HITL (Diseño Inmutable), Clean Slate, Orden Real Timeline y Trazabilidad Generalizada ===')
  setRequireLiveLlm(false)
  clearVirtualFiles()

  // =========================================================================
  // 1. Fase 2.3 agota checkCommand -> Pausa HITL de Fase 2.3 (NUNCA Fase 5 ni muta diseño)
  // =========================================================================
  const state1 = makeBaseState()
  const specPath = '.localloop/demo-app/doc/fase-2-diseno-tecnico/App.Math.spec.json'
  const originalSpecJsonStr = JSON.stringify(state1.technicalSpecArtifacts['App.Math'].specJson, null, 2)
  await writeWorkspaceFileDirect(specPath, originalSpecJsonStr)
  await writeWorkspaceFileDirect('demo-app/src/other.ts', 'export const OTHER = 42\n')
  // Simular fichero huérfano de una ejecución previa donde el módulo era monolítico
  await writeWorkspaceFileDirect('demo-app/src/math-monolith.ts', 'export const OLD_STALE = true\n')
  state1.componentsGraph['App.Math'].files = [
    { path: 'demo-app/src/math-monolith.ts', content: 'export const OLD_STALE = true\n' },
  ]
  state1.fileTaskSpecsByPath['demo-app/src/math-monolith.ts'] = {
    id_componente: 'App.Math',
    ruta_codigo: 'demo-app/src/math-monolith.ts',
  }

  setSubagentRunnerOverride(async ({ task }) => {
    const p = task.ruta_codigo || task.ruta_test || ''
    if (p.endsWith('.test.ts')) {
      return { testCode: "import { add } from '../src/math-add'\nexport const t = add(1, 2)\n" }
    }
    return { sourceCode: 'export function add(a: number, b: number): number { return "broken" as any }\n' }
  })
  setPhase2IncrementalCheckRunnerOverride(async () => ({
    ok: false,
    exitCode: 2,
    output: 'demo-app/src/math-add.ts(1,50): error TS2322: Type string is not assignable to number.',
  }))

  let afterFailBuild: Partial<SDLCStateType>
  try {
    afterFailBuild = await node_phase2_implement_component(state1)
  } finally {
    setSubagentRunnerOverride(null)
    setPhase2IncrementalCheckRunnerOverride(null)
  }

  assert.equal(afterFailBuild.componentsGraph?.['App.Math']?.status, 'FAILED')
  assert.ok(
    afterFailBuild.pendingPhase2BuildHitl,
    'Al agotar rondas en Fase 2.3 DEBE pausar en pendingPhase2BuildHitl',
  )
  assert.equal(afterFailBuild.pendingPhase2BuildHitl?.componentId, 'App.Math')
  assert.equal(afterFailBuild.activeComponentId, 'App.Math')
  assert.equal(afterFailBuild.currentPhase, '2_TECHNICAL_DESIGN_GATE')
  assert.equal(
    getVirtualFile(specPath),
    originalSpecJsonStr,
    'El diseño cerrado .spec.json debe permanecer 100% intacto',
  )
  // El fichero huérfano math-monolith.ts debió haberse purgado antes de la construcción limpia
  assert.equal(
    getVirtualFile('demo-app/src/math-monolith.ts'),
    undefined,
    'Clean slate previo en Fase 2.3 debe eliminar ficheros huérfanos anteriores del mismo componente',
  )
  assert.equal(
    getVirtualFile('demo-app/src/other.ts'),
    'export const OTHER = 42\n',
    'Clean slate NUNCA debe tocar ficheros de otros componentes',
  )

  // =========================================================================
  // 2. Opción 1 HITL Fase 2.3: Corregido manualmente -> Revalidar Fase 2.3
  // =========================================================================
  const manualPrompt = formatPhase2BuildHitlSubmission({
    decision: 'revalidate_manual',
    componentId: 'App.Math',
    implementationNotes: 'Arreglado el tipo de retorno manualmente',
  })
  const parsedManual = parsePhase2BuildHitlUserResponse(manualPrompt, afterFailBuild.pendingPhase2BuildHitl)
  assert.equal(parsedManual?.decision, 'revalidate_manual')

  // El usuario corrige manualmente en disco (tanto código como test del contrato)
  await writeWorkspaceFileDirect(
    'demo-app/src/math-add.ts',
    'export function add(a: number, b: number): number { return a + b }\n',
  )
  await writeWorkspaceFileDirect(
    'demo-app/tests/math-add.test.ts',
    "import { add } from '../src/math-add'\nexport const ok = add(2, 3) === 5\n",
  )
  const hitlManualOut = await node_phase2_build_hitl({
    ...state1,
    ...afterFailBuild,
    phase2BuildHitlResponse: parsedManual,
  })
  assert.equal(hitlManualOut.pendingPhase2BuildHitl, null)
  assert.equal(hitlManualOut.activeComponentId, 'App.Math')
  assert.equal((hitlManualOut.phaseEphemeralContext as any)?.phase2BuildManualRevalidate?.componentId, 'App.Math')

  let subagentCalledDuringManualRevalidate = false
  setSubagentRunnerOverride(async () => {
    subagentCalledDuringManualRevalidate = true
    return { sourceCode: '// should not be called' }
  })
  setPhase2IncrementalCheckRunnerOverride(async () => ({
    ok: true,
    exitCode: 0,
    output: '0 errors',
  }))
  try {
    const revalOut = await node_phase2_implement_component({
      ...state1,
      ...afterFailBuild,
      ...hitlManualOut,
    })
    assert.equal(
      subagentCalledDuringManualRevalidate,
      false,
      'Revalidar manualmente NO debe invocar sub-agentes ni sobrescribir la edición humana',
    )
    assert.equal(revalOut.componentsGraph?.['App.Math']?.status, 'VERIFIED')
    assert.equal(revalOut.pendingPhase2BuildHitl, null)
    assert.equal(revalOut.activeComponentId, null)
  } finally {
    setSubagentRunnerOverride(null)
    setPhase2IncrementalCheckRunnerOverride(null)
  }

  // =========================================================================
  // 3. Opción 2 HITL Fase 2.3: Clean Slate + Re-implementar componente desde cero
  // =========================================================================
  await writeWorkspaceFileDirect('demo-app/src/math-add.ts', 'export const CORRUPT = 1\n')
  const cleanPrompt = formatPhase2BuildHitlSubmission({
    decision: 'reimplement_clean',
    componentId: 'App.Math',
    implementationNotes: 'Asegúrate de retornar a + b',
  })
  const parsedClean = parsePhase2BuildHitlUserResponse(cleanPrompt, afterFailBuild.pendingPhase2BuildHitl)
  assert.equal(parsedClean?.decision, 'reimplement_clean')

  const hitlCleanOut = await node_phase2_build_hitl({
    ...state1,
    ...afterFailBuild,
    componentsGraph: {
      ...state1.componentsGraph,
      'App.Math': {
        ...state1.componentsGraph['App.Math'],
        status: 'FAILED',
        files: [{ path: 'demo-app/src/math-add.ts', content: 'export const CORRUPT = 1\n' }],
      },
    },
    phase2BuildHitlResponse: parsedClean,
  })
  assert.equal(
    getVirtualFile('demo-app/src/math-add.ts'),
    undefined,
    'reimplement_clean debe purgar del disco los ficheros del componente ANTES de relanzar Fase 2.3',
  )
  assert.equal(
    getVirtualFile(specPath),
    originalSpecJsonStr,
    'reimplement_clean NUNCA debe borrar ni modificar el .spec.json cerrado',
  )
  assert.equal(hitlCleanOut.componentsGraph?.['App.Math']?.files?.length, 0)

  // También probar purgeComponentGeneratedArtifacts directo en remediación Fase 2.2
  await writeWorkspaceFileDirect('demo-app/src/math-add.ts', 'export function add(a: number, b: number) { return a + b }\n')
  const purgeDirect = await purgeComponentGeneratedArtifacts({
    componentId: 'App.Math',
    state: {
      ...state1,
      componentsGraph: {
        ...state1.componentsGraph,
        'App.Math': {
          ...state1.componentsGraph['App.Math'],
          files: [{ path: 'demo-app/src/math-add.ts', content: 'export function add(a: number, b: number) { return a + b }\n' }],
        },
      },
    },
    reason: 'Test directo clean slate',
  })
  assert.ok(purgeDirect.deletedPaths.includes('demo-app/src/math-add.ts'))
  assert.equal(getVirtualFile('demo-app/src/math-add.ts'), undefined)
  assert.equal(getVirtualFile(specPath), originalSpecJsonStr)

  // Verificar que Fase 2.2 en modo remediación purga automáticamente antes de entregar a 2.3
  await writeWorkspaceFileDirect('demo-app/src/math-add.ts', 'export function add() { return 0 }\n')
  const coordState: SDLCStateType = {
    ...state1,
    componentsGraph: {
      ...state1.componentsGraph,
      'App.Math': {
        ...state1.componentsGraph['App.Math'],
        status: 'DESIGN_PENDING_APPROVAL',
        files: [{ path: 'demo-app/src/math-add.ts', content: 'export function add() { return 0 }\n' }],
      },
    },
    phase5RemediationPlan: {
      cycleNumber: 1,
      strategy: 'replan_phase2_then_phase3',
      reason: 'Nueva línea base por requisito de negocio',
      totalDefectsDetected: 1,
      affectedComponentIds: ['App.Math'],
      affectedFilePaths: ['demo-app/src/math-add.ts'],
      componentTasks: {
        'App.Math': {
          componentId: 'App.Math',
          targetFiles: ['demo-app/src/math-add.ts'],
          defectsSummary: 'Requisito negocio',
          remediationInstructions: 'Añadir soporte negativo',
          preferFixMode: false,
          requiresCleanSlateRebuild: true,
        },
      },
      createdAt: new Date().toISOString(),
    },
  }
  const coordOut = await node_phase2_coordinate_designs(coordState)
  assert.equal(coordOut.phase2DesignApproved, true)
  assert.equal(coordOut.componentsGraph?.['App.Math']?.status, 'DESIGN_APPROVED')
  assert.equal(
    getVirtualFile('demo-app/src/math-add.ts'),
    undefined,
    'Al sellar nueva línea base en Fase 2.2, debe purgar los ficheros viejos del componente afectado antes de Fase 2.3',
  )

  // =========================================================================
  // 4. Orden real en Planificación (ordenación topológica DAG + separación 2.1 -> 2.2 -> 2.3 sin falsos paralelos)
  // =========================================================================
  const t0 = Date.parse('2026-12-31T10:00:00.000Z')
  const outOfOrderTimeline = buildLiveSdlcTimeline(
    {
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      discoveryCompleted: true,
      phase1FrameworkAgreed: true,
      phase1_5ScaffoldingCompleted: true,
      phase2DesignApproved: true,
      activeComponentId: 'C_LEAF',
      // Insertados deliberadamente en orden INVERSO al DAG
      componentsGraph: {
        C_UI: { id: 'C_UI', name: 'UI', description: 'UI', dependsOn: ['C_SVC'], status: 'DESIGN_APPROVED' },
        C_SVC: { id: 'C_SVC', name: 'Service', description: 'Svc', dependsOn: ['C_LEAF'], status: 'DESIGN_APPROVED' },
        C_LEAF: { id: 'C_LEAF', name: 'Leaf', description: 'Core', dependsOn: [], status: 'IN_BUILD' },
      },
      activityTimeline: [
        {
          id: 'd1',
          executionOrder: 1,
          nodeName: 'phase2_design_component',
          label: 'F2.1 Leaf',
          phase: '2_TECHNICAL_DESIGN_GATE',
          iteration: 1,
          kind: 'planned',
          status: 'completed',
          componentId: 'C_LEAF',
          startedAt: new Date(t0).toISOString(),
          endedAt: new Date(t0 + 10_000).toISOString(),
          durationMs: 10_000,
          supportFiles: ['.localloop/demo-app/doc/fase-2-diseno-tecnico/C_LEAF.spec.json'],
        },
        {
          id: 'd2',
          executionOrder: 2,
          nodeName: 'phase2_design_component',
          label: 'F2.1 Svc',
          phase: '2_TECHNICAL_DESIGN_GATE',
          iteration: 1,
          kind: 'planned',
          status: 'completed',
          componentId: 'C_SVC',
          startedAt: new Date(t0 + 10_000).toISOString(),
          endedAt: new Date(t0 + 20_000).toISOString(),
          durationMs: 10_000,
        },
        {
          id: 'd3',
          executionOrder: 3,
          nodeName: 'phase2_design_component',
          label: 'F2.1 UI',
          phase: '2_TECHNICAL_DESIGN_GATE',
          iteration: 1,
          kind: 'planned',
          status: 'completed',
          componentId: 'C_UI',
          startedAt: new Date(t0 + 20_000).toISOString(),
          endedAt: new Date(t0 + 30_000).toISOString(),
          durationMs: 10_000,
        },
        {
          id: 'coord',
          executionOrder: 4,
          nodeName: 'phase2_coordinate_designs',
          label: 'F2.2 Coord',
          phase: '2_TECHNICAL_DESIGN_GATE',
          iteration: 1,
          kind: 'planned',
          status: 'completed',
          startedAt: new Date(t0 + 30_000).toISOString(),
          endedAt: new Date(t0 + 35_000).toISOString(),
          durationMs: 5_000,
        },
        {
          id: 'b1',
          executionOrder: 5,
          nodeName: 'phase2_implement_component',
          label: 'F2.3 Leaf',
          phase: '2_TECHNICAL_DESIGN_GATE',
          iteration: 1,
          kind: 'planned',
          status: 'running',
          componentId: 'C_LEAF',
          startedAt: new Date(t0 + 35_000).toISOString(),
          endedAt: new Date(t0 + 45_000).toISOString(),
          durationMs: 10_000,
        },
      ],
    },
    [],
    { nowMs: t0 + 45_000 },
  )

  const lanes = outOfOrderTimeline.iterations[0].lanes
  const dOrder = lanes.filter((l) => l.stageGroup === 'phase2_1_design').map((l) => l.componentId)
  const bOrder = lanes.filter((l) => l.stageGroup === 'phase2_3_build').map((l) => l.componentId)
  assert.deepEqual(dOrder, ['C_LEAF', 'C_SVC', 'C_UI'], 'Fase 2.1 debe ordenarse estrictamente en orden topológico DAG')
  assert.deepEqual(bOrder, ['C_LEAF', 'C_SVC', 'C_UI'], 'Fase 2.3 debe ordenarse estrictamente en orden topológico DAG')
  assert.equal(
    outOfOrderTimeline.summary.hasParallelOverlap,
    false,
    'Ejecuciones secuenciales 2.1 -> 2.2 -> 2.3 NO deben producir falsos solapamientos paralelos',
  )
  const uiState = createDefaultTimelineUiState()
  uiState.selectedPillId = 'd1'
  const renderedHtml = renderSdlcTimelineView(outOfOrderTimeline, uiState)
  assert.ok(renderedHtml.includes('Oleada 1 · Fase 2.1'), 'Debe mostrar cabecera explícita de Oleada 1 (Fase 2.1)')
  assert.ok(renderedHtml.includes('Oleada 2 · Fase 2.3'), 'Debe mostrar cabecera explícita de Oleada 2 (Fase 2.3)')
  assert.ok(
    renderedHtml.includes('Ficheros de soporte y trazabilidad') &&
      renderedHtml.includes('C_LEAF.spec.json'),
    'El panel de detalle debe mostrar los ficheros de soporte de la actividad seleccionada',
  )

  // =========================================================================
  // 5. Trazabilidad generalizada con ficheros de soporte para TODAS las fases + Bitácora Maestra
  // =========================================================================
  clearVirtualFiles()
  const baseForTrace = makeBaseState()
  const p0Wrapped = withActivityTimeline('phase0_process_discovery', async () => ({
    discoveryInputValid: true,
    discoveryCompleted: true,
    currentPhase: '1_STRATEGY_AND_PLAN',
  }))
  const p1Wrapped = withActivityTimeline('phase1_confirm_framework', async () => ({
    phase1FrameworkAgreed: true,
    currentPhase: '1_5_PROJECT_SCAFFOLDING',
  }))
  const p15Wrapped = withActivityTimeline('phase1_5_scaffolding', async () => ({
    phase1_5ScaffoldingCompleted: true,
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
  }))
  const p4Wrapped = withActivityTimeline('phase4_business_decision', async () => ({
    businessApproval: { approved: true, stakeholderComments: 'Conforme', evaluatedAt: new Date().toISOString() },
    currentPhase: '6_DOCUMENTATION_PROJECTION',
  }))
  const p6Wrapped = withActivityTimeline('phase6_doc_projection', async () => ({
    currentPhase: 'COMPLETED',
  }))

  let tState: SDLCStateType = { ...baseForTrace, activityTimeline: [] }
  for (const fn of [p0Wrapped, p1Wrapped, p15Wrapped, p4Wrapped, p6Wrapped]) {
    const out = await fn(tState)
    tState = {
      ...tState,
      ...out,
      activityTimeline: [...(tState.activityTimeline || []), ...(out.activityTimeline || [])],
    }
  }

  assert.ok(
    getVirtualFile('.localloop/demo-app/doc/fase-0-descubrimiento/debug/fase-0-descubrimiento.debug.md'),
    'Debe generarse fichero de soporte de Fase 0',
  )
  assert.ok(
    getVirtualFile('.localloop/demo-app/doc/fase-1-planificacion/debug/fase-1-planificacion.debug.md'),
    'Debe generarse fichero de soporte de Fase 1',
  )
  assert.ok(
    getVirtualFile('.localloop/demo-app/doc/fase-1-5-scaffolding/debug/fase-1-5-scaffolding.debug.md'),
    'Debe generarse fichero de soporte de Fase 1.5',
  )
  assert.ok(
    getVirtualFile('.localloop/demo-app/doc/fase-4-auditoria-e2e/debug/auditoria-e2e-fase-4.debug.md'),
    'Debe generarse fichero de soporte de Fase 4',
  )
  assert.ok(
    getVirtualFile('.localloop/demo-app/doc/fase-6-cierre/debug/cierre-documental-fase-6.debug.md'),
    'Debe generarse fichero de soporte de Fase 6',
  )
  const masterMd = getVirtualFile('.localloop/demo-app/doc/trazabilidad/sdlc-execution-trace.md')
  const masterJsonRaw = getVirtualFile('.localloop/demo-app/doc/trazabilidad/sdlc-execution-trace.json')
  assert.ok(masterMd && masterMd.includes('Bitácora Maestra de Ejecución y Trazabilidad SDLC'))
  assert.ok(masterJsonRaw)
  const masterJson = JSON.parse(masterJsonRaw!)
  assert.equal(masterJson.entries.length, 5, 'La Bitácora Maestra debe registrar las 5 actividades en orden cronológico')
  assert.deepEqual(
    masterJson.entries.map((e: any) => e.executionOrder),
    [1, 2, 3, 4, 5],
  )

  console.log('✅ ALL PHASE 2.3 HITL, CLEAN SLATE, TIMELINE ORDER & GENERALIZED TRACEABILITY TESTS PASSED!')
}

runTests().catch((err) => {
  console.error('❌ TEST FAILED:', err)
  process.exit(1)
})
