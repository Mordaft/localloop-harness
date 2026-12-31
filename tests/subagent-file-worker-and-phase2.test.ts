import assert from 'node:assert/strict'
import {
  buildSubagentSystemPromptKey,
  ComponentSubagentPool,
  computeRelativeImportPath,
  DEFAULT_SUB_AGENT_WORKING_TIMEOUT_MS,
  formatSubagentCompletionLine,
  getSubAgentToolSpecs,
  node_component_scheduler,
  node_phase2_implement_component,
  parseSubagentOutputFiles,
  resolveSubagentTargetPath,
  setSubagentContractAuditorOverride,
  setSubagentRunnerOverride,
  setSubagentWorkingTimeoutOverride,
  SUB_AGENT_TOOL_NAME,
  SUB_AGENT_WORKING_TOOL_NAME,
  validateGeneratedSubagentCode,
} from '../src/agent/sdlc'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { setRequireLiveLlm, streamLlmPhase } from '../src/agent/sdlc/execution/llm-phase-streamer'
import {
  auditGeneratedFileContractWithLlm,
  buildCompactCodingRulesBlock,
  buildCompactContractAuditPayload,
  classifyContractAuditFailures,
  findConsumerImportedSymbols,
} from '../src/agent/sdlc/execution/subagent-file-worker'
import {
  compilePartialFileSpecJson,
  validateComponentSpecLevel1,
  validateGlobalSpecsCoherence,
} from '../src/agent/sdlc/contracts/spec-validator'
import { extractComponentInterfaceDigest } from '../src/agent/context/interface-digest-extractor'
import type { ComponentTechnicalSpec } from '../src/agent/sdlc/contracts/technical-spec-schema'
import { defaultLlmConfig, setWorkerLlmConfig } from '../src/llm/llm-config'
import { resetProfileConcurrencyGates } from '../src/llm/llm-client'
import { clearVirtualFiles, readWorkspaceFile, writeWorkspaceFileDirect } from '../src/fs/workspace-fs'

async function runTests() {
  console.log('=== Test: sub_agent / sub_agent_working & Unified Phase 2 Implementation ===')
  setRequireLiveLlm(false)
  clearVirtualFiles()

  // 1. Verificar timeout por defecto = 30s y specs de herramientas (sin oneOf incompatible)
  assert.equal(DEFAULT_SUB_AGENT_WORKING_TIMEOUT_MS, 30_000, 'El timeout inicial de sub_agent_working debe ser 30s')
  const toolSpecs = getSubAgentToolSpecs()
  assert.ok(toolSpecs.some((t) => t.function.name === SUB_AGENT_TOOL_NAME))
  assert.ok(toolSpecs.some((t) => t.function.name === SUB_AGENT_WORKING_TOOL_NAME))
  assert.ok(!JSON.stringify(toolSpecs).includes('"oneOf"'), 'El esquema JSON de sub_agent no debe usar oneOf')

  // 1b. Verificar saneamiento de tokens de control filtrados por modelos locales (Gemma 4) y cálculo de rutas relativas
  const gemmaLeakedRaw =
    '<<<FILE:secure-store/src/types.ts>>>\nexport type Phase = "idle" | "open";\n<|"|>,path: "secure-store/src/types.ts",replace: false}<tool_call|>\n<<<END_FILE>>>'
  const parsedClean = parseSubagentOutputFiles({
    rawContent: gemmaLeakedRaw,
    sourcePath: 'secure-store/src/types.ts',
  })
  assert.equal(parsedClean.length, 1)
  assert.ok(!parsedClean[0].content.includes('<|"|>'), 'Debe eliminar trailers de tool-call de Gemma 4')
  assert.ok(!parsedClean[0].content.includes('<tool_call|>'))
  assert.equal(
    computeRelativeImportPath('secure-store/tests/access.test.ts', 'secure-store/src/access.ts'),
    '../src/access.ts',
  )
  assert.equal(
    computeRelativeImportPath('secure-store/src/access.ts', 'secure-store/src/access.types.ts'),
    './access.types.ts',
  )

  // 1c. Verificar validador estático pre-persistencia (enum prohibido, verbatimModuleSyntax, export inexistente, DOMParser en Node)
  const depMap = new Map<string, string>([
    [
      'secure-store/src/types.ts',
      'export type VaultKind = "dat" | "kdbx";\nexport const ACCESS_PHASE = { idle: "idle" } as const;\n',
    ],
  ])
  const strictRules = {
    projectId: 'secure-store',
    projectName: 'SecureStore',
    projectRootDir: 'secure-store',
    stackTitle: 'TS',
    analyzedAt: new Date().toISOString(),
    applicable: true,
    summary: 'Strict',
    sourceConfigFiles: ['secure-store/tsconfig.json'],
    compilerAndLanguageRules: ['erasableSyntaxOnly: true', 'verbatimModuleSyntax: true', 'allowImportingTsExtensions: true'],
    forbiddenPatterns: ['enum declarations'],
    moduleAndImportConventions: ['importar con extensión .ts'],
    lintAndQualityRules: [],
    testingRules: ['vitest en entorno Node puro sin jsdom/happy-dom'],
  }
  const badSrcCheck = validateGeneratedSubagentCode({
    filePath: 'secure-store/src/logic.ts',
    kind: 'source',
    content: 'import { VaultKind, NonExistent } from "./types.ts";\nexport enum BadEnum { A = 1 }\n',
    dependencyContents: depMap,
    codingRules: strictRules,
  })
  assert.equal(badSrcCheck.ok, false)
  assert.ok(badSrcCheck.issues.some((i) => i.includes('erasableSyntaxOnly')))
  assert.ok(badSrcCheck.issues.some((i) => i.includes('verbatimModuleSyntax')))
  assert.ok(badSrcCheck.issues.some((i) => i.includes('NonExistent')))

  const badTestCheck = validateGeneratedSubagentCode({
    filePath: 'secure-store/tests/markup.test.ts',
    kind: 'test',
    content: 'import { describe, it, expect } from "vitest";\ndescribe("m", () => { it("dom", () => { const p = new DOMParser(); expect(p).toBeTruthy(); }); });',
    codingRules: strictRules,
  })
  assert.equal(badTestCheck.ok, false)
  assert.ok(badTestCheck.issues.some((i) => i.includes('DOMParser')))

  const badSemicolonObjCheck = validateGeneratedSubagentCode({
    filePath: 'secure-store/src/obj.ts',
    kind: 'source',
    content: 'import type { Ghost } from "./types";\nexport function mk() { return { file: false; passphrase: false }; }\n',
    codingRules: strictRules,
  })
  assert.equal(badSemicolonObjCheck.ok, false)
  assert.ok(badSemicolonObjCheck.issues.some((i) => i.includes('objeto literal')))
  assert.ok(badSemicolonObjCheck.issues.some((i) => i.includes('módulo inexistente')))

  // 2. Verificar formato silencioso y conciso de conversación
  assert.equal(
    formatSubagentCompletionLine({
      mode: 'create',
      writtenPaths: ['src/a.ts', 'tests/a.test.ts'],
    }),
    'Sub-agent tool ha generado los ficheros src/a.ts y tests/a.test.ts',
  )
  assert.equal(
    formatSubagentCompletionLine({
      mode: 'fix',
      writtenPaths: ['src/a.ts'],
    }),
    'Sub-agent tool ha corregido el fichero src/a.ts',
  )

  // 2b. Verificar resolución de rutas relativas al directorio de código/tests, raíz de proyecto y workspace
  const pathCtx = {
    projectRootDir: 'personal-workboard',
    sourceDir: 'personal-workboard/src',
    testDir: 'personal-workboard/tests',
    knownProjectRoots: ['personal-workboard', 'backend-api'],
  }
  assert.equal(
    resolveSubagentTargetPath('domain-core/shared/ids.ts', 'source', pathCtx),
    'personal-workboard/src/domain-core/shared/ids.ts',
    'Ruta relativa al directorio de código debe prefijarse con sourceDir',
  )
  assert.equal(
    resolveSubagentTargetPath('domain-core/shared/ids.test.ts', 'test', pathCtx),
    'personal-workboard/tests/domain-core/shared/ids.test.ts',
    'Ruta relativa al directorio de tests debe prefijarse con testDir',
  )
  assert.equal(
    resolveSubagentTargetPath('src/domain-core/shared/ids.ts', 'source', pathCtx),
    'personal-workboard/src/domain-core/shared/ids.ts',
    'Ruta relativa a projectRootDir con src/ no debe duplicar src/',
  )
  assert.equal(
    resolveSubagentTargetPath('personal-workboard/src/domain-core/shared/ids.ts', 'source', pathCtx),
    'personal-workboard/src/domain-core/shared/ids.ts',
    'Ruta completa desde workspace no debe duplicar prefijos',
  )
  assert.equal(
    resolveSubagentTargetPath('./tests/domain-core/shared/ids.test.ts', 'test', pathCtx),
    'personal-workboard/tests/domain-core/shared/ids.test.ts',
    'Ruta con ./tests/ debe resolverse sin duplicar prefijos',
  )
  assert.equal(
    resolveSubagentTargetPath('backend-api/src/server.ts', 'source', pathCtx),
    'backend-api/src/server.ts',
    'Ruta de otro proyecto conocido no debe prefijarse con projectRootDir ajeno',
  )

  // 2c. Verificar parseSubagentOutputFiles con nombres de fichero cortos sin barra (<<<FILE:ids.ts>>>)
  const parsedBare = parseSubagentOutputFiles({
    rawContent:
      '<<<FILE:ids.ts>>>\nexport const x = 1\n<<<END_FILE>>>\n\n<<<FILE:ids.test.ts>>>\nimport { x } from "./ids.ts"\nconsole.log(x)\n<<<END_FILE>>>',
    sourcePath: 'personal-workboard/src/domain-core/shared/ids.ts',
    testPath: 'personal-workboard/tests/domain-core/shared/ids.test.ts',
  })
  assert.equal(parsedBare.length, 2, 'Debe emparejar ambos ficheros aunque el sub-agente omita directorios en <<<FILE:...>>>')
  assert.equal(parsedBare[0].path, 'personal-workboard/src/domain-core/shared/ids.ts')
  assert.equal(parsedBare[1].path, 'personal-workboard/tests/domain-core/shared/ids.test.ts')

  // 3. Verificar enriquecimiento automático ([S5] + lecciones aprendidas), ejecución asíncrona,
  //    dependencias internas (`depends_on_files`) y timeout de `sub_agent_working`
  const capturedPrompts: Array<{ jobId: string; systemPrompt: string; userPrompt: string }> = []
  const statusLines: string[] = []
  const executionOrder: string[] = []

  setSubagentWorkingTimeoutOverride(60)
  setSubagentRunnerOverride(async ({ jobId, task, systemPrompt, userPrompt }) => {
    capturedPrompts.push({ jobId, systemPrompt, userPrompt })
    if (task.ruta_codigo?.endsWith('ids.ts')) {
      // Simular latencia > timeout (60ms) para validar que sub_agent_working devuelve pending > 0
      await new Promise((r) => setTimeout(r, 120))
      executionOrder.push('ids')
      return {
        sourceCode: `export type BoardId = string & { readonly __brand: 'BoardId' }\nexport function newBoardId(): BoardId { return 'bw_1' as BoardId }\n`,
        testCode: `import { describe, it, expect } from 'vitest'\nimport { newBoardId } from './ids.ts'\ndescribe('ids', () => { it('creates id', () => { expect(newBoardId()).toBe('bw_1') }) })\n`,
      }
    }
    executionOrder.push('board')
    return {
      sourceCode: `import type { BoardId } from './ids.ts'\nexport interface Board { id: BoardId; name: string }\nexport function createBoard(id: BoardId, name: string): Board { return Object.freeze({ id, name }) }\n`,
      testCode: `import { describe, it, expect } from 'vitest'\nimport { createBoard } from './board.ts'\ndescribe('board', () => { it('freezes board', () => { expect(createBoard('bw_1' as any, 'Q4').name).toBe('Q4') }) })\n`,
    }
  })

  try {
    const pool = new ComponentSubagentPool({
      projectRootDir: 'personal-workboard',
      codingRules: {
        projectId: 'personal-workboard',
        projectName: 'PersonalWorkboard',
        projectRootDir: 'personal-workboard',
        stackTitle: 'TypeScript + Vite',
        analyzedAt: new Date().toISOString(),
        applicable: true,
        summary: 'Strict TS',
        sourceConfigFiles: ['personal-workboard/tsconfig.json'],
        compilerAndLanguageRules: ['erasableSyntaxOnly: prohibido enum'],
        forbiddenPatterns: ['enum'],
        moduleAndImportConventions: ['usar import type con verbatimModuleSyntax'],
        lintAndQualityRules: ['noUnusedLocals'],
        testingRules: ['usar vitest'],
      },
      learnedGuardrails: [
        {
          id: 'lg-1',
          scope: 'global',
          rule: 'Incluir extensión .ts explícita en imports relativos',
          sourcePhase: '1_5_PROJECT_SCAFFOLDING',
          createdAt: new Date().toISOString(),
        },
      ],
      onStatusLine: (line) => statusLines.push(line),
    })

    const ack1 = pool.enqueue({
      id_componente: 'PersonalWorkboard.DomainCore',
      ruta_codigo: 'src/domain-core/shared/ids.ts',
      ruta_test: 'tests/domain-core/shared/ids.test.ts',
      interfaces_exportadas: ['BoardId'],
      metodos_publicos: ['newBoardId(): BoardId'],
      responsabilidad_e_invariantes: 'Fábrica de IDs nominales con prefijo bw_',
    })
    assert.equal(ack1.status, 'queued')

    const ack2 = pool.enqueue({
      id_componente: 'PersonalWorkboard.DomainCore',
      ruta_codigo: 'src/domain-core/entities/board.ts',
      ruta_test: 'tests/domain-core/entities/board.test.ts',
      depends_on_files: ['src/domain-core/shared/ids.ts'],
      importaciones: [{ from: '../shared/ids.ts', symbols: ['BoardId'], type_only: true }],
      interfaces_exportadas: ['Board'],
      metodos_publicos: ['createBoard(id: BoardId, name: string): Board'],
      responsabilidad_e_invariantes: 'Entidad Board inmutable con Object.freeze',
    })
    assert.equal(ack2.status, 'queued')

    // Primera llamada a sub_agent_working -> debe vencer timeout (60ms) y devolver pending > 0 sin romperse
    const firstWait = await pool.waitForWorking('PersonalWorkboard.DomainCore')
    assert.equal(firstWait.timedOut, true, 'La primera espera debe cumplir el timeout configurado')
    assert.ok(firstWait.pending >= 1, 'Debe informar cuántos sub-agentes siguen trabajando')
    assert.match(firstWait.message, /Quedan \d+ sub-agentes trabajando/i)

    // Segunda llamada a sub_agent_working (con timeout amplio) -> debe esperar a que pending === 0
    const secondWait = await pool.waitForWorking('PersonalWorkboard.DomainCore', 2000)
    assert.equal(secondWait.pending, 0, 'Todos los sub-agentes deben haber terminado')
    assert.equal(secondWait.timedOut, false)
    assert.equal(secondWait.completedCount, 2)
    assert.equal(secondWait.failedCount, 0)
    assert.equal(secondWait.completedFiles.length, 4, 'Deben haberse escrito 2 códigos + 2 tests')

    // Verificar orden topológico por depends_on_files: ids antes que board
    assert.deepEqual(executionOrder, ['ids', 'board'])

    // Verificar enriquecimiento automático del harness ([S5] + lecciones aprendidas)
    const idsPrompt = capturedPrompts.find((p) => p.userPrompt.includes('ids.ts'))!
    assert.ok(idsPrompt.systemPrompt.includes('erasableSyntaxOnly: prohibido enum'))
    assert.ok(idsPrompt.systemPrompt.includes('Incluir extensión .ts explícita'))

    // Verificar que el prefijo system es 100% idéntico entre jobs paralelos (KV cache sharing)
    const boardPrompt = capturedPrompts.find((p) => p.userPrompt.includes('board.ts'))!
    assert.equal(
      idsPrompt.systemPrompt,
      boardPrompt.systemPrompt,
      'El systemPrompt de sub-agentes del mismo componente debe ser idéntico para compartir prefijo KV',
    )
    assert.equal(
      buildSubagentSystemPromptKey(idsPrompt.systemPrompt),
      buildSubagentSystemPromptKey(boardPrompt.systemPrompt),
    )

    // Verificar inyección de firmas reales + código fuente real del dependiente
    assert.ok(
      boardPrompt.userPrompt.includes('FIRMAS REALES EXPORTADAS') &&
        boardPrompt.userPrompt.includes('newBoardId') &&
        boardPrompt.userPrompt.includes('CÓDIGO REAL DE personal-workboard/src/domain-core/shared/ids.ts'),
      'El fichero dependiente debe recibir los exports reales y el código real del fichero previo',
    )

    // Verificar salida silenciosa concisa
    assert.ok(
      statusLines.some((l) => l.includes('Sub-agent tool ha generado los ficheros')),
      'Debe emitir una frase concisa de resultado',
    )

    // Verificar escritura física/virtual en workspace
    const writtenBoard = await readWorkspaceFile('personal-workboard/src/domain-core/entities/board.ts')
    assert.ok(writtenBoard.content.includes('createBoard'))

    // 3b. Verificar orden inverso de enqueue en mismo turno (dependiente antes que dependencia) + anti-deadlock de ciclos
    const reverseOrder: string[] = []
    setSubagentRunnerOverride(async ({ task }) => {
      if (task.ruta_codigo?.endsWith('base.ts')) {
        await new Promise((r) => setTimeout(r, 30))
        reverseOrder.push('base')
        return { sourceCode: 'export type BaseId = string\n' }
      }
      reverseOrder.push('consumer')
      return { sourceCode: 'import type { BaseId } from "./base.ts"\nexport const id: BaseId = "1"\n' }
    })
    const reversePool = new ComponentSubagentPool({ projectRootDir: 'demo', sourceDir: 'demo/src' })
    reversePool.enqueue({
      id_componente: 'Demo.Core',
      ruta_codigo: 'demo/src/consumer.ts',
      depends_on_files: ['demo/src/base.ts'],
    })
    reversePool.enqueue({
      id_componente: 'Demo.Core',
      ruta_codigo: 'demo/src/base.ts',
    })
    const revDrained = await reversePool.drainAndCollectFiles('Demo.Core')
    assert.equal(revDrained.failedJobs.length, 0)
    assert.deepEqual(reverseOrder, ['base', 'consumer'], 'El dependiente encolado primero debe esperar a su dependencia del mismo turno')
  } finally {
    setSubagentRunnerOverride(null)
    setSubagentWorkingTimeoutOverride(null)
  }

  // 3c. Verificar reintento adaptativo serializado ante error SSE "Context size has been exceeded" en paralelo
  {
    const originalFetch = globalThis.fetch
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://coder.local:1234/v1',
      model: 'local-coder',
      codingModel: {
        enabled: true,
        baseUrl: 'http://coder.local:1234/v1',
        model: 'local-coder',
        maxConcurrency: 2,
        maxTokens: 8192,
      },
    })
    resetProfileConcurrencyGates()

    const encoder = new TextEncoder()
    const makeSse = (lines: string[]) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(lines.join('')))
            controller.close()
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )

    let callsSeen = 0
    let retrySawRules = false
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      callsSeen++
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages: Array<{ role: string; content: string }>
      }
      const userMsg = body.messages[1]?.content || ''
      const sysMsg = body.messages[0]?.content || ''
      const targetMatch = userMsg.match(/<<<FILE:([^>]+)>>>/)
      const targetPath = targetMatch?.[1] || 'demo/src/a.ts'

      // Simular saturación KV en las primeras 2 llamadas paralelas (HTTP 200 + SSE error)
      if (callsSeen <= 2) {
        return makeSse([
          'data: {"error":{"code":500,"message":"Context size has been exceeded.","type":"server_error"}}\n\n',
          'data: [DONE]\n\n',
        ])
      }
      if (sysMsg.includes('erasableSyntaxOnly')) {
        retrySawRules = true
      }
      return makeSse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: `<<<FILE:${targetPath}>>>\nexport const ok = true;\n<<<END_FILE>>>` }, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n',
      ])
    }) as typeof fetch

    try {
      const parallelPool = new ComponentSubagentPool({
        projectRootDir: 'demo',
        sourceDir: 'demo/src',
        codingRules: strictRules,
      })
      parallelPool.enqueue({ id_componente: 'Demo.Par', ruta_codigo: 'demo/src/p1.ts' })
      parallelPool.enqueue({ id_componente: 'Demo.Par', ruta_codigo: 'demo/src/p2.ts' })
      const parRes = await parallelPool.drainAndCollectFiles('Demo.Par')
      assert.equal(parRes.failedJobs.length, 0, 'Ambos jobs deben recuperarse mediante reintento serializado tras error SSE de contexto')
      assert.equal(parRes.files.length, 2)
      assert.equal(retrySawRules, true, 'El reintento compacto debe conservar las reglas críticas [S5]')
    } finally {
      globalThis.fetch = originalFetch
    }
  }

  // 3c-bis. Verificar que el sub-agente NO limita tokens de salida y no reintenta ficheros completos válidos
  {
    const originalFetch = globalThis.fetch
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://coder.local:1234/v1',
      model: 'local-coder',
      codingModel: {
        enabled: true,
        baseUrl: 'http://coder.local:1234/v1',
        model: 'local-coder',
        maxConcurrency: 2,
        maxTokens: 16384,
      },
    })
    resetProfileConcurrencyGates()

    const encoder = new TextEncoder()
    const makeSse = (lines: string[]) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(lines.join('')))
            controller.close()
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )

    let requestCount = 0
    const seenBodies: Array<Record<string, unknown>> = []
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      requestCount++
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      seenBodies.push(body)
      // Fichero completo, balanceado y cerrado con <<<END_FILE>>>: no debe rechazarse ni reintentarse aunque finish_reason sea 'length'
      return makeSse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: `<<<FILE:demo/src/big.ts>>>\nexport const a = 1;\n<<<END_FILE>>>` }, finish_reason: 'length' }] })}\n\n`,
        'data: [DONE]\n\n',
      ])
    }) as typeof fetch

    try {
      const bigPool = new ComponentSubagentPool({
        projectRootDir: 'demo',
        sourceDir: 'demo/src',
      })
      bigPool.enqueue({ id_componente: 'Demo.Big', ruta_codigo: 'demo/src/big.ts' })
      const bigRes = await bigPool.drainAndCollectFiles('Demo.Big')
      assert.equal(bigRes.failedJobs.length, 0)
      assert.equal(requestCount, 1, 'Un fichero completo y válido no debe provocar reintentos innecesarios')
      assert.equal(
        'max_tokens' in seenBodies[0],
        false,
        'No debe enviarse max_tokens de salida en las llamadas al LLM',
      )
      assert.equal(
        'max_completion_tokens' in seenBodies[0],
        false,
        'No debe enviarse max_completion_tokens de salida en las llamadas al LLM',
      )
    } finally {
      globalThis.fetch = originalFetch
    }
  }

  // 3d. Verificar transición de exploración -> despacho obligatorio de sub_agent en streamLlmPhase (bug Prueba 32)
  {
    const originalFetch = globalThis.fetch
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://primary.local:11434/v1',
      model: 'primary-planner',
    })
    resetProfileConcurrencyGates()
    setSubagentRunnerOverride(async ({ task }) => ({
      sourceCode: `export const generatedFrom = "${task.ruta_codigo}";\n`,
    }))

    const encoder = new TextEncoder()
    const makeSse = (chunks: Array<Record<string, unknown>>) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode([...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`), 'data: [DONE]\n\n'].join('')),
            )
            controller.close()
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )

    let step = 0
    globalThis.fetch = (async () => {
      step++
      if (step === 1) {
        // Agota maxToolIterations=1 con una herramienta de lectura (antes esto mataba el turno con tool_choice: none)
        return makeSse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_read_1', type: 'function', function: { name: 'fs_list_dir', arguments: '{}' } },
                  ],
                },
              },
            ],
          },
        ])
      }
      if (step === 2) {
        // Tras la transición automática a despacho, el modelo invoca sub_agent
        return makeSse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_sub_1',
                      type: 'function',
                      function: {
                        name: SUB_AGENT_TOOL_NAME,
                        arguments: JSON.stringify({
                          id_componente: 'Demo.Access',
                          ruta_codigo: 'demo/src/access.ts',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        ])
      }
      return makeSse([
        { choices: [{ delta: { content: '### Diseño Técnico\nImplementado correctamente.' }, finish_reason: 'stop' }] },
      ])
    }) as typeof fetch

    try {
      const res = await streamLlmPhase({
        sessionId: undefined,
        phaseName: 'Fase 2: Test transición a sub_agent',
        sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
        roleId: 'ComponentTechnical_Designer',
        systemPrompt: 'Diseña e implementa.',
        userPrompt: 'Implementa Demo.Access.',
        tools: [
          ...getSubAgentToolSpecs(),
          {
            type: 'function',
            function: { name: 'fs_list_dir', description: 'List', parameters: { type: 'object', properties: {} } },
          },
        ],
        maxToolIterations: 1,
        unlimitedSubagentIterations: true,
        requireSubagentExecution: true,
        subagentEnrichment: { projectRootDir: 'demo', sourceDir: 'demo/src' },
        requireLiveLlm: true,
        defaultFallback: () => ({ content: 'fallback' }),
      })
      assert.equal(res.subagentFiles?.length, 1, 'Debe haber permitido invocar sub_agent tras agotar la exploración previa')
      assert.equal(res.subagentFiles?.[0].path, 'demo/src/access.ts')
    } finally {
      globalThis.fetch = originalFetch
      setSubagentRunnerOverride(null)
    }
  }

  // 4. Verificar flujo unificado: Scheduler DAG -> Fase 2 Implementación -> Digest determinista -> Fase 3 QA & Builder
  const baseState: SDLCStateType = {
    sessionId: 101,
    threadId: 'thread-phase2-unified',
    workspacePath: '/tmp/ws',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    activeSkill: 'ComponentTechnical_Designer',
    discoveryCompleted: true,
    discoveryInputValid: true,
    useCases: [],
    marketArchStandard: 'Clean Architecture',
    phase0Data: null,
    designDocument: null,
    mcpServerConfig: null,
    enterpriseLandscape: null,
    componentsGraph: {
      'App.Core': {
        id: 'App.Core',
        name: 'App Core',
        description: 'Núcleo de dominio puro',
        dependsOn: [],
        status: 'READY',
      },
      'App.Service': {
        id: 'App.Service',
        name: 'App Service',
        description: 'Casos de uso sobre Core',
        dependsOn: ['App.Core'],
        status: 'BLOCKED',
      },
    },
    projectPlan: { milestones: [], backlog: [] },
    frameworkConfig: {
      framework: 'TypeScript',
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
    phase2DesignApproved: false,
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

  // Scheduler despacha App.Core primero
  const sched1 = await node_component_scheduler(baseState)
  assert.equal(sched1.activeComponentId, 'App.Core')
  assert.equal(sched1.currentPhase, '2_TECHNICAL_DESIGN_GATE')

  // Fase 2 implementa App.Core y extrae Digest automáticamente (sin pasar por Gatekeeper 2.2)
  const p2Core = await node_phase2_implement_component({
    ...baseState,
    ...sched1,
    componentsGraph: sched1.componentsGraph!,
  })
  assert.equal(p2Core.componentsGraph!['App.Core'].status, 'VERIFIED')
  assert.ok(p2Core.componentInterfaceDigests!['App.Core'], 'Debe extraer ComponentInterfaceDigest al cierre de Fase 2')
  assert.equal(p2Core.activeComponentId, null)

  // Scheduler despacha ahora App.Service (desbloqueado por App.Core)
  const stateAfterCore: SDLCStateType = {
    ...baseState,
    componentsGraph: p2Core.componentsGraph!,
    componentInterfaceDigests: p2Core.componentInterfaceDigests!,
  }
  const sched2 = await node_component_scheduler(stateAfterCore)
  assert.equal(sched2.activeComponentId, 'App.Service')

  // Fase 2 implementa App.Service
  const p2Svc = await node_phase2_implement_component({
    ...stateAfterCore,
    ...sched2,
    componentsGraph: sched2.componentsGraph!,
  })
  assert.equal(p2Svc.componentsGraph!['App.Service'].status, 'VERIFIED')

  // Scheduler detecta todos los componentes implementados -> transiciona a Fase 3 QA Tester & Builder global
  const sched3 = await node_component_scheduler({
    ...stateAfterCore,
    componentsGraph: p2Svc.componentsGraph!,
    componentInterfaceDigests: p2Svc.componentInterfaceDigests!,
  })
  assert.equal(sched3.currentPhase, '3_COMPONENT_CONSTRUCTION')
  assert.equal(sched3.activeSkill, 'QA_Tester_Builder')
  assert.equal(sched3.activeComponentId, null)

  // Test 7.5: Validaciones estáticas adicionales (TS1361 import type sobre función, TS2304 símbolo usado sin importar, TS2779 optional chaining LHS, TS2591 node:crypto, delimitador desbalanceado)
  const searchDep = new Map<string, string>([
    [
      'secure-store/src/SearchUtils.ts',
      `export interface MatchRange { start: number; end: number }\nexport function normalizeSearchText(s: string): string { return s.toLowerCase() }\nexport function findMatchRanges(t: string, q: string): MatchRange[] { return [] }`,
    ],
  ])
  const badValueAsType = validateGeneratedSubagentCode({
    filePath: 'secure-store/tests/SearchUtils.test.ts',
    kind: 'test',
    content: `import { describe, it, expect } from 'vitest'\nimport type { findMatchRanges } from '../src/SearchUtils.ts'\ndescribe('x', () => { it('a', () => { expect(normalizeSearchText('A')).toBe('a'); expect(findMatchRanges('a', 'a')).toEqual([]) }) })`,
    dependencyContents: searchDep,
  })
  assert.equal(badValueAsType.ok, false)
  assert.ok(badValueAsType.issues.some((i) => i.includes('TS1361')), 'Debe detectar import type sobre función usada en runtime')
  assert.ok(
    badValueAsType.issues.some((i) => i.includes('TS2304') && i.includes('normalizeSearchText')),
    'Debe detectar símbolos exportados por dependencias usados sin importar',
  )

  const badOptChain = validateGeneratedSubagentCode({
    filePath: 'secure-store/src/View.ts',
    kind: 'source',
    content: `export class View { btn?: HTMLButtonElement; update() { this.btn?.disabled = true } }`,
  })
  assert.equal(badOptChain.ok, false)
  assert.ok(badOptChain.issues.some((i) => i.includes('TS2779')), 'Debe detectar asignación sobre optional chaining LHS')

  const badNodeCrypto = validateGeneratedSubagentCode({
    filePath: 'secure-store/src/PasswordGen.ts',
    kind: 'source',
    content: `import { randomBytes } from 'node:crypto'\nexport function gen(): string { return randomBytes(8).toString('hex') }`,
    codingRules: {
      applicable: true,
      projectId: 'secure-store',
      projectRootDir: 'secure-store',
      compilerAndLanguageRules: ['lib: ["ES2023", "DOM"], sin @types/node'],
      forbiddenPatterns: [],
      moduleAndImportConventions: [],
      lintAndQualityRules: [],
      testingRules: [],
      sourceFilesConsulted: ['tsconfig.json'],
    },
  })
  assert.equal(badNodeCrypto.ok, false)
  assert.ok(badNodeCrypto.issues.some((i) => i.includes('TS2591')), 'Debe detectar importación node:crypto en proyecto navegador')

  const badDelimiter = validateGeneratedSubagentCode({
    filePath: 'secure-store/tests/Sanitizer.test.ts',
    kind: 'test',
    content: `import { describe, it, expect } from 'vitest'\ndescribe('s', () => {\n  it('a', () => {\n    expect({ a: 1 }).toEqual({ a: 1 }}});\n  });\n});`,
  })
  assert.equal(badDelimiter.ok, false)
  assert.ok(badDelimiter.issues.some((i) => i.includes('Delimitador desbalanceado')), 'Debe detectar llaves/paréntesis sobrantes')

  // Test 7.6: Validaciones descubiertas en E2E real (tests filtrados en src/index.ts, jest.fn() en Vitest, it('...') { sin flecha)
  const testCodeInSource = validateGeneratedSubagentCode({
    filePath: 'secure-store/src/access/index.ts',
    kind: 'source',
    content: `import { describe, it, expect } from 'vitest'\ndescribe('barrel', () => { it('works', () => { expect(1).toBe(1) }) })`,
  })
  assert.equal(testCodeInSource.ok, false)
  assert.ok(testCodeInSource.issues.some((i) => i.includes('pruebas unitarias')), 'Debe rechazar código describe/it dentro de src/')

  const jestAndMissingArrow = validateGeneratedSubagentCode({
    filePath: 'secure-store/tests/access/validation.test.ts',
    kind: 'test',
    content: `import { describe, it, expect } from 'vitest'\ndescribe('v', () => {\n  it('checks form') {\n    const fn = jest.fn()\n    expect(fn).toBeDefined()\n  }\n})`,
  })
  assert.equal(jestAndMissingArrow.ok, false)
  assert.ok(jestAndMissingArrow.issues.some((i) => i.includes('vi.fn()')), 'Debe rechazar jest.fn() en Vitest')
  assert.ok(jestAndMissingArrow.issues.some((i) => i.includes(', () =>')), 'Debe detectar it(...) { sin callback flecha')

  // Test 7.7: casos_prueba_clave y depends_on_files toleran string plano (evita .slice().map is not a function)
  setSubagentRunnerOverride(async ({ userPrompt }) => {
    assert.ok(userPrompt.includes('caso A') && userPrompt.includes('caso B'), 'Debe convertir casos_prueba_clave string en lista')
    return {
      sourceCode: 'export const x = 1;',
      testCode: "import { describe, it, expect } from 'vitest'\nimport { x } from '../src/x.ts'\ndescribe('x', () => { it('ok', () => expect(x).toBe(1)) })",
    }
  })
  const strPool = new ComponentSubagentPool({
    defaultComponentId: 'Demo.StrCases',
    projectRootDir: 'demo',
    sourceDir: 'demo/src',
    testDir: 'demo/tests',
  })
  strPool.enqueue({
    id_componente: '',
    ruta_codigo: 'demo/src/x.ts',
    ruta_test: 'demo/tests/x.test.ts',
    casos_prueba_clave: '- caso A\n- caso B' as unknown as string[],
    depends_on_files: '' as unknown as string[],
  })
  const strSnap = await strPool.waitForWorking('Demo.StrCases', 5000)
  assert.equal(strSnap.failedCount, 0, 'casos_prueba_clave como string no debe lanzar TypeError')
  assert.equal(strSnap.completedCount, 1)
  setSubagentRunnerOverride(null)

  // 8. Reglas agnósticas de contexto en sub-agentes:
  //    - `buildCompactCodingRulesBlock` conserva `lintAndQualityRules` incluso en `compactMode`
  //    - `buildSubagentPrompts` expone `[DEPENDENCIAS E IMPORTACIONES DISPONIBLES]` (no `[IMPORTACIONES REQUERIDAS]`)
  //      con directiva de importación condicional y prohibición de reimplementar
  //    - `mode: 'fix'` aclara que se permite eliminar imports, variables locales o parámetros no usados
  const compactRulesText = buildCompactCodingRulesBlock(
    {
      projectId: 'demo',
      projectName: 'Demo',
      projectRootDir: 'demo',
      stackTitle: 'Generic Stack',
      analyzedAt: new Date().toISOString(),
      applicable: true,
      summary: 'Strict rules',
      sourceConfigFiles: ['config.json'],
      compilerAndLanguageRules: ['rule-compiler-1'],
      forbiddenPatterns: ['rule-forbidden-1', 'rule-forbidden-2', 'rule-forbidden-3', 'rule-forbidden-4', 'rule-forbidden-5', 'rule-forbidden-6'],
      moduleAndImportConventions: ['rule-mod-1'],
      lintAndQualityRules: ['noUnusedLocals', 'noUnusedParameters'],
      testingRules: ['rule-test-1'],
    },
    true,
  )
  assert.ok(compactRulesText.includes('noUnusedLocals'), 'compactMode debe preservar lintAndQualityRules')
  assert.ok(compactRulesText.includes('noUnusedParameters'), 'compactMode debe preservar lintAndQualityRules')
  assert.ok(compactRulesText.includes('rule-forbidden-6'), 'compactMode no debe recortar la 6ª regla prohibida')
  assert.ok(
    compactRulesText.indexOf('rule-forbidden-1') < compactRulesText.indexOf('rule-test-1'),
    'Las reglas prohibitivas/compilación deben aparecer antes que las reglas secundarias de pruebas',
  )

  let capturedCreateSystemPrompt = ''
  let capturedCreateUserPrompt = ''
  let capturedFixUserPrompt = ''
  let capturedFixExistingUserPrompt = ''
  setSubagentRunnerOverride(async ({ task, systemPrompt, userPrompt }) => {
    if (task.mode === 'fix' && task.ruta_codigo?.endsWith('existing-fix.ts')) {
      capturedFixExistingUserPrompt = userPrompt
      return { sourceCode: 'export const ok = true\n' }
    }
    if (task.mode === 'fix') {
      capturedFixUserPrompt = userPrompt
      return { sourceCode: 'export const ok = true\n' }
    }
    capturedCreateSystemPrompt = systemPrompt
    capturedCreateUserPrompt = userPrompt
    return { sourceCode: 'export const ok = true\n' }
  })
  // Preparar un fichero existente en workspace para validar que mode: 'fix' NO re-inyecta imports especulativos hidratados
  const existingPoolSetup = new ComponentSubagentPool({ projectRootDir: 'demo' })
  setSubagentRunnerOverride(async () => ({ sourceCode: 'import { StaleSpecImport } from "./helper.ts"\nexport const ok = true\n' }))
  existingPoolSetup.enqueue({
    id_componente: 'Demo.Setup',
    mode: 'create',
    ruta_codigo: 'demo/src/existing-fix.ts',
    responsabilidad_e_invariantes: 'Fichero previo en disco',
  })
  await existingPoolSetup.waitForWorking('Demo.Setup', 5000)

  setSubagentRunnerOverride(async ({ task, systemPrompt, userPrompt }) => {
    if (task.mode === 'fix' && task.ruta_codigo?.endsWith('existing-fix.ts')) {
      capturedFixExistingUserPrompt = userPrompt
      return { sourceCode: 'export const ok = true\n' }
    }
    if (task.mode === 'fix') {
      capturedFixUserPrompt = userPrompt
      return { sourceCode: 'export const ok = true\n' }
    }
    capturedCreateSystemPrompt = systemPrompt
    capturedCreateUserPrompt = userPrompt
    return { sourceCode: 'export const ok = true\n' }
  })

  const importPromptPool = new ComponentSubagentPool({
    projectRootDir: 'demo',
    persistedFileTaskSpecs: {
      'demo/src/existing-fix.ts': {
        id_componente: 'Demo.Core',
        ruta_codigo: 'demo/src/existing-fix.ts',
        importaciones: [{ from: './helper.ts', symbols: ['StaleSpecImport'] }],
        interfaces_consumidas: ['from "./helper.ts": StaleSpecImport'],
        interfaces_exportadas: ['ok: boolean'],
      },
    },
  })
  importPromptPool.enqueue({
    id_componente: 'Demo.Core',
    mode: 'create',
    ruta_codigo: 'demo/src/service.ts',
    importaciones: [{ from: './helper.ts', symbols: ['formatValue', 'UnusedHelper'] }],
    responsabilidad_e_invariantes: 'Servicio de ejemplo',
  })
  importPromptPool.enqueue({
    id_componente: 'Demo.Core',
    mode: 'fix',
    ruta_codigo: 'demo/src/fixme.ts',
    errores_a_corregir: 'Unused import',
    instrucciones_reparacion: 'Retirar import no usado',
  })
  importPromptPool.enqueue({
    id_componente: 'Demo.Core',
    mode: 'fix',
    ruta_codigo: 'demo/src/existing-fix.ts',
    errores_a_corregir: 'Unused import StaleSpecImport',
    instrucciones_reparacion: 'Eliminar import no utilizado',
  })
  const importPromptSnap = await importPromptPool.waitForWorking('Demo.Core', 5000)
  assert.equal(importPromptSnap.failedCount, 0)
  setSubagentRunnerOverride(null)

  assert.ok(
    capturedCreateSystemPrompt.includes('Higiene estricta de declaraciones y dependencias') &&
      capturedCreateSystemPrompt.includes('mecanismo idiomático de descarte/ignorado del lenguaje objetivo'),
    'El system prompt debe incluir la regla agnóstica de higiene de declaraciones y descarte idiomático de parámetros',
  )
  assert.ok(
    capturedCreateUserPrompt.includes('[DEPENDENCIAS E IMPORTACIONES DISPONIBLES]'),
    'El prompt de creación debe usar [DEPENDENCIAS E IMPORTACIONES DISPONIBLES]',
  )
  assert.ok(
    !capturedCreateUserPrompt.includes('[IMPORTACIONES REQUERIDAS]'),
    'El prompt de creación no debe forzar [IMPORTACIONES REQUERIDAS]',
  )
  assert.ok(
    capturedCreateUserPrompt.includes('únicamente si los necesitas') &&
      capturedCreateUserPrompt.includes('NO está permitido reimplementar'),
    'El bloque de imports debe permitir omitir los no usados y prohibir reimplementar',
  )
  assert.ok(
    !capturedCreateUserPrompt.includes('"imports":'),
    'La proyección de partial.spec.json en el prompt no debe duplicar la lista especulativa de imports',
  )
  assert.ok(
    capturedFixUserPrompt.includes('eliminar imports, variables locales o parámetros no usados') &&
      capturedFixUserPrompt.includes('mecanismo idiomático de descarte/ignorado del lenguaje'),
    'La regla anti-borrado en modo fix debe aclarar la higiene de símbolos no usados y el descarte idiomático',
  )
  assert.ok(
    !capturedFixExistingUserPrompt.includes('[DEPENDENCIAS E IMPORTACIONES DISPONIBLES]') &&
      !capturedFixExistingUserPrompt.includes('[INTERFACES CONSUMIDAS POR ESTE FICHERO'),
    'En modo fix sobre un fichero existente no se deben re-inyectar las importaciones especulativas hidratadas de Fase 2',
  )

  // 9. Simetría src/ y tests/ en paquetes externos permitidos de Fase 1.5
  const srcDisallowedPkg = validateGeneratedSubagentCode({
    filePath: 'demo/src/service.ts',
    kind: 'source',
    content: `import { magic } from 'non-existent-pkg'\nexport function run() { return magic() }\n`,
    allowedExternalPackages: ['zod', 'vitest'],
  })
  assert.equal(srcDisallowedPkg.ok, false, 'src/ debe rechazar paquetes externos ausentes en allowedExternalPackages')
  assert.ok(srcDisallowedPkg.issues.some((i) => i.includes('Paquete externo no permitido')))

  const testDisallowedPkg = validateGeneratedSubagentCode({
    filePath: 'demo/tests/service.test.ts',
    kind: 'test',
    content: `import { describe, it, expect } from 'vitest'\nimport { fake } from 'non-existent-pkg'\ndescribe('s', () => { it('ok', () => expect(fake).toBeDefined()) })\n`,
    allowedExternalPackages: ['zod', 'vitest'],
  })
  assert.equal(testDisallowedPkg.ok, false, 'tests/ debe rechazar paquetes externos ausentes en allowedExternalPackages con la misma regla que src/')
  assert.ok(testDisallowedPkg.issues.some((i) => i.includes('Paquete externo no permitido')))

  const srcAllowedPkg = validateGeneratedSubagentCode({
    filePath: 'demo/src/service.ts',
    kind: 'source',
    content: `import { z } from 'zod'\nexport const schema = z.string()\n`,
    allowedExternalPackages: ['zod', 'vitest'],
  })
  assert.equal(srcAllowedPkg.ok, true, 'Paquete listado en allowedExternalPackages debe pasar')

  // 10. División determinista ligera por kind, cero duplicación de JSON en prompt y auditoría compacta / determinista de barrel
  {
    const richSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Theming',
      projectId: 'demo',
      projectRootDir: 'demo',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: [],
      summary: {
        purpose: 'Gestión de tema',
        approachName: 'Modular',
        invariants: ['Invariante global 1', 'Invariante global 2'],
      },
      externalDependencies: [],
      files: [
        {
          path: 'demo/src/theming/helper.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Helper de tema',
          dependsOnFiles: [],
          imports: [],
          exports: [
            {
              name: 'ThemeConfig',
              kind: 'interface',
              signature: 'interface ThemeConfig',
              dataRole: 'value_object',
              description: 'Descripción extensa de ThemeConfig',
              fields: [
                {
                  name: 'mode',
                  type: 'string',
                  required: true,
                  description: 'Descripción larga del campo mode',
                  constraints: 'solo dark',
                },
              ],
            },
            {
              name: 'resolveTheme',
              kind: 'function',
              signature: 'function resolveTheme(cfg: ThemeConfig): string',
              dataRole: 'service_or_logic',
              description: 'Descripción larga de resolveTheme',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Resuelve tema',
                behaviorSteps: ['Paso interno 1', 'Paso interno 2', 'Paso interno 3'],
                usedDataEntities: [],
                validations: ['cfg.mode no vacío'],
                failureModes: [
                  { condition: 'mode vacío', mechanism: 'throw', errorTypeOrCode: 'INVALID_MODE' },
                ],
                sideEffects: ['pure'],
                mappingRules: ['dark -> #121212'],
                collaboratorCalls: [],
              },
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo/tests/theming/helper.test.ts',
        },
        {
          path: 'demo/src/theming/service.ts',
          kind: 'source',
          layer: 'application',
          responsibility: 'Servicio orquestador de tema',
          dependsOnFiles: ['demo/src/theming/helper.ts'],
          imports: [
            {
              from: './helper.ts',
              sourceType: 'internal_file',
              symbols: [
                { name: 'ThemeConfig', typeOnly: true },
                { name: 'resolveTheme', typeOnly: false },
              ],
            },
          ],
          exports: [
            {
              name: 'runTheming',
              kind: 'function',
              signature: 'function runTheming(cfg: ThemeConfig): string',
              dataRole: 'service_or_logic',
              functionBehavior: {
                implementsFeatures: ['F1'],
                behaviorSteps: ['Delegar en resolveTheme'],
                usedDataEntities: [],
                validations: ['cfg definido'],
                failureModes: [
                  { condition: 'cfg nulo', mechanism: 'throw', errorTypeOrCode: 'NULL_CFG' },
                ],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo/tests/theming/service.test.ts',
        },
        {
          path: 'demo/tests/theming/service.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas unitarias de service.ts',
          dependsOnFiles: ['demo/src/theming/service.ts'],
          sutPath: 'demo/src/theming/service.ts',
          imports: [
            {
              from: '../../src/theming/service.ts',
              sourceType: 'internal_file',
              symbols: [{ name: 'runTheming', typeOnly: false }],
            },
          ],
          exports: [],
          businessConstants: [],
          testCases: [
            {
              id: 'T1',
              targetSymbol: 'runTheming',
              scenario: 'Resuelve tema válido',
              expectedOutcome: 'Devuelve #121212',
              category: 'nominal',
            },
          ],
        },
        {
          path: 'demo/src/theming/index.ts',
          kind: 'barrel',
          layer: 'application',
          responsibility: 'Barrel público del módulo',
          dependsOnFiles: ['demo/src/theming/helper.ts', 'demo/src/theming/service.ts'],
          imports: [
            {
              from: './helper.ts',
              sourceType: 'internal_file',
              symbols: [
                { name: 'ThemeConfig', typeOnly: true },
                { name: 'resolveTheme', typeOnly: false },
              ],
            },
            {
              from: './service.ts',
              sourceType: 'internal_file',
              symbols: [{ name: 'runTheming', typeOnly: false }],
            },
          ],
          exports: [
            { name: 'ThemeConfig', kind: 'interface', signature: 'interface ThemeConfig' },
            { name: 'resolveTheme', kind: 'function', signature: 'function resolveTheme(cfg: ThemeConfig): string' },
            { name: 'runTheming', kind: 'function', signature: 'function runTheming(cfg: ThemeConfig): string' },
          ],
          businessConstants: [],
        },
      ],
    }

    // 10a. `source`: conserva su propio functionBehavior pero elimina functionBehavior/descripciones de dependencias
    const { partialJson: svcPartial, subagentTask: svcTask } = compilePartialFileSpecJson({
      spec: richSpec,
      file: richSpec.files[1],
      mode: 'create',
    })
    assert.ok(svcPartial.exportsToDefine[0].functionBehavior?.behaviorSteps.length === 1)
    const consumedCfg = svcPartial.consumedContracts[0].symbols.find((s) => s.name === 'ThemeConfig')
    const consumedFn = svcPartial.consumedContracts[0].symbols.find((s) => s.name === 'resolveTheme')
    assert.equal(consumedCfg?.fields?.[0]?.name, 'mode', 'source debe conservar fields mínimos de tipos consumidos')
    assert.equal(consumedCfg?.fields?.[0]?.description, undefined, 'source no debe copiar prosa de fields consumidos')
    assert.equal(consumedFn?.functionBehavior, undefined, 'source no debe copiar functionBehavior interno de colaboradores')

    // 10b. `test`: consumedContracts ligero (sin functionBehavior/fields/methods)
    const { partialJson: testPartial } = compilePartialFileSpecJson({
      spec: richSpec,
      file: richSpec.files[2],
      mode: 'create',
    })
    assert.equal(testPartial.consumedContracts[0].symbols[0].functionBehavior, undefined, 'test no debe duplicar functionBehavior del SUT')
    assert.equal(testPartial.consumedContracts[0].symbols[0].signature, 'function runTheming(cfg: ThemeConfig): string')

    // 10c. `barrel`: ultra-ligero (sin signatures/fields/behavior/invariantes del componente)
    const { partialJson: barrelPartial, subagentTask: barrelTask } = compilePartialFileSpecJson({
      spec: richSpec,
      file: richSpec.files[3],
      mode: 'create',
    })
    assert.equal(barrelPartial.consumedContracts[0].symbols[0].signature, undefined, 'barrel no debe expandir firmas en consumedContracts')
    assert.equal(barrelPartial.consumedContracts[0].symbols[0].fields, undefined, 'barrel no debe expandir fields en consumedContracts')
    assert.equal(barrelPartial.constraints.length, 0, 'barrel no debe duplicar invariantes de negocio del componente')

    // 10d. Auditoría determinista de barrel (0 LLM) + payload compacto para source
    const barrelPass = await auditGeneratedFileContractWithLlm({
      jobId: 'j-barrel-ok',
      filePath: 'demo/src/theming/index.ts',
      fileKind: 'barrel',
      mode: 'create',
      content: `export type { ThemeConfig } from './helper.ts'\nexport { resolveTheme } from './helper.ts'\nexport { runTheming } from './service.ts'\n`,
      exportsToDefine: barrelPartial.exportsToDefine,
      consumedContracts: barrelPartial.consumedContracts,
      resolvedDependencies: [],
    })
    assert.equal(barrelPass.auditedBy, 'deterministic')
    assert.equal(barrelPass.verdict, 'PASS')

    const barrelFail = await auditGeneratedFileContractWithLlm({
      jobId: 'j-barrel-miss',
      filePath: 'demo/src/theming/index.ts',
      fileKind: 'barrel',
      mode: 'create',
      content: `export { resolveTheme } from './helper.ts'\n`,
      exportsToDefine: barrelPartial.exportsToDefine,
      consumedContracts: barrelPartial.consumedContracts,
      resolvedDependencies: [],
    })
    assert.equal(barrelFail.auditedBy, 'deterministic')
    assert.equal(barrelFail.verdict, 'FAIL')
    assert.ok(barrelFail.missingOrDriftedExports.some((e) => e.symbolName === 'runTheming'))

    const compactAudit = buildCompactContractAuditPayload({
      filePath: 'demo/src/theming/service.ts',
      fileKind: 'source',
      mode: 'create',
      content: 'export function runTheming() { return "#121212" }\n',
      exportsToDefine: svcPartial.exportsToDefine,
      consumedContracts: svcPartial.consumedContracts,
      resolvedDependencies: [],
      allowedExternalPackages: ['vitest'],
    })
    const compactAuditJson = JSON.stringify(compactAudit)
    assert.ok(!compactAuditJson.includes('behaviorSteps'), 'El payload del auditor no debe incluir behaviorSteps')
    assert.ok(compactAuditJson.includes('NULL_CFG'), 'El payload del auditor debe conservar failureModes del propio fichero')

    // 10e. Prompt de sub-agente determinista: cero volcado duplicado de .partial.spec.json y barrel sin cuerpos de dependencias
    let capturedSvcPrompt = ''
    let capturedBarrelPrompt = ''
    setSubagentRunnerOverride(async ({ task, userPrompt }) => {
      if (task.ruta_codigo?.endsWith('service.ts')) {
        capturedSvcPrompt = userPrompt
        return { sourceCode: `import type { ThemeConfig } from './helper.ts'\nimport { resolveTheme } from './helper.ts'\nexport function runTheming(cfg: ThemeConfig): string { return resolveTheme(cfg) }\n` }
      }
      if (task.ruta_codigo?.endsWith('index.ts')) {
        capturedBarrelPrompt = userPrompt
        return { sourceCode: `export type { ThemeConfig } from './helper.ts'\nexport { resolveTheme } from './helper.ts'\nexport { runTheming } from './service.ts'\n` }
      }
      return { sourceCode: `export interface ThemeConfig { mode: string }\nexport function resolveTheme(cfg: ThemeConfig): string { return cfg.mode }\n` }
    })
    const slimPool = new ComponentSubagentPool({ projectRootDir: 'demo' })
    const { subagentTask: helperTask } = compilePartialFileSpecJson({
      spec: richSpec,
      file: richSpec.files[0],
      mode: 'create',
    })
    slimPool.enqueue(helperTask)
    slimPool.enqueue(svcTask)
    slimPool.enqueue(barrelTask)
    const slimSnap = await slimPool.waitForWorking('Demo.Theming', 5000)
    setSubagentRunnerOverride(null)
    assert.equal(slimSnap.failedCount, 0)
    assert.ok(
      !capturedSvcPrompt.includes('[ESPECIFICACIÓN PARCIAL DEL FICHERO'),
      'En el camino determinista .spec.json el prompt no debe duplicar ni truncar [ESPECIFICACIÓN PARCIAL DEL FICHERO]',
    )
    assert.ok(
      capturedSvcPrompt.includes('Delegar en resolveTheme'),
      'El prompt de source debe conservar los behaviorSteps proyectados del propio fichero',
    )
    assert.ok(
      capturedBarrelPrompt.includes('[TIPO DE FICHERO: BARREL DE RE-EXPORTACIÓN]'),
      'El prompt de barrel debe incluir su directiva específica',
    )
    assert.ok(
      !capturedBarrelPrompt.includes('[CÓDIGO REAL DE '),
      'El prompt de barrel no debe inyectar cuerpos completos de implementación de dependencias',
    )

    // 10f. Regresiones Prueba 41:
    //   - extractComponentInterfaceDigest debe extraer funciones con paréntesis anidados, retornos multilínea,
    //     constantes tipadas multilínea y re-exports `export { ... }` / `export type { ... }` sin truncar en 28.
    //   - buildCompactContractAuditPayload no debe truncar ficheros >14 KB (ej. 20 KB) ocultando exports finales.
    const complexTsSource = [
      `export const CANVAS_DOT_GRID: {\n  readonly dotSizePx: number;\n  readonly spacingPx: number;\n} = { dotSizePx: 2, spacingPx: 24 };`,
      `export function readSystemVisualPreferences(matchMediaImpl?: ((query: string) => boolean) | null): SystemVisualPreferences { return {} as any }`,
      `export function deriveMotionPreferences(preferences: SystemVisualPreferences): {\n  readonly reduceMotion: boolean;\n  readonly animationScale: number;\n} { return { reduceMotion: false, animationScale: 1 } }`,
      `export function subscribeSystemVisualPreferences(listener: (preferences: SystemVisualPreferences) => void): () => void { return () => {} }`,
      `export function mapSystemColorSchemeToThemeMode(preferences: SystemVisualPreferences): ThemeModeId { return 'dark' }`,
      `export type { ThemeConfig, ThemeModeId } from './types.ts'`,
      `export { helperA, helperB as renamedB } from './helpers.ts'`,
    ].join('\n\n')
    const digest = extractComponentInterfaceDigest({
      component: {
        id: 'Demo.Theming',
        name: 'Theming',
        description: '',
        dependsOn: [],
        status: 'IN_BUILD',
        files: [{ path: 'demo/src/theming/system-preferences.ts', content: complexTsSource }],
      },
    })
    const extractedAll = digest.files[0].exports.join(' | ')
    assert.ok(extractedAll.includes('CANVAS_DOT_GRID'), 'Debe extraer const con tipo objeto multilínea')
    assert.ok(extractedAll.includes('readSystemVisualPreferences'), 'Debe extraer función con paréntesis anidados en parámetro callback')
    assert.ok(extractedAll.includes('deriveMotionPreferences'), 'Debe extraer función con retorno objeto multilínea')
    assert.ok(extractedAll.includes('subscribeSystemVisualPreferences'), 'Debe extraer función con callback y retorno función')
    assert.ok(extractedAll.includes('mapSystemColorSchemeToThemeMode'), 'Debe extraer función normal')
    assert.ok(extractedAll.includes('type ThemeConfig') && extractedAll.includes('type ThemeModeId'), 'Debe extraer export type { ... }')
    assert.ok(extractedAll.includes('helperA') && extractedAll.includes('renamedB'), 'Debe extraer export { ... as ... }')

    const largeSource = `${'// filler line\n'.repeat(1100)}export function applyThemeToDocument(): void { /* end */ }\n`
    assert.ok(largeSource.length > 16000)
    const largeAudit = buildCompactContractAuditPayload({
      filePath: 'demo/src/theming/theme-composition.ts',
      fileKind: 'source',
      mode: 'create',
      content: largeSource,
      exportsToDefine: [],
      consumedContracts: [],
      resolvedDependencies: [],
    })
    assert.ok(
      String(largeAudit.generatedCode).includes('export function applyThemeToDocument'),
      'El auditor no debe truncar ficheros de 16-25 KB a 14 KB ocultando exports al final del fichero',
    )

    // 10g. Extractor agnóstico sin adaptadores por lenguaje (Kotlin / Java / Rust / Python / Go) + declarationOutline en auditor
    const kotlinSource = `package com.demo.billing\n\npublic data class Invoice(val id: String)\npublic fun calculateTax(amount: Double, rule: (Double) -> Double): Double {\n  return rule(amount)\n}\nprivate fun internalCalc(): Double = 0.0\n`
    const kotlinDigest = extractComponentInterfaceDigest({
      component: {
        id: 'Demo.Kotlin',
        name: 'Kotlin',
        description: '',
        dependsOn: [],
        status: 'IN_BUILD',
        files: [{ path: 'billing/src/Invoice.kt', content: kotlinSource }],
      },
    })
    const kotlinExports = kotlinDigest.files[0].exports.join(' | ')
    assert.ok(kotlinExports.includes('Invoice'), 'El extractor agnóstico debe extraer clases en Kotlin sin adaptador dedicado')
    assert.ok(kotlinExports.includes('calculateTax'), 'El extractor agnóstico debe extraer funciones con callback en Kotlin sin adaptador dedicado')
    assert.ok(!kotlinExports.includes('internalCalc'), 'El extractor agnóstico debe omitir funciones private en Kotlin')

    const kotlinAudit = buildCompactContractAuditPayload({
      filePath: 'billing/tests/InvoiceTest.kt',
      fileKind: 'test',
      mode: 'create',
      content: 'class InvoiceTest {}',
      exportsToDefine: [],
      consumedContracts: [],
      resolvedDependencies: [
        { path: 'billing/src/Invoice.kt', exports: kotlinDigest.files[0].exports, content: kotlinSource },
      ],
    })
    const depsArr = kotlinAudit.resolvedDependencies as Array<{ declarationOutline?: string }>
    assert.ok(
      depsArr[0]?.declarationOutline?.includes('calculateTax'),
      'El auditor debe recibir declarationOutline agnóstico de cada dependencia',
    )
  }

  // 11. Punto 4 (100% agnóstico):
  //   - 4A: allowedValues en tipos de error + validación determinista UNDECLARED_ERROR_CODE en L1 y L2
  //   - 4B: summary.sharedConventions propagadas a parciales de hermanos y consumidores + inyección en prompt
  //   - 4C: cobertura determinista de testCases[].targetSymbol en validateGeneratedSubagentCode (agnóstico a lenguaje)
  {
    const providerSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Design.Tokens',
      projectId: 'demo',
      projectRootDir: 'demo',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: [],
      summary: {
        purpose: 'Catálogo de tokens visuales',
        approachName: 'Catálogo cerrado',
        invariants: ['Todos los tokens pertenecen al catálogo'],
        sharedConventions: [
          {
            name: 'Prefijo de identificadores',
            rule: 'Todos los identificadores de color comienzan por cv- y las variables CSS por --cv-',
            canonicalValues: ['cv-accent-cobalt', 'cv-note-butter'],
          },
        ],
      },
      externalDependencies: [],
      files: [
        {
          path: 'demo/src/tokens/types.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Tipos y códigos de error del catálogo',
          dependsOnFiles: [],
          imports: [],
          exports: [
            {
              name: 'TokenErrorCode',
              kind: 'enum',
              signature: 'enum TokenErrorCode { INVALID_HEX, UNKNOWN_TOKEN }',
              dataRole: 'error_type',
              allowedValues: ['INVALID_HEX', 'UNKNOWN_TOKEN'],
              description: 'Códigos cerrados de error del catálogo.',
            },
          ],
          businessConstants: [],
        },
        {
          path: 'demo/src/tokens/colors.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Validación de colores del catálogo',
          dependsOnFiles: ['demo/src/tokens/types.ts'],
          imports: [
            {
              from: 'demo/src/tokens/types.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Design.Tokens',
              symbols: [{ name: 'TokenErrorCode', typeOnly: true }],
            },
          ],
          exports: [
            {
              name: 'parseHex',
              kind: 'function',
              signature: 'function parseHex(value: string): string',
              dataRole: 'service_or_logic',
              description: 'Valida color hex',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Normaliza hex',
                behaviorSteps: ['Recorta espacios', 'Valida dígitos hexadecimales'],
                usedDataEntities: [],
                validations: ['Debe ser hex válido'],
                failureModes: [
                  {
                    condition: 'Hex inválido',
                    mechanism: 'throw',
                    errorTypeOrCode: "TokenError('UNDECLARED_HEX_CODE')",
                  },
                ],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
          businessConstants: [
            { name: 'MAX_HEX_LEN', valueOrRule: '7', purpose: 'Longitud máxima con #' },
          ],
          pairedTestPath: 'demo/tests/tokens/colors.test.ts',
        },
        {
          path: 'demo/tests/tokens/colors.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas unitarias de parseHex',
          dependsOnFiles: ['demo/src/tokens/colors.ts'],
          sutPath: 'demo/src/tokens/colors.ts',
          imports: [
            {
              from: 'demo/src/tokens/colors.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Design.Tokens',
              symbols: [{ name: 'parseHex', typeOnly: false }],
            },
          ],
          exports: [],
          businessConstants: [],
          testCases: [
            {
              id: 'T-HEX-1',
              targetSymbol: 'parseHex',
              scenario: 'Rechaza hex inválido',
              expectedOutcome: 'Lanza error con código INVENTED_TEST_CODE',
              category: 'error',
            },
          ],
        },
      ],
    }

    const l1Issues = validateComponentSpecLevel1(providerSpec, { projectRootDir: 'demo' })
    const undeclaredL1 = l1Issues.filter((i) => i.code === 'UNDECLARED_ERROR_CODE')
    assert.equal(undeclaredL1.length, 2, 'L1 debe detectar códigos no declarados tanto en failureModes como en testCases error')
    assert.ok(undeclaredL1.some((i) => i.actual === 'UNDECLARED_HEX_CODE'))
    assert.ok(undeclaredL1.some((i) => i.actual === 'INVENTED_TEST_CODE'))

    // Corregir los códigos al catálogo cerrado -> 0 errores UNDECLARED_ERROR_CODE
    const cleanProviderSpec: ComponentTechnicalSpec = structuredClone(providerSpec)
    cleanProviderSpec.files[1].exports[0].functionBehavior!.failureModes[0].errorTypeOrCode =
      "TokenError('INVALID_HEX')"
    cleanProviderSpec.files[2].testCases![0].expectedOutcome =
      'Lanza error con código INVALID_HEX respetando MAX_HEX_LEN'
    const cleanL1 = validateComponentSpecLevel1(cleanProviderSpec, { projectRootDir: 'demo' })
    assert.equal(
      cleanL1.filter((i) => i.code === 'UNDECLARED_ERROR_CODE').length,
      0,
      'Con códigos válidos y constantes de negocio conocidas no debe haber falsos positivos',
    )

    // 4A (L2) + 4B: componente consumidor hereda sharedConventions y valida códigos de error contra proveedor + propio
    const consumerSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Design.Theming',
      projectId: 'demo',
      projectRootDir: 'demo',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: ['Design.Tokens'],
      summary: {
        purpose: 'Tematización sobre tokens',
        approachName: 'Composición',
        invariants: ['Solo usa tokens catalogados'],
        sharedConventions: [
          {
            name: 'Clave de almacenamiento',
            rule: 'Usar prefijo wb:theming:',
          },
        ],
      },
      externalDependencies: [],
      files: [
        {
          path: 'demo/src/theming/theme.ts',
          kind: 'source',
          layer: 'application',
          responsibility: 'Resuelve tema',
          dependsOnFiles: ['demo/src/tokens/colors.ts'],
          imports: [
            {
              from: 'demo/src/tokens/colors.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Design.Tokens',
              symbols: [{ name: 'parseHex', typeOnly: false }],
            },
          ],
          exports: [
            {
              name: 'resolveAccent',
              kind: 'function',
              signature: 'function resolveAccent(hex: string): string',
              dataRole: 'service_or_logic',
              description: 'Resuelve color de acento',
              functionBehavior: {
                implementsFeatures: ['F2'],
                purpose: 'Normaliza acento',
                behaviorSteps: ['Delega en parseHex'],
                usedDataEntities: [],
                validations: ['hex válido'],
                failureModes: [
                  {
                    condition: 'Hex inválido',
                    mechanism: 'throw',
                    errorTypeOrCode: "TokenError('INVALID_HEX')",
                  },
                ],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo/tests/theming/theme.test.ts',
        },
        {
          path: 'demo/tests/theming/theme.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas de resolveAccent',
          dependsOnFiles: ['demo/src/theming/theme.ts'],
          sutPath: 'demo/src/theming/theme.ts',
          imports: [
            {
              from: 'demo/src/theming/theme.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Design.Theming',
              symbols: [{ name: 'resolveAccent', typeOnly: false }],
            },
          ],
          exports: [],
          businessConstants: [],
          testCases: [
            {
              id: 'TH-1',
              targetSymbol: 'resolveAccent',
              scenario: 'Propaga INVALID_HEX',
              expectedOutcome: 'Lanza INVALID_HEX',
              category: 'error',
            },
          ],
        },
      ],
    }

    const globalClean = validateGlobalSpecsCoherence({
      specsByComponent: {
        'Design.Tokens': cleanProviderSpec,
        'Design.Theming': consumerSpec,
      },
      componentsGraph: {
        'Design.Tokens': {
          id: 'Design.Tokens',
          name: 'Tokens',
          description: 'Tokens',
          dependsOn: [],
          status: 'DESIGN_APPROVED',
        },
        'Design.Theming': {
          id: 'Design.Theming',
          name: 'Theming',
          description: 'Theming',
          dependsOn: ['Design.Tokens'],
          status: 'DESIGN_APPROVED',
        },
      },
    })
    assert.equal(
      globalClean.issues.filter((i) => i.code === 'UNDECLARED_ERROR_CODE').length,
      0,
      'L2 debe aceptar códigos de error heredados del componente proveedor',
    )

    // Propagación de sharedConventions a parciales y prompt del consumidor
    const { partialJson: themePartial, subagentTask: themeTask } = compilePartialFileSpecJson({
      spec: consumerSpec,
      file: consumerSpec.files[0],
      mode: 'create',
      allSpecsByComponent: {
        'Design.Tokens': cleanProviderSpec,
        'Design.Theming': consumerSpec,
      },
    })
    assert.equal(themePartial.sharedConventions?.length, 2, 'El parcial del consumidor debe heredar convenciones propias y del proveedor')
    assert.ok(
      themePartial.sharedConventions?.some((c) => c.canonicalValues?.includes('cv-accent-cobalt')),
      'Debe propagar canonicalValues del proveedor',
    )
    assert.equal(themeTask.shared_conventions?.length, 2)

    let capturedThemePrompt = ''
    setSubagentRunnerOverride(async ({ userPrompt }) => {
      capturedThemePrompt = userPrompt
      return {
        sourceCode: `import { parseHex } from '../tokens/colors.ts'\nexport function resolveAccent(hex: string): string { return parseHex(hex) }\n`,
      }
    })
    const convPool = new ComponentSubagentPool({ projectRootDir: 'demo' })
    convPool.enqueue(themeTask)
    await convPool.waitForWorking('Design.Theming', 5000)
    setSubagentRunnerOverride(null)
    assert.ok(
      capturedThemePrompt.includes('[CONVENCIONES Y VALORES CANÓNICOS COMPARTIDOS') &&
        capturedThemePrompt.includes('cv-accent-cobalt'),
      'El prompt del sub-agente debe inyectar las convenciones y valores canónicos compartidos',
    )

    // 4C: Cobertura determinista de test_target_symbols (agnóstica a lenguaje: TS y Python)
    const { subagentTask: themeTestTask } = compilePartialFileSpecJson({
      spec: consumerSpec,
      file: consumerSpec.files[1],
      mode: 'create',
    })
    assert.deepEqual(themeTestTask.test_target_symbols, ['resolveAccent'])

    const missingTargetTs = validateGeneratedSubagentCode({
      filePath: 'demo/tests/theming/theme.test.ts',
      kind: 'test',
      content: `import { describe, it, expect } from 'vitest'\n// resolveAccent solo en comentario\ndescribe('resolveAccent behavior', () => { it('dummy', () => expect(1).toBe(1)) })\n`,
      task: themeTestTask,
    })
    assert.equal(missingTargetTs.ok, false, 'Debe fallar si el test solo menciona el targetSymbol en comentarios o strings de describe/it')
    assert.ok(missingTargetTs.issues.some((i) => i.includes('Cobertura contractual de test incompleta')))

    const missingTargetPy = validateGeneratedSubagentCode({
      filePath: 'demo/tests/test_billing.py',
      kind: 'test',
      content: `# calculate_tax solo en comentario\ndef test_dummy():\n    assert 1 == 1\n`,
      task: {
        id_componente: 'Demo.Billing',
        ruta_test: 'demo/tests/test_billing.py',
        test_target_symbols: ['BillingService.calculate_tax'],
      },
    })
    assert.equal(missingTargetPy.ok, false, 'La cobertura de targetSymbol debe funcionar igual en Python (agnóstico)')

    const presentTargetPy = validateGeneratedSubagentCode({
      filePath: 'demo/tests/test_billing.py',
      kind: 'test',
      content: `def test_tax():\n    assert svc.calculate_tax(100) == 21\n`,
      task: {
        id_componente: 'Demo.Billing',
        ruta_test: 'demo/tests/test_billing.py',
        test_target_symbols: ['BillingService.calculate_tax'],
      },
    })
    assert.equal(presentTargetPy.ok, true, 'Debe pasar cuando el símbolo objetivo sí se ejercita en Python')
  }

  // 12. Regresión Prueba 42 Fase 2.3:
  //     (a) findConsumerImportedSymbols NO debe contaminar con imports externos previos (`describe, it, expect` de vitest)
  //     (b) self_repair escala automáticamente a perfil `primary` cuando `codingModel` usa `enableThinking: false`
  {
    const refs = findConsumerImportedSymbols('kawaii/src/table-geometry/table-presets.ts', [
      {
        path: 'kawaii/tests/table-geometry/table-presets.test.ts',
        content: [
          "import { describe, it, expect } from 'vitest';",
          "import {",
          "  resolveTablePreset,",
          "  validateTableDefinition,",
          "  type TablePresetId,",
          "} from '../../src/table-geometry/table-presets';",
        ].join('\n'),
      },
      {
        path: 'kawaii/src/table-geometry/index.ts',
        content: [
          "import 'side-effect-pkg';",
          "import defaultPreset, { TABLE_PRESETS as PRESETS } from './table-presets.ts';",
        ].join('\n'),
      },
    ])
    const allSyms = refs.flatMap((r) => r.symbols)
    assert.equal(allSyms.includes('describe'), false, 'NO debe atribuir describe de vitest al fichero fuente')
    assert.equal(allSyms.includes('it'), false, 'NO debe atribuir it de vitest al fichero fuente')
    assert.equal(allSyms.includes('expect'), false, 'NO debe atribuir expect de vitest al fichero fuente')
    assert.ok(allSyms.includes('resolveTablePreset'), 'Debe extraer resolveTablePreset del import multilínea')
    assert.ok(allSyms.includes('validateTableDefinition'), 'Debe extraer validateTableDefinition')
    assert.ok(allSyms.includes('TablePresetId'), 'Debe extraer TablePresetId (type import)')
    assert.ok(allSyms.includes('default'), 'Debe extraer default import')
    assert.ok(allSyms.includes('TABLE_PRESETS'), 'Debe extraer nombre original antes de alias')

    // 12b. Verificar que Fase 2.3 es traducción estricta en `coding` (NUNCA escala a `primary`/thinking):
    //      Pasada 1 = `coding`, self_repair_1 = `coding`, self_repair_2 = `coding`
    clearVirtualFiles()
    setSubagentRunnerOverride(null)
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://primary.local/v1',
      model: 'primary-thinking-model',
      enableThinking: true,
      maxConcurrency: 1,
      codingModel: {
        enabled: true,
        baseUrl: 'http://coding.local/v1',
        model: 'coding-fast-model',
        enableThinking: false,
        temperature: 0.2,
        maxConcurrency: 3,
      },
    })
    resetProfileConcurrencyGates()

    const calledUrls: string[] = []
    const origFetch12 = globalThis.fetch
    let callIdx = 0
    globalThis.fetch = (async (url: RequestInfo | URL, _init?: RequestInit) => {
      callIdx++
      calledUrls.push(String(url))
      // Llamada 1 (coding): código roto -> dispara self_repair_1
      // Llamada 2 (coding, self_repair_1): sigue roto -> dispara self_repair_2
      // Llamada 3 (coding, self_repair_2): código válido (siempre en coding, sin thinking)
      const content =
        callIdx <= 2
          ? "<<<FILE:demo/src/math.ts>>>\nimport { ghost } from './does-not-exist.ts'\nexport function add(a: number, b: number): number { return a + b + ghost }\n<<<END_FILE>>>"
          : '<<<FILE:demo/src/math.ts>>>\nexport function add(a: number, b: number): number { return a + b }\n<<<END_FILE>>>'
      const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n` +
        'data: [DONE]\n\n'
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch

    try {
      const pool12 = new ComponentSubagentPool('Demo.Math', {
        projectRootDir: 'demo',
        sourceDir: 'demo/src',
        testDir: 'demo/tests',
        enrichment: { projectRootDir: 'demo' },
      })
      pool12.enqueue({
        id_componente: 'Demo.Math',
        ruta_fichero: 'demo/src/math.ts',
        especificacion_tecnica: 'Exportar add(a: number, b: number): number',
      })
      const drained12 = await pool12.drainAndCollectFiles()
      assert.equal(drained12.failedJobs.length, 0, 'Debe reparar y completar sin errores')
      assert.equal(calledUrls.length >= 3, true, 'Debe haber ejecutado pasada 1 + self_repair_1 + self_repair_2')
      assert.ok(
        calledUrls[0].startsWith('http://coding.local/'),
        `La generación inicial debe usar perfil coding (obtenido: ${calledUrls[0]})`,
      )
      assert.ok(
        calledUrls[1].startsWith('http://coding.local/'),
        `self_repair_1 debe mantenerse en perfil coding rápido (obtenido: ${calledUrls[1]})`,
      )
      assert.ok(
        calledUrls[2].startsWith('http://coding.local/'),
        `self_repair_2 DEBE mantenerse en perfil coding sin escalar nunca a primary/thinking (obtenido: ${calledUrls[2]})`,
      )
      assert.ok(
        calledUrls.every((u) => !u.startsWith('http://primary.local/')),
        `Ninguna llamada de Fase 2.3 (generación, self_repair ni auditoría) debe invocar el modelo primary/thinking`,
      )

      // 12c. En mode='fix' sobre un fichero existente en disco, omitir re-auditoría semántica LLM redundante
      const fixCalls: string[] = []
      globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
        const body = String(init?.body || '')
        fixCalls.push(`${String(url)}::${body.includes('audit_generated_file_contract') ? 'AUDIT' : 'GEN'}`)
        const content = '<<<FILE:demo/src/math.ts>>>\nexport function add(a: number, b: number): number { return a + b }\n<<<END_FILE>>>'
        const sse =
          `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n` +
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n` +
          'data: [DONE]\n\n'
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }) as typeof fetch

      const pool12Fix = new ComponentSubagentPool('Demo.Math', {
        projectRootDir: 'demo',
        sourceDir: 'demo/src',
        testDir: 'demo/tests',
        enrichment: { projectRootDir: 'demo', defaultMode: 'fix' },
      })
      pool12Fix.enqueue({
        id_componente: 'Demo.Math',
        mode: 'fix',
        ruta_fichero: 'demo/src/math.ts',
        especificacion_tecnica: 'Corregir error de compilación en add',
        exports_to_define: [
          {
            name: 'add',
            kind: 'function',
            signature: 'export function add(a: number, b: number): number',
            dataRole: 'service_or_logic',
          },
        ],
      })
      const drainedFix = await pool12Fix.drainAndCollectFiles()
      assert.equal(drainedFix.failedJobs.length, 0, 'mode=fix debe completarse sin errores')
      assert.equal(
        fixCalls.some((c) => c.endsWith('::AUDIT')),
        false,
        `mode=fix sobre fichero ya existente NO debe relanzar auditoría semántica LLM (llamadas: ${fixCalls.join(', ')})`,
      )
    } finally {
      globalThis.fetch = origFetch12
      setWorkerLlmConfig(defaultLlmConfig)
      resetProfileConcurrencyGates()
      clearVirtualFiles()
    }
  }

  // 13. Regresión Prueba 43 (Auditor determinista en tests, guardrails sintácticos TS1005/await
  //     y enriquecimiento automático de imports en disco para mode='fix' y barrels transitivos)
  {
    // 13a. Auditor contractual: filtrar determinísticamente missingValidationsOrFailureModes en fileKind='test'
    //      y omitir auditoría LLM en tests cuando no hay override
    setSubagentContractAuditorOverride(async () => ({
      verdict: 'FAIL',
      missingOrDriftedExports: [],
      invalidInternalImports: [],
      disallowedExternalPackages: [],
      missingValidationsOrFailureModes: [
        {
          targetMethod: 'buildBackup',
          missingCheckOrFailureMode: 'STORE_NOT_OPEN',
          reason: 'Falso positivo de criterio #4 en fichero de test',
        },
      ],
      summary: 'Solo criterio #4 sobre un fichero test',
    }))
    try {
      const filteredTestAudit = await auditGeneratedFileContractWithLlm({
        jobId: 'job-test-filter',
        filePath: 'work-board-app/tests/persistence/backup-coordinator.test.ts',
        fileKind: 'test',
        mode: 'create',
        content: "import { describe, it, expect } from 'vitest'; describe('ok', () => { it('ok', () => expect(1).toBe(1)) })",
        exportsToDefine: [],
        consumedContracts: [],
        resolvedDependencies: [],
        modelProfile: 'coding',
      })
      assert.equal(
        filteredTestAudit.verdict,
        'PASS',
        'finalizeContractAuditResult debe ignorar missingValidationsOrFailureModes en fileKind="test" y devolver PASS',
      )
      assert.equal(filteredTestAudit.issues.length, 0)
    } finally {
      setSubagentContractAuditorOverride(null)
    }

    const detTestAudit = await auditGeneratedFileContractWithLlm({
      jobId: 'job-test-det',
      filePath: 'work-board-app/tests/persistence/backup-coordinator.test.ts',
      fileKind: 'test',
      mode: 'create',
      content: "import { describe, it, expect } from 'vitest'; describe('ok', () => { it('ok', () => expect(1).toBe(1)) })",
      exportsToDefine: [],
      consumedContracts: [],
      resolvedDependencies: [],
      modelProfile: 'coding',
    })
    assert.equal(detTestAudit.auditedBy, 'deterministic')
    assert.equal(detTestAudit.verdict, 'PASS')

    // 13b. Guardrails estáticos de sintaxis: `readonly key: 'val';` en objeto literal y `await` en test síncrono
    const badConstObj = validateGeneratedSubagentCode({
      filePath: 'work-board-app/src/persistence/persistence.constants.ts',
      kind: 'source',
      content: [
        'export const PERSISTENCE_TABLE_KEYS = {',
        "  readonly boards: 'boards';",
        "  readonly columns: 'columns';",
        '} as const;',
      ].join('\n'),
    })
    assert.equal(badConstObj.ok, false)
    assert.ok(
      badConstObj.issues.some((i) => i.includes('TS1005') && i.includes('readonly')),
      'Debe bloquear sintaxis de interfaz (`readonly key: val;`) dentro de un objeto literal',
    )

    const badSyncAwaitTest = validateGeneratedSubagentCode({
      filePath: 'work-board-app/tests/platform/InstallPromptCoordinator.test.ts',
      kind: 'test',
      content: [
        "import { describe, it, expect } from 'vitest';",
        "describe('Install', () => {",
        "  it('calls requestInstall', () => {",
        '    const out = await coordinator.requestInstall();',
        '    expect(out).toBeDefined();',
        '  });',
        '});',
      ].join('\n'),
    })
    assert.equal(badSyncAwaitTest.ok, false)
    assert.ok(
      badSyncAwaitTest.issues.some((i) => i.includes('PARSE_ERROR') && i.includes('await')),
      'Debe bloquear `await` dentro de un callback de test no-async',
    )

    const goodAsyncAwaitTest = validateGeneratedSubagentCode({
      filePath: 'work-board-app/tests/platform/InstallPromptCoordinator.test.ts',
      kind: 'test',
      content: [
        "import { describe, it, expect } from 'vitest';",
        "describe('Install', () => {",
        "  it('calls requestInstall', async () => {",
        '    const out = await coordinator.requestInstall();',
        '    expect(out).toBeDefined();',
        '  });',
        '});',
      ].join('\n'),
    })
    assert.equal(
      goodAsyncAwaitTest.issues.some((i) => i.includes('PARSE_ERROR')),
      false,
      'No debe emitir falso positivo cuando el callback de test SÍ es async',
    )

    // 13c. En mode='fix' con depends_on_files vacío, enriquecer resolvedDependencies con imports reales en disco
    //      y resolver dependencias transitivas de 1 salto detrás de un barrel en tests
    clearVirtualFiles()
    await writeWorkspaceFileDirect(
      'demo/src/domain/types.ts',
      "export type ValidationCode = 'EMPTY_NAME' | 'BOARD_NOT_FOUND';\n",
    )
    await writeWorkspaceFileDirect(
      'demo/src/domain/constants.ts',
      "import type { ValidationCode } from './types.ts';\nexport const MSG: Record<ValidationCode, string> = { EMPTY_NAME: 'x', BOARD_NOT_FOUND: 'y' };\n",
    )
    await writeWorkspaceFileDirect(
      'demo/src/tokens/palette.ts',
      "export const CV_COLOR_BASE = { bgBase: '#14120F', inkPrimary: '#F5EFE3' } as const;\n",
    )
    await writeWorkspaceFileDirect(
      'demo/src/tokens/index.ts',
      "export { CV_COLOR_BASE } from './palette.ts';\n",
    )

    let capturedFixPrompt = ''
    let capturedBarrelTestPrompt = ''
    setSubagentRunnerOverride(async ({ task, userPrompt }) => {
      if (task.ruta_codigo === 'demo/src/domain/constants.ts') {
        capturedFixPrompt = userPrompt
        return {
          sourceCode:
            "import type { ValidationCode } from './types.ts';\nexport const MSG: Record<ValidationCode, string> = { EMPTY_NAME: 'a', BOARD_NOT_FOUND: 'b' };\n",
        }
      }
      capturedBarrelTestPrompt = userPrompt
      return {
        testCode:
          "import { describe, it, expect } from 'vitest';\nimport { CV_COLOR_BASE } from '../../src/tokens/index.ts';\ndescribe('idx', () => { it('ok', () => expect(CV_COLOR_BASE.bgBase).toBe('#14120F')); });\n",
      }
    })
    try {
      const fixPool = new ComponentSubagentPool({
        defaultComponentId: 'Demo.Domain',
        projectRootDir: 'demo',
        sourceDir: 'demo/src',
        testDir: 'demo/tests',
        defaultMode: 'fix',
      })
      fixPool.enqueue({
        id_componente: 'Demo.Domain',
        mode: 'fix',
        ruta_codigo: 'demo/src/domain/constants.ts',
        depends_on_files: [], // Vacío a propósito (como en domain-rules.constants.ts de Prueba 43)
        errores_a_corregir: 'TS2561',
      })
      await fixPool.drainAndCollectFiles('Demo.Domain')
      assert.ok(
        capturedFixPrompt.includes('BOARD_NOT_FOUND') && capturedFixPrompt.includes('demo/src/domain/types.ts'),
        'mode=fix debe cargar automáticamente `./types.ts` desde los imports reales del fichero existente en disco',
      )

      const barrelTestPool = new ComponentSubagentPool({
        defaultComponentId: 'Demo.Tokens',
        projectRootDir: 'demo',
        sourceDir: 'demo/src',
        testDir: 'demo/tests',
        defaultMode: 'create',
      })
      barrelTestPool.enqueue({
        id_componente: 'Demo.Tokens',
        mode: 'create',
        ruta_test: 'demo/tests/tokens/index.test.ts',
        depends_on_files: ['demo/src/tokens/index.ts'],
      })
      await barrelTestPool.drainAndCollectFiles('Demo.Tokens')
      assert.ok(
        capturedBarrelTestPrompt.includes('bgBase') && capturedBarrelTestPrompt.includes('demo/src/tokens/palette.ts'),
        'Tests que dependen de un barrel deben recibir transitivamente el módulo origen real (palette.ts con bgBase/inkPrimary)',
      )
    } finally {
      setSubagentRunnerOverride(null)
      clearVirtualFiles()
    }
  }

  // 14. Regresión Prueba 44 (Fase 2.3):
  //     - 14a. `extractAgnosticDeclarationOutline` y prompt con >6 dependencias preservan
  //            métodos/campos/claves de colaboradores (elimina ceguera de `storage-service.ts`).
  //     - 14b. `buildCompactContractAuditPayload` preserva `fields[]` y `methods[]` en `consumedContracts`.
  //     - 14c. `validateGeneratedSubagentCode` detecta determinísticamente propiedades inexistentes
  //            sobre constantes/enums cerrados importados (ej. `STORAGE_BUSINESS_LIMITS.maxOpsPerTransaction`).
  {
    const { buildCompactContractAuditPayload } = await import(
      '../src/agent/sdlc/execution/subagent-file-worker'
    )
    const { extractAgnosticDeclarationOutline } = await import(
      '../src/agent/context/interface-digest-extractor'
    )

    // 14a. Outline declarativo incluye métodos de interfaz y claves de constantes cerradas
    const hubCode = [
      'export interface StorageChangeHub {',
      '  publishTableChange(table: string): void;',
      '  subscribeTable(listener: () => void): () => void;',
      '}',
      'export const STORAGE_BUSINESS_LIMITS = {',
      '  MAX_TRANSACTION_OPS: 200,',
      '  DEFAULT_QUERY_LIMIT: 200,',
      '} as const;',
      'export function helperFn() {',
      '  const internalOnly = 42;',
      '  return internalOnly;',
      '}',
    ].join('\n')
    const outline = extractAgnosticDeclarationOutline(hubCode, 2000)
    assert.ok(
      outline.includes('publishTableChange') && outline.includes('subscribeTable'),
      'extractAgnosticDeclarationOutline debe preservar los métodos de interfaces exportadas',
    )
    assert.ok(
      outline.includes('MAX_TRANSACTION_OPS') && !outline.includes('internalOnly'),
      'extractAgnosticDeclarationOutline debe preservar claves de constantes cerradas y omitir cuerpos de funciones',
    )

    // 14b. Prompt con >6 dependencias (8 ficheros) incluye miembros exactos y superficie pública completa
    clearVirtualFiles()
    const depPaths: string[] = []
    for (let i = 1; i <= 7; i++) {
      const p = `demo/src/storage/dep-${i}.ts`
      depPaths.push(p)
      await writeWorkspaceFileDirect(p, `export interface Dep${i} { field${i}: string; run${i}(): void; }\n`)
    }
    const hubPath = 'demo/src/storage/storage-changes.ts'
    depPaths.push(hubPath)
    await writeWorkspaceFileDirect(hubPath, hubCode)

    let capturedManyDepsPrompt = ''
    setSubagentRunnerOverride(async ({ userPrompt }) => {
      capturedManyDepsPrompt = userPrompt
      return {
        sourceCode:
          "import { STORAGE_BUSINESS_LIMITS, type StorageChangeHub } from './storage-changes.ts';\n" +
          'export function useHub(hub: StorageChangeHub): number { hub.publishTableChange("boards"); return STORAGE_BUSINESS_LIMITS.MAX_TRANSACTION_OPS; }\n',
      }
    })
    try {
      const manyDepsPool = new ComponentSubagentPool({
        defaultComponentId: 'Demo.Storage',
        projectRootDir: 'demo',
        sourceDir: 'demo/src',
        testDir: 'demo/tests',
        defaultMode: 'create',
      })
      manyDepsPool.enqueue({
        id_componente: 'Demo.Storage',
        mode: 'create',
        ruta_codigo: 'demo/src/storage/storage-service.ts',
        depends_on_files: depPaths,
        consumed_contracts: [
          {
            fromPath: hubPath,
            relativeImportPath: './storage-changes.ts',
            symbols: [
              {
                name: 'StorageChangeHub',
                typeOnly: true,
                kind: 'interface',
                methods: [
                  { name: 'publishTableChange', params: [{ name: 'table', type: 'string', optional: false }], returnType: 'void', async: false },
                ],
              },
            ],
          },
        ],
      })
      await manyDepsPool.drainAndCollectFiles('Demo.Storage')
      assert.ok(
        capturedManyDepsPrompt.includes('publishTableChange') &&
          capturedManyDepsPrompt.includes('MAX_TRANSACTION_OPS') &&
          capturedManyDepsPrompt.includes('[MIEMBROS EXACTOS DE CONTRATOS CONSUMIDOS'),
        'Con >6 dependencias, el prompt del sub-agente debe mostrar los métodos/claves exactos de las dependencias y contratos consumidos',
      )
    } finally {
      setSubagentRunnerOverride(null)
      clearVirtualFiles()
    }

    // 14c. Payload de auditoría LLM preserva fields y methods de consumedContracts
    const auditPayload = buildCompactContractAuditPayload({
      filePath: 'demo/src/storage/storage-service.ts',
      fileKind: 'source',
      mode: 'create',
      content: 'export const x = 1;',
      exportsToDefine: [],
      consumedContracts: [
        {
          fromPath: hubPath,
          relativeImportPath: './storage-changes.ts',
          symbols: [
            {
              name: 'StorageChangeHub',
              typeOnly: true,
              kind: 'interface',
              methods: [
                { name: 'publishTableChange', params: [{ name: 'table', type: 'string', optional: false }], returnType: 'void', async: false },
              ],
            },
          ],
        },
      ],
      resolvedDependencies: [{ path: hubPath, exports: ['StorageChangeHub', 'STORAGE_BUSINESS_LIMITS'], content: hubCode }],
    }) as any
    assert.ok(
      auditPayload.consumedContracts[0]?.symbols[0]?.methods?.[0]?.includes('publishTableChange'),
      'buildCompactContractAuditPayload debe preservar methods[] en consumedContracts',
    )
    assert.ok(
      String(auditPayload.resolvedDependencies[0]?.declarationOutline || '').includes('publishTableChange'),
      'buildCompactContractAuditPayload debe preservar miembros declarativos en declarationOutline',
    )

    // 14d. Auditor estático determinista (0 LLM) bloquea acceso a clave inexistente en constante cerrada importada
    const badConstAccess = validateGeneratedSubagentCode({
      filePath: 'demo/src/storage/storage-transaction.ts',
      kind: 'source',
      content:
        "import { STORAGE_BUSINESS_LIMITS } from './storage-changes.ts';\n" +
        'export function checkOps(n: number): boolean { return n <= STORAGE_BUSINESS_LIMITS.maxOpsPerTransaction; }\n',
      dependencyContents: new Map([[hubPath, hubCode]]),
    })
    assert.equal(
      badConstAccess.ok,
      false,
      'validateGeneratedSubagentCode debe bloquear determinísticamente STORAGE_BUSINESS_LIMITS.maxOpsPerTransaction',
    )
    assert.ok(
      badConstAccess.issues.some(
        (i) => i.includes('STORAGE_BUSINESS_LIMITS.maxOpsPerTransaction') && i.includes('MAX_TRANSACTION_OPS'),
      ),
      `Debe listar la clave inexistente y las claves reales: ${badConstAccess.issues.join(' | ')}`,
    )

    const goodConstAccess = validateGeneratedSubagentCode({
      filePath: 'demo/src/storage/storage-transaction.ts',
      kind: 'source',
      content:
        "import { STORAGE_BUSINESS_LIMITS } from './storage-changes.ts';\n" +
        'export function checkOps(n: number): boolean { return n <= STORAGE_BUSINESS_LIMITS.MAX_TRANSACTION_OPS; }\n',
      dependencyContents: new Map([[hubPath, hubCode]]),
    })
    assert.equal(
      goodConstAccess.ok,
      true,
      `validateGeneratedSubagentCode debe aceptar clave real MAX_TRANSACTION_OPS: ${goodConstAccess.issues.join(' | ')}`,
    )
  }

  // 15. Regresión Prueba 45 (Bloque A): Clasificación dura vs blanda del auditor LLM y persistencia sin cascada
  {
    // 15a. classifyContractAuditFailures separa hardIssues (exports/paquetes) de softIssues (criterio #4 / detalles de miembros)
    const classified = classifyContractAuditFailures({
      verdict: 'FAIL',
      missingOrDriftedExports: [
        { symbolName: 'Foo', missingFields: ['id'], missingMethods: [], reason: 'Falta id' },
      ],
      disallowedExternalPackages: [{ packageName: 'lodash', reason: 'No permitido' }],
      invalidInternalImports: [
        { importRef: './constants.ts', missingSymbols: ['ASSET_LIMITS.maxTextureWidthPx'], reason: 'Alias divergente' },
      ],
      missingValidationsOrFailureModes: [
        { targetMethod: 'buildPropPlan', missingCheckOrFailureMode: 'maxTextureWidthPx', reason: 'Prosa desalineada' },
      ],
      issues: [],
      auditedBy: 'llm',
    })
    assert.equal(classified.hardIssues.length, 2, 'missingOrDriftedExports y disallowedExternalPackages deben ser hardIssues')
    assert.equal(classified.softIssues.length, 2, 'missingValidationsOrFailureModes e invalidInternalImports deben ser softIssues')

    // 15b. Ante aviso blando residual (solo Criterio #4), el fichero SE persiste con trazabilidad de avisos
    //      y su dependiente NO se aborta en cascada.
    clearVirtualFiles()
    const seenFactoryDeps: string[] = []
    setSubagentRunnerOverride(async ({ task, userPrompt }) => {
      if (task.ruta_codigo === 'demo/src/assets/propPlans.ts') {
        return {
          sourceCode:
            'export interface PropPlan { widthPx: number }\n' +
            'export function buildPropPlan(w: number): PropPlan { return { widthPx: Math.min(w, 256) } }\n',
        }
      }
      if (task.ruta_codigo === 'demo/src/assets/factory.ts') {
        if (userPrompt.includes('buildPropPlan')) seenFactoryDeps.push('propPlans.ts')
        return {
          sourceCode:
            "import { buildPropPlan, type PropPlan } from './propPlans.ts'\n" +
            'export function createDefaultProp(): PropPlan { return buildPropPlan(128) }\n',
        }
      }
      return { sourceCode: 'export const broken = true\n' }
    })
    setSubagentContractAuditorOverride(async ({ filePath }) => {
      if (filePath.endsWith('propPlans.ts')) {
        return {
          verdict: 'FAIL',
          missingOrDriftedExports: [],
          invalidInternalImports: [],
          disallowedExternalPackages: [],
          missingValidationsOrFailureModes: [
            {
              targetMethod: 'buildPropPlan',
              missingCheckOrFailureMode: 'ASSET_LIMITS.maxTextureWidthPx',
              reason: 'Prosa menciona alias divergente frente a constante real',
            },
          ],
          summary: 'Solo Criterio #4 residual',
        }
      }
      if (filePath.endsWith('hardFail.ts')) {
        return {
          verdict: 'FAIL',
          missingOrDriftedExports: [
            { symbolName: 'RequiredApi', missingFields: [], missingMethods: ['run'], reason: 'Falta método run' },
          ],
          invalidInternalImports: [],
          disallowedExternalPackages: [],
          missingValidationsOrFailureModes: [],
          summary: 'Export contractual ausente',
        }
      }
      return {
        verdict: 'PASS',
        missingOrDriftedExports: [],
        invalidInternalImports: [],
        disallowedExternalPackages: [],
        missingValidationsOrFailureModes: [],
      }
    })
    try {
      const pool = new ComponentSubagentPool({
        defaultComponentId: 'Demo.Assets',
        projectRootDir: 'demo',
        sourceDir: 'demo/src',
        testDir: 'demo/tests',
      })
      pool.enqueue({
        id_componente: 'Demo.Assets',
        file_kind: 'source',
        ruta_codigo: 'demo/src/assets/propPlans.ts',
      })
      pool.enqueue({
        id_componente: 'Demo.Assets',
        file_kind: 'source',
        ruta_codigo: 'demo/src/assets/factory.ts',
        depends_on_files: ['demo/src/assets/propPlans.ts'],
      })
      const drainedSoft = await pool.drainAndCollectFiles('Demo.Assets')
      assert.equal(drainedSoft.failedJobs.length, 0, 'Un aviso blando de Criterio #4 NO debe fallar el job ni abortar dependientes')
      assert.equal(drainedSoft.files.length, 2, 'Tanto propPlans.ts como su dependiente factory.ts deben persistirse en disco')
      assert.ok(
        (drainedSoft.softAuditWarningsByPath['demo/src/assets/propPlans.ts'] || []).length === 1,
        'Debe registrar el aviso blando residual en softAuditWarningsByPath',
      )
      assert.ok(
        seenFactoryDeps.includes('propPlans.ts'),
        'factory.ts debe recibir el código real persistido de propPlans.ts sin fallo en cascada',
      )
      const propLog = drainedSoft.executionLogPaths.find((p) => p.includes('propPlans.ts'))
      assert.ok(propLog, 'Debe generar execution.logs.md para propPlans.ts')
      const propLogContent = (await readWorkspaceFile(propLog!))?.content || ''
      assert.ok(
        propLogContent.includes('Avisos residuales de auditoría LLM'),
        'El log de ejecución debe documentar los avisos residuales de auditoría LLM',
      )

      // 15c. Un fallo duro (missingOrDriftedExports) sigue bloqueando la persistencia a disco
      const hardPool = new ComponentSubagentPool({
        defaultComponentId: 'Demo.HardFail',
        projectRootDir: 'demo',
        sourceDir: 'demo/src',
        testDir: 'demo/tests',
      })
      hardPool.enqueue({
        id_componente: 'Demo.HardFail',
        file_kind: 'source',
        ruta_codigo: 'demo/src/assets/hardFail.ts',
      })
      const drainedHard = await hardPool.drainAndCollectFiles('Demo.HardFail')
      assert.equal(drainedHard.failedJobs.length, 1, 'missingOrDriftedExports debe seguir bloqueando la escritura a disco')
      assert.equal(drainedHard.files.length, 0, 'No debe persistir hardFail.ts cuando faltan exports contractuales')
    } finally {
      setSubagentRunnerOverride(null)
      setSubagentContractAuditorOverride(null)
      clearVirtualFiles()
    }
  }

  console.log('✅ subagent-file-worker-and-phase2.test.ts PASSED')
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err)
  process.exit(1)
})
