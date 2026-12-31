import assert from 'node:assert/strict'
import {
  PHASE5_REPLAN_COMPONENT_THRESHOLD,
  PHASE5_REPLAN_DEFECT_THRESHOLD,
  analyzePhase5DefectsScope,
  deriveRcaFromEvidence,
  node_component_scheduler,
  node_phase2_implement_component,
  node_phase3_qa_builder,
  node_phase5_resilience,
  setQaBuilderRunnerOverride,
  setSubagentRunnerOverride,
} from '../src/agent/sdlc'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { setRequireLiveLlm } from '../src/agent/sdlc/execution/llm-phase-streamer'
import {
  clearVirtualFiles,
  getVirtualFile,
  readWorkspaceFile,
  writeWorkspaceFileDirect,
} from '../src/fs/workspace-fs'

function makeMultiComponentState(): SDLCStateType {
  return {
    sessionId: 505,
    threadId: 'thread-phase5-replan',
    workspacePath: '/tmp/ws-replan',
    currentPhase: '5_STRATEGIC_RESILIENCE',
    activeSkill: 'RootCause_Analyzer',
    discoveryCompleted: true,
    discoveryInputValid: true,
    useCases: [
      {
        id: 'UC-1',
        title: 'Simular partida y renderizar HUD',
        actor: 'Jugador',
        happyPath: ['Iniciar partida', 'Calcular física', 'Actualizar HUD'],
        exceptions: [],
        expectedBusinessOutcome: 'Física y HUD sincronizados sin errores',
        acceptanceCriteriaGherkin: 'Given partida activa When se dispara Then física y HUD reflejan el estado',
      },
    ],
    marketArchStandard: 'Clean Architecture',
    phase0Data: null,
    designDocument: null,
    mcpServerConfig: { connected: false },
    componentsGraph: {
      'Billiards.Types': {
        id: 'Billiards.Types',
        name: 'Types',
        description: 'Tipos compartidos sanos',
        dependsOn: [],
        status: 'VERIFIED',
        projectId: 'billiards',
        projectRootDir: 'billiards',
        targetPath: 'billiards/src/types.ts',
        targetPaths: ['billiards/src/types.ts'],
        files: [
          {
            path: 'billiards/src/types.ts',
            content: 'export interface Ball { id: number; x: number; y: number }\n',
          },
        ],
      },
      'Billiards.Engine': {
        id: 'Billiards.Engine',
        name: 'Engine',
        description: 'Motor físico con fichero sano + fichero roto',
        dependsOn: ['Billiards.Types'],
        status: 'VERIFIED',
        projectId: 'billiards',
        projectRootDir: 'billiards',
        targetPath: 'billiards/src/engine.ts',
        targetPaths: ['billiards/src/engine.ts', 'billiards/src/engine-utils.ts'],
        files: [
          {
            path: 'billiards/src/engine.ts',
            content: 'export function stepPhysics(v: number): number { return v * 0 }\n',
          },
          {
            path: 'billiards/src/engine-utils.ts',
            content: 'export function clampSpeed(v: number): number { return Math.min(10, v) }\n',
          },
        ],
      },
      'Billiards.Hud': {
        id: 'Billiards.Hud',
        name: 'Hud',
        description: 'HUD dependiente del motor',
        dependsOn: ['Billiards.Engine'],
        status: 'VERIFIED',
        projectId: 'billiards',
        projectRootDir: 'billiards',
        targetPath: 'billiards/src/hud.ts',
        targetPaths: ['billiards/src/hud.ts'],
        files: [
          {
            path: 'billiards/src/hud.ts',
            content:
              "import { stepPhysics } from './engine'\nexport function renderSpeed(v: number): string { return String(stepPhysics(v)) }\n",
          },
        ],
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
        projectId: 'billiards',
        name: 'Billiards',
        rootDir: 'billiards',
        sourceDirectory: 'src',
        testDirectory: 'tests',
        runtime: 'node',
        archetype: 'WEB_APP',
        frameworkTitle: 'TypeScript + Vite',
        hasUI: true,
        packageManager: 'pnpm',
        componentIds: ['Billiards.Types', 'Billiards.Engine', 'Billiards.Hud'],
        buildCmd: 'pnpm build',
        testCmd: 'pnpm test',
      },
    ],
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
    fileTaskSpecsByPath: {
      'billiards/src/engine.ts': {
        id_componente: 'Billiards.Engine',
        ruta_codigo: 'billiards/src/engine.ts',
        metodos_publicos: ['stepPhysics(v: number): number'],
        responsabilidad_e_invariantes: 'Debe avanzar la velocidad preservando el signo y aplicando fricción',
      },
      'billiards/src/hud.ts': {
        id_componente: 'Billiards.Hud',
        ruta_codigo: 'billiards/src/hud.ts',
        depends_on_files: ['billiards/src/engine.ts'],
        metodos_publicos: ['renderSpeed(v: number): string'],
        responsabilidad_e_invariantes: 'Formatear velocidad con unidad m/s',
      },
    },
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
  console.log('=== Test: Phase 5 Auto-Replanning to Phase 2 (DAG) & Phase 3 (Direct Per-File Wave) ===')
  setRequireLiveLlm(false)
  clearVirtualFiles()
  assert.equal(PHASE5_REPLAN_COMPONENT_THRESHOLD, 2)
  assert.equal(PHASE5_REPLAN_DEFECT_THRESHOLD, 3)

  // =========================================================================
  // 1. Replanificación Multi-Componente (Fase 5 -> Fase 2 en orden DAG -> Fase 3)
  // =========================================================================
  const multiState = makeMultiComponentState()
  multiState.technicalSpecArtifacts = {
    'Billiards.Engine': {
      componentId: 'Billiards.Engine',
      specFilePath: '.localloop/billiards/doc/fase-2-diseno-tecnico/Billiards.Engine.spec.json',
      specJson: {
        schemaVersion: '2.0',
        componentId: 'Billiards.Engine',
        projectId: 'billiards',
        projectRootDir: 'billiards',
        archStandard: 'CLEAN_ARCHITECTURE',
        dependsOnComponents: ['Billiards.Types'],
        summary: { purpose: 'Motor físico', approachName: 'Modular', invariants: ['Fricción'] },
        externalDependencies: [],
        files: [
          {
            path: 'billiards/src/engine.ts',
            kind: 'source',
            layer: 'domain',
            responsibility: 'stepPhysics con fricción',
            dependsOnFiles: [],
            imports: [],
            exports: [{ name: 'stepPhysics', kind: 'function', dataRole: 'service_or_logic', signature: 'export function stepPhysics(v: number): number' }],
            businessConstants: [],
          },
          {
            path: 'billiards/src/engine-utils.ts',
            kind: 'source',
            layer: 'domain',
            responsibility: 'Utilidades',
            dependsOnFiles: [],
            imports: [],
            exports: [{ name: 'clampSpeed', kind: 'function', dataRole: 'service_or_logic', signature: 'export function clampSpeed(v: number): number' }],
            businessConstants: [],
          },
        ],
      },
      fileInventory: [],
      updatedAt: new Date().toISOString(),
    },
    'Billiards.Hud': {
      componentId: 'Billiards.Hud',
      specFilePath: '.localloop/billiards/doc/fase-2-diseno-tecnico/Billiards.Hud.spec.json',
      specJson: {
        schemaVersion: '2.0',
        componentId: 'Billiards.Hud',
        projectId: 'billiards',
        projectRootDir: 'billiards',
        archStandard: 'CLEAN_ARCHITECTURE',
        dependsOnComponents: ['Billiards.Engine'],
        summary: { purpose: 'HUD', approachName: 'Modular', invariants: ['Formato m/s'] },
        externalDependencies: [],
        files: [
          {
            path: 'billiards/src/hud.ts',
            kind: 'source',
            layer: 'presentation',
            responsibility: 'Formatear velocidad',
            dependsOnFiles: ['billiards/src/engine.ts'],
            imports: [],
            exports: [{ name: 'renderSpeed', kind: 'function', dataRole: 'service_or_logic', signature: 'export function renderSpeed(v: number): string' }],
            businessConstants: [],
          },
        ],
      },
      fileInventory: [],
      updatedAt: new Date().toISOString(),
    },
  }
  multiState.businessApproval = {
    approved: false,
    stakeholderComments:
      'Requisito de negocio no cubierto: Billiards.Engine (billiards/src/engine.ts) debe aplicar fricción en stepPhysics y Billiards.Hud (billiards/src/hud.ts) debe mostrar la velocidad con sufijo " m/s".',
    evaluatedAt: new Date().toISOString(),
  }
  multiState.e2eEvidences = {
    allAssertionsPassed: false,
    error: 'Requisito de negocio E2E no cubierto en billiards/src/engine.ts y billiards/src/hud.ts',
    productionReadinessGate: {
      passed: false,
      usedTether: true,
      command: 'pnpm test',
      implicatedPaths: ['billiards/src/engine.ts', 'billiards/src/hud.ts'],
      diagnosticOutput:
        'billiards/src/engine.ts: stepPhysics devuelve 0 en lugar de aplicar fricción\n' +
        'billiards/src/hud.ts: renderSpeed omite el sufijo " m/s"',
      stages: [
        {
          stage: 'E2E Physics',
          ok: false,
          skipped: false,
          outputSummary: 'stepPhysics devolvió 0',
        },
        {
          stage: 'E2E HUD',
          ok: false,
          skipped: false,
          outputSummary: 'renderSpeed no incluye m/s',
        },
      ],
    },
  }

  for (const comp of Object.values(multiState.componentsGraph)) {
    for (const f of comp.files || []) {
      await writeWorkspaceFileDirect(f.path, f.content)
    }
  }

  const rca = deriveRcaFromEvidence(multiState)
  const scope = analyzePhase5DefectsScope({
    state: multiState,
    derivedRca: rca,
    stakeholderFeedback: '',
  })
  assert.deepEqual(
    scope.affectedComponentIds,
    ['Billiards.Engine', 'Billiards.Hud'],
    'Debe aislar solo los 2 componentes afectados respetando el orden topológico del DAG',
  )

  const p5Out = await node_phase5_resilience(multiState)
  assert.equal(
    p5Out.currentPhase,
    '2_TECHNICAL_DESIGN_GATE',
    'Con >= 2 componentes afectados, Fase 5 debe replanificar hacia Fase 2',
  )
  assert.equal(p5Out.phase5RemediationPlan?.strategy, 'replan_phase2_then_phase3')
  assert.equal(
    p5Out.componentsGraph?.['Billiards.Types']?.status,
    'VERIFIED',
    'El componente sano no afectado debe conservar estado VERIFIED',
  )
  assert.equal(p5Out.componentsGraph?.['Billiards.Engine']?.status, 'READY')
  assert.equal(p5Out.componentsGraph?.['Billiards.Hud']?.status, 'READY')

  let state: SDLCStateType = { ...multiState, ...p5Out }

  // Despachar componentes en Fase 2 vía scheduler + sub-agentes deterministas (sin depender de que el LLM primario invoque sub_agent)
  const repairedOrder: string[] = []
  setSubagentRunnerOverride(async ({ task, userPrompt }) => {
    const target = task.ruta_codigo || task.ruta_test || ''
    repairedOrder.push(target)
    if (target.endsWith('engine.ts')) {
      assert.ok(
        userPrompt.includes('stepPhysics'),
        'El sub-agente en recodificación limpia de Fase 2.3 debe recibir el contrato de stepPhysics',
      )
      return {
        sourceCode: 'export function stepPhysics(v: number): number { return v * 0.95 }\n',
      }
    }
    if (target.endsWith('engine-utils.ts')) {
      return {
        sourceCode: 'export function clampSpeed(v: number): number { return Math.min(10, v) }\n',
      }
    }
    if (target.endsWith('hud.ts')) {
      return {
        sourceCode:
          "import { stepPhysics } from './engine'\nexport function renderSpeed(v: number): string { return `${stepPhysics(v)} m/s` }\n",
      }
    }
    return { sourceCode: 'export const noop = true\n' }
  })

  try {
    // Paso DAG 1: Scheduler debe escoger Billiards.Engine (Billiards.Hud depende de él)
    const sched1 = await node_component_scheduler(state)
    assert.equal(sched1.activeComponentId, 'Billiards.Engine')
    state = { ...state, ...sched1 }

    const p2Engine = await node_phase2_implement_component(state)
    assert.equal(p2Engine.componentsGraph?.['Billiards.Engine']?.status, 'VERIFIED')
    // El fichero sano engine-utils.ts debe conservarse intacto tras la fusión quirúrgica
    const engineFiles = p2Engine.componentsGraph?.['Billiards.Engine']?.files || []
    assert.ok(
      engineFiles.some((f) => f.path.endsWith('engine-utils.ts')),
      'La remediación quirúrgica en Fase 2 NO debe perder ficheros sanos del mismo componente',
    )
    assert.ok(
      engineFiles.some((f) => f.path.endsWith('engine.ts') && f.content.includes('v * 0.95')),
      'engine.ts debe haberse modificado determinísticamente en Fase 2',
    )
    state = { ...state, ...p2Engine }

    // Paso DAG 2: Scheduler ahora escoge Billiards.Hud
    const sched2 = await node_component_scheduler(state)
    assert.equal(sched2.activeComponentId, 'Billiards.Hud')
    state = { ...state, ...sched2 }

    const p2Hud = await node_phase2_implement_component(state)
    assert.equal(p2Hud.componentsGraph?.['Billiards.Hud']?.status, 'VERIFIED')
    assert.equal(
      p2Hud.phase5RemediationPlan,
      null,
      'Al completar todos los componentes del plan de Fase 5, phase5RemediationPlan debe quedar limpio',
    )
    state = { ...state, ...p2Hud }

    // Paso DAG 3: Todos VERIFIED -> Scheduler avanza a Fase 3 QA Builder
    const sched3 = await node_component_scheduler(state)
    assert.equal(sched3.currentPhase, '3_COMPONENT_CONSTRUCTION')
    assert.equal(sched3.activeSkill, 'QA_Tester_Builder')
    assert.deepEqual(repairedOrder, [
      'billiards/src/engine.ts',
      'billiards/src/engine-utils.ts',
      'billiards/src/hud.ts',
    ])
  } finally {
    setSubagentRunnerOverride(null)
  }

  // =========================================================================
  // 2. Múltiples defectos en 1 componente (o Fase 5 sin ediciones) -> Replanificación Directa a Fase 3
  // =========================================================================
  clearVirtualFiles()
  const singleCompManyDefects: SDLCStateType = {
    ...makeMultiComponentState(),
    componentsGraph: {
      'Single.Core': {
        id: 'Single.Core',
        name: 'Single Core',
        description: 'Componente con 3 ficheros defectuosos',
        dependsOn: [],
        status: 'VERIFIED',
        projectId: 'billiards',
        projectRootDir: 'billiards',
        targetPath: 'billiards/src/a.ts',
        targetPaths: ['billiards/src/a.ts', 'billiards/src/b.ts', 'billiards/src/c.ts'],
        files: [
          { path: 'billiards/src/a.ts', content: 'export const A = "BROKEN"\n' },
          { path: 'billiards/src/b.ts', content: 'export const B = "BROKEN"\n' },
          { path: 'billiards/src/c.ts', content: 'export const C = "BROKEN"\n' },
        ],
      },
    },
    projects: [
      {
        projectId: 'billiards',
        name: 'Billiards',
        rootDir: 'billiards',
        sourceDirectory: 'src',
        testDirectory: 'tests',
        runtime: 'node',
        archetype: 'WEB_APP',
        frameworkTitle: 'TypeScript + Vite',
        hasUI: false,
        packageManager: 'pnpm',
        componentIds: ['Single.Core'],
        buildCmd: 'pnpm build',
        testCmd: 'pnpm test',
      },
    ],
    fileTaskSpecsByPath: {},
    qaBuildReport: {
      passed: false,
      cycleNumber: 1,
      executedAt: new Date().toISOString(),
      usedTether: true,
      summaryMarkdown: '3 errores en 3 ficheros',
      allImplicatedPaths: ['billiards/src/a.ts', 'billiards/src/b.ts', 'billiards/src/c.ts'],
      allErrors: [
        'billiards/src/a.ts: A debe valer "OK"',
        'billiards/src/b.ts: B debe valer "OK"',
        'billiards/src/c.ts: C debe valer "OK"',
      ],
      projects: [
        {
          projectId: 'billiards',
          projectName: 'Billiards',
          projectRootDir: 'billiards',
          installedDependencies: [],
          modifiedManifests: [],
          buildOk: false,
          buildOutputSummary: '3 errores',
          testsOk: false,
          testOutputSummary: 'Omitidos',
          implicatedPaths: ['billiards/src/a.ts', 'billiards/src/b.ts', 'billiards/src/c.ts'],
          errors: [
            'billiards/src/a.ts: A debe valer "OK"',
            'billiards/src/b.ts: B debe valer "OK"',
            'billiards/src/c.ts: C debe valer "OK"',
          ],
          errorsByFile: {
            'billiards/src/a.ts': ['A debe valer "OK"'],
            'billiards/src/b.ts': ['B debe valer "OK"'],
            'billiards/src/c.ts': ['C debe valer "OK"'],
          },
        },
      ],
    },
  }

  for (const f of singleCompManyDefects.componentsGraph['Single.Core'].files || []) {
    await writeWorkspaceFileDirect(f.path, f.content)
  }

  const p5Direct = await node_phase5_resilience(singleCompManyDefects)
  assert.equal(p5Direct.currentPhase, '3_COMPONENT_CONSTRUCTION')
  assert.equal(
    p5Direct.phase5RemediationPlan?.strategy,
    'direct_phase3_subagent_repair',
    'Con >= 3 ficheros/defectos en 1 componente, Fase 5 debe delegar una oleada directa de reparación a Fase 3',
  )
  assert.equal(
    Object.keys(p5Direct.phase5RemediationPlan?.fileDefectsByPath || {}).length,
    3,
  )

  const preWaveFixed: string[] = []
  setSubagentRunnerOverride(async ({ task }) => {
    const target = task.ruta_codigo || ''
    preWaveFixed.push(target)
    const sym = target.endsWith('a.ts') ? 'A' : target.endsWith('b.ts') ? 'B' : 'C'
    return {
      sourceCode: `export const ${sym} = "OK"\n`,
    }
  })

  setQaBuilderRunnerOverride(async ({ projectFiles }) => {
    const stillBroken = projectFiles.filter((f) => f.content.includes('BROKEN'))
    return {
      installedDependencies: [],
      modifiedManifests: [],
      buildCommand: 'pnpm build',
      buildOk: stillBroken.length === 0,
      buildOutput:
        stillBroken.length === 0
          ? 'Build OK'
          : stillBroken.map((f) => `${f.path}(1,1): error TS9999: Still broken`).join('\n'),
      testCommand: 'pnpm test',
      testsOk: stillBroken.length === 0,
      testOutput: stillBroken.length === 0 ? '3 passed' : 'Tests failed',
      usedTether: true,
    }
  })

  try {
    const qaAfterReplan = await node_phase3_qa_builder({
      ...singleCompManyDefects,
      ...p5Direct,
    })
    assert.equal(
      preWaveFixed.length,
      3,
      'Fase 3 debe ejecutar la oleada determinista de sub-agentes sobre los 3 ficheros antes del build',
    )
    assert.equal(
      qaAfterReplan.qaBuildReport?.passed,
      true,
      'Tras la oleada previa de Fase 5 -> Fase 3, el build y tests deben pasar a la primera sin bucle de solo identificación',
    )
    assert.equal(
      qaAfterReplan.phase5RemediationPlan,
      null,
      'Fase 3 debe limpiar phase5RemediationPlan al concluir',
    )
    assert.equal(
      qaAfterReplan.qaBuildReport?.projects[0]?.repairIterations?.[0]?.stage,
      'phase5_replan',
    )
    const diskA = await readWorkspaceFile('billiards/src/a.ts')
    assert.ok(diskA.content.includes('"OK"'))
  } finally {
    setSubagentRunnerOverride(null)
    setQaBuilderRunnerOverride(null)
  }

  // 5. Regresión Prueba 43: cuando comp.files está vacío y comp.targetPath es un placeholder
  //    obsoleto de Fase 1, analyzePhase5DefectsScope debe priorizar las rutas reales del
  //    .spec.json en technicalSpecArtifacts en lugar de propagar la ruta fantasma.
  {
    const baseState = makeMultiComponentState()
    const ghostTargetState: SDLCStateType = {
      ...baseState,
      componentsGraph: {
        'WorkBoardApp.Persistence': {
          id: 'WorkBoardApp.Persistence',
          name: 'WorkBoardApp.Persistence',
          projectId: 'work-board-app',
          description: 'Persistencia local',
          targetPath: 'work-board-app/src/WorkBoardApp.Persistence.ts', // Placeholder obsoleto de Fase 1
          files: [],
          dependsOn: [],
          status: 'FAILED',
        },
      },
      technicalSpecArtifacts: {
        'WorkBoardApp.Persistence': {
          componentId: 'WorkBoardApp.Persistence',
          specFilePath: '.localloop/work-board-app/doc/fase-2-diseno-tecnico/WorkBoardApp.Persistence.spec.json',
          specJson: {
            schemaVersion: '2.0',
            componentId: 'WorkBoardApp.Persistence',
            projectId: 'work-board-app',
            projectRootDir: 'work-board-app',
            archStandard: 'CLEAN_ARCHITECTURE',
            dependsOnComponents: [],
            summary: { purpose: 'Persistencia local', approachName: 'Adapter', invariants: [] },
            externalDependencies: [],
            files: [
              {
                path: 'work-board-app/src/persistence/persistence.types.ts',
                kind: 'types',
                layer: 'infrastructure',
                responsibility: 'Tipos de persistencia',
                dependsOnFiles: [],
                imports: [],
                exports: [],
                businessConstants: [],
              },
              {
                path: 'work-board-app/src/persistence/storage.adapter.ts',
                kind: 'source',
                layer: 'infrastructure',
                responsibility: 'Adaptador de almacenamiento',
                dependsOnFiles: ['work-board-app/src/persistence/persistence.types.ts'],
                imports: [],
                exports: [],
                businessConstants: [],
              },
              {
                path: 'work-board-app/tests/persistence/storage.adapter.test.ts',
                kind: 'test',
                layer: 'test',
                responsibility: 'Pruebas de persistencia',
                dependsOnFiles: ['work-board-app/src/persistence/storage.adapter.ts'],
                imports: [],
                exports: [],
                businessConstants: [],
              },
            ],
          },
          fileInventory: [],
          updatedAt: new Date().toISOString(),
        },
      },
      qaBuildReport: null,
      unitEvidences: {
        'WorkBoardApp.Persistence': {
          exito: false,
          error: 'Storage quota error unhandled',
          salida_estandar: '',
        },
      },
    }

    const ghostRca = deriveRcaFromEvidence(ghostTargetState)
    const scope = analyzePhase5DefectsScope({
      state: ghostTargetState,
      derivedRca: ghostRca,
      stakeholderFeedback: 'Falló la persistencia en WorkBoardApp.Persistence tras recargar.',
    })
    assert.ok(
      !scope.affectedFilePaths.includes('work-board-app/src/WorkBoardApp.Persistence.ts'),
      'analyzePhase5DefectsScope NO debe propagar el placeholder targetPath cuando existen ficheros reales en technicalSpecArtifacts',
    )
    assert.ok(
      scope.affectedFilePaths.includes('work-board-app/src/persistence/persistence.types.ts') ||
        scope.affectedFilePaths.includes('work-board-app/src/persistence/storage.adapter.ts'),
      'analyzePhase5DefectsScope debe resolver una ruta real del .spec.json del componente',
    )
    assert.ok(
      !Object.keys(scope.fileDefectsByPath).includes('work-board-app/src/WorkBoardApp.Persistence.ts'),
      'fileDefectsByPath no debe contener el placeholder fantasma de Fase 1',
    )
    assert.ok(
      !(scope.componentFilesMap['WorkBoardApp.Persistence'] || []).includes(
        'work-board-app/src/WorkBoardApp.Persistence.ts',
      ),
      'componentFilesMap no debe contener el placeholder fantasma de Fase 1',
    )
  }

  // =========================================================================
  // 6. Regresión Prueba 44: fallo de código/tests de Fase 3 en >= 2 componentes
  //    con contratos `.spec.json` ya aprobados NO debe reabrir Fase 2.1/2.2 en Ciclo #1;
  //    va directo a `direct_phase3_subagent_repair` incluyendo ficheros faltantes en disco
  //    (y escala a `replan_phase2_then_phase3` solo si persiste en Ciclo #2+).
  // =========================================================================
  {
    clearVirtualFiles()
    const codeOnlyState = makeMultiComponentState()
    // Engine tiene 2 ficheros en su .spec.json aprobado, pero `engine-missing.ts` falta en disco
    codeOnlyState.technicalSpecArtifacts = {
      'Billiards.Engine': {
        componentId: 'Billiards.Engine',
        specFilePath: '.localloop/billiards/doc/fase-2-diseno-tecnico/Billiards.Engine.spec.json',
        specJson: {
          schemaVersion: '2.0',
          componentId: 'Billiards.Engine',
          projectId: 'billiards',
          projectRootDir: 'billiards',
          archStandard: 'CLEAN_ARCHITECTURE',
          dependsOnComponents: ['Billiards.Types'],
          summary: { purpose: 'Motor', approachName: 'Modular', invariants: ['V >= 0'] },
          externalDependencies: [],
          files: [
            {
              path: 'billiards/src/engine-missing.ts',
              kind: 'source',
              layer: 'domain',
              responsibility: 'Módulo faltante en disco',
              dependsOnFiles: [],
              imports: [],
              exports: [],
              businessConstants: [],
            },
            {
              path: 'billiards/src/engine.ts',
              kind: 'source',
              layer: 'domain',
              responsibility: 'Motor',
              dependsOnFiles: ['billiards/src/engine-missing.ts'],
              imports: [],
              exports: [],
              businessConstants: [],
            },
          ],
        },
        fileInventory: [],
        updatedAt: new Date().toISOString(),
      },
      'Billiards.Hud': {
        componentId: 'Billiards.Hud',
        specFilePath: '.localloop/billiards/doc/fase-2-diseno-tecnico/Billiards.Hud.spec.json',
        specJson: {
          schemaVersion: '2.0',
          componentId: 'Billiards.Hud',
          projectId: 'billiards',
          projectRootDir: 'billiards',
          archStandard: 'CLEAN_ARCHITECTURE',
          dependsOnComponents: ['Billiards.Engine'],
          summary: { purpose: 'HUD', approachName: 'Modular', invariants: ['Formateo m/s'] },
          externalDependencies: [],
          files: [
            {
              path: 'billiards/src/hud.ts',
              kind: 'source',
              layer: 'presentation',
              responsibility: 'HUD',
              dependsOnFiles: ['billiards/src/engine.ts'],
              imports: [],
              exports: [],
              businessConstants: [],
            },
          ],
        },
        fileInventory: [],
        updatedAt: new Date().toISOString(),
      },
    }
    codeOnlyState.qaBuildReport = {
      passed: false,
      usedTether: true,
      executedAt: new Date().toISOString(),
      cycleNumber: 1,
      stagnated: false,
      allImplicatedPaths: ['billiards/src/engine.ts', 'billiards/src/hud.ts'],
      projects: [
        {
          projectId: 'billiards',
          projectName: 'Billiards',
          projectRootDir: 'billiards',
          usedTether: true,
          buildOk: false,
          testsOk: false,
          buildOutput: 'TS2307: Cannot find module ./engine-missing in billiards/src/engine.ts',
          testOutput: 'billiards/src/hud.ts failed assertion',
          installedDependencies: [],
          implicatedPaths: ['billiards/src/engine.ts', 'billiards/src/hud.ts'],
          errorsByFile: {
            'billiards/src/engine.ts': ['TS2307: Cannot find module ./engine-missing'],
            'billiards/src/hud.ts': ['Expected "5 m/s", got "5"'],
          },
          repairIterations: [],
          stagnated: false,
        },
      ],
    }

    const cycle1Out = await node_phase5_resilience(codeOnlyState)
    assert.equal(
      cycle1Out.phase5RemediationPlan?.strategy,
      'direct_phase3_subagent_repair',
      'Ciclo #1 de fallo de código/tests Fase 3 con .spec.json aprobados debe ir directo a Fase 3 sin reabrir Fase 2.1/2.2',
    )
    assert.equal(cycle1Out.currentPhase, '3_COMPONENT_CONSTRUCTION')
    assert.ok(
      cycle1Out.phase5RemediationPlan?.affectedFilePaths.includes('billiards/src/engine-missing.ts'),
      'Debe detectar e incluir automáticamente el fichero faltante del .spec.json aprobado en el plan de Fase 3',
    )
    assert.equal(
      cycle1Out.phase5RemediationPlan?.affectedFilePaths[0],
      'billiards/src/engine-missing.ts',
      'El fichero faltante upstream debe ir primero en orden topológico',
    )

    // En Ciclo #2+, sigue siendo un fallo técnico de Fase 3 SIN déficit de negocio de Fase 4:
    // el diseño cerrado de Fase 2.1/2.2 es INMUTABLE y NUNCA se reabre automáticamente.
    const cycle2Out = await node_phase5_resilience({
      ...codeOnlyState,
      phase5RcaCycles: 1,
    })
    assert.equal(
      cycle2Out.phase5RemediationPlan?.strategy,
      'direct_phase3_subagent_repair',
      'En Ciclo #2+, un fallo de código de Fase 3 NUNCA debe reabrir Fase 2.1/2.2 (inmutabilidad de diseño)',
    )
    assert.equal(cycle2Out.currentPhase, '3_COMPONENT_CONSTRUCTION')
    assert.notEqual(cycle2Out.componentsGraph?.['Billiards.Engine']?.status, 'READY')
    assert.notEqual(cycle2Out.componentsGraph?.['Billiards.Hud']?.status, 'READY')

    // Verificar trazabilidad en vivo de entrada y decisiones de Fase 5 en disco
    const phase5DebugMd = getVirtualFile(
      '.localloop/billiards/doc/fase-5-resiliencia/debug/remediacion-fase-5.debug.md',
    )
    assert.ok(
      phase5DebugMd &&
        phase5DebugMd.includes('Entrada a Fase 5 — Origen: PHASE_3_QA_BUILD_FAILURE') &&
        phase5DebugMd.includes('Estrategia: `direct_phase3_subagent_repair`') &&
        phase5DebugMd.includes('Autorización cambio de diseño (solo Fase 4 negocio):** `false`'),
      'debug/remediacion-fase-5.debug.md debe registrar la inmutabilidad del diseño ante fallos de Fase 3',
    )
    const c1Json = JSON.parse(
      getVirtualFile('.localloop/billiards/doc/fase-5-resiliencia/debug/fase-5-ciclo-1.json') || '{}',
    )
    const c2Json = JSON.parse(
      getVirtualFile('.localloop/billiards/doc/fase-5-resiliencia/debug/fase-5-ciclo-2.json') || '{}',
    )
    assert.equal(c1Json.triggerSource, 'PHASE_3_QA_BUILD_FAILURE')
    assert.equal(c1Json.decision?.strategy, 'direct_phase3_subagent_repair')
    assert.equal(c2Json.decision?.strategy, 'direct_phase3_subagent_repair')
    assert.equal(c2Json.initialRoutingGates?.designChangeAuthorized, false)
  }

  // =========================================================================
  // 7. Inmutabilidad del diseño ante fallos de Fase 2.3 (sin déficit de negocio Fase 4):
  //    - deriveRcaFromEvidence propaga los errores reales de Fase 2.3.
  //    - Ni en Ciclo #1 ni en Ciclo #2 Fase 5 puede reabrir Fase 2.1 ni poner status = READY.
  //    - En contraste, ante un rechazo de negocio en Fase 4 (1 o N componentes), Fase 5 SÍ
  //      autoriza replan_phase2_then_phase3 con requiresCleanSlateRebuild=true.
  // =========================================================================
  {
    clearVirtualFiles()
    const baseState = makeMultiComponentState()
    const p23State: SDLCStateType = {
      ...baseState,
      qaBuildReport: null,
      e2eEvidences: null,
      businessApproval: null,
      phase5RcaCycles: 0,
      // Simular mensaje inicial de Fase 0 en el historial: NO debe interpretarse como rechazo de stakeholder
      messages: [
        {
          role: 'user',
          content: 'Crea una aplicación web de billar kawaii con física 2D, audio sintetizado y pruebas unitarias.',
        },
      ],
      componentsGraph: {
        'Billiards.Engine': {
          ...baseState.componentsGraph['Billiards.Engine'],
          dependsOn: [],
          status: 'FAILED',
          files: [{ path: 'billiards/src/engine.ts', content: 'export const x = 1\n' }],
          lastBuildFailureReasons: [
            'Sub-agente fallido (billiards/src/engine-missing.ts): Error de auditoría en RackLayout',
          ],
          lastBuildErrorsByFile: {
            'billiards/src/engine-missing.ts': ['Error de auditoría en RackLayout'],
          },
        },
        'Billiards.Hud': {
          ...baseState.componentsGraph['Billiards.Hud'],
          dependsOn: [],
          status: 'FAILED',
          files: [{ path: 'billiards/src/hud.ts', content: 'export const h = 1\n' }],
          lastBuildFailureReasons: ['checkCommand (tsc --noEmit) falló en billiards/src/hud.ts'],
          lastBuildErrorsByFile: {
            'billiards/src/hud.ts': ['TS2339: Property formatScore does not exist'],
          },
        },
        'Billiards.Stage': {
          id: 'Billiards.Stage',
          name: 'Stage',
          description: 'Escena principal',
          dependsOn: ['Billiards.Engine', 'Billiards.Hud'],
          status: 'DESIGN_APPROVED',
          projectId: 'billiards',
          projectRootDir: 'billiards',
          files: [],
        },
      },
      technicalSpecArtifacts: {
        'Billiards.Engine': {
          componentId: 'Billiards.Engine',
          specFilePath: '.localloop/billiards/doc/fase-2-diseno-tecnico/Billiards.Engine.spec.json',
          specJson: {
            schemaVersion: '2.0',
            componentId: 'Billiards.Engine',
            projectId: 'billiards',
            projectRootDir: 'billiards',
            archStandard: 'CLEAN_ARCHITECTURE',
            dependsOnComponents: [],
            summary: { purpose: 'Motor', approachName: 'Modular', invariants: [] },
            externalDependencies: [],
            files: [
              {
                path: 'billiards/src/engine-missing.ts',
                kind: 'types',
                layer: 'domain',
                responsibility: 'Tipos faltantes',
                dependsOnFiles: [],
                imports: [],
                exports: [],
                businessConstants: [],
              },
              {
                path: 'billiards/src/engine.ts',
                kind: 'source',
                layer: 'domain',
                responsibility: 'Motor',
                dependsOnFiles: ['billiards/src/engine-missing.ts'],
                imports: [],
                exports: [],
                businessConstants: [],
              },
            ],
          },
          fileInventory: [],
          updatedAt: new Date().toISOString(),
        },
        'Billiards.Hud': {
          componentId: 'Billiards.Hud',
          specFilePath: '.localloop/billiards/doc/fase-2-diseno-tecnico/Billiards.Hud.spec.json',
          specJson: {
            schemaVersion: '2.0',
            componentId: 'Billiards.Hud',
            projectId: 'billiards',
            projectRootDir: 'billiards',
            archStandard: 'CLEAN_ARCHITECTURE',
            dependsOnComponents: [],
            summary: { purpose: 'HUD', approachName: 'Modular', invariants: [] },
            externalDependencies: [],
            files: [
              {
                path: 'billiards/src/hud.ts',
                kind: 'source',
                layer: 'presentation',
                responsibility: 'HUD',
                dependsOnFiles: [],
                imports: [],
                exports: [],
                businessConstants: [],
              },
            ],
          },
          fileInventory: [],
          updatedAt: new Date().toISOString(),
        },
      },
    }

    // 7a. deriveRcaFromEvidence usa los errores reales de Fase 2.3 (nunca "Aserción técnica no superada")
    const p23Rca = deriveRcaFromEvidence(p23State)
    assert.ok(
      !p23Rca.failureSummary.includes('Aserción técnica no superada'),
      `deriveRcaFromEvidence NO debe caer en "Aserción técnica no superada" cuando existen errores de Fase 2.3: ${p23Rca.failureSummary}`,
    )
    assert.ok(
      p23Rca.failureSummary.includes('RackLayout') || p23Rca.detail.includes('TS2339'),
      'deriveRcaFromEvidence debe propagar los errores reales de Fase 2.3',
    )

    // 7b. Ciclo #1 y Ciclo #2 desde Fase 2.3 (sin déficit de negocio Fase 4) -> NUNCA reabre Fase 2.1 (READY)
    const p23Cycle1 = await node_phase5_resilience(p23State)
    assert.notEqual(
      p23Cycle1.phase5RemediationPlan?.strategy,
      'replan_phase2_then_phase3',
      'Ciclo #1 de fallo técnico de Fase 2.3 NUNCA debe reabrir Fase 2.1/2.2',
    )
    assert.notEqual(p23Cycle1.componentsGraph?.['Billiards.Engine']?.status, 'READY')
    assert.notEqual(p23Cycle1.componentsGraph?.['Billiards.Hud']?.status, 'READY')

    const p23Cycle2 = await node_phase5_resilience({
      ...p23State,
      phase5RcaCycles: 1,
    })
    assert.notEqual(
      p23Cycle2.phase5RemediationPlan?.strategy,
      'replan_phase2_then_phase3',
      'Ni siquiera en Ciclo #2+ un fallo técnico de Fase 2.3 puede reabrir Fase 2.1/2.2',
    )
    assert.notEqual(p23Cycle2.componentsGraph?.['Billiards.Engine']?.status, 'READY')

    // 7c. Contraste positivo: rechazo de negocio en Fase 4 sobre 1 solo componente SÍ autoriza nueva línea base
    const p4BizGapState: SDLCStateType = {
      ...baseState,
      currentPhase: '4_E2E_BUSINESS_AUDIT',
      qaBuildReport: {
        passed: true,
        cycleNumber: 1,
        executedAt: new Date().toISOString(),
        usedTether: true,
        summaryMarkdown: 'OK',
        projects: [],
        allImplicatedPaths: [],
        allErrors: [],
      },
      businessApproval: {
        approved: false,
        stakeholderComments:
          'Falta requisito de negocio en Billiards.Hud: debe mostrar también el contador de bolas entroneradas por jugador.',
        evaluatedAt: new Date().toISOString(),
      },
    }
    const p4BizRes = await node_phase5_resilience(p4BizGapState)
    assert.equal(
      p4BizRes.phase5RemediationPlan?.strategy,
      'replan_phase2_then_phase3',
      'Un déficit de cobertura de negocio en Fase 4 (incluso sobre 1 solo componente) SÍ autoriza nueva línea base acotada (2.1 -> 2.2 -> Clean Slate -> 2.3)',
    )
    assert.equal(p4BizRes.currentPhase, '2_TECHNICAL_DESIGN_GATE')
    assert.equal(p4BizRes.componentsGraph?.['Billiards.Hud']?.status, 'READY')
    assert.equal(p4BizRes.componentsGraph?.['Billiards.Engine']?.status, 'VERIFIED')
    assert.equal(
      p4BizRes.phase5RemediationPlan?.componentTasks?.['Billiards.Hud']?.requiresCleanSlateRebuild,
      true,
      'La nueva línea base debe exigir recodificación limpia completa (requiresCleanSlateRebuild: true)',
    )
  }

  console.log('ALL PHASE 5 AUTO-REPLANNING TESTS PASSED!')
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err)
  process.exit(1)
})
