import assert from 'node:assert/strict'
import {
  ComponentSubagentPool,
  findConsumerImportedSymbols,
  node_phase3_qa_builder,
  node_phase4_manual_resolution_hitl,
  parseBuildAndTestErrorsByFile,
  setQaBuilderRunnerOverride,
  setQaDiagnosticsClassifierOverride,
  setSubagentRunnerOverride,
  validateGeneratedSubagentCode,
} from '../src/agent/sdlc'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { setRequireLiveLlm } from '../src/agent/sdlc/execution/llm-phase-streamer'
import {
  clearVirtualFiles,
  readWorkspaceFile,
  writeWorkspaceFileDirect,
} from '../src/fs/workspace-fs'
import {
  clearMcpCapabilityCache,
  clearTetherActiveSessions,
} from '../src/mcp/mcp-client'
import { addMcpServer, deleteMcpServer, listMcpServers } from '../src/memory/app-db'

function makeState(): SDLCStateType {
  return {
    sessionId: 404,
    threadId: 'thread-phase3-iterative-repair',
    workspacePath: 'C:/Users/alvar/Documents/PrecisionBilliards',
    currentPhase: '3_COMPONENT_CONSTRUCTION',
    activeSkill: 'QA_Tester_Builder',
    discoveryCompleted: true,
    discoveryInputValid: true,
    useCases: [
      {
        id: 'UC-1',
        title: 'Ejecutar tiro de billar',
        actor: 'Jugador',
        happyPath: ['Apuntar', 'Disparar'],
        exceptions: [],
        expectedBusinessOutcome: 'Física aplicada',
        acceptanceCriteriaGherkin: 'Given bola When disparo Then movimiento',
      },
    ],
    marketArchStandard: 'Clean Architecture',
    phase0Data: null,
    designDocument: null,
    mcpServerConfig: null,
    enterpriseLandscape: null,
    componentsGraph: {
      'PrecisionBilliards.PhysicsCore': {
        id: 'PrecisionBilliards.PhysicsCore',
        name: 'PhysicsCore',
        description: 'Motor físico de colisiones',
        dependsOn: [],
        status: 'VERIFIED',
        projectId: 'precision-billiards',
        projectRootDir: 'precision-billiards',
        targetPath: 'precision-billiards/src/physics.ts',
        targetPaths: ['precision-billiards/src/physics.ts', 'precision-billiards/tests/physics.test.ts'],
        files: [
          {
            path: 'precision-billiards/src/physics.ts',
            content: 'export function computeVelocity(v: number): number { return v * 0.99 }\n',
          },
          {
            path: 'precision-billiards/tests/physics.test.ts',
            content:
              "import { describe, it, expect } from 'vitest'\nimport { computeVelocity } from '../src/physics'\ndescribe('physics', () => { it('works', () => { expect(computeVelocity(10)).toBe(9.9) }) })\n",
          },
        ],
      },
      'PrecisionBilliards.TableScene': {
        id: 'PrecisionBilliards.TableScene',
        name: 'TableScene',
        description: 'Escena principal de mesa',
        dependsOn: ['PrecisionBilliards.PhysicsCore'],
        status: 'VERIFIED',
        projectId: 'precision-billiards',
        projectRootDir: 'precision-billiards',
        targetPath: 'precision-billiards/src/tableScene.ts',
        targetPaths: ['precision-billiards/src/tableScene.ts'],
        files: [
          {
            path: 'precision-billiards/src/tableScene.ts',
            content:
              "import { computeVelocity } from './physics'\nexport function stepTable(v: number): number { return computeVelocity(v) }\n",
          },
        ],
      },
    },
    fileTaskSpecsByPath: {
      'precision-billiards/src/physics.ts': {
        id_componente: 'PrecisionBilliards.PhysicsCore',
        ruta_codigo: 'precision-billiards/src/physics.ts',
        interfaces_exportadas: ['computeVelocity(v: number): number'],
        metodos_publicos: ['computeVelocity'],
        responsabilidad_e_invariantes:
          'Aplicar rozamiento determinista sobre la velocidad de la bola preservando computeVelocity.',
      },
      'precision-billiards/src/tableScene.ts': {
        id_componente: 'PrecisionBilliards.TableScene',
        ruta_codigo: 'precision-billiards/src/tableScene.ts',
        depends_on_files: ['precision-billiards/src/physics.ts'],
        interfaces_exportadas: ['stepTable(v: number): number'],
        metodos_publicos: ['stepTable'],
        responsabilidad_e_invariantes: 'Actualizar la escena de la mesa delegando velocidad en PhysicsCore.',
      },
      'precision-billiards/tests/physics.test.ts': {
        id_componente: 'PrecisionBilliards.PhysicsCore',
        ruta_test: 'precision-billiards/tests/physics.test.ts',
        depends_on_files: ['precision-billiards/src/physics.ts'],
        casos_prueba_clave: ['computeVelocity aplica fricción 0.99 correctamente'],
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
        projectId: 'precision-billiards',
        name: 'PrecisionBilliards',
        rootDir: 'precision-billiards',
        sourceDirectory: 'src',
        testDirectory: 'tests',
        runtime: 'node',
        archetype: 'WEB_APP',
        frameworkTitle: 'TypeScript + Vite',
        hasUI: true,
        packageManager: 'pnpm',
        interpreter: 'powershell',
        componentIds: ['PrecisionBilliards.PhysicsCore', 'PrecisionBilliards.TableScene'],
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
  console.log('=== Test: Phase 3 Iterative Per-File Sub-Agent Repair, Anti-Deletion & Tether Shell ===')
  setRequireLiveLlm(false)
  clearVirtualFiles()

  // ---------------------------------------------------------------------------
  // 1. Parser determinista de errores por fichero (tsc con ANSI, Vitest y errores globales)
  // ---------------------------------------------------------------------------
  const knownPaths = [
    'precision-billiards/src/physics.ts',
    'precision-billiards/src/tableScene.ts',
    'precision-billiards/tests/physics.test.ts',
  ]

  const tsParsed = parseBuildAndTestErrorsByFile({
    stage: 'build',
    output: [
      '\x1B[31msrc/physics.ts(1,45): error TS2322: Type "string" is not assignable to type "number".\x1B[0m',
      'src/tableScene.ts:2:55 - error TS2554: Expected 1 arguments, but got 2.',
      '  Argument mismatch detail.',
    ].join('\n'),
    knownPaths,
    projectRootDir: 'precision-billiards',
  })
  assert.equal(tsParsed.totalErrorCount, 2)
  assert.equal(Object.keys(tsParsed.errorsByFile).length, 2)
  assert.ok(tsParsed.errorsByFile['precision-billiards/src/physics.ts']?.[0].includes('TS2322'))
  assert.ok(tsParsed.errorsByFile['precision-billiards/src/tableScene.ts']?.[0].includes('TS2554'))

  const vitestParsed = parseBuildAndTestErrorsByFile({
    stage: 'tests',
    output: [
      'FAIL  tests/physics.test.ts > physics > works',
      'AssertionError: expected 10 to be 9.9',
      '❯ tests/physics.test.ts:3:42',
      'Tests  1 failed | 4 passed (5)',
    ].join('\n'),
    knownPaths,
    projectRootDir: 'precision-billiards',
  })
  assert.equal(vitestParsed.testsFailed, 1)
  assert.equal(vitestParsed.testsPassed, 4)
  assert.equal(vitestParsed.testsTotal, 5)
  assert.equal(vitestParsed.totalErrorCount, 1)
  assert.ok(vitestParsed.errorsByFile['precision-billiards/tests/physics.test.ts']?.length)

  const envParsed = parseBuildAndTestErrorsByFile({
    stage: 'build',
    output: '"Push-Location" no se reconoce como un comando interno o externo, programa o archivo por lotes ejecutable.',
    knownPaths,
    projectRootDir: 'precision-billiards',
  })
  assert.equal(Object.keys(envParsed.errorsByFile).length, 0, 'Un error de shell/entorno no debe atribuirse a ficheros fuente')
  assert.ok(envParsed.globalErrors.length >= 1)

  // ---------------------------------------------------------------------------
  // 2. Guardrail anti-borrado + consumidores + hidratación de contrato original
  // ---------------------------------------------------------------------------
  const state0 = makeState()
  const allProjFiles = Object.values(state0.componentsGraph).flatMap((c) => c.files || [])
  const consumers = findConsumerImportedSymbols('precision-billiards/src/physics.ts', allProjFiles)
  assert.ok(
    consumers.some((c) => c.consumerPath === 'precision-billiards/src/tableScene.ts' && c.symbols.includes('computeVelocity')),
    'Debe detectar que tableScene.ts importa computeVelocity desde physics.ts',
  )

  const deletedExportCheck = validateGeneratedSubagentCode({
    filePath: 'precision-billiards/src/physics.ts',
    kind: 'source',
    content: 'export function helperOnly(): number { return 1 }\n',
    requiredExportedSymbols: ['computeVelocity'],
  })
  assert.equal(deletedExportCheck.ok, false, 'Debe bloquear la eliminación de un símbolo exportado consumido por otro fichero')
  assert.ok(deletedExportCheck.issues.some((i) => i.includes('Guardrail anti-borrado') && i.includes('computeVelocity')))

  const skippedTestCheck = validateGeneratedSubagentCode({
    filePath: 'precision-billiards/tests/physics.test.ts',
    kind: 'test',
    content: "import { describe, it, expect } from 'vitest'\ndescribe('physics', () => { it.skip('works', () => { expect(1).toBe(1) }) })\n",
    existingContent: "import { describe, it, expect } from 'vitest'\ndescribe('physics', () => { it('works', () => { expect(1).toBe(1) }) })\n",
    task: { id_componente: 'PrecisionBilliards.PhysicsCore', mode: 'fix' },
  })
  assert.equal(skippedTestCheck.ok, false, 'Debe bloquear la introducción de it.skip() en modo fix')

  // ---------------------------------------------------------------------------
  // 3. Bucle iterativo convergente en Fase 3:
  //    Build (2 errores -> 1 error -> 0) -> Tests (1 fallo -> 0) -> PASS + avance a Fase 4
  // ---------------------------------------------------------------------------
  await writeWorkspaceFileDirect(
    'precision-billiards/src/physics.ts',
    'export function computeVelocity(v: number): number { return "broken" as any }\n',
  )
  await writeWorkspaceFileDirect(
    'precision-billiards/src/tableScene.ts',
    "import { computeVelocity } from './physics'\nexport function stepTable(v: number): number { return computeVelocity(v) }\n",
  )
  await writeWorkspaceFileDirect(
    'precision-billiards/tests/physics.test.ts',
    "import { describe, it, expect } from 'vitest'\nimport { computeVelocity } from '../src/physics'\ndescribe('physics', () => { it('works', () => { expect(computeVelocity(10)).toBe(9.9) }) })\n",
  )

  let qaCall = 0
  const capturedPrompts: Array<{ file: string; userPrompt: string }> = []
  setSubagentRunnerOverride(async ({ task, userPrompt }) => {
    const file = task.ruta_codigo || task.ruta_test || ''
    capturedPrompts.push({ file, userPrompt })
    if (file.endsWith('physics.ts')) {
      return { sourceCode: 'export function computeVelocity(v: number): number { return v * 0.99 }\n' }
    }
    if (file.endsWith('tableScene.ts')) {
      return {
        sourceCode:
          "import { computeVelocity } from './physics'\nexport function stepTable(v: number): number { return computeVelocity(v) }\n",
      }
    }
    return {
      testCode:
        "import { describe, it, expect } from 'vitest'\nimport { computeVelocity } from '../src/physics'\ndescribe('physics', () => { it('works', () => { expect(computeVelocity(10)).toBe(9.9) }) })\n",
    }
  })

  setQaBuilderRunnerOverride(async () => {
    qaCall++
    if (qaCall === 1) {
      // 2 errores de build en 2 ficheros distintos
      return {
        installedDependencies: [],
        modifiedManifests: [],
        buildCommand: 'pnpm build',
        buildOk: false,
        buildOutput: [
          'src/physics.ts(1,55): error TS2322: Type string is not assignable to number.',
          'src/tableScene.ts(2,50): error TS2554: Expected 1 arguments, but got 2.',
        ].join('\n'),
        testCommand: 'pnpm test',
        testsOk: false,
        testOutput: 'Pruebas omitidas',
        usedTether: true,
      }
    }
    if (qaCall === 2) {
      // Reducido a 1 error de build
      return {
        installedDependencies: [],
        modifiedManifests: [],
        buildCommand: 'pnpm build',
        buildOk: false,
        buildOutput: 'src/tableScene.ts(2,50): error TS2345: Remaining argument error.',
        testCommand: 'pnpm test',
        testsOk: false,
        testOutput: 'Pruebas omitidas',
        usedTether: true,
      }
    }
    if (qaCall === 3) {
      // Build limpio, 1 test fallido
      return {
        installedDependencies: [],
        modifiedManifests: [],
        buildCommand: 'pnpm build',
        buildOk: true,
        buildOutput: 'Build OK',
        testCommand: 'pnpm test',
        testsOk: false,
        testOutput: [
          'FAIL  tests/physics.test.ts > physics > works',
          'AssertionError: expected 10 to be 9.9',
          '❯ tests/physics.test.ts:3:42',
          'Tests  1 failed | 0 passed (1)',
        ].join('\n'),
        testsFailed: 1,
        testsPassed: 0,
        testsTotal: 1,
        usedTether: true,
      }
    }
    // Todo en verde
    return {
      installedDependencies: [],
      modifiedManifests: [],
      buildCommand: 'pnpm build',
      buildOk: true,
      buildOutput: 'Build OK',
      testCommand: 'pnpm test',
      testsOk: true,
      testOutput: 'Tests  1 passed (1)',
      testsFailed: 0,
      testsPassed: 1,
      testsTotal: 1,
      usedTether: true,
    }
  })

  try {
    const convRes = await node_phase3_qa_builder(makeState())
    assert.equal(convRes.qaBuildReport?.passed, true, 'El bucle convergente debe terminar en verde tras reducir 2->1->0 build y 1->0 test')
    assert.equal(convRes.currentPhase, '4_E2E_BUSINESS_AUDIT')
    assert.equal(convRes.pendingManualResolutionHitl, null)
    assert.equal(convRes.qaBuildReport?.repairIterationsCount, 3)

    const projIters = convRes.qaBuildReport?.projects[0].repairIterations || []
    assert.equal(projIters.length, 3)
    assert.equal(projIters[0].outcome, 'improved')
    assert.equal(projIters[0].errorCountBefore, 2)
    assert.equal(projIters[0].errorCountAfter, 1)
    assert.equal(projIters[1].outcome, 'resolved')
    assert.equal(projIters[2].stage, 'tests')
    assert.equal(projIters[2].outcome, 'resolved')

    // Verificar que al sub-agente de physics.ts se le hidrató el contrato original de Fase 2 + consumidores anti-borrado
    const physicsPrompt = capturedPrompts.find((p) => p.file.endsWith('physics.ts'))?.userPrompt || ''
    assert.ok(
      physicsPrompt.includes('Aplicar rozamiento determinista sobre la velocidad de la bola'),
      'El sub-agente de Fase 3 debe recibir la responsabilidad original persistida en Fase 2',
    )
    assert.ok(
      physicsPrompt.includes('SÍMBOLOS CONSUMIDOS POR OTROS FICHEROS') &&
        physicsPrompt.includes('computeVelocity'),
      'El sub-agente de Fase 3 debe recibir los símbolos consumidos por otros ficheros (guardrail anti-borrado)',
    )
    assert.ok(physicsPrompt.includes('REGLA ANTI-BORRADO OBLIGATORIA'))

    const diskPhysics = await readWorkspaceFile('precision-billiards/src/physics.ts')
    assert.ok(diskPhysics.content.includes('v * 0.99'))
  } finally {
    setQaBuilderRunnerOverride(null)
    setSubagentRunnerOverride(null)
  }

  // ---------------------------------------------------------------------------
  // 4. Estancamiento en Fase 3 (los errores no bajan) -> Escalado directo a HITL
  //    (sin pasar código roto a Fase 4 ni Fase 5) + reanudación tras confirmación HITL
  // ---------------------------------------------------------------------------
  setSubagentRunnerOverride(async () => ({
    sourceCode: 'export function computeVelocity(v: number): number { return v }\n',
  }))
  setQaBuilderRunnerOverride(async () => ({
    installedDependencies: [],
    modifiedManifests: [],
    buildCommand: 'pnpm build',
    buildOk: false,
    buildOutput: 'src/physics.ts(1,55): error TS2322: Persistent unresolvable type error.',
    testCommand: 'pnpm test',
    testsOk: false,
    testOutput: 'Pruebas omitidas',
    usedTether: true,
  }))

  try {
    const stagRes = await node_phase3_qa_builder(makeState())
    assert.equal(stagRes.qaBuildReport?.passed, false)
    assert.equal(stagRes.qaBuildReport?.stagnated, true)
    assert.equal(
      stagRes.currentPhase,
      '3_COMPONENT_CONSTRUCTION',
      'Al estancarse Fase 3 debe pausar en Fase 3 HITL sin avanzar código roto a Fase 4',
    )
    assert.ok(stagRes.pendingManualResolutionHitl, 'Debe crear pendingManualResolutionHitl al estancarse')
    assert.equal(stagRes.pendingManualResolutionHitl?.sourcePhase, '3_COMPONENT_CONSTRUCTION')
    assert.ok(
      stagRes.pendingManualResolutionHitl?.implicatedPaths.includes('precision-billiards/src/physics.ts'),
    )
    assert.ok((stagRes.pendingManualResolutionHitl?.repairHistorySummary?.length || 0) >= 1)

    // Confirmar resolución manual HITL -> vuelve a Fase 3 QA limpio
    const afterManual = await node_phase4_manual_resolution_hitl({
      ...makeState(),
      ...stagRes,
      manualResolutionHitlResponse: {
        resolvedByUser: true,
        userNotes: 'Corregido manualmente el tipo en physics.ts',
        submittedAt: new Date().toISOString(),
      },
    })
    assert.equal(afterManual.pendingManualResolutionHitl, null)
    assert.equal(afterManual.currentPhase, '3_COMPONENT_CONSTRUCTION')
    assert.equal(afterManual.qaBuildReport, null)
  } finally {
    setQaBuilderRunnerOverride(null)
    setSubagentRunnerOverride(null)
  }

  // ---------------------------------------------------------------------------
  // 5. Regresión bug "Push-Location": Tether CLI en Fase 3 debe pasar `shell` explícito
  //    alineado con `project.interpreter` ('powershell' -> 'powershell.exe')
  // ---------------------------------------------------------------------------
  clearMcpCapabilityCache(true)
  clearTetherActiveSessions()
  for (const s of await listMcpServers()) {
    if (s.id) await deleteMcpServer(s.id)
  }
  await addMcpServer({ name: 'tether', url: 'http://127.0.0.1:7432/mcp' })

  const executedShells: Array<{ shell?: string; command: string }> = []
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString()
      const bodyObj = init?.body ? JSON.parse(String(init.body)) : {}

      if (urlStr.includes('/auth/connect')) {
        return new Response(
          JSON.stringify({
            token: 'tok-p3-shell',
            workspace_root: 'C:/Users/alvar/Documents/PrecisionBilliards',
            environment: {
              os: 'windows',
              default_shell: 'cmd.exe',
              available_shells: ['cmd.exe', 'powershell.exe'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (bodyObj.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: bodyObj.id,
            result: {
              tools: [
                {
                  name: 'session_exec',
                  description: 'Execute CLI command',
                  inputSchema: {
                    type: 'object',
                    properties: {
                      session_id: { type: 'string' },
                      shell: { type: 'string', enum: ['cmd.exe', 'powershell.exe'] },
                      command: { type: 'string' },
                    },
                    required: ['command'],
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (bodyObj.method === 'tools/call') {
        const toolArgs = bodyObj.params?.arguments || {}
        executedShells.push({
          shell: toolArgs.shell,
          command: String(toolArgs.command || ''),
        })
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: bodyObj.id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    session_id: 'pty-ps-1',
                    shell: toolArgs.shell || 'powershell.exe',
                    output: 'OK',
                    exit_code: 0,
                    state: 'IDLE',
                  }),
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      return new Response(JSON.stringify({ jsonrpc: '2.0', id: bodyObj.id, result: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch

    const tetherRes = await node_phase3_qa_builder(makeState())
    assert.equal(tetherRes.qaBuildReport?.passed, true)
    assert.ok(executedShells.length >= 2, 'Debe ejecutar build y test en Tether')
    for (const call of executedShells) {
      if (call.command.includes('Push-Location')) {
        assert.ok(
          call.shell && /powershell/i.test(call.shell),
          `Un comando envuelto con Push-Location DEBE ejecutarse en PowerShell, no en cmd.exe (shell recibido: ${call.shell})`,
        )
        assert.ok(
          call.command.includes('Push-Location "precision-billiards"'),
          `wrapCommandInProjectDir debe pasar rootDir primero, no el comando (obtenido: ${call.command})`,
        )
      }
    }
    assert.ok(
      executedShells.some((c) => c.command.includes('try { pnpm build }')),
      'El comando de build debe quedar dentro del bloque try { ... }',
    )
    assert.ok(
      executedShells.some((c) => c.command.includes('try { pnpm test }')),
      'El comando de tests debe quedar dentro del bloque try { ... }',
    )
  } finally {
    globalThis.fetch = originalFetch
    clearMcpCapabilityCache(true)
    clearTetherActiveSessions()
    for (const s of await listMcpServers()) {
      if (s.id) await deleteMcpServer(s.id)
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Clasificador agnóstico por oleadas (syntax -> local_compile -> Fase 5)
  //    + whitelist de rutas + tipo de error explícito + sin falso estancamiento
  // ---------------------------------------------------------------------------
  clearVirtualFiles()
  await writeWorkspaceFileDirect(
    'precision-billiards/src/physics.ts',
    'export function computeVelocity(v: number): number { return v * 0.99 }\n',
  )
  await writeWorkspaceFileDirect(
    'precision-billiards/src/tableScene.ts',
    'import { computeVelocity } from "./physics"\nexport function stepTable(v: number) { return computeVelocity(v) }\n',
  )

  let waveBuildCall = 0
  let classifierCallCount = 0
  const dispatchedTasks: Array<{ file: string; errors: string; instructions: string }> = []

  setQaDiagnosticsClassifierOverride(async ({ output }) => {
    classifierCallCount++
    if (output.includes('SYNTAX_STAGE')) {
      return [
        {
          filePath: 'precision-billiards/src/physics.ts',
          line: 1,
          category: 'syntax',
          isRootCause: true,
          message: 'Unexpected token: missing closing brace',
        },
        {
          filePath: 'precision-billiards/src/tableScene.ts',
          line: 1,
          category: 'contract_type',
          isRootCause: false,
          message: 'Cascading import error',
        },
        {
          filePath: 'precision-billiards/src/ghost-hallucinated.ts',
          line: 4,
          category: 'syntax',
          isRootCause: true,
          message: 'Must be filtered by knownPaths whitelist',
        },
      ]
    }
    if (output.includes('LOCAL_COMPILE_STAGE')) {
      return [
        {
          filePath: 'precision-billiards/src/tableScene.ts',
          line: 1,
          category: 'local_compile',
          isRootCause: true,
          message: 'Unused local import',
        },
        {
          filePath: 'precision-billiards/src/tableScene.ts',
          line: 2,
          category: 'local_compile',
          isRootCause: true,
          message: 'Missing type-only import modifier',
        },
      ]
    }
    if (output.includes('CONTRACT_STAGE')) {
      return [
        {
          filePath: 'precision-billiards/src/tableScene.ts',
          line: 2,
          category: 'contract_type',
          isRootCause: true,
          message: 'Cross-module return type mismatch',
        },
      ]
    }
    return []
  })

  setSubagentRunnerOverride(async ({ task }) => {
    const file = task.ruta_codigo || task.ruta_test || ''
    dispatchedTasks.push({
      file,
      errors: task.errores_a_corregir || '',
      instructions: task.instrucciones_reparacion || '',
    })
    return {
      sourceCode: file.endsWith('physics.ts')
        ? 'export function computeVelocity(v: number): number { return v * 0.99 }\n'
        : 'import { computeVelocity } from "./physics"\nexport function stepTable(v: number): number { return computeVelocity(v) }\n',
    }
  })

  setQaBuilderRunnerOverride(async () => {
    waveBuildCall++
    if (waveBuildCall === 1) {
      return {
        installedDependencies: [],
        modifiedManifests: [],
        buildCommand: 'pnpm build',
        buildOk: false,
        buildOutput: 'SYNTAX_STAGE\nsrc/physics.ts(1,10): error: missing brace',
        testCommand: 'pnpm test',
        testsOk: false,
        testOutput: '',
        usedTether: true,
      }
    }
    if (waveBuildCall === 2) {
      // Tras arreglar sintaxis afloran 2 errores local_compile (sube el conteo total 1 -> 2, pero syntax bajó 1 -> 0)
      return {
        installedDependencies: [],
        modifiedManifests: [],
        buildCommand: 'pnpm build',
        buildOk: false,
        buildOutput:
          'LOCAL_COMPILE_STAGE\nsrc/tableScene.ts(1,1): error: unused import\nsrc/tableScene.ts(2,1): error: type-only import',
        testCommand: 'pnpm test',
        testsOk: false,
        testOutput: '',
        usedTether: true,
      }
    }
    return {
      installedDependencies: [],
      modifiedManifests: [],
      buildCommand: 'pnpm build',
      buildOk: false,
      buildOutput: 'CONTRACT_STAGE\nsrc/tableScene.ts(2,15): error: cross-module return type mismatch',
      testCommand: 'pnpm test',
      testsOk: false,
      testOutput: '',
      usedTether: true,
    }
  })

  try {
    const waveState = makeState()
    const waveRes = await node_phase3_qa_builder(waveState)

    assert.equal(
      dispatchedTasks.length,
      3,
      'Debe despachar las 3 oleadas dentro de Fase 3 (syntax -> local_compile -> contract_type contra .spec.json cerrado) sin derivar a Fase 5',
    )
    assert.equal(dispatchedTasks[0].file, 'precision-billiards/src/physics.ts', 'Oleada 1 debe tocar solo syntax en physics.ts')
    assert.ok(
      dispatchedTasks[0].errors.includes('SINTAXIS / PARSEO (syntax)'),
      'Oleada 1 debe indicar explícitamente el tipo de error syntax',
    )
    assert.ok(
      dispatchedTasks[0].instructions.includes('NO modifiques la lógica'),
      'Oleada 1 debe restringir la reparación a sintaxis',
    )

    assert.equal(dispatchedTasks[1].file, 'precision-billiards/src/tableScene.ts', 'Oleada 2 debe tocar local_compile en tableScene.ts')
    assert.ok(
      dispatchedTasks[1].errors.includes('COMPILACIÓN LOCAL (local_compile)'),
      'Oleada 2 debe indicar explícitamente el tipo de error local_compile',
    )

    assert.equal(dispatchedTasks[2].file, 'precision-billiards/src/tableScene.ts', 'Oleada 3 debe reparar contract_type en tableScene.ts contra el contrato cerrado')
    assert.ok(
      dispatchedTasks[2].instructions.includes('INMUTABLE'),
      'Oleada 3 (contract_type) debe exigir respetar el diseño .spec.json inmutable de Fase 2.2',
    )

    assert.equal(
      waveRes.currentPhase,
      '3_COMPONENT_CONSTRUCTION',
      'Al estancarse tras intentar reparar contract_type, Fase 3 debe pausar en HITL manual y NUNCA escalar a Fase 5 ni reabrir Fase 2.1',
    )
    assert.ok(waveRes.pendingManualResolutionHitl, 'Debe activar HITL manual de Fase 3 si el error persiste sin reducirse')
    assert.equal(
      classifierCallCount,
      3,
      'El clasificador debe invocarse una sola vez por salida distinta gracias a la caché (3 salidas = 3 llamadas)',
    )
  } finally {
    setQaDiagnosticsClassifierOverride(null)
    setQaBuilderRunnerOverride(null)
    setSubagentRunnerOverride(null)
  }

  console.log('✅ phase3-iterative-subagent-repair-and-hitl.test.ts PASSED')
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err)
  process.exit(1)
})
