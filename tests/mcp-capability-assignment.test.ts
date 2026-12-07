import { streamLlmPhase } from '../src/agent/sdlc-graph'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { RuntimeSkillLoader } from '../src/agent/skills/runtime-loader'
import {
  analyzeAndAssignMcpCapabilities,
  analyzeMcpToolCapabilities,
  authenticateMcpServer,
  buildCandidateMcpUrls,
  clearMcpCapabilityCache,
  isContext7Server,
  isLocalHostname,
  isTetherServer,
  mcpFetch,
  parseMcpResponseText,
  testContext7Connection,
  type McpToolDefinition,
} from '../src/mcp/mcp-client'
import { addMcpServer, listMcpServers, deleteMcpServer } from '../src/memory/app-db'

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`)
  }
}

async function runMcpCapabilityAssignmentTests(): Promise<void> {
  console.log('--- Iniciando pruebas de Análisis Dinámico de Capacidades MCP y Asignación por Roles ---')

  // 1. Verificar parseo multi-formato (JSON directo y SSE text/event-stream)
  console.log('[Test 1] Verificando parseo de respuestas MCP (JSON y SSE text/event-stream)...')
  const sseText = [
    'event: message',
    'data: {"jsonrpc":"2.0","id":"req-1","result":{"tools":[{"name":"run_cli","description":"Ejecuta comandos CLI y scripts de build"}]}}',
    '',
  ].join('\n')
  const parsedSse = parseMcpResponseText(sseText, 'req-1') as {
    result?: { tools?: Array<{ name: string }> }
  } | null
  assert(parsedSse?.result?.tools?.[0]?.name === 'run_cli', 'Debe extraer el payload JSON-RPC desde un stream SSE')
  console.log('✓ Parseo de respuestas JSON-RPC y SSE verificado.')

  // 2. Verificar clasificación semántica de capacidades MCP (no solo tether, cualquier MCP)
  console.log('[Test 2] Verificando clasificación semántica de capacidades MCP y matriz de roles...')
  const sampleTools: McpToolDefinition[] = [
    {
      serverName: 'tether',
      serverUrl: 'http://localhost:7434/sse',
      name: 'execute_command',
      qualifiedName: 'mcp_tether_execute_command',
      description: '[MCP: tether] Ejecuta comandos CLI en terminal shell para build, compilación y pruebas',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Comando shell o script a ejecutar' },
        },
      },
    },
    {
      serverName: 'qa_runner',
      serverUrl: 'http://localhost:8100/mcp',
      name: 'run_playwright_suite',
      qualifiedName: 'mcp_qa_runner_run_playwright_suite',
      description: '[MCP: qa_runner] Ejecuta suite de pruebas E2E en navegador con Playwright y verifica cobertura',
      inputSchema: {
        type: 'object',
        properties: {
          specPattern: { type: 'string', description: 'Ruta de tests e2e' },
        },
      },
    },
    {
      serverName: 'arch_catalog',
      serverUrl: 'http://localhost:8200/mcp',
      name: 'get_service_contracts',
      qualifiedName: 'mcp_arch_catalog_get_service_contracts',
      description: '[MCP: arch_catalog] Consulta contratos OpenAPI, esquemas y diagrama C4 del landscape empresarial',
      inputSchema: {
        type: 'object',
        properties: {
          serviceId: { type: 'string', description: 'Identificador del componente o servicio' },
        },
      },
    },
  ]

  const cliAnalysis = analyzeMcpToolCapabilities(sampleTools[0])
  assert(
    cliAnalysis.categories.includes('CLI_EXECUTION_AND_BUILD'),
    'mcp_tether_execute_command debe clasificarse en CLI_EXECUTION_AND_BUILD',
  )
  assert(
    cliAnalysis.assignedRoles.includes('Project_Scaffolder') &&
      cliAnalysis.assignedRoles.includes('UnitTest_Engineer') &&
      cliAnalysis.assignedRoles.includes('E2EAutomation_Runner'),
    'mcp_tether_execute_command debe asignarse a roles de scaffolding y verificación CLI (Fase 1.5, 3.2 y 4.1)',
  )
  assert(
    !cliAnalysis.assignedRoles.includes('GovernanceProject_Planner') &&
      !cliAnalysis.assignedRoles.includes('ComponentTechnical_Designer') &&
      !cliAnalysis.assignedRoles.includes('EnterpriseArch_Gatekeeper') &&
      !cliAnalysis.assignedRoles.includes('Component_Implementer') &&
      !cliAnalysis.assignedRoles.includes('RootCause_Analyzer'),
    'mcp_tether_execute_command NO debe filtrarse a roles de planificación, diseño, codificación 3.1 o RCA read-only',
  )

  const qaAnalysis = analyzeMcpToolCapabilities(sampleTools[1])
  assert(
    qaAnalysis.categories.includes('TESTING_AND_VALIDATION'),
    'mcp_qa_runner_run_playwright_suite debe clasificarse en TESTING_AND_VALIDATION',
  )
  assert(
    qaAnalysis.assignedRoles.includes('UnitTest_Engineer') &&
      qaAnalysis.assignedRoles.includes('E2EAutomation_Runner'),
    'mcp_qa_runner_run_playwright_suite debe asignarse a UnitTest_Engineer y E2EAutomation_Runner',
  )
  assert(
    !qaAnalysis.assignedRoles.includes('EnterpriseArch_Gatekeeper') &&
      !qaAnalysis.assignedRoles.includes('GovernanceProject_Planner') &&
      !qaAnalysis.assignedRoles.includes('Component_Implementer'),
    'mcp_qa_runner_run_playwright_suite NO debe asignarse a Gatekeeper, Planificador ni Paso 3.1',
  )

  const archAnalysis = analyzeMcpToolCapabilities(sampleTools[2])
  assert(
    archAnalysis.categories.includes('ARCHITECTURE_AND_LANDSCAPE'),
    'mcp_arch_catalog_get_service_contracts debe clasificarse en ARCHITECTURE_AND_LANDSCAPE',
  )
  assert(
    archAnalysis.assignedRoles.includes('ProjectRigor_Interviewer') &&
      archAnalysis.assignedRoles.includes('BusinessEnterpriseArch_Alignment') &&
      archAnalysis.assignedRoles.includes('ComponentTechnical_Designer'),
    'mcp_arch_catalog_get_service_contracts debe asignarse a roles de descubrimiento y diseño arquitectónico',
  )
  console.log('✓ Clasificación semántica de capacidades y asignación dinámica a roles verificada.')

  // 3. Verificar inyección dinámica en RuntimeSkillLoader según el rol activo del SDLC
  console.log('[Test 3] Verificando inyección dinámica en RuntimeSkillLoader por rol SDLC...')
  clearMcpCapabilityCache()
  await RuntimeSkillLoader.syncMcpCapabilities({
    preDiscoveredTools: sampleTools,
    forceRefresh: true,
  })

  const baseState: SDLCStateType = {
    sessionId: 501,
    threadId: 'thread-mcp-501',
    currentPhase: '3_COMPONENT_CONSTRUCTION',
    activeSkill: 'Component_Implementer',
    activeComponentId: 'comp_booking_engine',
    discoveryInputValid: true,
    phase1FrameworkAgreed: true,
    projectFrameworkConfig: null,
    useCases: [],
    marketArchStandard: 'C4_AND_CLEAN_ARCHITECTURE',
    mcpServerConfig: { connected: true, url: 'http://localhost:7434/sse' },
    componentsGraph: {},
    projectPlan: { milestones: [], backlog: [] },
    technicalDesigns: {},
    gatekeeperDecisions: {},
    technicalDebtList: [],
    unitEvidences: {},
    e2eEvidences: null,
    businessApproval: null,
    rcaDiagnosis: null,
    progressEvents: [],
    discoveryCompleted: true,
    messages: [],
    pendingToolCalls: [],
    turnsUsed: 0,
    maxTurns: 20,
  }

  const unitTestCtx = RuntimeSkillLoader.resolveContext({
    ...baseState,
    activeSkill: 'UnitTest_Engineer',
  })
  const unitTestToolNames = unitTestCtx.tools.map((t) => t.function.name)
  assert(
    unitTestToolNames.includes('mcp_tether_execute_command'),
    `UnitTest_Engineer debe recibir mcp_tether_execute_command. Recibido: ${unitTestToolNames.join(', ')}`,
  )
  assert(
    unitTestCtx.systemPrompt.includes('[CAPACIDADES MCP ASIGNADAS DINÁMICAMENTE A TU ROL]'),
    'El systemPrompt de UnitTest_Engineer debe incluir el suplemento dinámico de capacidades MCP',
  )

  const implementerCtx = RuntimeSkillLoader.resolveContext({
    ...baseState,
    activeSkill: 'Component_Implementer',
  })
  const implementerToolNames = implementerCtx.tools.map((t) => t.function.name)
  assert(
    !implementerToolNames.includes('mcp_tether_execute_command'),
    `Component_Implementer (Paso 3.1) NO debe recibir Tether CLI. Recibido: ${implementerToolNames.join(', ')}`,
  )

  const interviewerCtx = RuntimeSkillLoader.resolveContext({
    ...baseState,
    activeSkill: 'ProjectRigor_Interviewer',
  })
  const interviewerToolNames = interviewerCtx.tools.map((t) => t.function.name)
  assert(
    interviewerToolNames.includes('mcp_arch_catalog_get_service_contracts'),
    'ProjectRigor_Interviewer debe recibir mcp_arch_catalog_get_service_contracts',
  )
  console.log('✓ RuntimeSkillLoader inyecta herramientas y directivas MCP específicas para cada rol.')

  // 4. Verificar flujo completo /auth/connect + aprobación de usuario + descubrimiento + ejecución MCP en streamLlmPhase
  console.log('[Test 4] Verificando handshake /auth/connect, autorización Bearer y ejecución MCP en streamLlmPhase...')
  const originalFetch = globalThis.fetch
  let authConnectPayload: Record<string, unknown> | null = null
  let userApprovedInTether = false
  let mcpToolCalledWithArgs: Record<string, unknown> | null = null
  let mcpToolAuthHeader: string | null = null
  let llmCallCount = 0

  const existingServers = await listMcpServers()
  for (const s of existingServers) {
    if (s.id) await deleteMcpServer(s.id)
  }
  await addMcpServer({
    name: 'tether',
    url: 'http://localhost:7432/sse',
    agentId: 'localloop-agent-handlebar',
    agentName: 'LocalLoop Handlebar Agent',
    workspace: 'c:/Users/alvar/git/localloop',
  })
  clearMcpCapabilityCache(true)

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const bodyText = typeof init?.body === 'string' ? init.body : ''
      const headersObj = (init?.headers ?? {}) as Record<string, string>
      const authHeader = headersObj['Authorization'] ?? headersObj['authorization'] ?? null

      // Endpoint de autenticación de Tether: POST /auth/connect
      if (url.includes('7432/auth/connect')) {
        authConnectPayload = JSON.parse(bodyText) as Record<string, unknown>
        // Simulamos que el usuario autoriza la petición tras la primera sonda
        setTimeout(() => {
          userApprovedInTether = true
        }, 40)
        return new Response(
          JSON.stringify({
            token: 'tether-secret-token-7432',
            status: 'pending_user_approval',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      // Mock del servidor MCP tether en puerto 7432 (exige Authorization: Bearer tether-secret-token-7432 y aprobación del usuario)
      if (url.includes('7432')) {
        if (authHeader !== 'Bearer tether-secret-token-7432' || !userApprovedInTether) {
          return new Response(
            JSON.stringify({
              error: 'missing or unapproved Authorization Bearer token',
              status: 401,
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } },
          )
        }

        if (bodyText.includes('"method":"tools/list"')) {
          const sseResp =
            'event: message\ndata: ' +
            JSON.stringify({
              jsonrpc: '2.0',
              id: 'list-1',
              result: {
                tools: [
                  {
                    name: 'run_cli',
                    description: 'Ejecuta comandos CLI de construcción, validación y pruebas en el workspace',
                    inputSchema: {
                      type: 'object',
                      properties: { cmd: { type: 'string', description: 'Comando CLI a ejecutar' } },
                      required: ['cmd'],
                    },
                  },
                ],
              },
            }) +
            '\n\n'
          return new Response(sseResp, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }

        if (bodyText.includes('"method":"tools/call"')) {
          mcpToolAuthHeader = authHeader
          const parsedReq = JSON.parse(bodyText) as {
            params?: { name?: string; arguments?: Record<string, unknown> }
          }
          mcpToolCalledWithArgs = parsedReq.params?.arguments ?? null
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 'call-1',
              result: {
                exitCode: 0,
                stdout: 'Build & Tests OK for The Handlebar Club',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
      }

      // Mock del endpoint LLM (/chat/completions)
      if (url.includes('/chat/completions')) {
        llmCallCount++
        if (llmCallCount === 1) {
          assert(
            bodyText.includes('mcp_tether_run_cli'),
            'La petición al LLM debe publicar la herramienta mcp_tether_run_cli asignada al rol',
          )
          const sseChunk =
            'data: ' +
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_mcp_1',
                        type: 'function',
                        function: {
                          name: 'mcp_tether_run_cli',
                          arguments: JSON.stringify({ cmd: 'pnpm test && pnpm build' }),
                        },
                      },
                    ],
                  },
                },
              ],
            }) +
            '\n\ndata: [DONE]\n\n'
          return new Response(sseChunk, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          })
        } else {
          assert(
            bodyText.includes('Build & Tests OK for The Handlebar Club'),
            'La segunda iteración del LLM debe recibir el resultado devuelto por el servidor MCP',
          )
          const sseFinal =
            'data: ' +
            JSON.stringify({
              choices: [
                {
                  delta: {
                    content: 'Validación CLI completada con éxito mediante MCP tether.',
                  },
                },
              ],
            }) +
            '\n\ndata: [DONE]\n\n'
          return new Response(sseFinal, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }
      }

      return new Response('{}', { status: 200 })
    }) as typeof fetch

    const report = await analyzeAndAssignMcpCapabilities({
      forceRefresh: true,
      authContext: {
        agentId: 'localloop-agent-handlebar',
        agentName: 'LocalLoop Handlebar Agent',
        workspace: 'c:/Users/alvar/git/localloop',
        pollIntervalMs: 25,
        approvalTimeoutMs: 2000,
      },
    })

    assert(
      authConnectPayload?.agent_id === 'localloop-agent-handlebar' &&
        authConnectPayload?.agent_name === 'LocalLoop Handlebar Agent' &&
        authConnectPayload?.workspace === 'c:/Users/alvar/git/localloop',
      `El payload enviado a /auth/connect no coincide: ${JSON.stringify(authConnectPayload)}`,
    )
    assert(report.tools.length === 1, 'Debe descubrir la herramienta mcp_tether_run_cli tras la autorización')
    assert(
      report.roleAssignments['UnitTest_Engineer'].specs.some(
        (s) => s.function.name === 'mcp_tether_run_cli',
      ),
      'UnitTest_Engineer debe tener asignada mcp_tether_run_cli',
    )
    assert(
      !report.roleAssignments['Component_Implementer'].specs.some(
        (s) => s.function.name === 'mcp_tether_run_cli',
      ),
      'Component_Implementer (Paso 3.1) no debe recibir mcp_tether_run_cli',
    )

    const phaseResult = await streamLlmPhase({
      sessionId: undefined,
      phaseName: 'Fase 3.2: Validación Unitaria de comp_booking_engine — [Skill: UnitTest_Engineer]',
      sdlcPhase: '3_COMPONENT_CONSTRUCTION',
      roleId: 'UnitTest_Engineer',
      systemPrompt: 'Valida el componente mediante pruebas unitarias por CLI.',
      userPrompt: 'Ejecuta build y pruebas de comp_booking_engine vía CLI.',
      defaultFallback: () => ({ content: 'fallback' }),
    })

    assert(
      mcpToolAuthHeader === 'Bearer tether-secret-token-7432',
      `tools/call debe incluir cabecera Authorization Bearer, recibido: ${mcpToolAuthHeader}`,
    )
    assert(
      mcpToolCalledWithArgs?.cmd === 'pnpm test && pnpm build',
      `Se esperaba invocación a MCP con cmd="pnpm test && pnpm build", obtenido: ${JSON.stringify(mcpToolCalledWithArgs)}`,
    )
    assert(
      phaseResult.content.includes('Validación CLI completada con éxito mediante MCP tether'),
      'streamLlmPhase debe retornar la síntesis final tras ejecutar la herramienta MCP',
    )
    console.log('✓ Handshake /auth/connect, espera de autorización de usuario y ejecución con Bearer token verificados.')
  } finally {
    globalThis.fetch = originalFetch
    clearMcpCapabilityCache(true)
  }

  // 5. Verificar comportamiento de mcpFetch en GitHub Pages (no proxy, fetch directo sin 405)
  console.log('[Test 5] Verificando que en hosts remotos (GitHub Pages) mcpFetch no invoca /__mcp_proxy__...')
  const originalLocation = (globalThis as unknown as { location?: unknown }).location
  const originalFetchPost = globalThis.fetch
  try {
    const fetchedUrls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input.toString()
      fetchedUrls.push(urlStr)
      return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
    }) as typeof fetch

    // Simular que la página está publicada en GitHub Pages
    ;(globalThis as unknown as { location: unknown }).location = new URL('https://mordaft.github.io/localloop/')

    const response = await mcpFetch('http://localhost:7432/auth/connect', {
      method: 'POST',
      body: JSON.stringify({ agent_id: 'test-agent' }),
    })
    assert(response.status === 200, 'mcpFetch debe responder exitosamente con 200')
    assert(
      fetchedUrls.length === 1 && fetchedUrls[0] === 'http://localhost:7432/auth/connect',
      `En GitHub Pages debe realizarse fetch directo al MCP local, no al proxy. URLs invocadas: ${JSON.stringify(fetchedUrls)}`,
    )
    assert(
      !fetchedUrls.some((u) => u.includes('__mcp_proxy__')),
      'No debe existir llamada a /__mcp_proxy__ en GitHub Pages',
    )
    assert(
      !isLocalHostname(new URL('https://mordaft.github.io').hostname),
      'mordaft.github.io no debe considerarse un host local',
    )
    assert(
      isLocalHostname('localhost') && isLocalHostname('127.0.0.1') && isLocalHostname('::1'),
      'localhost, 127.0.0.1 y ::1 deben considerarse hosts locales',
    )
    console.log('✓ mcpFetch en GitHub Pages realiza fetch directo sin invocar /__mcp_proxy__.')

    // 6. Verificar fallback en localhost si el proxy responde con 405 o 404
    console.log('[Test 6] Verificando fallback de mcpFetch si /__mcp_proxy__ responde 405 o 404 en localhost...')
    fetchedUrls.length = 0
    // Simular localhost
    ;(globalThis as unknown as { location: unknown }).location = new URL('http://localhost:5173/')

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input.toString()
      fetchedUrls.push(urlStr)
      if (urlStr.includes('__mcp_proxy__')) {
        // Simular que el servidor responde 405 Method Not Allowed en el proxy
        return new Response('Method Not Allowed', { status: 405 })
      }
      return new Response(JSON.stringify({ direct: true }), { status: 200 })
    }) as typeof fetch

    const fallbackResp = await mcpFetch('http://localhost:7432/mcp', { method: 'POST' })
    const body = (await fallbackResp.json()) as { direct?: boolean }
    assert(body.direct === true, 'Debe haber hecho fallback a la llamada directa tras recibir 405 del proxy')
    assert(
      fetchedUrls.some((u) => u.includes('__mcp_proxy__')) && fetchedUrls.includes('http://localhost:7432/mcp'),
      'Debe intentar el proxy y luego hacer fallback a la URL directa',
    )
    console.log('✓ Fallback automático de proxy 405/404 a fetch directo verificado.')
  } finally {
    globalThis.fetch = originalFetchPost
    if (originalLocation === undefined) {
      delete (globalThis as unknown as { location?: unknown }).location
    } else {
      ;(globalThis as unknown as { location: unknown }).location = originalLocation
    }
  }

  // 7. Verificar especialización de Tether y Context7 MCP
  console.log('[Test 7] Verificando especialización de Tether y Context7 MCP...')
  assert(
    isTetherServer({ name: 'tether', url: 'http://localhost:7432/sse' }),
    'isTetherServer debe identificar el servidor de tether por nombre y puerto 7432',
  )
  assert(
    !isTetherServer({ name: 'context7', url: 'https://mcp.context7.com/mcp' }),
    'isTetherServer no debe marcar context7 como tether',
  )

  assert(
    isContext7Server({ name: 'context7', url: 'https://mcp.context7.com/mcp' }),
    'isContext7Server debe identificar context7 por nombre y URL',
  )
  assert(
    !isContext7Server({ name: 'tether', url: 'http://localhost:7432/sse' }),
    'isContext7Server no debe marcar tether como context7',
  )

  const ctx7Candidates = buildCandidateMcpUrls('https://mcp.context7.com/mcp', 'context7')
  assert(
    ctx7Candidates.length === 1 && ctx7Candidates[0] === 'https://mcp.context7.com/mcp',
    'buildCandidateMcpUrls para Context7 no debe generar variantes SSE incompatibles',
  )

  const ctx7Tool: McpToolDefinition = {
    serverName: 'context7',
    serverUrl: 'https://mcp.context7.com/mcp',
    name: 'query-docs',
    qualifiedName: 'mcp_context7_query_docs',
    description: 'Queries documentation and code examples from official libraries via Context7',
    inputSchema: {
      type: 'object',
      properties: {
        libraryId: { type: 'string', description: 'The library identifier' },
        query: { type: 'string', description: 'The search query' },
      },
      required: ['libraryId', 'query'],
    },
  }

  const ctx7Analysis = analyzeMcpToolCapabilities(ctx7Tool)
  assert(
    ctx7Analysis.categories.includes('DOCUMENTATION_AND_KNOWLEDGE'),
    'Context7 query-docs debe clasificarse en DOCUMENTATION_AND_KNOWLEDGE',
  )
  assert(
    ctx7Analysis.assignedRoles.includes('Component_Implementer') &&
      ctx7Analysis.assignedRoles.includes('ComponentTechnical_Designer') &&
      ctx7Analysis.assignedRoles.includes('UnitTest_Engineer'),
    'Context7 query-docs debe asignarse a implementadores, diseñadores y unit testers',
  )

  // Verificar que authenticateMcpServer para Context7 no invoca /auth/connect
  const authStatusMsgs: string[] = []
  const ctx7AuthToken = await authenticateMcpServer(
    {
      name: 'context7',
      url: 'https://mcp.context7.com/mcp',
      transport: 'sse' as any,
      enabled: true,
      authToken: 'ctx7_secret_test_token',
      createdAt: new Date().toISOString(),
    },
    {
      onAuthStatus: (msg) => authStatusMsgs.push(msg),
    },
  )
  assert(ctx7AuthToken === 'ctx7_secret_test_token', 'authenticateMcpServer debe retornar el authToken de Context7 directamente')
  assert(
    !authStatusMsgs.some((m) => m.includes('/auth/connect')),
    'Context7 no debe ejecutar el flujo /auth/connect de Tether',
  )

  // Simular testContext7Connection
  const originalFetchCtx7 = globalThis.fetch
  try {
    let calledAuthHeader = ''
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calledAuthHeader = (init?.headers as Record<string, string>)?.[
        'Authorization'
      ] || (init?.headers as Record<string, string>)?.[
        'authorization'
      ] || ''
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 'test-1',
          result: {
            tools: [
              { name: 'resolve-library-id', description: 'Resolves library name' },
              { name: 'query-docs', description: 'Queries library documentation' },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    const testRes = await testContext7Connection({
      name: 'context7',
      url: 'https://mcp.context7.com/mcp',
      transport: 'sse' as any,
      enabled: true,
      authToken: 'ctx7_api_key_abc123',
      createdAt: new Date().toISOString(),
    })

    assert(testRes.ok === true, 'testContext7Connection debe responder ok=true')
    assert(testRes.toolsCount === 2, 'Debe descubrir 2 herramientas de Context7')
    assert(
      calledAuthHeader === 'Bearer ctx7_api_key_abc123',
      'Debe enviar Authorization: Bearer con el API Key de Context7',
    )
  } finally {
    globalThis.fetch = originalFetchCtx7
  }
  console.log('✓ Especialización de Tether y Context7 MCP verificada.')

  console.log('=== Todas las pruebas de capacidades MCP y asignación por roles pasaron exitosamente ===')
}

runMcpCapabilityAssignmentTests().catch((err) => {
  console.error('❌ Fallo en tests/mcp-capability-assignment.test.ts:', err)
  process.exit(1)
})
