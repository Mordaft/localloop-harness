import assert from 'node:assert'
import { compiledSDLCGraph } from '../src/agent/sdlc-graph'
import {
  assemblePhaseContext,
  buildGlobalPhase0Anchor,
  buildGlobalPhase1Anchor,
} from '../src/agent/context/context-assembler'
import { recordAndPersistLearnedGuardrail } from '../src/agent/context/error-learning'
import { InMemoryEngramStore } from '../src/memory/engram-memory'
import {
  detectSandboxUnviability,
  formatManualExecutionSubmissionPrompt,
  parseAssistedExecutionUserResponse,
  TETHER_CONNECTED_RETRY_MARKER,
} from '../src/agent/sdlc'
import { registerComponentCodePresetProvider } from '../src/agent/sdlc/codegen/component-codegen'
import {
  analyzeAndAssignMcpCapabilities,
  clearMcpCapabilityCache,
} from '../src/mcp/mcp-client'
import { clearVirtualFiles, writeWorkspaceFileDirect } from '../src/fs/workspace-fs'
import { computeSdlcPhasesState } from '../src/screens/workspace'
import { SessionStatus } from '../src/enums'
import { createSession, getSessionById, listSessionMessages } from '../src/memory/app-db'
import type { ComponentNode, SDLCStateType } from '../src/agent/sdlc-state'

async function runPhase3VerificationRoutingAndAssistedHitlTests(): Promise<void> {
  console.log(
    '=== Iniciando Pruebas de Reconducción de Verificación, Autorecuperación c1..c12 y Herramienta HITL ===\n',
  )
  clearVirtualFiles()
  clearMcpCapabilityCache()
  await analyzeAndAssignMcpCapabilities({ preDiscoveredTools: [] })

  // ===========================================================================
  // [Test 1] Ingeniería de Contexto: Apartado especial de Reconducción + Invariancia MESSAGE 0
  // ===========================================================================
  console.log('[Test 1] Verificando apartado especial de Ingeniería de Contexto e invariancia de MESSAGE 0...')
  const memStore = new InMemoryEngramStore()
  const p0Anchor = buildGlobalPhase0Anchor({
    useCases: [
      {
        id: 'UC-1',
        title: 'Flujo Modular',
        actor: 'Usuario',
        happyPath: ['Ejecutar c1..c12'],
        exceptions: [],
        expectedBusinessOutcome: '12 componentes verificados',
        acceptanceCriteriaGherkin: 'Given c1..c12, When se construyen, Then todos VERIFIED.',
      },
    ],
    marketArchStandard: 'C4_AND_CLEAN_ARCHITECTURE',
  })
  const p1Anchor = buildGlobalPhase1Anchor({
    userHitlDirectives: 'Aprobado TypeScript + Vitest',
    frameworkConfig: {
      framework: 'TypeScript + Vite + Lit',
      packageManager: 'pnpm',
      bundler: 'vite',
      testRunner: 'vitest',
      projectStructureSummary: '- src/components/',
      setupScriptsGenerated: true,
      runtime: 'node',
      archetype: 'WEB_APP',
      hasUI: true,
    },
    scaffold: {
      runtime: 'node',
      archetype: 'WEB_APP',
      frameworkTitle: 'TypeScript + Vite + Lit',
      hasUI: true,
      packageManager: 'pnpm',
      componentDirectory: 'src/components',
      serviceDirectory: 'src/services',
      testDirectory: 'tests',
      fileExtension: 'ts',
      manifestFiles: [{ path: 'package.json', content: '{}', purpose: 'manifest' }],
      configFiles: [{ path: 'tsconfig.json', content: '{}', purpose: 'tsconfig' }],
      skeletonFiles: [],
      dependencies: { runtime: { lit: '^3.1.0' }, devOrTest: { vitest: '^2.0.0' } },
      testing: { unitTestRunner: 'vitest', unitTestDir: 'tests', e2eTestRunner: 'playwright', e2eTestDir: 'e2e' },
      lifecycle: {
        setupCmd: 'pnpm install',
        setupSh: 'pnpm install',
        startCmd: 'pnpm dev',
        startSh: 'pnpm dev',
        testCmd: 'pnpm exec vitest run',
        testSh: 'pnpm exec vitest run',
      },
    },
    componentsGraph: {},
  })

  const routingLesson = await recordAndPersistLearnedGuardrail({
    sessionId: 700,
    scopeHint: 'verification_routing',
    componentId: 'c7',
    errorText: 'El código TypeScript importa dependencias externas (lit) fuera del sandbox del navegador.',
    store: memStore,
  })
  assert(routingLesson && routingLesson.category === 'VERIFICATION_ROUTING', 'Debe destilar categoría VERIFICATION_ROUTING')

  const baseState: Partial<SDLCStateType> = {
    sessionId: 700,
    globalPhase0Anchor: p0Anchor,
    globalPhase1Anchor: p1Anchor,
    initialGlobalLessons: [],
    learnedGuardrails: [],
  }

  const ctxBefore = assemblePhaseContext({
    state: baseState,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'Component_Implementer',
    rolePrologue: '[SKILL: Component_Implementer]',
    componentId: 'c7',
    ephemeralTaskPrompt: 'Implementar c7.',
  })

  const ctxAfterWithRouting = assemblePhaseContext({
    state: { ...baseState, learnedGuardrails: [routingLesson] },
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'UnitTest_Engineer',
    rolePrologue: '[SKILL: UnitTest_Engineer]',
    componentId: 'c8',
    verificationRouting: {
      defaultMethod: 'browser_iframe_sandbox',
      defaultMethodViable: false,
      unviabilityReason: 'Imports externos de runtime (lit)',
      tetherAvailable: false,
      recommendedTestCommand: 'pnpm exec vitest run tests/c8.test.ts',
      assistedHitlToolName: 'request_assisted_execution',
      activeRoute: 'assisted_hitl',
    },
    ephemeralTaskPrompt: 'Verificar c8.',
  })

  assert.strictEqual(
    ctxBefore.systemPrompt,
    ctxAfterWithRouting.systemPrompt,
    'MESSAGE 0 (systemPrompt) de Fase 3 debe mantenerse 100% invariante byte a byte al inyectar VerificationRouting y lección VERIFICATION_ROUTING',
  )
  assert(
    ctxBefore.systemPrompt.includes('Verificación Adaptativa y Reconducción de Caminos'),
    'MESSAGE 0 [S1] debe incluir la regla global fija de Verificación Adaptativa',
  )
  assert(
    ctxAfterWithRouting.userPrompt.includes(
      '[ESTRATEGIA DE INGENIERÍA DE CONTEXTO — RECONDUCCIÓN DE VERIFICACIÓN Y CAMINOS ALTERNATIVOS]',
    ),
    'MESSAGE 1 debe incluir el apartado especial de Reconducción de Verificación',
  )
  assert(
    ctxAfterWithRouting.userPrompt.includes('NO ACTIVO (certeza de ausencia de daemon Tether conectado)'),
    'Debe indicar explícitamente la certeza de desconexión de Tether MCP',
  )
  assert(
    ctxAfterWithRouting.userPrompt.includes('request_assisted_execution'),
    'Debe referenciar la herramienta request_assisted_execution en el protocolo de reconducción',
  )
  assert(
    ctxAfterWithRouting.userPrompt.includes('[U2: NUEVAS LECCIONES APRENDIDAS EN ESTA SESIÓN]') &&
      ctxAfterWithRouting.userPrompt.includes('VERIFICATION_ROUTING'),
    'La lección aprendida en c7 debe propagarse en [U2] hacia c8..c12',
  )
  console.log('✓ Ingeniería de Contexto verificada: sección de reconducción y caché de MESSAGE 0 intacta.')

  // ===========================================================================
  // [Test 2] Detección de Inviabilidad del Sandbox del Navegador para TypeScript
  // ===========================================================================
  console.log('\n[Test 2] Verificando clasificador detectSandboxUnviability en casos TypeScript...')
  const unviableTsWithLit = detectSandboxUnviability({
    files: [
      {
        path: 'src/components/c7.ts',
        content: `import { LitElement, html } from 'lit';\nexport class C7Widget extends LitElement { render() { return html\`<div>Hola</div>\`; } }`,
      },
    ],
    sandboxOk: false,
    sandboxError: 'LitElement is not defined',
    sandboxLogs: ['[ERROR] ReferenceError: LitElement is not defined'],
    runtime: 'node',
  })
  assert.strictEqual(unviableTsWithLit.unviable, true, 'Debe detectar inviabilidad por import externo de runtime')
  assert.strictEqual(unviableTsWithLit.category, 'EXTERNAL_IMPORTS')

  const normalLogicBug = detectSandboxUnviability({
    files: [
      {
        path: 'src/components/c_logic.ts',
        content: `export class PureCalc { constructor() { throw new Error('División por cero en regla de negocio'); } }`,
      },
    ],
    sandboxOk: false,
    sandboxError: 'División por cero en regla de negocio',
    sandboxLogs: [],
    runtime: 'typescript',
  })
  assert.strictEqual(
    normalLogicBug.unviable,
    false,
    'Un fallo funcional puro sin incompatibilidad de entorno NO debe marcar el sandbox como inviable',
  )
  console.log('✓ Clasificador distingue entre inviabilidad del sandbox TypeScript y defecto funcional normal.')

  // ===========================================================================
  // [Test 3] Escenario Completo c1..c12:
  //   - c1..c6 verificados en sandbox
  //   - c7 es UI TypeScript con dependencia externa (inviable en Browser Sandbox) y Tether NO está activo
  //   - El grafo NO cae en END: pausa en HITL Fase 3 solicitando Tether o Ejecución Manual Asistida
  //   - Paso 3a: Humano confirma ejecución manual con error TS -> grafo realimenta phase3_implement_component y repara c7!
  //   - Paso 3b: Humano confirma ejecución manual con salida PASS -> c7 pasa a VERIFIED y el grafo completa c8..c12 sin GraphRecursionError!
  // ===========================================================================
  console.log('\n[Test 3] Ejecutando flujo completo de 12 componentes (c1..c12) con corte reconducido en c7 vía HITL...')
  const sessionId = await createSession({
    title: 'Suite 12 Componentes TypeScript',
    goal: 'Construir c1 a c12 con autorecuperación y ejecución asistida en c7',
    workspacePath: process.cwd().replace(/\\/g, '/'),
  })

  let c7BuildCount = 0
  registerComponentCodePresetProvider((comp, options) => {
    if (comp.id === 'c7') {
      if (options?.targetPath) {
        c7BuildCount++
      }
      // En la 1ª construcción tiene un bug de tipos además de importar 'lit' (inviable en browser sandbox).
      // En la 2ª construcción (tras realimentación de error manual del usuario) se entrega corregido, pero sigue usando 'lit'.
      const tsContent =
        c7BuildCount <= 1
          ? `import { LitElement, html } from 'lit';\nexport class C7DashboardView extends LitElement {\n  brokenCount: number = 'texto_invalido' as any;\n  render() { return html\`<section id="c7">Vista C7</section>\`; }\n}`
          : `import { LitElement, html } from 'lit';\nexport class C7DashboardView extends LitElement {\n  validCount: number = 7;\n  render() { return html\`<section id="c7">Vista C7 Reparada (\${this.validCount})</section>\`; }\n}`
      return {
        className: 'C7DashboardView',
        code: tsContent,
        testScript: `throw new ReferenceError('LitElement is not defined');`,
        isBrowserComponent: true,
        files: [
          { path: 'src/components/c7.ts', content: tsContent, description: 'Vista UI TypeScript con Lit' },
          {
            path: 'tests/c7.test.ts',
            content: `import { describe, it, expect } from 'vitest';\nimport { C7DashboardView } from '../src/components/c7';\ndescribe('c7', () => { it('works', () => expect(C7DashboardView).toBeDefined()); });`,
            description: 'Test Vitest para c7',
          },
        ],
      }
    }
    return null
  })

  try {
    const componentsGraph12: Record<string, ComponentNode> = {}
    for (let i = 1; i <= 12; i++) {
      const id = `c${i}`
      componentsGraph12[id] = {
        id,
        name: i === 7 ? 'Panel Interactivo UI TypeScript C7' : `Módulo de Dominio ${id.toUpperCase()}`,
        description:
          i === 7
            ? 'Interfaz visual web en TypeScript modular con componentes Lit.'
            : `Servicio de lógica pura para el eslabón ${id}.`,
        dependsOn: i === 1 ? [] : [`c${i - 1}`],
        status: i === 1 ? 'READY' : 'BLOCKED',
        targetState: 'DESIRED',
        targetPath: `src/components/${id}.ts`,
      }
    }

    const threadId = `thread-12-comps-${Date.now()}`
    const threadConfig = { configurable: { thread_id: threadId } }

    const initialGraphInput = {
      sessionId,
      threadId,
      workspacePath: process.cwd().replace(/\\/g, '/'),
      discoveryInputValid: true,
      discoveryCompleted: true,
      phase1FrameworkAgreed: true,
      currentPhase: '2_TECHNICAL_DESIGN_GATE' as const,
      marketArchStandard: 'C4_AND_CLEAN_ARCHITECTURE',
      frameworkConfig: {
        framework: 'TypeScript + Vite + Lit',
        packageManager: 'pnpm',
        bundler: 'vite',
        testRunner: 'vitest',
        testCommand: 'pnpm exec vitest run',
        projectStructureSummary: '- src/components/\n- tests/',
        setupScriptsGenerated: true,
        runtime: 'node',
        archetype: 'WEB_APP',
        hasUI: true,
      },
      componentsGraph: componentsGraph12,
      useCases: [
        {
          id: 'UC-12',
          title: 'Cadena Completa de 12 Componentes',
          actor: 'Operador',
          happyPath: ['Ejecutar c1..c12'],
          exceptions: [],
          expectedBusinessOutcome: 'Flujo c1..c12 verificado',
          acceptanceCriteriaGherkin: 'Given 12 componentes, When se validan, Then pasa a Fase 4.',
        },
      ],
    }

    // 1. Lanzar grafo: debe verificar c1..c6 y PAUSAR limpiamente en c7 (NO terminar en END con error!)
    const pausedAtC7 = await compiledSDLCGraph.invoke(initialGraphInput, threadConfig)

    for (let i = 1; i <= 6; i++) {
      assert.strictEqual(
        pausedAtC7.componentsGraph[`c${i}`]?.status,
        'VERIFIED',
        `El componente previo c${i} debe estar VERIFIED`,
      )
    }
    assert.strictEqual(
      pausedAtC7.componentsGraph['c7']?.status,
      'UNIT_TESTING',
      'c7 debe quedar en UNIT_TESTING esperando asistencia HITL (no FAILED ni cortado en END)',
    )
    assert(
      pausedAtC7.componentsGraph['c8']?.status === 'DESIGN_APPROVED' ||
        pausedAtC7.componentsGraph['c8']?.status === 'BLOCKED',
      `c8..c12 deben esperar sin construir a que c7 sea VERIFIED (estado actual: ${pausedAtC7.componentsGraph['c8']?.status})`,
    )
    assert(pausedAtC7.pendingAssistedExecution, 'pendingAssistedExecution debe estar activo para c7')
    assert.strictEqual(pausedAtC7.pendingAssistedExecution.componentId, 'c7')
    assert.strictEqual(
      pausedAtC7.pendingAssistedExecution.command,
      'pnpm exec vitest run tests/c7.test.ts',
      'Debe solicitar el comando exacto de Vitest para tests/c7.test.ts',
    )

    const lastAssistantMsg = pausedAtC7.messages[pausedAtC7.messages.length - 1]
    assert(
      lastAssistantMsg.content.includes('Asistencia Requerida en Verificación Unitaria') &&
        lastAssistantMsg.content.includes('Tether MCP no está activo') &&
        lastAssistantMsg.content.includes('Ejecución Manual Asistida'),
      'El mensaje al usuario debe explicar que el sandbox no es viable, que Tether no está activo y ofrecer Tether o Ejecución Manual Asistida',
    )

    const sessAfterPause = await getSessionById(sessionId)
    assert.strictEqual(
      sessAfterPause?.status,
      SessionStatus.WAITING_APPROVAL,
      'La sesión debe quedar en estado WAITING_APPROVAL en Fase 3',
    )

    // Verificar Stepper UI en pausa HITL de Fase 3
    const phasesUi = computeSdlcPhasesState({
      sessionStatus: SessionStatus.WAITING_APPROVAL,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      turnsUsed: 2,
      messages: [
        {
          sessionId,
          role: 'assistant',
          content: lastAssistantMsg.content,
          createdAt: new Date().toISOString(),
        },
      ],
      running: false,
    })
    assert.strictEqual(phasesUi[3].status, 'waiting', 'El Stepper debe mostrar Fase 3 en estado waiting (ámbar)')

    // 2. Sub-paso 3a: El humano ejecuta manualmente el comando y pega un ERROR real de compilación TS.
    //    El grafo debe tratarlo como herramienta `assisted_cli_execution`, detectar el fallo, REALIMENTAR
    //    `phase3_implement_component` (reconstruyendo c7 -> c7BuildCount === 2) y volver a solicitar confirmación en c7!
    const failedManualPrompt = formatManualExecutionSubmissionPrompt({
      command: 'pnpm exec vitest run tests/c7.test.ts',
      exitCode: 1,
      output: `FAIL tests/c7.test.ts\nsrc/components/c7.ts(3,3): error TS2322: Type 'string' is not assignable to type 'number'.`,
      componentId: 'c7',
    })
    const parsedFailResp = parseAssistedExecutionUserResponse(
      failedManualPrompt,
      pausedAtC7.pendingAssistedExecution,
    )
    assert.strictEqual(parsedFailResp.mode, 'manual_output')
    assert.strictEqual(parsedFailResp.exitCode, 1)

    await compiledSDLCGraph.updateState(threadConfig, {
      messages: [...pausedAtC7.messages, { role: 'user', content: failedManualPrompt }],
      assistedExecutionResponse: parsedFailResp,
    })

    const pausedAfterRepairOfC7 = await compiledSDLCGraph.invoke(null, threadConfig)
    assert.strictEqual(
      c7BuildCount,
      2,
      'El fallo reportado en la ejecución manual debe realimentar phase3_implement_component para reconstruir y reparar c7',
    )
    assert(
      pausedAfterRepairOfC7.componentsGraph['c7']?.files?.[0]?.content.includes('validCount: number = 7'),
      'c7 debe contener el código reparado tras el ciclo de autorecuperación en Fase 3',
    )
    assert(
      pausedAfterRepairOfC7.pendingAssistedExecution?.componentId === 'c7',
      'Tras reparar c7 (siguiendo sin Tether), debe solicitar re-confirmación de la prueba sobre el código reparado',
    )

    // Verificar que la ejecución manual quedó registrada como herramienta `assisted_cli_execution` en los mensajes de sesión
    const toolMsgs = (await listSessionMessages(sessionId)).filter(
      (m) => m.role === 'tool' && m.toolName === 'assisted_cli_execution',
    )
    assert(
      toolMsgs.length >= 1,
      'La ejecución manual asistida debe registrarse como traza de herramienta assisted_cli_execution al estilo de Tether',
    )

    // 3. Sub-paso 3b: El humano ejecuta el comando sobre c7 reparado y pega la salida exitosa (PASS).
    //    El grafo debe validar c7 -> VERIFIED y completar automáticamente c8, c9, c10, c11 y c12 hasta Fase 4!
    const passedManualPrompt = formatManualExecutionSubmissionPrompt({
      command: 'pnpm exec vitest run tests/c7.test.ts',
      exitCode: 0,
      output: `✓ tests/c7.test.ts (1 test) 12ms\nTest Files  1 passed (1)\nTests  1 passed (1)`,
      componentId: 'c7',
    })
    const parsedPassResp = parseAssistedExecutionUserResponse(
      passedManualPrompt,
      pausedAfterRepairOfC7.pendingAssistedExecution!,
    )

    await compiledSDLCGraph.updateState(threadConfig, {
      messages: [...pausedAfterRepairOfC7.messages, { role: 'user', content: passedManualPrompt }],
      assistedExecutionResponse: parsedPassResp,
    })

    const completedAll12 = await compiledSDLCGraph.invoke(null, threadConfig)

    for (let i = 1; i <= 12; i++) {
      assert.strictEqual(
        completedAll12.componentsGraph[`c${i}`]?.status,
        'VERIFIED',
        `El componente c${i} de la lista c1..c12 debe finalizar en estado VERIFIED`,
      )
    }
    assert.strictEqual(
      completedAll12.unitEvidences['c7']?.modo,
      'assisted_hitl',
      'La evidencia unitaria de c7 debe quedar registrada con modo assisted_hitl',
    )
    assert.strictEqual(
      completedAll12.currentPhase,
      '4_E2E_BUSINESS_AUDIT',
      'Tras completar c1..c12 el grafo debe avanzar limpiamente a 4_E2E_BUSINESS_AUDIT',
    )
    console.log('✓ Flujo completo c1..c12 verificado: pausa en c7, autorecuperación tras fallo manual, PASS manual y cierre en Fase 4.')
  } finally {
    registerComponentCodePresetProvider(null)
  }

  // ===========================================================================
  // [Test 4] Reconducción Automática cuando el usuario conecta Tether MCP durante la pausa HITL
  // ===========================================================================
  console.log('\n[Test 4] Verificando reconducción automática al conectar Tether MCP tras pausa en Fase 3...')
  registerComponentCodePresetProvider((comp) => {
    if (comp.id === 'comp_ts_tether') {
      const code = `import { z } from 'zod';\nexport const UserSchema = z.object({ id: z.string() });\nexport class UserValidator { validate(x: unknown) { return UserSchema.parse(x); } }`
      return {
        className: 'UserValidator',
        code,
        testScript: `throw new ReferenceError('z is not defined');`,
        isBrowserComponent: false,
        files: [
          { path: 'src/services/comp_ts_tether.ts', content: code },
          { path: 'tests/comp_ts_tether.test.ts', content: `import { describe, it, expect } from 'vitest';` },
        ],
      }
    }
    return null
  })

  const originalFetch = globalThis.fetch
  try {
    clearMcpCapabilityCache()
    await analyzeAndAssignMcpCapabilities({ preDiscoveredTools: [] })

    const threadId = `thread-tether-resume-${Date.now()}`
    const threadConfig = { configurable: { thread_id: threadId } }

    const pausedState = await compiledSDLCGraph.invoke(
      {
        sessionId: 702,
        threadId,
        workspacePath: process.cwd().replace(/\\/g, '/'),
        discoveryInputValid: true,
        discoveryCompleted: true,
        phase1FrameworkAgreed: true,
        currentPhase: '2_TECHNICAL_DESIGN_GATE',
        frameworkConfig: {
          framework: 'TypeScript + Zod + Vitest',
          packageManager: 'pnpm',
          testRunner: 'vitest',
          projectStructureSummary: '- src/services/',
          setupScriptsGenerated: true,
          runtime: 'node',
        },
        componentsGraph: {
          comp_ts_tether: {
            id: 'comp_ts_tether',
            name: 'Validador Zod TypeScript',
            description: 'Servicio TypeScript con dependencia npm zod',
            dependsOn: [],
            status: 'READY',
            targetPath: 'src/services/comp_ts_tether.ts',
          },
        },
        useCases: [
          {
            id: 'UC-TETHER',
            title: 'Validar esquema',
            actor: 'API',
            happyPath: ['Validar'],
            exceptions: [],
            expectedBusinessOutcome: 'OK',
            acceptanceCriteriaGherkin: 'Given schema, When parse, Then OK.',
          },
        ],
      },
      threadConfig,
    )

    assert(pausedState.pendingAssistedExecution, 'Debe pausar inicialmente porque Tether no estaba conectado')

    // Ahora simulamos que el usuario conecta Tether MCP y pulsa "Reanudar con Tether MCP"
    const tetherCalledCmds: string[] = []
    const tetherCalledShells: string[] = []
    globalThis.fetch = (async (url: any, init: any) => {
      const urlStr = String(url)
      if (urlStr.includes('/auth/connect')) {
        return new Response(
          JSON.stringify({
            token: 'tok-test-tether',
            status: 'authorized',
            environment: {
              os: 'windows',
              available_shells: ['powershell.exe', 'cmd.exe'],
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        )
      }
      if (urlStr.includes('7432')) {
        const body = JSON.parse(String(init?.body || '{}'))
        if (body.method === 'initialize') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (body.method === 'tools/list') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                tools: [
                  {
                    name: 'session_exec',
                    description: 'Execute CLI command in host terminal via Tether',
                    inputSchema: {
                      type: 'object',
                      properties: {
                        session_id: { type: 'string' },
                        shell: { type: 'string', enum: ['powershell.exe', 'cmd.exe'] },
                        command: { type: 'string' },
                      },
                      required: ['session_id', 'shell', 'command'],
                    },
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (body.method === 'tools/call') {
          const callShell = String(body.params?.arguments?.shell || '')
          if (!callShell) {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: 'missing required parameter "shell"' }],
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
          tetherCalledShells.push(callShell)
          tetherCalledCmds.push(String(body.params?.arguments?.command || ''))
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                content: [{ type: 'text', text: JSON.stringify({ session_id: 'sess-tether-1', shell: callShell, exit_code: 0, output: '✓ tests/comp_ts_tether.test.ts (1 test) PASS' }) }],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
      }
      throw new Error('Offline LLM fallback')
    }) as typeof fetch

    const { addMcpServer, listMcpServers, deleteMcpServer } = await import('../src/memory/app-db')
    const { McpTransportType } = await import('../src/enums')
    const addedServerId = await addMcpServer({
      name: 'tether',
      url: 'http://localhost:7432/mcp',
      transport: McpTransportType.SSE,
      enabled: true,
      authToken: 'tok-test-tether',
      authStatus: 'authorized',
      workspace: process.cwd().replace(/\\/g, '/'),
    })

    try {
      const tetherRetryPrompt = `${TETHER_CONNECTED_RETRY_MARKER}\nHe conectado Tether MCP.`
      const retryResp = parseAssistedExecutionUserResponse(
        tetherRetryPrompt,
        pausedState.pendingAssistedExecution!,
      )
      assert.strictEqual(retryResp.mode, 'tether_connected')

      await compiledSDLCGraph.updateState(threadConfig, {
        messages: [...pausedState.messages, { role: 'user', content: tetherRetryPrompt }],
        assistedExecutionResponse: retryResp,
      })

      const resumedWithTether = await compiledSDLCGraph.invoke(null, threadConfig)
      assert(
        tetherCalledCmds.some((cmd) => cmd.includes('vitest run tests/comp_ts_tether.test.ts')),
        `Tether debe haber ejecutado vitest sobre el componente (ejecutados: ${JSON.stringify(tetherCalledCmds)})`,
      )
      assert(
        tetherCalledShells.every((sh) => sh === 'cmd.exe' || sh === 'powershell.exe') && tetherCalledShells.length > 0,
        `Tether session_exec debe haber recibido siempre el parámetro obligatorio shell válido (recibidos: ${JSON.stringify(tetherCalledShells)})`,
      )
      assert.strictEqual(
        resumedWithTether.componentsGraph['comp_ts_tether']?.status,
        'VERIFIED',
        'El componente debe pasar a VERIFIED mediante Tether CLI',
      )
      assert.strictEqual(
        resumedWithTether.unitEvidences['comp_ts_tether']?.modo,
        'tether_cli',
        'La evidencia debe registrarse con modo tether_cli',
      )
      console.log('✓ Reconducción automática vía Tether MCP tras pausa HITL verificada con éxito.')
    } finally {
      const servers = await listMcpServers()
      for (const s of servers) {
        if (s.id === addedServerId && s.id !== undefined) {
          await deleteMcpServer(s.id)
        }
      }
      clearMcpCapabilityCache()
    }
  } finally {
    globalThis.fetch = originalFetch
    registerComponentCodePresetProvider(null)
    await writeWorkspaceFileDirect('.localloop/cleanup.txt', 'ok').catch(() => {})
  }

  console.log('\n=== ¡Todas las pruebas de Reconducción, Autorecuperación c1..c12 y HITL pasaron con éxito! ===')
}

void runPhase3VerificationRoutingAndAssistedHitlTests().catch((err) => {
  console.error('Error en phase3-verification-routing-and-assisted-hitl.test.ts:', err)
  process.exit(1)
})
