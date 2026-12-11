import assert from 'node:assert/strict'
import {
  ComponentSubagentPool,
  evaluateFileWritePolicy,
  node_phase3_qa_builder,
  node_phase4_business_compile,
  node_phase4_manual_resolution_hitl,
  node_phase5_resilience,
  setQaBuilderRunnerOverride,
  setSubagentRunnerOverride,
} from '../src/agent/sdlc'
import { MAX_PHASE5_RCA_CYCLES, type SDLCStateType } from '../src/agent/sdlc-state'
import { setRequireLiveLlm } from '../src/agent/sdlc/execution/llm-phase-streamer'
import {
  clearVirtualFiles,
  readWorkspaceFile,
  writeWorkspaceFileDirect,
} from '../src/fs/workspace-fs'

function makeBaseState(): SDLCStateType {
  return {
    sessionId: 202,
    threadId: 'thread-qa-rca-loop',
    workspacePath: '/tmp/ws-qa',
    currentPhase: '3_COMPONENT_CONSTRUCTION',
    activeSkill: 'QA_Tester_Builder',
    discoveryCompleted: true,
    discoveryInputValid: true,
    useCases: [
      {
        id: 'UC-1',
        title: 'Procesar cola Redis',
        actor: 'Worker',
        happyPath: ['Conectar Redis', 'Procesar tarea'],
        exceptions: ['Timeout'],
        expectedBusinessOutcome: 'Tareas procesadas',
        acceptanceCriteriaGherkin: 'Given Redis When proceso Then OK',
      },
    ],
    marketArchStandard: 'Clean Architecture',
    phase0Data: null,
    designDocument: null,
    mcpServerConfig: null,
    enterpriseLandscape: null,
    componentsGraph: {
      'RedisWorker.Client': {
        id: 'RedisWorker.Client',
        name: 'Redis Client',
        description: 'Cliente Python para Redis',
        dependsOn: [],
        status: 'VERIFIED',
        projectId: 'redis-worker',
        projectRootDir: 'redis-worker',
        targetPath: 'redis-worker/src/redis_client.py',
        targetPaths: ['redis-worker/src/redis_client.py', 'redis-worker/tests/test_redis_client.py'],
        files: [
          {
            path: 'redis-worker/src/redis_client.py',
            content: 'import redis\n\ndef ping_redis() -> bool:\n    return False\n',
          },
          {
            path: 'redis-worker/tests/test_redis_client.py',
            content: 'from src.redis_client import ping_redis\n\ndef test_ping():\n    assert ping_redis() is True\n',
          },
        ],
      },
    },
    projectPlan: { milestones: [], backlog: [] },
    frameworkConfig: {
      framework: 'Python 3.12',
      runtime: 'python',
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
        projectId: 'redis-worker',
        name: 'RedisWorker',
        rootDir: 'redis-worker',
        runtime: 'python',
        archetype: 'WORKER_SERVICE',
        frameworkTitle: 'Python 3.12',
        hasUI: false,
        packageManager: 'pip',
        componentIds: ['RedisWorker.Client'],
        buildCmd: 'python -m compileall src',
        testCmd: 'pytest',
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
  console.log('=== Test: Phase 3 QA Tester & Builder + Phase 4 (3 Paths) + Phase 5 RCA (2 Cycles -> Manual HITL) ===')
  setRequireLiveLlm(false)
  clearVirtualFiles()
  assert.equal(MAX_PHASE5_RCA_CYCLES, 2, 'El máximo de ciclos Fase 4 -> Fase 5 -> Fase 3 debe ser 2')

  // 1. Verificar guardrail QA_BUILD_MANIFESTS_ONLY en Fase 3:
  //    PERMITIDO modificar requirements.txt / package.json / pyproject.toml / go.mod
  //    PROHIBIDO modificar ficheros fuente o pruebas unitarias
  const allowReq = evaluateFileWritePolicy({
    roleId: 'QA_Tester_Builder',
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    path: 'redis-worker/requirements.txt',
  })
  assert.equal(allowReq.allowed, true, 'Fase 3 debe poder modificar requirements.txt para añadir dependencias')

  const allowPkg = evaluateFileWritePolicy({
    roleId: 'QA_Tester_Builder',
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    path: 'app/package.json',
  })
  assert.equal(allowPkg.allowed, true, 'Fase 3 debe poder modificar package.json')

  const blockSrc = evaluateFileWritePolicy({
    roleId: 'QA_Tester_Builder',
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    path: 'redis-worker/src/redis_client.py',
  })
  assert.equal(blockSrc.allowed, false, 'Fase 3 NUNCA puede modificar ficheros fuente de la aplicación')

  const blockTest = evaluateFileWritePolicy({
    roleId: 'QA_Tester_Builder',
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    path: 'redis-worker/tests/test_redis_client.py',
  })
  assert.equal(blockTest.allowed, false, 'Fase 3 NUNCA puede modificar ficheros de pruebas unitarias')

  // 2. Verificar modo `fix` de `sub_agent` (Fase 5): lee automáticamente el archivo actual de disco y aplica el fix
  await writeWorkspaceFileDirect(
    'redis-worker/src/redis_client.py',
    'import redis\n\ndef ping_redis() -> bool:\n    return False\n',
  )
  let capturedFixUserPrompt = ''
  setSubagentRunnerOverride(async ({ userPrompt }) => {
    capturedFixUserPrompt = userPrompt
    return {
      sourceCode: 'import redis\n\ndef ping_redis() -> bool:\n    return True\n',
    }
  })
  try {
    const fixPool = new ComponentSubagentPool({
      projectRootDir: 'redis-worker',
      defaultMode: 'fix',
    })
    fixPool.enqueue({
      id_componente: 'RedisWorker.Client',
      mode: 'fix',
      ruta_codigo: 'src/redis_client.py',
      errores_a_corregir: 'AssertionError: assert False is True in test_ping',
      instrucciones_reparacion: 'Hacer que ping_redis retorne True',
    })
    const waitRes = await fixPool.waitForWorking('RedisWorker.Client', 2000)
    assert.equal(waitRes.pending, 0)
    assert.ok(
      capturedFixUserPrompt.includes('CONTENIDO ACTUAL DE redis-worker/src/redis_client.py') &&
        capturedFixUserPrompt.includes('return False'),
      'En modo fix, el harness debe inyectar automáticamente el contenido actual del fichero desde disco',
    )
    const fixedOnDisk = await readWorkspaceFile('redis-worker/src/redis_client.py')
    assert.ok(fixedOnDisk.content.includes('return True'))
  } finally {
    setSubagentRunnerOverride(null)
  }

  // 3. Probar ciclo completo Fase 3 (FALLO) -> Fase 4 (Camino 2 -> Fase 5, ciclo 1) -> Fase 5 -> Fase 3 (FALLO) -> Fase 4 (Camino 2 -> Fase 5, ciclo 2) -> Fase 3 (FALLO) -> Fase 4 (Camino 3 -> HITL Manual) -> Reanudación -> Fase 3 (VERDE) -> Fase 4 (Camino 1 -> HITL cierre)
  let qaCallIndex = 0
  setQaBuilderRunnerOverride(async ({ missingDependencies }) => {
    qaCallIndex++
    // Llamadas 1, 2 y 3 fallan en tests unitarios (instalando `redis` en llamada 1)
    if (qaCallIndex <= 3) {
      return {
        installedDependencies: qaCallIndex === 1 ? missingDependencies : [],
        modifiedManifests: qaCallIndex === 1 ? ['redis-worker/requirements.txt'] : [],
        buildCommand: 'python -m compileall src',
        buildOk: true,
        buildOutput: 'Compiled OK',
        testCommand: 'pytest',
        testsOk: false,
        testOutput: 'FAILED redis-worker/tests/test_redis_client.py::test_ping - AssertionError',
        implicatedPaths: ['redis-worker/src/redis_client.py', 'redis-worker/tests/test_redis_client.py'],
        errors: ['FAILED redis-worker/tests/test_redis_client.py::test_ping'],
        usedTether: true,
      }
    }
    // Llamada 4 (tras resolución manual HITL) pasa en verde
    return {
      installedDependencies: [],
      modifiedManifests: [],
      buildCommand: 'python -m compileall src',
      buildOk: true,
      buildOutput: 'Compiled OK',
      testCommand: 'pytest',
      testsOk: true,
      testOutput: '1 passed in 0.12s',
      coveragePercent: 95,
      coverageOk: true,
      usedTether: true,
    }
  })

  try {
    let state = makeBaseState()

    // --- CICLO 1 ---
    const qa1 = await node_phase3_qa_builder(state)
    assert.equal(qa1.qaBuildReport?.passed, false)
    assert.ok(qa1.qaBuildReport?.projects[0].installedDependencies.includes('redis'))
    assert.equal(qa1.currentPhase, '4_E2E_BUSINESS_AUDIT')
    state = { ...state, ...qa1 }

    // Fase 4 evalúa informe (phase5RcaCycles = 0 < 2) -> Camino 2: reconduce a Fase 5
    const p4_1 = await node_phase4_business_compile(state)
    assert.equal(p4_1.currentPhase, '5_STRATEGIC_RESILIENCE')
    assert.equal(p4_1.pendingManualResolutionHitl, null)
    state = { ...state, ...p4_1 }

    // Fase 5 RCA (ciclo 1) -> incrementa phase5RcaCycles a 1 y retorna a Fase 3 QA Builder
    const p5_1 = await node_phase5_resilience(state)
    assert.equal(p5_1.phase5RcaCycles, 1)
    assert.equal(p5_1.currentPhase, '3_COMPONENT_CONSTRUCTION')
    assert.equal(p5_1.activeSkill, 'QA_Tester_Builder')
    state = { ...state, ...p5_1 }

    // --- CICLO 2 ---
    const qa2 = await node_phase3_qa_builder(state)
    assert.equal(qa2.qaBuildReport?.passed, false)
    state = { ...state, ...qa2 }

    // Fase 4 evalúa informe (phase5RcaCycles = 1 < 2) -> Camino 2: reconduce a Fase 5
    const p4_2 = await node_phase4_business_compile(state)
    assert.equal(p4_2.currentPhase, '5_STRATEGIC_RESILIENCE')
    state = { ...state, ...p4_2 }

    // Fase 5 RCA (ciclo 2) -> incrementa phase5RcaCycles a 2 y retorna a Fase 3 QA Builder
    const p5_2 = await node_phase5_resilience(state)
    assert.equal(p5_2.phase5RcaCycles, 2)
    assert.equal(p5_2.currentPhase, '3_COMPONENT_CONSTRUCTION')
    state = { ...state, ...p5_2 }

    // --- TRAS 2 CICLOS FALLIDOS -> CAMINO 3: HITL RESOLUCIÓN MANUAL ---
    const qa3 = await node_phase3_qa_builder(state)
    assert.equal(qa3.qaBuildReport?.passed, false)
    state = { ...state, ...qa3 }

    const p4_3 = await node_phase4_business_compile(state)
    assert.equal(p4_3.currentPhase, '4_E2E_BUSINESS_AUDIT')
    assert.ok(
      p4_3.pendingManualResolutionHitl,
      'Tras agotar 2 ciclos de Fase 5 con errores persistentes debe entrar en HITL de resolución manual',
    )
    assert.equal(p4_3.pendingManualResolutionHitl!.cyclesExhausted, 2)
    assert.equal(p4_3.pendingManualResolutionHitl!.maxCycles, 2)
    state = { ...state, ...p4_3 }

    // Usuario resuelve manualmente y confirma -> vuelve a Fase 3 QA Builder con contador reseteado
    const manualDone = await node_phase4_manual_resolution_hitl({
      ...state,
      manualResolutionHitlResponse: {
        resolvedByUser: true,
        userNotes: 'Corregido manualmente redis_client.py en local',
        submittedAt: new Date().toISOString(),
      },
    })
    assert.equal(manualDone.pendingManualResolutionHitl, null)
    assert.equal(manualDone.phase5RcaCycles, 0)
    assert.equal(manualDone.currentPhase, '3_COMPONENT_CONSTRUCTION')
    state = { ...state, ...manualDone }

    // --- REVALIDACIÓN EN VERDE -> CAMINO 1: HITL APROBACIÓN FORMAL DE NEGOCIO ---
    const qa4 = await node_phase3_qa_builder(state)
    assert.equal(qa4.qaBuildReport?.passed, true)
    state = { ...state, ...qa4 }

    const p4_4 = await node_phase4_business_compile(state)
    assert.equal(p4_4.currentPhase, '4_E2E_BUSINESS_AUDIT')
    assert.equal(p4_4.pendingManualResolutionHitl ?? null, null)
    assert.ok(
      p4_4.messages?.some((m) => String(m.content).includes('Aprobación Formal de Negocio')),
      'Con informe QA verde debe entrar en HITL formal de cierre (Camino 1)',
    )
  } finally {
    setQaBuilderRunnerOverride(null)
  }

  console.log('✅ phase3-qa-builder-and-phase5-rca-loop.test.ts PASSED')
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err)
  process.exit(1)
})
