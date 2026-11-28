import assert from 'node:assert'
import {
  assemblePhaseContext,
  buildGlobalPhase0Anchor,
  buildGlobalPhase1Anchor,
} from '../src/agent/context/context-assembler'
import {
  createRepairAttemptLedger,
  extractImplicatedFilePathsFromError,
  formatRepairAttemptLedgerMarkdown,
  recordAndPersistLearnedGuardrail,
  recordRepairAttempt,
} from '../src/agent/context/error-learning'
import {
  InMemoryEngramStore,
  listComponentLearnedGuardrails,
  listGlobalLearnedGuardrails,
} from '../src/memory/engram-memory'
import { verifyAndRepairApplicationCompilation } from '../src/agent/sdlc/verification/compilation-verifier'
import {
  analyzeAndAssignMcpCapabilities,
  clearMcpCapabilityCache,
} from '../src/mcp/mcp-client'
import { setVirtualFile } from '../src/fs/workspace-fs'
import type { SDLCStateType } from '../src/agent/sdlc-state'

async function runErrorLearningAndRepairLedgerTests(): Promise<void> {
  console.log('=== Iniciando Pruebas de Auto-Corrección (RepairLedger) y Lecciones Aprendidas Globales ===\n')

  // 1. Verificar RepairAttemptLedger intra-bucle y extracción quirúrgica de archivos implicados
  console.log('[Test 1] Verificando RepairAttemptLedger y selección quirúrgica de archivos...')
  const ledger = createRepairAttemptLedger('compilation')
  const first = recordRepairAttempt(ledger, {
    attempt: 1,
    errorText: "src/services/auth.ts(92,14): error TS2305: Module './types' has no exported member 'SessionToken'.",
    filesModified: ['src/services/auth.ts'],
    changeSummary: 'Ajustado import de SessionToken',
    resolved: false,
  })
  assert.strictEqual(first.outcome, 'STILL_FAILING')

  const second = recordRepairAttempt(ledger, {
    attempt: 2,
    errorText: "src/services/auth.ts(92,14): error TS2305: Module './types' has no exported member 'SessionToken'.",
    filesModified: ['src/services/auth.ts'],
    changeSummary: 'Reintento con mismo import',
    resolved: false,
  })
  assert.strictEqual(second.outcome, 'STILL_FAILING', 'Misma firma de error debe marcar STILL_FAILING')

  const ledgerMd = formatRepairAttemptLedgerMarkdown(ledger)
  assert(ledgerMd.includes('Intento #1') && ledgerMd.includes('Intento #2'), 'El ledger debe incluir ambos intentos')
  assert(ledgerMd.includes('DIRECTIVA ANTI-REPETICIÓN'), 'El ledger debe instruir no repetir fixes fallidos')

  const implicated = extractImplicatedFilePathsFromError(
    "src/services/auth.ts(92,14): error TS2305: Module './types' has no exported member 'SessionToken'.",
    ['src/services/auth.ts', 'src/components/header.ts', 'src/utils/math.ts'],
  )
  assert.deepStrictEqual(implicated, ['src/services/auth.ts'], 'Debe seleccionar quirúrgicamente solo el archivo implicado')
  console.log('✓ RepairAttemptLedger y selección quirúrgica verificados.')

  // 2. Verificar persistencia global (localloop-global) entre sesiones y aislamiento de lecciones de componente
  console.log('[Test 2] Verificando persistencia global multi-sesión de LearnedGuardrails y estrategia cache-safe...')
  const store = new InMemoryEngramStore()

  const globalLesson1 = await recordAndPersistLearnedGuardrail({
    sessionId: 101,
    scopeHint: 'compilation',
    errorText: "error TS2307: Cannot find module 'dexie-fake' or its corresponding type declarations.",
    repairedFiles: ['src/services/db.ts'],
    store,
  })
  assert(globalLesson1 && globalLesson1.scope === 'global', 'Un error de dependencia/import debe clasificarse como global')

  // Duplicado exacto no debe crear copia redundante
  await recordAndPersistLearnedGuardrail({
    sessionId: 102,
    scopeHint: 'compilation',
    errorText: "error TS2307: Cannot find module 'dexie-fake' or its corresponding type declarations.",
    repairedFiles: ['src/services/db.ts'],
    store,
  })

  const compOnlyLesson = await recordAndPersistLearnedGuardrail({
    sessionId: 101,
    scopeHint: 'rca',
    componentId: 'comp_billing',
    errorText: 'Discrepancia de negocio en cálculo de IVA reducido',
    rca: {
      failureSummary: 'Cálculo de IVA incorrecto',
      rootCauseCategory: 'BUSINESS_ASSUMPTION',
      detail: 'Falta regla de IVA reducido para libros.',
      remedyRecommendation: 'Aplicar 4% de IVA en categoría editorial de comp_billing.',
    },
    store,
  })
  assert(compOnlyLesson && compOnlyLesson.scope === 'component' && compOnlyLesson.componentId === 'comp_billing')

  // Sesión actual (101): la lección global se aplica en comp_other vía [U2] sin mutar MESSAGE 0,
  // pero la lección de comp_billing NO se filtra a comp_other
  const stateSession101: Partial<SDLCStateType> = {
    sessionId: 101,
    initialGlobalLessons: [],
    learnedGuardrails: [globalLesson1, compOnlyLesson],
    globalPhase0Anchor: buildGlobalPhase0Anchor({ useCases: [], marketArchStandard: 'CLEAN_ARCH' }),
  }

  const ctxCompOther = assemblePhaseContext({
    state: stateSession101,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'Component_Implementer',
    rolePrologue: '[SKILL: Component_Implementer]',
    componentId: 'comp_other',
    ephemeralTaskPrompt: 'Construye comp_other.',
  })
  assert(ctxCompOther.userPrompt.includes('dexie-fake'), 'Lección global de sesión debe propagarse a comp_other en [U2]')
  assert(!ctxCompOther.userPrompt.includes('comp_billing'), 'Lección local de comp_billing NO debe propagarse a comp_other')

  const ctxCompBilling = assemblePhaseContext({
    state: stateSession101,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'Component_Implementer',
    rolePrologue: '[SKILL: Component_Implementer]',
    componentId: 'comp_billing',
    ephemeralTaskPrompt: 'Remedia comp_billing.',
  })
  assert(ctxCompBilling.userPrompt.includes('4% de IVA'), 'Lección local de comp_billing SÍ debe inyectarse al trabajar en comp_billing')

  // Nueva sesión (202): recupera automáticamente las lecciones globales desde localloop-global y las congela en MESSAGE 0 [S2]
  const loadedForNewSession = await listGlobalLearnedGuardrails({ store })
  assert.strictEqual(loadedForNewSession.length, 1, 'localloop-global debe contener exactamente 1 lección global deduplicada')
  assert(loadedForNewSession[0].rule.includes('dexie-fake'))

  const compLessonsStored = await listComponentLearnedGuardrails({
    sessionId: 101,
    componentId: 'comp_billing',
    store,
  })
  assert.strictEqual(compLessonsStored.length, 1, 'La lección de componente debe persistir aislada en la sesión 101')

  const ctxNewSession = assemblePhaseContext({
    state: {
      sessionId: 202,
      initialGlobalLessons: loadedForNewSession,
      learnedGuardrails: [],
      globalPhase0Anchor: buildGlobalPhase0Anchor({ useCases: [], marketArchStandard: 'CLEAN_ARCH' }),
    },
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'Component_Implementer',
    rolePrologue: '[SKILL: Component_Implementer]',
    componentId: 'comp_new',
    ephemeralTaskPrompt: 'Construye comp_new.',
  })
  assert(
    ctxNewSession.systemPrompt.includes('dexie-fake'),
    'En una nueva sesión, la lección global aprendida previamente debe quedar congelada en MESSAGE 0 [S2]',
  )
  console.log('✓ Persistencia global multi-sesión, deduplicación y estrategia cache-safe verificadas.')

  // 3. Verificar bucle multi-intento real en compilation-verifier.ts (archivo > 1500 chars sin truncar + RepairAttemptLedger + lección aprendida)
  console.log('[Test 3] Verificando bucle multi-intento en compilation-verifier.ts sin truncar archivos implicados...')
  clearMcpCapabilityCache()
  await analyzeAndAssignMcpCapabilities({
    preDiscoveredTools: [
      {
        name: 'execute_command',
        qualifiedName: 'mcp_tether_execute_command',
        description: 'Run shell command via Tether',
        inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
        serverName: 'tether',
        serverUrl: 'http://localhost:7432/sse',
      },
    ],
  })

  // Crear un archivo implicado de > 2500 caracteres con el marcador de error cerca del final (más allá de 1500 chars)
  const longPadding = Array.from({ length: 45 }, (_, i) => `const padLine_${i} = 'padding_text_${i}_to_exceed_1500_chars';`).join('\n')
  const brokenCounterTs = `export class Counter {\n${longPadding}\n  public brokenTailMarker(): number { return BROKEN_TAIL_SYMBOL }\n}\n`
  assert(brokenCounterTs.length > 2200, 'El archivo implicado debe superar los 1500 chars para validar que no se trunca')
  const healthyOtherTs = `export class HealthyHelper {\n  public greet(): string { return 'ok' }\n}\n`
  setVirtualFile('src/components/counter.ts', brokenCounterTs)
  setVirtualFile('src/components/healthy.ts', healthyOtherTs)

  const capturedLlmPrompts: Array<{ system: string; user: string }> = []
  let tetherRunCount = 0
  let llmRepairCount = 0
  const originalFetch = globalThis.fetch

  try {
    globalThis.fetch = (async (url: any, init: any) => {
      const urlStr = String(url)
      const body = init?.body ? JSON.parse(String(init.body)) : {}

      // Llamadas MCP Tether
      if (urlStr.includes('localhost:7432')) {
        tetherRunCount++
        if (tetherRunCount === 1) {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id || 1,
              result: {
                isError: true,
                content: [{ type: 'text', text: "src/components/counter.ts(50,45): error TS2304: Cannot find name 'BROKEN_TAIL_SYMBOL'." }],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (tetherRunCount === 2) {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id || 2,
              result: {
                isError: true,
                content: [{ type: 'text', text: "src/components/counter.ts(50,45): error TS2322: Type 'string' is not assignable to type 'number'." }],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id || 3,
            result: {
              isError: false,
              content: [{ type: 'text', text: '✓ built in 410ms' }],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      // Llamadas LLM (streamChatCompletion)
      llmRepairCount++
      capturedLlmPrompts.push({
        system: String(body.messages?.[0]?.content || ''),
        user: String(body.messages?.[1]?.content || ''),
      })
      const fixedCode =
        llmRepairCount === 1
          ? `\`\`\`typescript path="src/components/counter.ts"\nexport class Counter {\n  public brokenTailMarker(): number { return 'wrong_type' as any }\n}\n\`\`\``
          : `\`\`\`typescript path="src/components/counter.ts"\nexport class Counter {\n  public brokenTailMarker(): number { return 42 }\n}\n\`\`\``

      const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: fixedCode } }] })}\n\ndata: [DONE]\n\n`
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch

    const phase0Anchor = buildGlobalPhase0Anchor({ useCases: [], marketArchStandard: 'CLEAN_ARCH' })
    const phase1Anchor = buildGlobalPhase1Anchor({
      userHitlDirectives: 'OK',
      frameworkConfig: {
        framework: 'TypeScript + Vite',
        bundler: 'vite',
        buildCommand: 'npx vite build',
        projectStructureSummary: '- src/components/',
        setupScriptsGenerated: true,
      },
      scaffold: {
        runtime: 'node',
        archetype: 'web-spa',
        frameworkTitle: 'TypeScript + Vite',
        hasUI: true,
        componentDirectory: 'src/components',
        serviceDirectory: 'src/services',
        testDirectory: 'tests',
        fileExtension: 'ts',
        manifestFiles: [],
        configFiles: [],
        skeletonFiles: [],
        dependencies: { runtime: {}, devOrTest: {} },
        testing: { unitTestRunner: 'vitest', unitTestDir: 'tests', e2eTestRunner: 'playwright', e2eTestDir: 'e2e' },
        lifecycle: { setupCmd: 'npm i', setupSh: 'npm i', startCmd: 'npm run dev', startSh: 'npm run dev', testCmd: 'npm test', testSh: 'npm test' },
      },
      componentsGraph: {},
    })

    const mockState = {
      sessionId: 777,
      threadId: 'thread-repair-777',
      workspacePath: 'C:/tmp/mock-ws',
      currentPhase: '4_E2E_BUSINESS_AUDIT',
      activeSkill: 'Component_Implementer',
      discoveryInputValid: true,
      discoveryCompleted: true,
      useCases: [],
      marketArchStandard: 'CLEAN_ARCH',
      mcpServerConfig: { connected: true },
      phase0Data: null,
      designDocument: null,
      componentsGraph: {
        comp_counter: {
          id: 'comp_counter',
          name: 'Counter',
          description: 'Contador',
          dependsOn: [],
          status: 'VERIFIED',
          targetPath: 'src/components/counter.ts',
          files: [{ path: 'src/components/counter.ts', content: brokenCounterTs }],
        },
        comp_healthy: {
          id: 'comp_healthy',
          name: 'Healthy',
          description: 'Helper sano',
          dependsOn: [],
          status: 'VERIFIED',
          targetPath: 'src/components/healthy.ts',
          files: [{ path: 'src/components/healthy.ts', content: healthyOtherTs }],
        },
      },
      projectPlan: { milestones: [], backlog: [] },
      frameworkConfig: {
        framework: 'TypeScript + Vite',
        bundler: 'vite',
        buildCommand: 'npx vite build',
        projectStructureSummary: '- src/components/',
        setupScriptsGenerated: true,
      },
      projectScaffold: null,
      declaredDependencies: {},
      declaredDevDependencies: {},
      phase1FrameworkAgreed: true,
      activeComponentId: null,
      technicalDesigns: {},
      gatekeeperDecisions: {},
      technicalDebtList: [],
      unitEvidences: {},
      e2eEvidences: null,
      businessApproval: null,
      rcaDiagnosis: null,
      rcaHistory: [],
      initialGlobalLessons: [],
      globalPhase0Anchor: phase0Anchor,
      phase1ProposalDraft: null,
      globalPhase1Anchor: phase1Anchor,
      componentInterfaceDigests: {},
      learnedGuardrails: [],
      phaseEphemeralContext: {},
      progressEvents: [],
      messages: [],
      pendingToolCalls: [],
      turnsUsed: 0,
      maxTurns: 20,
    } as unknown as SDLCStateType

    const result = await verifyAndRepairApplicationCompilation(mockState, {
      maxRepairIterations: 3,
      validateWithLld: async ({ output }) => ({
        isValid: output.includes('built in'),
        reason: output.includes('built in') ? 'Build limpio' : output,
      }),
    })

    assert.strictEqual(result.ok, true, 'La compilación debe resolverse en el intento 3')
    assert.strictEqual(capturedLlmPrompts.length, 2, 'Deben ejecutarse 2 rondas de auto-reparación LLM')
    assert.strictEqual(
      capturedLlmPrompts[0].system,
      capturedLlmPrompts[1].system,
      'MESSAGE 0 debe mantenerse 100% idéntico entre los intentos de auto-reparación',
    )
    assert(
      capturedLlmPrompts[0].user.includes('BROKEN_TAIL_SYMBOL'),
      'El archivo implicado (>2200 chars) debe incluirse íntegro sin cortarse a 1500 chars',
    )
    assert(
      !capturedLlmPrompts[0].user.includes('--- "src/components/healthy.ts" (ARCHIVO IMPLICADO COMPLETO)'),
      'No debe volcar archivos sanos como implicados (solo aparecen resumidos en el Atlas)',
    )
    assert(
      capturedLlmPrompts[0].user.includes('ATLAS COMPRIMIDO DE INTERFACES'),
      'Debe incluir el Atlas comprimido para validar imports entre archivos',
    )
    assert(
      capturedLlmPrompts[1].user.includes('Intento #1') && capturedLlmPrompts[1].user.includes('DIRECTIVA ANTI-REPETICIÓN'),
      'El intento 2 debe recibir el RepairAttemptLedger con el historial del intento 1',
    )
    assert(
      result.learnedGuardrails && result.learnedGuardrails.length > 0,
      'Al resolver la compilación debe destilar y devolver una lección aprendida (LearnedGuardrail)',
    )
    assert(
      result.updatedDigests && Boolean(result.updatedDigests.comp_counter),
      'Al reparar un archivo debe refrescar su ComponentInterfaceDigest',
    )
  } finally {
    globalThis.fetch = originalFetch
    clearMcpCapabilityCache()
  }

  console.log('✓ Bucle multi-intento de compilación con RepairAttemptLedger, selección quirúrgica y lección aprendida verificado.')
  console.log('\n=== ¡Todas las pruebas de Auto-Corrección y Aprendizaje de Errores pasaron exitosamente! ===')
}

void runErrorLearningAndRepairLedgerTests().catch((err) => {
  console.error('Error fatal en pruebas de Auto-Corrección:', err)
  process.exit(1)
})
