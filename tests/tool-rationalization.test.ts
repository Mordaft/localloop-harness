import assert from 'node:assert/strict'
import { streamLlmPhase } from '../src/agent/sdlc/execution/llm-phase-streamer'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import {
  getAllMasterToolSpecs,
  isWebUiProjectContext,
  RuntimeSkillLoader,
  SDLC_TOOL_CATEGORIES,
} from '../src/agent/skills/runtime-loader'
import {
  clearMcpCapabilityCache,
  type McpToolDefinition,
} from '../src/mcp/mcp-client'

function makeBaseState(overrides: Partial<SDLCStateType> = {}): SDLCStateType {
  return {
    sessionId: 910,
    threadId: 'thread-tool-rationalization',
    currentPhase: '1_STRATEGY_AND_PLAN',
    activeSkill: 'GovernanceProject_Planner',
    activeComponentId: 'Backend.Core',
    discoveryInputValid: true,
    phase1FrameworkAgreed: true,
    useCases: [],
    marketArchStandard: 'CLEAN_ARCHITECTURE',
    mcpServerConfig: { connected: false },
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
    ...overrides,
  } as SDLCStateType
}

async function runToolRationalizationTests(): Promise<void> {
  console.log('--- Iniciando pruebas de Racionalización de Tools y Contexto por Fase ---')

  // 1. Catálogo maestro SDLC purgado y 100% categorizado
  const masterSpecs = getAllMasterToolSpecs()
  const masterNames = Array.from(masterSpecs.keys()).sort()
  assert.equal(masterNames.length, 21, `Se esperaban 21 tools nativas activas en el catálogo SDLC, encontradas ${masterNames.length}: ${masterNames.join(', ')}`)

  for (const name of masterNames) {
    assert.ok(
      SDLC_TOOL_CATEGORIES[name],
      `Toda herramienta del catálogo maestro SDLC debe tener categoría asignada (falta: ${name})`,
    )
  }

  const forbiddenLegacyOrDuplicateTools = [
    'fs_list_files',
    'fs_search',
    'memory_search',
    'memory_get',
    'memory_save',
    'plan_and_delegate_tasks',
    'delegate_subagent_scope',
    'ask_discovery_question',
    'save_use_cases',
    'mcp_connect_server',
    'mcp_import_landscape',
    'map_capabilities_to_components',
    'declare_project_dependencies',
    'set_quality_gates',
    'register_technical_debt_mcp',
    'emit_unit_evidence',
    'compile_business_report',
    'prepare_hitl_approval',
    'diagnose_root_cause',
    'create_respec_contract',
    'insert_backlog_item',
    'update_project_plan',
  ]
  for (const purged of forbiddenLegacyOrDuplicateTools) {
    assert.ok(!masterSpecs.has(purged), `La tool duplicada/no-op/chat-only "${purged}" NO debe existir en getAllMasterToolSpecs()`)
  }
  console.log('✓ Catálogo maestro SDLC con 18 tools activas y categorizadas sin duplicados ni no-ops.')

  // 2. Filtrado condicional de tools Web/UI según el stack del proyecto
  const backendGoState = makeBaseState({
    activeSkill: 'Component_Implementer',
    activeComponentId: 'OrderApi.Domain',
    componentsGraph: {
      'OrderApi.Domain': {
        id: 'OrderApi.Domain',
        name: 'Order Domain',
        description: 'Reglas de dominio Go',
        dependsOn: [],
        status: 'DESIGN_APPROVED',
        projectId: 'order-api',
      },
    },
    projects: [
      {
        projectId: 'order-api',
        name: 'OrderApi',
        rootDir: 'order-api',
        frameworkTitle: 'Go + Gin',
        runtime: 'go',
        archetype: 'API_SERVICE',
        hasUI: false,
        componentIds: ['OrderApi.Domain'],
      },
    ],
  })

  const webReactState = makeBaseState({
    activeSkill: 'Component_Implementer',
    activeComponentId: 'Workboard.Ui',
    componentsGraph: {
      'Workboard.Ui': {
        id: 'Workboard.Ui',
        name: 'Workboard UI',
        description: 'Interfaz web',
        dependsOn: [],
        status: 'DESIGN_APPROVED',
        projectId: 'workboard',
      },
    },
    projects: [
      {
        projectId: 'workboard',
        name: 'Workboard',
        rootDir: 'workboard',
        frameworkTitle: 'React + Vite + TypeScript',
        runtime: 'node',
        archetype: 'WEB_APP',
        hasUI: true,
        componentIds: ['Workboard.Ui'],
      },
    ],
  })

  clearMcpCapabilityCache()
  assert.equal(isWebUiProjectContext(backendGoState), false, 'Proyecto Go API sin UI debe detectarse como no-web')
  assert.equal(isWebUiProjectContext(webReactState), true, 'Proyecto React Web debe detectarse como Web/UI')

  const goImplTools = RuntimeSkillLoader.resolveContext(backendGoState).tools.map((t) => t.function.name)
  assert.deepEqual(
    goImplTools,
    ['fs_read_file', 'fs_write_file'],
    `En proyecto Go backend sin UI, Component_Implementer solo debe recibir fs_read_file y fs_write_file (obtenido: ${goImplTools.join(', ')})`,
  )

  const webImplTools = RuntimeSkillLoader.resolveContext(webReactState).tools.map((t) => t.function.name)
  assert.deepEqual(
    webImplTools,
    ['fs_read_file', 'fs_write_file', 'read_web_guidance_doc', 'search_web_guidance'],
    `En proyecto Web/UI, Component_Implementer debe recibir fs + web_guidance (obtenido: ${webImplTools.join(', ')})`,
  )

  const goDesignerTools = RuntimeSkillLoader.resolveContext({
    ...backendGoState,
    activeSkill: 'ComponentTechnical_Designer',
  }).tools.map((t) => t.function.name)
  assert.ok(
    !goDesignerTools.includes('search_web_guidance') && !goDesignerTools.includes('read_web_guidance_doc'),
    'En proyecto backend no-web, Fase 2.1 no debe recibir web_guidance',
  )
  assert.ok(
    goDesignerTools.includes('fs_read_file') &&
      goDesignerTools.includes('fs_list_dir') &&
      goDesignerTools.includes('propose_design_options'),
    'Fase 2.1 debe conservar lectura del scaffold y propose_design_options',
  )
  console.log('✓ Filtrado dinámico de tools Web/UI por stack verificado.')

  // 3. Aislamiento estricto de MCP por fase (Tether CLI, Context7, EA Catalog, Observabilidad)
  const sampleMcpTools: McpToolDefinition[] = [
    {
      serverName: 'tether',
      serverUrl: 'http://localhost:7432/sse',
      name: 'session_exec',
      qualifiedName: 'mcp_tether_session_exec',
      description: 'Execute shell command in workspace directory for build, install, and tests',
      inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
    },
    {
      serverName: 'context7',
      serverUrl: 'https://mcp.context7.com/mcp',
      name: 'query-docs',
      qualifiedName: 'mcp_context7_query_docs',
      description: 'Query official library documentation and API references via Context7',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
    },
    {
      serverName: 'ea_catalog',
      serverUrl: 'http://localhost:8200/mcp',
      name: 'get_landscape_services',
      qualifiedName: 'mcp_ea_catalog_get_landscape_services',
      description: 'Returns enterprise architecture landscape services and OpenAPI contracts',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      serverName: 'obs_mcp',
      serverUrl: 'http://localhost:8300/mcp',
      name: 'fetch_runtime_logs',
      qualifiedName: 'mcp_obs_mcp_fetch_runtime_logs',
      description: 'Inspect runtime error logs, stack traces and telemetry for root cause diagnosis',
      inputSchema: { type: 'object', properties: {} },
    },
  ]

  await RuntimeSkillLoader.syncMcpCapabilities({
    preDiscoveredTools: sampleMcpTools,
    forceRefresh: true,
  })

  const toolsFor = (skill: string, base: SDLCStateType = backendGoState) =>
    RuntimeSkillLoader.resolveContext({ ...base, activeSkill: skill }).tools.map((t) => t.function.name)

  // Fase 1: Planificación + Context7 + EA, CERO Tether CLI, CERO web_guidance, CERO fs_*
  const f1 = toolsFor('GovernanceProject_Planner', webReactState)
  assert.ok(f1.includes('submit_phase1_plan') && f1.includes('declare_solution_projects') && f1.includes('create_components_dag') && f1.includes('engram_search'))
  assert.ok(f1.includes('mcp_context7_query_docs') && f1.includes('mcp_ea_catalog_get_landscape_services'))
  assert.ok(!f1.includes('mcp_tether_session_exec'), 'Fase 1 NO debe recibir Tether CLI')
  assert.ok(!f1.includes('search_web_guidance') && !f1.includes('fs_write_file'), 'Fase 1 NO debe recibir web_guidance ni fs_write_file')

  // Fase 1.5: Scaffolding recibe Tether CLI + Context7
  const f15 = toolsFor('Project_Scaffolder', backendGoState)
  assert.ok(f15.includes('mcp_tether_session_exec') && f15.includes('mcp_context7_query_docs') && f15.includes('request_assisted_execution'))

  // Fase 2 (Implementación): recibe sub_agent, sub_agent_working, Context7 + EA, CERO Tether CLI
  const f21 = toolsFor('ComponentTechnical_Designer', backendGoState)
  assert.ok(
    f21.includes('sub_agent') &&
      f21.includes('sub_agent_working') &&
      f21.includes('propose_design_options') &&
      f21.includes('mcp_context7_query_docs') &&
      f21.includes('mcp_ea_catalog_get_landscape_services'),
  )
  assert.ok(!f21.includes('mcp_tether_session_exec'), 'Fase 2 NO debe recibir Tether CLI')

  // Fase 3 (QA Tester & Builder): recibe Tether CLI + Context7, sin run_browser_sandbox en backend no-web
  const f3Qa = toolsFor('QA_Tester_Builder', backendGoState)
  assert.ok(f3Qa.includes('mcp_tether_session_exec') && f3Qa.includes('request_assisted_execution'))
  assert.ok(!f3Qa.includes('run_browser_sandbox'), 'Fase 3 QA en backend no-web no debe recibir run_browser_sandbox')

  // Fase 5 (RCA & Resolución): recibe sub_agent + sub_agent_working para corregir ficheros con error
  const f5Rca = toolsFor('RootCause_Analyzer', backendGoState)
  assert.ok(
    f5Rca.includes('sub_agent') && f5Rca.includes('sub_agent_working'),
    `Fase 5 RCA debe disponer de sub_agent y sub_agent_working (obtenido: ${f5Rca.join(', ')})`,
  )

  // Fase 3.1: Construcción recibe fs_write_file + fs_read_file + Context7, CERO Tether CLI
  const f31 = toolsFor('Component_Implementer', backendGoState)
  assert.deepEqual(
    f31,
    ['fs_read_file', 'fs_write_file', 'mcp_context7_query_docs'],
    `Fase 3.1 en proyecto backend solo debe recibir fs_read_file, fs_write_file y Context7 (obtenido: ${f31.join(', ')})`,
  )

  // Fase 3.2: Validación unitaria recibe Tether CLI + Context7
  const f32 = toolsFor('UnitTest_Engineer', backendGoState)
  assert.ok(f32.includes('mcp_tether_session_exec') && f32.includes('request_assisted_execution'))
  assert.ok(!f32.includes('run_browser_sandbox'), 'Fase 3.2 en backend no-web no debe recibir run_browser_sandbox')

  // Fase 4.2 y Fase 6: Síntesis pura — 0 tools, 0 MCP
  assert.deepEqual(toolsFor('BusinessOutcome_Auditor', webReactState), [], 'Fase 4.2 no debe recibir tools ni MCP')
  assert.deepEqual(toolsFor('SystemDocumentation_Synchronizer', webReactState), [], 'Fase 6.2 no debe recibir tools ni MCP')
  assert.deepEqual(toolsFor('ProjectProgress_Projector', webReactState), [], 'Fase 6.1 no debe recibir tools ni MCP')

  // Fase 5: RCA read-only — recibe engram_search, fs_read_file, Observabilidad, Context7, EA; CERO Tether CLI y CERO fs_write_file
  const f5 = toolsFor('RootCause_Analyzer', webReactState)
  assert.ok(f5.includes('engram_search') && f5.includes('fs_read_file') && f5.includes('mcp_obs_mcp_fetch_runtime_logs') && f5.includes('mcp_context7_query_docs'))
  assert.ok(!f5.includes('mcp_tether_session_exec') && !f5.includes('fs_write_file'), 'Fase 5 RCA es read-only y no debe recibir Tether CLI ni fs_write_file')
  console.log('✓ Aislamiento estricto de tools nativas y MCP en todas las fases SDLC verificado.')

  // 4. Verificar que streamLlmPhase respeta includeRoleMcp: false y tools: [] sin filtrar MCP al payload HTTP
  const originalFetch = globalThis.fetch
  const capturedBodies: Array<Record<string, unknown>> = []
  try {
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body || '{}')))
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'OK sin MCP' } }] })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )
    }) as typeof fetch

    // Caso A: tools restringido + includeRoleMcp: false (como Fase 1 HITL confirmTools)
    await streamLlmPhase({
      sessionId: undefined,
      phaseName: 'Fase 1: Confirmación HITL',
      sdlcPhase: '1_STRATEGY_AND_PLAN',
      roleId: 'GovernanceProject_Planner',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      tools: [masterSpecs.get('declare_solution_projects')!, masterSpecs.get('create_components_dag')!],
      includeRoleMcp: false,
      defaultFallback: () => ({ content: 'fallback' }),
    })

    const sentToolsA = ((capturedBodies[0].tools as Array<{ function: { name: string } }>) || []).map(
      (t) => t.function.name,
    )
    assert.deepEqual(
      sentToolsA,
      ['create_components_dag', 'declare_solution_projects'],
      `includeRoleMcp:false no debe inyectar tools MCP del rol (obtenido: ${sentToolsA.join(', ')})`,
    )

    // Caso B: tools: [] sin includeRoleMcp explícito -> por defecto tampoco inyecta MCP
    await streamLlmPhase({
      sessionId: undefined,
      phaseName: 'Fase 4: Informe Ejecutivo',
      sdlcPhase: '4_E2E_BUSINESS_AUDIT',
      roleId: 'E2EAutomation_Runner',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      tools: [],
      defaultFallback: () => ({ content: 'fallback' }),
    })

    const sentToolsB = (capturedBodies[1].tools as unknown[]) || []
    assert.equal(sentToolsB.length, 0, 'Pasar tools:[] no debe inyectar tools MCP del rol')
  } finally {
    globalThis.fetch = originalFetch
    clearMcpCapabilityCache()
  }
  console.log('✓ Opt-out de MCP en streamLlmPhase (includeRoleMcp:false y tools:[]) verificado.')
  console.log('=== Todas las pruebas de Racionalización de Tools pasaron exitosamente ===')
}

runToolRationalizationTests().catch((err) => {
  console.error('❌ Fallo en tests/tool-rationalization.test.ts:', err)
  process.exit(1)
})
