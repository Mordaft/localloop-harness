import assert from 'node:assert'
import {
  assemblePhaseContext,
  buildGlobalPhase0Anchor,
  buildGlobalPhase1Anchor,
} from '../src/agent/context/context-assembler'
import {
  buildDeterministicValidatedTools,
  compactStaleToolOutputsInConversation,
  streamLlmPhase,
} from '../src/agent/sdlc/execution/llm-phase-streamer'
import { RuntimeSkillLoader } from '../src/agent/skills/runtime-loader'
import {
  analyzeAndAssignMcpCapabilities,
  clearMcpCapabilityCache,
} from '../src/mcp/mcp-client'
import type { ChatMessage, OpenAiToolSpec } from '../src/llm/llm-client'
import type { SDLCStateType } from '../src/agent/sdlc-state'

async function runContextAssemblerCacheFirstTests(): Promise<void> {
  console.log('=== Iniciando Pruebas de ContextAssembler (cache-first puro) y Tools Deterministas ===\n')

  // 1. Verificar invariancia byte a byte de MESSAGE 0 entre Fases 2, 3, 4 y 5 (y no propagación del Prólogo de Rol)
  console.log('[Test 1] Verificando invariancia byte a byte de MESSAGE 0 y aislamiento de Prólogo de Rol...')

  const baseComponents = {
    comp_core: {
      id: 'comp_core',
      name: 'Dominio Core',
      description: 'Entidades centrales',
      targetState: 'DESIRED' as const,
      dependsOn: [],
      status: 'READY' as const,
      targetPath: 'src/components/comp_core.ts',
    },
    comp_ui: {
      id: 'comp_ui',
      name: 'Interfaz Web',
      description: 'Vista principal interactiva',
      targetState: 'DESIRED' as const,
      dependsOn: ['comp_core'],
      status: 'BLOCKED' as const,
      targetPath: 'src/components/comp_ui.ts',
    },
  }

  const phase0Anchor = buildGlobalPhase0Anchor({
    phase0Data: {
      step1: {
        featureTitle: 'Gestor de Incidencias',
        rawBusinessLanguageText: 'Permitir registrar, clasificar y cerrar incidencias operativas.',
        needsList: [
          { id: 'NEED-1', description: 'Alta rápida de incidencias', expectedImpact: '-40% tiempo de registro' },
        ],
      },
      step2: {
        marketStandard: 'CLEAN_ARCHITECTURE',
        currentSituation: { title: 'Hojas de cálculo', description: 'Manual', limitationsOrCapabilities: ['Sin trazabilidad'] },
        desiredSituation: { title: 'App web modular', description: 'Automatizada', limitationsOrCapabilities: ['Trazabilidad completa'] },
      },
      step3: { featureComponentMappings: [] },
    },
    useCases: [
      {
        id: 'UC-001',
        title: 'Registrar incidencia',
        actor: 'Operador',
        happyPath: ['Abrir formulario', 'Enviar incidencia'],
        exceptions: ['Campos vacíos'],
        expectedBusinessOutcome: 'Incidencia persistida con ID único',
        acceptanceCriteriaGherkin: 'Given app lista, When envío incidencia válida, Then aparece en el listado.',
      },
    ],
    marketArchStandard: 'CLEAN_ARCHITECTURE',
  })

  const phase1Anchor = buildGlobalPhase1Anchor({
    proposalDraft: 'Arquitectura modular limpia con TypeScript + Vite y separación estricta dominio/UI.',
    userHitlDirectives: 'Aprobado, usar TypeScript estricto y Vitest.',
    frameworkConfig: {
      framework: 'TypeScript + Vite',
      packageManager: 'pnpm',
      bundler: 'vite',
      testRunner: 'vitest',
      projectStructureSummary: '- src/components/\n- src/services/',
      setupScriptsGenerated: true,
      runtime: 'node',
      archetype: 'web-spa',
      hasUI: true,
    },
    scaffold: {
      runtime: 'node',
      archetype: 'web-spa',
      frameworkTitle: 'TypeScript + Vite',
      hasUI: true,
      packageManager: 'pnpm',
      componentDirectory: 'src/components',
      serviceDirectory: 'src/services',
      testDirectory: 'tests',
      fileExtension: 'ts',
      manifestFiles: [{ path: 'package.json', content: '{}', purpose: 'manifest' }],
      configFiles: [{ path: 'tsconfig.json', content: '{}', purpose: 'ts' }],
      skeletonFiles: [],
      dependencies: { runtime: { dexie: '^4.0.0' }, devOrTest: { vitest: '^2.0.0' } },
      testing: { unitTestRunner: 'vitest', unitTestDir: 'tests', e2eTestRunner: 'playwright', e2eTestDir: 'e2e' },
      lifecycle: {
        setupCmd: 'pnpm install',
        setupSh: 'pnpm install',
        startCmd: 'pnpm dev',
        startSh: 'pnpm dev',
        testCmd: 'pnpm test',
        testSh: 'pnpm test',
      },
    },
    componentsGraph: baseComponents,
  })

  const initialGlobalLesson = {
    id: 'gr_global_init_1',
    scope: 'global' as const,
    category: 'COMPILATION' as const,
    rule: 'No importar HTMLElement desde paquetes ficticios como "dom".',
    createdAt: '2026-01-01T00:00:00.000Z',
  }

  const projectCodingRules = {
    'workboard-app': {
      projectId: 'workboard-app',
      projectName: 'Workboard App',
      projectRootDir: 'workboard-app',
      stackTitle: 'TypeScript + Vite',
      analyzedAt: '2026-01-01T00:00:00.000Z',
      applicable: true,
      summary: 'Proyecto TypeScript estricto con verbatimModuleSyntax y erasableSyntaxOnly.',
      sourceConfigFiles: ['tsconfig.json', 'package.json'],
      compilerAndLanguageRules: [
        'Usa siempre `import type { ... }` para tipos (tsconfig.json: verbatimModuleSyntax: true).',
      ],
      forbiddenPatterns: [
        'PROHIBIDO usar `enum` o parameter properties (tsconfig.json: erasableSyntaxOnly: true).',
      ],
      moduleAndImportConventions: ['ESM con moduleResolution: bundler.'],
      lintAndQualityRules: ['Sin variables ni parámetros sin usar (noUnusedLocals, noUnusedParameters).'],
      testingRules: ['`tests/` incluido en tsconfig.json con `vitest/globals`.'],
    },
  }

  const sharedState: Partial<SDLCStateType> = {
    sessionId: 901,
    activeComponentId: 'comp_core',
    initialGlobalLessons: [initialGlobalLesson],
    globalPhase0Anchor: phase0Anchor,
    globalPhase1Anchor: phase1Anchor,
    projectCodingRules,
    learnedGuardrails: [],
    componentsGraph: baseComponents,
  }

  const ctxPhase2Design = assemblePhaseContext({
    state: sharedState,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'ComponentTechnical_Designer',
    rolePrologue: '[SKILL: ComponentTechnical_Designer] Diseña contratos de comp_core.',
    validatedMcpSupplement: '[CAPACIDADES MCP ASIGNADAS DINÁMICAMENTE A TU ROL]\n- mcp_context7_query_docs',
    componentId: 'comp_core',
    ephemeralTaskPrompt: 'Define el diseño definitivo de comp_core.',
  })

  const ctxPhase2Gate = assemblePhaseContext({
    state: sharedState,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'EnterpriseArch_Gatekeeper',
    rolePrologue: '[SKILL: EnterpriseArch_Gatekeeper] Audita deuda técnica.',
    componentId: 'comp_core',
    ephemeralTaskPrompt: 'Emite dictamen del gatekeeper.',
  })

  // Añadir una lección nueva EN VIVO durante Fase 3 -> NO debe mutar MESSAGE 0 (systemPrompt), debe entrar en MESSAGE 1 [U2]
  const stateWithLiveLesson: Partial<SDLCStateType> = {
    ...sharedState,
    learnedGuardrails: [
      {
        id: 'gr_live_session_1',
        scope: 'global',
        category: 'DEPENDENCY_API',
        rule: 'Verificar export exacto de dexie v4 antes de compilar.',
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    ],
  }

  const ctxPhase3ImplBase = assemblePhaseContext({
    state: sharedState,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'Component_Implementer',
    rolePrologue: '[SKILL: Component_Implementer] Implementa comp_core.',
    componentId: 'comp_core',
    ephemeralTaskPrompt: 'Escribe los archivos de comp_core.',
  })

  const ctxPhase3Impl = assemblePhaseContext({
    state: stateWithLiveLesson,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'Component_Implementer',
    rolePrologue: '[SKILL: Component_Implementer] Implementa comp_ui.',
    componentId: 'comp_ui',
    ephemeralTaskPrompt: 'Escribe los archivos de comp_ui.',
  })

  const ctxPhase4E2e = assemblePhaseContext({
    state: stateWithLiveLesson,
    sdlcPhase: '4_E2E_BUSINESS_AUDIT',
    roleId: 'E2EAutomation_Runner',
    rolePrologue: '[SKILL: E2EAutomation_Runner] Ejecuta validación E2E.',
    ephemeralTaskPrompt: 'Audita criterios BDD contra el Atlas.',
  })

  const ctxPhase5Rca = assemblePhaseContext({
    state: stateWithLiveLesson,
    sdlcPhase: '5_STRATEGIC_RESILIENCE',
    roleId: 'RootCause_Analyzer',
    rolePrologue: '[SKILL: RootCause_Analyzer] Analiza causa raíz.',
    ephemeralTaskPrompt: 'Diagnostica el fallo de integración.',
  })

  // Invariancia 100% byte a byte de MESSAGE 0 en el perfil de Diseño/Auditoría (Fases 2, 4 y 5: [S1]+[S2]+[S3]+[S4], sin [S5])
  assert.strictEqual(ctxPhase2Design.systemPrompt, ctxPhase2Gate.systemPrompt, 'MESSAGE 0 debe ser idéntico entre Diseño y Gatekeeper')
  assert.strictEqual(ctxPhase2Design.systemPrompt, ctxPhase4E2e.systemPrompt, 'MESSAGE 0 debe ser idéntico en Fase 4 E2E')
  assert.strictEqual(ctxPhase2Design.systemPrompt, ctxPhase5Rca.systemPrompt, 'MESSAGE 0 debe ser idéntico en Fase 5 RCA')
  assert.strictEqual(
    ctxPhase2Design.breakdown.systemPrefixFingerprint,
    ctxPhase5Rca.breakdown.systemPrefixFingerprint,
    'systemPrefixFingerprint debe permanecer invariante entre Fases 2, 4 y 5',
  )

  // Invariancia 100% byte a byte de MESSAGE 0 en el perfil dedicado de Programación (Fase 3: [S1]+[S2]+[S3]+[S5], sin [S4])
  assert.strictEqual(
    ctxPhase3ImplBase.systemPrompt,
    ctxPhase3Impl.systemPrompt,
    'MESSAGE 0 de Fase 3 no debe mutar entre componentes ni al añadir una lección en vivo en [U2]',
  )
  assert.strictEqual(
    ctxPhase3ImplBase.breakdown.systemPrefixFingerprint,
    ctxPhase3Impl.breakdown.systemPrefixFingerprint,
    'systemPrefixFingerprint de Fase 3 debe permanecer invariante para el KV-cache del modelo de programación',
  )
  assert.notStrictEqual(
    ctxPhase2Design.breakdown.systemPrefixFingerprint,
    ctxPhase3Impl.breakdown.systemPrefixFingerprint,
    'El prefijo KV-cache de Diseño ([S1..S4]) y Programación ([S1..S3]+[S5]) deben permanecer separados',
  )

  // Verificar contenido de MESSAGE 0 de Diseño/Auditoría: [S1], [S2], [S3], [S4], SIN [S5] ni rol/MCP
  assert(ctxPhase2Design.systemPrompt.includes('[S2: LECCIONES APRENDIDAS GLOBALES DE INGENIERÍA]'), 'MESSAGE 0 debe contener lecciones globales previas [S2]')
  assert(ctxPhase2Design.systemPrompt.includes('No importar HTMLElement'), 'MESSAGE 0 debe contener la lección global inicial')
  assert(ctxPhase2Design.systemPrompt.includes('[S3: BASE GLOBAL FASE 0'), 'MESSAGE 0 debe contener ancla Fase 0 [S3]')
  assert(ctxPhase2Design.systemPrompt.includes('[S4: DISEÑO DETALLADO DE ALTO NIVEL APROBADO (FASE 1)]'), 'MESSAGE 0 de Diseño debe contener ancla Fase 1 [S4]')
  assert(!ctxPhase2Design.systemPrompt.includes('[S5: REGLAS DE CODIFICACIÓN'), 'MESSAGE 0 de Fase 2 NO debe incluir reglas de codificación [S5]')
  assert(!ctxPhase4E2e.systemPrompt.includes('[S5: REGLAS DE CODIFICACIÓN'), 'MESSAGE 0 de Fase 4 NO debe incluir reglas de codificación [S5]')
  assert.strictEqual(ctxPhase2Design.breakdown.systemCodingRulesTokens, 0, 'Fase 2 no debe consumir tokens en [S5]')
  assert(!ctxPhase2Design.systemPrompt.includes('ComponentTechnical_Designer'), 'MESSAGE 0 NO debe contener identidad de rol')
  assert(!ctxPhase2Design.systemPrompt.includes('mcp_context7_query_docs'), 'MESSAGE 0 NO debe contener suplementos MCP de rol')

  // Verificar contenido de MESSAGE 0 de Fase 3 Programación: [S1], [S2], [S3], [S5], SIN [S4]
  assert(ctxPhase3Impl.systemPrompt.includes('[S2: LECCIONES APRENDIDAS GLOBALES DE INGENIERÍA]'), 'Fase 3 debe preservar [S2]')
  assert(ctxPhase3Impl.systemPrompt.includes('[S3: BASE GLOBAL FASE 0'), 'Fase 3 debe preservar [S3]')
  assert(!ctxPhase3Impl.systemPrompt.includes('[S4: DISEÑO DETALLADO DE ALTO NIVEL APROBADO (FASE 1)]'), 'Fase 3 NO debe incluir [S4]')
  assert.strictEqual(ctxPhase3Impl.breakdown.systemPhase1Tokens, 0, 'Fase 3 no debe consumir tokens en [S4]')
  assert(ctxPhase3Impl.systemPrompt.includes('[S5: REGLAS DE CODIFICACIÓN, COMPILACIÓN Y PRUEBAS DEL PROYECTO (FASE 1.5)]'), 'Fase 3 debe incluir el bloque fijo [S5]')
  assert(ctxPhase3Impl.systemPrompt.includes('verbatimModuleSyntax'), 'Fase 3 [S5] debe contener las reglas extraídas en Fase 1.5')
  assert(ctxPhase3Impl.breakdown.systemCodingRulesTokens > 0, 'Fase 3 debe contabilizar tokens de [S5]')

  // Verificar no propagación de rol y ubicación de lección delta en MESSAGE 1 [U1]/[U2]
  assert(ctxPhase2Design.userPrompt.includes('[U1: PRÓLOGO DE ROL DE FASE'), 'Prólogo de rol debe vivir en MESSAGE 1 [U1]')
  assert(ctxPhase2Design.userPrompt.includes('mcp_context7_query_docs'), 'Suplemento MCP validado debe vivir en MESSAGE 1 [U1]')
  assert(!ctxPhase2Gate.userPrompt.includes('ComponentTechnical_Designer'), 'El rol de Fase 2.1 no debe propagarse a Fase 2.2')
  assert(!ctxPhase2Gate.userPrompt.includes('mcp_context7_query_docs'), 'El suplemento MCP de un rol no debe propagarse a otro rol')
  assert(ctxPhase3Impl.userPrompt.includes('[U2: NUEVAS LECCIONES APRENDIDAS EN ESTA SESIÓN]'), 'Lección nueva en vivo debe entrar en MESSAGE 1 [U2]')
  assert(ctxPhase3Impl.userPrompt.includes('dexie v4'), 'Lección nueva en vivo debe estar visible en [U2]')
  assert(!ctxPhase3Impl.userPrompt.includes('No importar HTMLElement'), 'La lección ya congelada en [S2] no debe duplicarse en [U2]')
  console.log('✓ Invariancia byte a byte de MESSAGE 0 y aislamiento del Prólogo de Rol verificados.')

  // 2. Verificar ordenación determinista y filtrado estricto de Tether / Context7 según validación real
  console.log('[Test 2] Verificando ordenación determinista de tools y exclusión de Tether/Context7 no validados...')
  const makeSpec = (name: string): OpenAiToolSpec => ({
    type: 'function',
    function: { name, description: `Tool ${name}`, parameters: { type: 'object', properties: {} } },
  })

  const unsortedBase = [makeSpec('fs_write_file'), makeSpec('engram_search'), makeSpec('fs_read_file')]
  const unvalidatedMcp = [makeSpec('mcp_tether_execute_command'), makeSpec('mcp_context7_query_docs')]

  const whenNotValidated = buildDeterministicValidatedTools({
    baseTools: unsortedBase,
    roleMcpSpecs: unvalidatedMcp,
    allValidatedMcpSpecs: unvalidatedMcp,
    tetherValidated: false,
    context7Validated: false,
    stableToolCatalog: false,
  })
  assert.deepStrictEqual(
    whenNotValidated.publishedTools.map((t) => t.function.name),
    ['engram_search', 'fs_read_file', 'fs_write_file'],
    'Tools deben quedar ordenadas alfabéticamente y excluir Tether/Context7 cuando no están validadas',
  )

  const whenValidated = buildDeterministicValidatedTools({
    baseTools: unsortedBase,
    roleMcpSpecs: unvalidatedMcp,
    allValidatedMcpSpecs: unvalidatedMcp,
    tetherValidated: true,
    context7Validated: true,
    stableToolCatalog: false,
  })
  assert.deepStrictEqual(
    whenValidated.publishedTools.map((t) => t.function.name),
    ['engram_search', 'fs_read_file', 'fs_write_file', 'mcp_context7_query_docs', 'mcp_tether_execute_command'],
    'Cuando Tether y Context7 están validadas, deben incluirse ordenadas determinísticamente',
  )
  console.log('✓ Ordenación determinista y filtrado por validación de Tether/Context7 verificados.')

  // 3. Verificar compactación intra-turno de salidas de herramientas antiguas
  console.log('[Test 3] Verificando compactación deslizante de tool outputs antiguos...')
  const bigOutput = 'Línea de archivo fuente extensa. '.repeat(120) // > 3800 chars
  const conv: ChatMessage[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'usr' },
    { role: 'tool', name: 'fs_read_file', tool_call_id: 'c1', content: bigOutput },
    { role: 'tool', name: 'fs_read_file', tool_call_id: 'c2', content: bigOutput },
    { role: 'tool', name: 'fs_read_file', tool_call_id: 'c3', content: bigOutput },
  ]
  const iterMap = new Map<number, number>([
    [2, 0],
    [3, 1],
    [4, 2],
  ])
  const compacted = compactStaleToolOutputsInConversation(conv, iterMap, 2)
  assert.strictEqual(compacted, 1, 'Debe compactar exactamente el tool output de iteración 0 al entrar en iteración 2')
  assert(String(conv[2].content).startsWith('[Salida compactada de "fs_read_file"'), 'Iteración 0 debe estar compactada')
  assert.strictEqual(conv[3].content, bigOutput, 'Iteración 1 (reciente) debe mantenerse íntegra')
  assert.strictEqual(conv[4].content, bigOutput, 'Iteración 2 (actual) debe mantenerse íntegra')
  console.log('✓ Compactación intra-turno de tool outputs verificada.')

  // 4. Verificar que stableToolCatalog rechaza en runtime herramientas fuera del rol activo y mantiene MESSAGE 0 intacto
  console.log('[Test 4] Verificando guardrail de rol en stableToolCatalog y MESSAGE 0 intacto en streamLlmPhase...')
  clearMcpCapabilityCache()
  await analyzeAndAssignMcpCapabilities({ preDiscoveredTools: [] })

  const originalFetch = globalThis.fetch
  const capturedBodies: any[] = []
  let callIdx = 0
  try {
    globalThis.fetch = (async (_url: any, init: any) => {
      const body = JSON.parse(String(init?.body || '{}'))
      capturedBodies.push(body)
      callIdx++
      const ssePayload =
        callIdx === 1
          ? `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'tc_disallowed',
                        type: 'function',
                        function: { name: 'run_browser_sandbox', arguments: '{"html":"<div></div>"}' },
                      },
                    ],
                  },
                },
              ],
            })}\n\ndata: [DONE]\n\n`
          : `data: ${JSON.stringify({
              choices: [{ delta: { content: 'Respuesta final tras guardrail de rol.' } }],
            })}\n\ndata: [DONE]\n\n`

      return new Response(ssePayload, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }) as typeof fetch

    const res = await streamLlmPhase({
      sessionId: undefined,
      phaseName: 'Fase 2: Test stableToolCatalog',
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      roleId: 'EnterpriseArch_Gatekeeper',
      assembledContext: ctxPhase2Gate,
      systemPrompt: ctxPhase2Gate.systemPrompt,
      userPrompt: ctxPhase2Gate.userPrompt,
      tools: [makeSpec('approve_design'), makeSpec('reject_with_redesign')],
      stableToolCatalog: true,
      maxToolIterations: 2,
      defaultFallback: () => ({ content: 'fallback' }),
    })

    assert.strictEqual(capturedBodies.length, 2, 'Debe haber 2 llamadas LLM (intento bloqueado + respuesta final)')
    assert.strictEqual(
      capturedBodies[0].messages[0].content,
      ctxPhase2Gate.systemPrompt,
      'MESSAGE 0 enviado al servidor debe ser exactamente idéntico al systemPrompt de ContextAssembler',
    )
    const sentToolNames: string[] = capturedBodies[0].tools.map((t: any) => t.function.name)
    const sortedNames = [...sentToolNames].sort((a, b) => a.localeCompare(b))
    assert.deepStrictEqual(sentToolNames, sortedNames, 'Las tools enviadas al servidor deben estar ordenadas alfabéticamente')
    assert(sentToolNames.includes('run_browser_sandbox'), 'stableToolCatalog debe publicar el catálogo maestro')
    assert(!sentToolNames.some((n) => n.includes('tether') || n.includes('context7')), 'No debe incluir Tether ni Context7 no validadas')

    const secondCallToolMsg = capturedBodies[1].messages.find((m: any) => m.role === 'tool')
    assert(
      secondCallToolMsg && String(secondCallToolMsg.content).includes('no está autorizada para el rol activo'),
      'El ejecutor debe bloquear herramientas fuera del rol activo cuando stableToolCatalog está activo',
    )
    assert(res.content.includes('Respuesta final tras guardrail de rol'), 'Debe completar correctamente tras el guardrail')
  } finally {
    globalThis.fetch = originalFetch
    clearMcpCapabilityCache()
  }

  // Verificar que skills-tree ya no incluye instrucciones hardcodeadas de Context7 cuando no está validado
  const plannerWithoutCtx7 = RuntimeSkillLoader.resolveContext({
    activeSkill: 'GovernanceProject_Planner',
    activeComponentId: null,
  } as SDLCStateType)
  assert(
    !plannerWithoutCtx7.rolePrologue.includes('mcp_context7'),
    'El prólogo base de GovernanceProject_Planner no debe mencionar Context7 cuando no está validado',
  )
  console.log('✓ Guardrail de stableToolCatalog, ausencia de menciones no validadas de Context7 y MESSAGE 0 intacto verificados.')
  console.log('\n=== ¡Todas las pruebas de ContextAssembler (cache-first) pasaron exitosamente! ===')
}

void runContextAssemblerCacheFirstTests().catch((err) => {
  console.error('Error fatal en pruebas de ContextAssembler:', err)
  process.exit(1)
})
