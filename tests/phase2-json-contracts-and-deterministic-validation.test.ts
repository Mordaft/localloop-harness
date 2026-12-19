import assert from 'node:assert/strict'
import {
  autoCorrectTestToCodeSpecPaths,
  buildDefaultComponentTechnicalSpec,
  compilePartialFileSpecJson,
  node_phase2_coordinate_designs,
  node_phase2_coordination_hitl,
  node_phase2_design_component,
  node_phase2_implement_component,
  parseComponentTechnicalSpec,
  PHASE2_HITL_ACCEPT_DEBT_MARKER,
  PHASE2_HITL_INSTRUCTIONS_MARKER,
  PHASE2_HITL_REVALIDATE_MARKER,
  setSubagentRunnerOverride,
  SUBMIT_COMPONENT_SPEC_TOOL_NAME,
  topologicalSortSpecFiles,
  validateComponentSpecLevel1,
  validateGlobalSpecsCoherence,
  type ComponentTechnicalSpec,
} from '../src/agent/sdlc'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { setRequireLiveLlm } from '../src/agent/sdlc/execution/llm-phase-streamer'
import {
  clearVirtualFiles,
  getVirtualFile,
  writeWorkspaceFileDirect,
} from '../src/fs/workspace-fs'
import { defaultLlmConfig, setWorkerLlmConfig } from '../src/llm/llm-config'
import { resetProfileConcurrencyGates } from '../src/llm/llm-client'

function makeState(overrides: Partial<SDLCStateType> = {}): SDLCStateType {
  return {
    sessionId: 909,
    threadId: `thread-json-contracts-${Date.now()}`,
    workspacePath: '/tmp/ws-json-contracts',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    activeSkill: 'ComponentTechnical_Designer',
    discoveryCompleted: true,
    discoveryInputValid: true,
    useCases: [],
    marketArchStandard: 'MODULAR_MONOLITH',
    phase0Data: null,
    designDocument: null,
    mcpServerConfig: { connected: false },
    componentsGraph: {
      'Billing.Core': {
        id: 'Billing.Core',
        name: 'Core de Facturación',
        description: 'Define InvoiceDTO y cálculo de totales.',
        dependsOn: [],
        status: 'READY',
        projectId: 'billing-app',
        projectRootDir: 'billing-app',
        targetPath: 'billing-app/src/invoice.ts',
      },
      'Billing.Api': {
        id: 'Billing.Api',
        name: 'API de Facturación',
        description: 'Expone casos de uso consumiendo Billing.Core.',
        dependsOn: ['Billing.Core'],
        status: 'READY',
        projectId: 'billing-app',
        projectRootDir: 'billing-app',
        targetPath: 'billing-app/src/api.ts',
      },
    },
    projectPlan: { milestones: [], backlog: [] },
    frameworkConfig: {
      framework: 'TypeScript + Vite',
      runtime: 'node',
      projectStructureSummary: 'billing-app/src/',
      setupScriptsGenerated: true,
    },
    projectScaffold: null,
    declaredDependencies: { zod: '^4.0.0' },
    declaredDevDependencies: {},
    phase1FrameworkAgreed: true,
    hitlMode: 'critical_only',
    projects: [
      {
        projectId: 'billing-app',
        name: 'Billing App',
        rootDir: 'billing-app',
        sourceDirectory: 'src',
        testDirectory: 'tests',
        runtime: 'node',
        archetype: 'API_SERVICE',
        frameworkTitle: 'TypeScript + Node',
        hasUI: false,
        packageManager: 'pnpm',
        componentIds: ['Billing.Core', 'Billing.Api'],
        buildCmd: 'pnpm build',
        testCmd: 'pnpm test',
      },
    ],
    phase2DesignApproved: false,
    phase2CoordinationPending: false,
    phase2CoordinationReportPath: null,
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
    phase5RemediationPlan: null,
    pendingManualResolutionHitl: null,
    manualResolutionHitlResponse: null,
    e2eTestResults: [],
    businessApproval: null,
    rcaDiagnosis: null,
    engramMemoryIds: [],
    progressTimeline: [],
    activityTimeline: [],
    phase0Anchor: null,
    phase1DesignAnchor: null,
    projectCodingRules: {},
    componentInterfaceDigests: {},
    learnedGuardrails: [],
    fileTaskSpecsByPath: {},
    phaseEphemeralContext: {},
    messages: [],
    ...overrides,
  } as SDLCStateType
}

function makeMockSseToolResponse(toolName: string, args: Record<string, unknown>, content = ''): Response {
  const chunks = [
    `data: ${JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content,
            tool_calls: [
              {
                index: 0,
                id: `call_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                type: 'function',
                function: {
                  name: toolName,
                  arguments: JSON.stringify(args),
                },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    })}\n\n`,
    `data: ${JSON.stringify({
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
    })}\n\n`,
    'data: [DONE]\n\n',
  ]
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

async function runTests(): Promise<void> {
  console.log('=== Tests: Contratos Deterministas JSON, Validación Nivel 1/2, HITL y Fase 2.3 Determinista ===')

  // ---------------------------------------------------------------------------
  // 1. Validación Determinista Nivel 1 (Completitud y Plataforma)
  // ---------------------------------------------------------------------------
  {
    const brokenSpec: ComponentTechnicalSpec = {
      schemaVersion: '1.0',
      componentId: 'Billing.Core',
      projectId: 'billing-app',
      projectRootDir: 'billing-app',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: [],
      summary: {
        purpose: 'Core de facturación',
        approachName: 'Modular',
        invariants: ['Total nunca negativo'],
      },
      externalDependencies: [],
      files: [
        {
          path: 'other-project/src/noext',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Calcula facturas',
          dependsOnFiles: [],
          imports: [],
          exports: [
            { name: 'calc', kind: 'function', signature: '(x: number) => number' },
            { name: 'calc', kind: 'function', signature: '(x: number) => number' },
          ],
          // falta pairedTestPath
        },
        {
          path: 'billing-app/tests/invoice.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas de factura',
          dependsOnFiles: ['other-project/src/noext'],
          imports: [],
          exports: [],
          sutPath: 'other-project/src/noext',
          testCases: [
            {
              id: 'TC-1',
              targetSymbol: 'NonExistentSymbol',
              scenario: 'Prueba símbolo inexistente',
              expectedOutcome: 'Debe fallar validación',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const l1 = validateComponentSpecLevel1(brokenSpec, { projectRootDir: 'billing-app' })
    const codes = new Set(l1.map((i) => i.code))
    assert.ok(codes.has('MISSING_FILE_EXTENSION'), 'Debe detectar falta de extensión')
    assert.ok(codes.has('PATH_OUTSIDE_PROJECT_ROOT'), 'Debe detectar ruta fuera de projectRootDir')
    assert.ok(codes.has('DUPLICATE_EXPORT_SYMBOL'), 'Debe detectar export duplicado')
    assert.ok(codes.has('MISSING_PAIRED_TEST'), 'Debe detectar falta de pairedTestPath')
    assert.ok(codes.has('TEST_TARGET_SYMBOL_NOT_EXPORTED'), 'Debe detectar targetSymbol ausente en SUT')
    console.log('✓ 1. Validador Nivel 1 detecta completitud, rutas, duplicados y targetSymbol.')
  }

  // ---------------------------------------------------------------------------
  // 2. Validación Determinista Nivel 2 (Cross-Component Alignment)
  // ---------------------------------------------------------------------------
  {
    const state = makeState()
    const coreSpec = buildDefaultComponentTechnicalSpec({
      comp: state.componentsGraph['Billing.Core'],
      projectId: 'billing-app',
      projectRootDir: 'billing-app',
      sourceDir: 'billing-app/src',
      testDir: 'billing-app/tests',
      fileExtension: '.ts',
      archStandard: 'MODULAR_MONOLITH',
    })
    const apiSpec = buildDefaultComponentTechnicalSpec({
      comp: state.componentsGraph['Billing.Api'],
      projectId: 'billing-app',
      projectRootDir: 'billing-app',
      sourceDir: 'billing-app/src',
      testDir: 'billing-app/tests',
      fileExtension: '.ts',
      archStandard: 'MODULAR_MONOLITH',
    })
    // Inyectar errores cross-component en Billing.Api:
    // (a) importa símbolo inexistente, (b) importa interface con typeOnly: false
    apiSpec.files[0].imports = [
      {
        from: 'billing-app/src/invoice.ts',
        sourceType: 'internal_file',
        ownerComponentId: 'Billing.Core',
        symbols: [
          { name: 'BillingCoreResult', typeOnly: false }, // es interface -> INCOMPATIBLE_TYPE_ONLY_IMPORT
          { name: 'MissingSymbol', typeOnly: false }, // no existe -> MISSING_EXPORTED_SYMBOL
        ],
      },
      {
        from: 'billing-app/src/ghost.ts',
        sourceType: 'internal_file',
        ownerComponentId: 'Billing.Core',
        symbols: [{ name: 'Ghost', typeOnly: false }],
      },
    ]

    const l2 = validateGlobalSpecsCoherence({
      specsByComponent: {
        'Billing.Core': coreSpec,
        'Billing.Api': apiSpec,
      },
      componentsGraph: state.componentsGraph,
      projects: state.projects,
    })

    assert.equal(l2.ok, false)
    const codes = new Set(l2.issues.map((i) => i.code))
    assert.ok(codes.has('INCOMPATIBLE_TYPE_ONLY_IMPORT'), 'Debe detectar import valor de interface')
    assert.ok(codes.has('MISSING_EXPORTED_SYMBOL'), 'Debe detectar símbolo ausente en proveedor')
    assert.ok(codes.has('MISSING_INTERNAL_IMPORT_FILE'), 'Debe detectar fichero importado inexistente')
    console.log('✓ 2. Validador Nivel 2 detecta desalineación exacta de símbolos, typeOnly y rutas.')
  }

  // ---------------------------------------------------------------------------
  // 3. Fase 2.2 con errores deterministas sin resolver -> Pausa HITL + resolución HITL
  // ---------------------------------------------------------------------------
  {
    clearVirtualFiles()
    setRequireLiveLlm(false)
    setWorkerLlmConfig({ ...defaultLlmConfig, baseUrl: 'http://127.0.0.1:1/v1' })
    resetProfileConcurrencyGates()

    const state = makeState()
    const coreSpec = buildDefaultComponentTechnicalSpec({
      comp: state.componentsGraph['Billing.Core'],
      projectId: 'billing-app',
      projectRootDir: 'billing-app',
      sourceDir: 'billing-app/src',
      testDir: 'billing-app/tests',
      fileExtension: '.ts',
      archStandard: 'MODULAR_MONOLITH',
    })
    const apiSpec = buildDefaultComponentTechnicalSpec({
      comp: state.componentsGraph['Billing.Api'],
      projectId: 'billing-app',
      projectRootDir: 'billing-app',
      sourceDir: 'billing-app/src',
      testDir: 'billing-app/tests',
      fileExtension: '.ts',
      archStandard: 'MODULAR_MONOLITH',
    })
    apiSpec.files[0].imports = [
      {
        from: 'billing-app/src/invoice.ts',
        sourceType: 'internal_file',
        ownerComponentId: 'Billing.Core',
        symbols: [{ name: 'UnknownExport', typeOnly: false }],
      },
    ]

    const corePath = '.localloop/billing-app/doc/fase-2-diseno-tecnico/Billing.Core.spec.json'
    const apiPath = '.localloop/billing-app/doc/fase-2-diseno-tecnico/Billing.Api.spec.json'
    await writeWorkspaceFileDirect(corePath, JSON.stringify(coreSpec, null, 2))
    await writeWorkspaceFileDirect(apiPath, JSON.stringify(apiSpec, null, 2))

    state.componentsGraph['Billing.Core'].status = 'DESIGN_PENDING_APPROVAL'
    state.componentsGraph['Billing.Core'].specFilePath = corePath
    state.componentsGraph['Billing.Api'].status = 'DESIGN_PENDING_APPROVAL'
    state.componentsGraph['Billing.Api'].specFilePath = apiPath

    // Ronda 1 y 2: con errores deterministas, Fase 2.2 (0 LLM) devuelve SOLO Billing.Api a READY (Fase 2.1)
    let fetchCallsInTest3 = 0
    const origFetchTest3 = globalThis.fetch
    globalThis.fetch = (async () => {
      fetchCallsInTest3++
      throw new Error('Fase 2.2 NO debe invocar al LLM')
    }) as typeof fetch

    let coordRes: Awaited<ReturnType<typeof node_phase2_coordinate_designs>>
    try {
      const r1 = await node_phase2_coordinate_designs(state)
      assert.equal(fetchCallsInTest3, 0, 'Fase 2.2 debe ser 100% determinista (0 LLM)')
      assert.equal(r1.phase2DesignApproved, false)
      assert.equal(r1.phase2CoordinationPending, false, 'Debe ceder al scheduler para relanzar Fase 2.1')
      assert.equal(r1.pendingPhase2GatekeeperHitl, null, 'No debe pausar HITL hasta agotar rondas de corrección')
      assert.equal(r1.componentsGraph?.['Billing.Api']?.status, 'READY', 'Solo el componente con error vuelve a READY')
      assert.equal(
        r1.componentsGraph?.['Billing.Core']?.status,
        'DESIGN_PENDING_APPROVAL',
        'El componente sano no debe rediseñarse',
      )
      const fb = (r1.phaseEphemeralContext as any)?.phase2CoordinationFeedbackByComponent?.['Billing.Api']
      assert.ok(fb, 'Debe adjuntar feedback exacto de Fase 2.2 para Billing.Api')
      assert.ok(
        fb.issues.some((i: any) => i.code === 'MISSING_EXPORTED_SYMBOL'),
        'El feedback debe incluir el error determinista exacto',
      )
      assert.ok(
        fb.providerExports.some((p: any) => p.componentId === 'Billing.Core'),
        'El feedback debe incluir los exports exactos del proveedor Billing.Core',
      )

      // Simular que Billing.Api vuelve sin haberse corregido en ronda 1 y ronda 2 -> HITL
      const r2 = await node_phase2_coordinate_designs({
        ...state,
        phaseEphemeralContext: { ...(r1.phaseEphemeralContext || {}) },
      })
      assert.equal(r2.componentsGraph?.['Billing.Api']?.status, 'READY')
      assert.equal(r2.pendingPhase2GatekeeperHitl, null)

      coordRes = await node_phase2_coordinate_designs({
        ...state,
        phaseEphemeralContext: { ...(r2.phaseEphemeralContext || {}) },
      })
      assert.equal(fetchCallsInTest3, 0, 'Fase 2.2 no debe invocar al LLM en ninguna ronda')
    } finally {
      globalThis.fetch = origFetchTest3
    }

    assert.equal(coordRes.phase2DesignApproved, false, 'No debe aprobar con errores deterministas')
    assert.equal(coordRes.phase2CoordinationPending, true, 'Debe mantener coordinación pendiente')
    assert.ok(coordRes.pendingPhase2GatekeeperHitl, 'Debe activar pausa HITL tras agotar rondas de Fase 2.1')
    assert.ok(
      coordRes.pendingPhase2GatekeeperHitl!.conflicts.some((c) => c.point.includes('MISSING_EXPORTED_SYMBOL')),
      'El HITL debe listar el error determinista exacto',
    )

    const reportOnDisk = getVirtualFile('.localloop/billing-app/doc/fase-2-diseno-tecnico/coordinacion-disenos.json')
    assert.ok(reportOnDisk, 'Debe persistir coordinacion-disenos.json')
    const parsedReport = JSON.parse(reportOnDisk)
    assert.equal(parsedReport.verdict, 'HITL_REQUIRED')
    assert.ok(parsedReport.staticValidationAfter.errorCount >= 1)

    // Probar camino HITL 2: instrucciones -> relanza Fase 2.2
    const hitlInstrRes = await node_phase2_coordination_hitl({
      ...state,
      ...coordRes,
      messages: [
        {
          role: 'user',
          content: `${PHASE2_HITL_INSTRUCTIONS_MARKER}\n- [${coordRes.pendingPhase2GatekeeperHitl!.conflicts[0].id}]: Cambia UnknownExport por BillingCoreService`,
        },
      ],
    } as SDLCStateType)
    assert.equal(hitlInstrRes.pendingPhase2GatekeeperHitl, null)
    assert.equal(hitlInstrRes.phase2CoordinationPending, true)
    assert.ok((hitlInstrRes.phaseEphemeralContext as any)?.phase2CoordinationHitlInstructions)

    // Probar camino HITL 1: aceptar con deuda técnica -> aprueba para Fase 2.3
    const hitlDebtRes = await node_phase2_coordination_hitl({
      ...state,
      ...coordRes,
      messages: [{ role: 'user', content: `${PHASE2_HITL_ACCEPT_DEBT_MARKER}\nNotas adicionales: Mitigar en Fase 3` }],
    } as SDLCStateType)
    assert.equal(hitlDebtRes.pendingPhase2GatekeeperHitl, null)
    assert.equal(hitlDebtRes.phase2DesignApproved, true)
    assert.equal(hitlDebtRes.componentsGraph?.['Billing.Api']?.status, 'DESIGN_APPROVED')
    assert.equal(hitlDebtRes.technicalDebtList?.length, 1)
    console.log('✓ 3. Fase 2.2 activa pausa HITL ante errores deterministas y resuelve ambos caminos HITL.')
  }

  // ---------------------------------------------------------------------------
  // 4. Fase 2.1 (tool calling) -> Fase 2.2 (0 LLM -> relanza 2.1) -> Fase 2.3 (100% determinista)
  // ---------------------------------------------------------------------------
  {
    clearVirtualFiles()
    const origFetch = globalThis.fetch
    let submitCalls = 0
    try {
      setWorkerLlmConfig({
        ...defaultLlmConfig,
        baseUrl: 'http://json-mock.local:1234/v1',
        model: 'mock-primary',
        maxConcurrency: 1,
      })
      resetProfileConcurrencyGates()

      const state = makeState({ activeComponentId: 'Billing.Core' })
      const coreSpec = buildDefaultComponentTechnicalSpec({
        comp: state.componentsGraph['Billing.Core'],
        projectId: 'billing-app',
        projectRootDir: 'billing-app',
        sourceDir: 'billing-app/src',
        testDir: 'billing-app/tests',
        fileExtension: '.ts',
        archStandard: 'MODULAR_MONOLITH',
      })
      const apiSpecFixed = buildDefaultComponentTechnicalSpec({
        comp: state.componentsGraph['Billing.Api'],
        projectId: 'billing-app',
        projectRootDir: 'billing-app',
        sourceDir: 'billing-app/src',
        testDir: 'billing-app/tests',
        fileExtension: '.ts',
        archStandard: 'MODULAR_MONOLITH',
        dependencySpecs: [coreSpec],
      })

      let sawFeedbackInRedesignPrompt = false
      globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}'))
        const tools: Array<{ function?: { name?: string } }> = body.tools || []
        const toolNames = tools.map((t) => t.function?.name)
        if (toolNames.includes(SUBMIT_COMPONENT_SPEC_TOOL_NAME)) {
          submitCalls++
          const fullPrompt = JSON.stringify(body.messages || [])
          if (fullPrompt.includes('Billing.Api') && fullPrompt.includes('MISSING_EXPORTED_SYMBOL')) {
            sawFeedbackInRedesignPrompt = true
            return makeMockSseToolResponse(SUBMIT_COMPONENT_SPEC_TOOL_NAME, apiSpecFixed as unknown as Record<string, unknown>)
          }
          return makeMockSseToolResponse(SUBMIT_COMPONENT_SPEC_TOOL_NAME, coreSpec as unknown as Record<string, unknown>)
        }
        throw new Error(`Unexpected LLM call in deterministic flow (tools=${toolNames.join(',')})`)
      }) as typeof fetch

      // Fase 2.1 vía tool calling `submit_component_spec` para Billing.Core
      const d1 = await node_phase2_design_component(state)
      const coreSpecDisk = getVirtualFile('.localloop/billing-app/doc/fase-2-diseno-tecnico/Billing.Core.spec.json')
      assert.ok(coreSpecDisk, 'Fase 2.1 debe persistir Billing.Core.spec.json')
      assert.equal(d1.technicalSpecArtifacts?.['Billing.Core']?.specJson?.componentId, 'Billing.Core')

      // Crear Billing.Api con un error para que Fase 2.2 lo devuelva directamente a Fase 2.1 (0 LLM en 2.2)
      const apiSpecBroken = structuredClone(apiSpecFixed)
      apiSpecBroken.files[0].imports = [
        {
          from: 'billing-app/src/invoice.ts',
          sourceType: 'internal_file',
          ownerComponentId: 'Billing.Core',
          symbols: [{ name: 'WrongName', typeOnly: false }],
        },
      ]
      const apiPath = '.localloop/billing-app/doc/fase-2-diseno-tecnico/Billing.Api.spec.json'
      await writeWorkspaceFileDirect(apiPath, JSON.stringify(apiSpecBroken, null, 2))

      const coordState: SDLCStateType = {
        ...state,
        ...d1,
        componentsGraph: {
          ...d1.componentsGraph!,
          'Billing.Api': {
            ...state.componentsGraph['Billing.Api'],
            status: 'DESIGN_PENDING_APPROVAL',
            specFilePath: apiPath,
          },
        },
      }
      const cReject = await node_phase2_coordinate_designs(coordState)
      assert.equal(submitCalls, 1, 'Fase 2.2 no debe llamar al LLM')
      assert.equal(cReject.phase2DesignApproved, false)
      assert.equal(cReject.componentsGraph?.['Billing.Api']?.status, 'READY', 'Billing.Api vuelve a Fase 2.1')
      assert.equal(cReject.componentsGraph?.['Billing.Core']?.status, 'DESIGN_PENDING_APPROVAL')

      // Relanzar Fase 2.1 solo para Billing.Api con el feedback exacto de Fase 2.2
      const dApiFixed = await node_phase2_design_component({
        ...coordState,
        ...cReject,
        activeComponentId: 'Billing.Api',
      })
      assert.equal(sawFeedbackInRedesignPrompt, true, 'Fase 2.1 debe recibir los errores exactos de Fase 2.2')
      assert.equal(dApiFixed.componentsGraph?.['Billing.Api']?.status, 'DESIGN_PENDING_APPROVAL')

      // Re-ejecutar Fase 2.2 (0 LLM) -> ahora debe aprobar
      const cRes = await node_phase2_coordinate_designs({
        ...coordState,
        ...cReject,
        ...dApiFixed,
      })
      assert.equal(submitCalls, 2, 'La re-validación de Fase 2.2 no debe llamar al LLM')
      assert.equal(cRes.phase2DesignApproved, true, 'Tras corrección válida en Fase 2.1, Fase 2.2 debe aprobar')
      assert.equal(cRes.componentsGraph?.['Billing.Api']?.status, 'DESIGN_APPROVED')

      // Fase 2.3: 100% determinista (NO debe llamar a globalThis.fetch del orquestador!)
      const subagentOrder: string[] = []
      setSubagentRunnerOverride(async ({ task }) => {
        const target = task.ruta_codigo || task.ruta_test || ''
        subagentOrder.push(target)
        if (task.ruta_test) {
          return { testCode: `import { BillingApiService } from '../src/api'\nconsole.log(BillingApiService)\n` }
        }
        return {
          sourceCode: `import type { BillingCoreResult } from './invoice'\nexport interface BillingApiResult { ok: boolean; data: string }\nexport class BillingApiService { execute(input: string): BillingApiResult { const _x: BillingCoreResult = { ok: true, data: input }; return _x } }\n`,
        }
      })

      const implRes = await node_phase2_implement_component({
        ...coordState,
        ...cRes,
        activeComponentId: 'Billing.Api',
      })

      assert.equal(implRes.componentsGraph?.['Billing.Api']?.status, 'VERIFIED')
      assert.deepEqual(
        subagentOrder,
        ['billing-app/src/api.ts', 'billing-app/tests/Billing.Api.test.ts'],
        'Fase 2.3 debe despachar en orden topológico determinista (source -> test) sin LLM orquestador',
      )
      const partialJsonDisk = getVirtualFile(
        '.localloop/billing-app/doc/fase-2-diseno-tecnico/src/api.ts.partial.spec.json',
      )
      assert.ok(partialJsonDisk, 'Fase 2.3 debe persistir [file].partial.spec.json')
      const parsedPartial = JSON.parse(partialJsonDisk)
      assert.equal(parsedPartial.consumedContracts.length, 1)
      assert.equal(parsedPartial.consumedContracts[0].symbols[0].name, 'BillingCoreResult')
      assert.ok(
        String(parsedPartial.consumedContracts[0].symbols[0].signature || '').includes('interface BillingCoreResult'),
        'El partial.spec.json debe inyectar la firma exacta del contrato proveedor',
      )
      console.log('✓ 4. Flujo E2E 2.1 (tool calling) -> 2.2 (0 LLM -> relanza 2.1) -> 2.3 (100% determinista) verificado.')
    } finally {
      globalThis.fetch = origFetch
      setSubagentRunnerOverride(null)
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Orden topológico y compilación determinista de partial.spec.json
  // ---------------------------------------------------------------------------
  {
    const sorted = topologicalSortSpecFiles([
      {
        path: 'app/tests/b.test.ts',
        kind: 'test',
        layer: 'test',
        responsibility: 'Test B',
        dependsOnFiles: ['app/src/b.ts'],
        imports: [],
        exports: [],
        sutPath: 'app/src/b.ts',
      },
      {
        path: 'app/src/b.ts',
        kind: 'source',
        layer: 'application',
        responsibility: 'Service B',
        dependsOnFiles: ['app/src/a.ts'],
        imports: [],
        exports: [],
        pairedTestPath: 'app/tests/b.test.ts',
      },
      {
        path: 'app/src/a.ts',
        kind: 'types',
        layer: 'domain',
        responsibility: 'Types A',
        dependsOnFiles: [],
        imports: [],
        exports: [{ name: 'A', kind: 'interface', signature: 'interface A { id: string }' }],
      },
    ])
    assert.deepEqual(
      sorted.map((f) => f.path),
      ['app/src/a.ts', 'app/src/b.ts', 'app/tests/b.test.ts'],
    )
    const { partialJson } = compilePartialFileSpecJson({
      spec: {
        schemaVersion: '1.0',
        componentId: 'App.Mod',
        projectId: 'app',
        projectRootDir: 'app',
        archStandard: 'MODULAR_MONOLITH',
        dependsOnComponents: [],
        summary: { purpose: 'Mod', approachName: 'Mod', invariants: [] },
        externalDependencies: [],
        files: sorted,
      },
      file: sorted[1],
      mode: 'create',
    })
    assert.equal(partialJson.filePath, 'app/src/b.ts')
    console.log('✓ 5. Orden topológico determinista (types -> source -> test) verificado.')
  }

  // ---------------------------------------------------------------------------
  // 6. Regresión: Fase 2.2 con 13 componentes acota el tamaño del prompt
  //    para evitar desbordamiento de contexto (HTTP 400 en LLM local)
  // ---------------------------------------------------------------------------
  {
    clearVirtualFiles()
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://coord-13-mock.local:1234/v1',
      model: 'mock-primary',
      maxConcurrency: 1,
      maxTokens: 32768,
    })

    const baseState = makeState()
    const bigGraph: SDLCStateType['componentsGraph'] = {}
    for (let i = 1; i <= 13; i++) {
      const compId = `Billing.Comp${i}`
      const specPath = `.localloop/billing-app/doc/fase-2-diseno-tecnico/${compId}.spec.json`
      bigGraph[compId] = {
        id: compId,
        name: `Componente de Negocio ${i}`,
        description: `Gestiona la capacidad ${i} del dominio de facturación.`,
        projectId: 'billing-app',
        projectRootDir: 'billing-app',
        dependsOn: [],
        status: 'DESIGN_PENDING_APPROVAL',
        targetPath: `billing-app/src/comp${i}.ts`,
        specFilePath: specPath,
        fileInventory: [],
        files: [],
      }
      const spec = buildDefaultComponentTechnicalSpec({
        comp: bigGraph[compId],
        projectId: 'billing-app',
        projectRootDir: 'billing-app',
        sourceDir: 'billing-app/src',
        testDir: 'billing-app/tests',
        fileExtension: '.ts',
        archStandard: 'MODULAR_MONOLITH',
      })
      await writeWorkspaceFileDirect(specPath, JSON.stringify(spec, null, 2))
    }

    let llmCalls13 = 0
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      llmCalls13++
      throw new Error('Fase 2.2 con 13 componentes válidos debe ejecutarse con 0 llamadas LLM')
    }) as typeof fetch

    try {
      const res13 = await node_phase2_coordinate_designs({
        ...baseState,
        componentsGraph: bigGraph,
      })
      assert.equal(llmCalls13, 0, 'Fase 2.2 con 13 componentes válidos debe realizar 0 llamadas al LLM')
      assert.equal(res13.phase2DesignApproved, true, 'Fase 2.2 con 13 componentes válidos debe aprobar')
      console.log('✓ 6. Regresión 13 componentes en Fase 2.2 verificada (0 llamadas LLM, 100% determinista).')
    } finally {
      globalThis.fetch = origFetch
      setWorkerLlmConfig({ ...defaultLlmConfig })
    }
  }

  // ---------------------------------------------------------------------------
  // 7. Regresión Fase 2.2 (100% agnóstica de lenguaje): Resolución genérica de
  //    rutas relativas (./, ../, ../../), hermanas sin ./, relativas a
  //    projectRootDir, sin extensión (stem), barrels de contrato y wildcard "*"
  //    probada en múltiples lenguajes (Python, Go, C# y genérico)
  // ---------------------------------------------------------------------------
  {
    // 7a. Proyecto Python (con barrel __init__.py declarado como kind="barrel",
    //     rutas relativas ../../, ./, hermanas sin ./ y referencia sin extensión)
    const rawPyUtilsSpec = {
      schemaVersion: '1.0',
      componentId: 'Inventory.Utils',
      projectId: 'inventory',
      projectRootDir: 'inventory',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: [],
      summary: {
        purpose: 'Utilidades puras deterministas.',
        approachName: 'Paquete modular con barrel',
        invariants: ['Sin efectos secundarios.'],
      },
      externalDependencies: [
        { packageName: 'pytest', importedSymbols: ['mark'], purpose: 'Tests' },
      ],
      files: [
        {
          path: 'inventory/src/utils/ids.py',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Generación de IDs deterministas.',
          dependsOnFiles: [],
          imports: [],
          exports: [
            { name: 'create_id', kind: 'function', signature: 'def create_id(prefix: str = "id") -> str' },
          ],
          pairedTestPath: 'inventory/tests/utils/test_ids.py',
        },
        {
          path: 'inventory/tests/utils/test_ids.py',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas de ids.',
          dependsOnFiles: ['inventory/src/utils/ids.py'],
          imports: [
            {
              from: '../../src/utils/ids.py',
              sourceType: 'internal_file',
              ownerComponentId: 'Inventory.Utils',
              symbols: [{ name: 'create_id', typeOnly: false }],
            },
          ],
          exports: [],
          sutPath: 'inventory/src/utils/ids.py',
          testCases: [
            {
              id: 'UT-ID-01',
              targetSymbol: 'create_id',
              scenario: 'prefijo item',
              expectedOutcome: 'empieza por item_',
              category: 'nominal',
            },
          ],
        },
        {
          path: 'inventory/src/utils/ordering.py',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Ordenamiento estable.',
          dependsOnFiles: ['./ids.py'],
          imports: [
            {
              from: './ids.py',
              sourceType: 'internal_file',
              ownerComponentId: 'Inventory.Utils',
              symbols: [{ name: 'create_id', typeOnly: false }],
            },
          ],
          exports: [
            { name: 'OrderedItem', kind: 'interface', signature: 'class OrderedItem(Protocol): id: str; order: int' },
            { name: 'sort_by_order', kind: 'function', signature: 'def sort_by_order(items: list[OrderedItem]) -> list[OrderedItem]' },
          ],
          pairedTestPath: 'inventory/tests/utils/test_ordering.py',
        },
        {
          path: 'inventory/tests/utils/test_ordering.py',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas de ordering.',
          dependsOnFiles: ['../../src/utils/ordering.py'],
          imports: [
            {
              from: '../../src/utils/ordering',
              sourceType: 'internal_file',
              ownerComponentId: 'Inventory.Utils',
              symbols: [
                { name: 'sort_by_order', typeOnly: false },
                { name: 'OrderedItem', typeOnly: true },
              ],
            },
          ],
          exports: [],
          sutPath: 'inventory/src/utils/ordering.py',
          testCases: [
            {
              id: 'UT-ORD-01',
              targetSymbol: 'sort_by_order',
              scenario: 'ordena por order',
              expectedOutcome: 'orden ascendente',
              category: 'nominal',
            },
          ],
        },
        {
          path: 'inventory/src/utils/__init__.py',
          kind: 'barrel',
          layer: 'domain',
          responsibility: 'Barrel público del paquete utils.',
          dependsOnFiles: ['ids.py', 'ordering.py'],
          imports: [
            {
              from: 'ids.py',
              sourceType: 'internal_file',
              ownerComponentId: 'Inventory.Utils',
              symbols: [{ name: '*', typeOnly: false }],
            },
            {
              from: './ordering.py',
              sourceType: 'internal_file',
              ownerComponentId: 'Inventory.Utils',
              symbols: [{ name: 'sort_by_order', typeOnly: false }],
            },
          ],
          exports: [
            { name: 'create_id', kind: 'function', signature: 'def create_id(prefix: str = "id") -> str' },
            { name: 'sort_by_order', kind: 'function', signature: 'def sort_by_order(items: list[OrderedItem]) -> list[OrderedItem]' },
          ],
        },
      ],
    }

    const parsedPyUtils = parseComponentTechnicalSpec(rawPyUtilsSpec)
    assert.equal(parsedPyUtils.ok, true, 'parseComponentTechnicalSpec debe aceptar rutas relativas válidas en Python')
    if (!parsedPyUtils.ok) throw new Error(parsedPyUtils.errors.join('; '))
    assert.equal(
      parsedPyUtils.data.files[1].imports[0].from,
      'inventory/src/utils/ids.py',
      '../../src/utils/ids.py debe canonicalizarse a inventory/src/utils/ids.py',
    )
    assert.equal(
      parsedPyUtils.data.files[2].imports[0].from,
      'inventory/src/utils/ids.py',
      './ids.py debe canonicalizarse a inventory/src/utils/ids.py (no corromperse a ids.py)',
    )
    assert.equal(
      parsedPyUtils.data.files[3].imports[0].from,
      'inventory/src/utils/ordering.py',
      '../../src/utils/ordering sin extensión debe resolverse por coincidencia de stem contra el contrato',
    )
    assert.equal(
      parsedPyUtils.data.files[4].imports[0].from,
      'inventory/src/utils/ids.py',
      'ids.py hermano sin ./ debe canonicalizarse a inventory/src/utils/ids.py',
    )

    // 7b. Validación global en memoria (sin pasar por parseComponentTechnicalSpec) sobre Python, Go y C#
    //     incluyendo directorios con punto (C# MyApp.Domain), ficheros con nombre compuesto (order.service.cs),
    //     barrels de contrato arbitrarios (DomainExports.cs) y rutas relativas a projectRootDir.
    const unparsedPyUtils = structuredClone(rawPyUtilsSpec) as unknown as ComponentTechnicalSpec
    const unparsedPyService: ComponentTechnicalSpec = {
      schemaVersion: '1.0',
      componentId: 'Inventory.Service',
      projectId: 'inventory',
      projectRootDir: 'inventory',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: ['Inventory.Utils'],
      summary: {
        purpose: 'Servicio principal de inventario.',
        approachName: 'Servicio desacoplado',
        invariants: ['Sin estado global mutable.'],
      },
      externalDependencies: [],
      files: [
        {
          path: 'inventory/src/service/contracts.py',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Tipos del servicio.',
          dependsOnFiles: [],
          imports: [],
          exports: [{ name: 'ServiceState', kind: 'interface', signature: 'class ServiceState(TypedDict): status: str' }],
        },
        {
          path: 'inventory/src/service/handler.py',
          kind: 'source',
          layer: 'application',
          responsibility: 'Manejador de comandos.',
          dependsOnFiles: ['contracts.py', '../utils'],
          imports: [
            {
              from: 'contracts.py',
              sourceType: 'internal_file',
              ownerComponentId: 'Inventory.Service',
              symbols: [{ name: 'ServiceState', typeOnly: true }],
            },
            {
              from: '../utils',
              sourceType: 'internal_file',
              ownerComponentId: 'Inventory.Utils',
              symbols: [{ name: 'create_id', typeOnly: false }],
            },
          ],
          exports: [{ name: 'handle_command', kind: 'function', signature: 'def handle_command(cmd: str) -> str' }],
          pairedTestPath: 'inventory/tests/service/test_handler.py',
        },
        {
          path: 'inventory/tests/service/test_handler.py',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas del manejador.',
          dependsOnFiles: ['src/service/handler.py'],
          imports: [
            {
              from: '../../src/service/handler.py',
              sourceType: 'internal_file',
              ownerComponentId: 'Inventory.Service',
              symbols: [{ name: 'handle_command', typeOnly: false }],
            },
          ],
          exports: [],
          sutPath: 'inventory/src/service/handler.py',
          testCases: [
            {
              id: 'TC-H1',
              targetSymbol: 'handle_command',
              scenario: 'comando válido',
              expectedOutcome: 'devuelve resultado',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const goAndCsharpSpecs: Record<string, ComponentTechnicalSpec> = {
      'Ledger.Go': {
        schemaVersion: '1.0',
        componentId: 'Ledger.Go',
        projectId: 'ledger',
        projectRootDir: 'ledger',
        archStandard: 'MODULAR_MONOLITH',
        dependsOnComponents: [],
        summary: {
          purpose: 'Módulo de asientos en Go.',
          approachName: 'Paquetes Go',
          invariants: ['Balance siempre cuadrado.'],
        },
        externalDependencies: [],
        files: [
          {
            path: 'ledger/pkg/entry/model.go',
            kind: 'source',
            layer: 'domain',
            responsibility: 'Modelo de asiento.',
            dependsOnFiles: [],
            imports: [],
            exports: [{ name: 'NewEntry', kind: 'function', signature: 'func NewEntry(id string) Entry' }],
            pairedTestPath: 'ledger/pkg/entry/model_test.go',
          },
          {
            path: 'ledger/pkg/entry/model_test.go',
            kind: 'test',
            layer: 'test',
            responsibility: 'Pruebas de asiento.',
            dependsOnFiles: ['./model.go'],
            imports: [
              {
                from: 'model.go',
                sourceType: 'internal_file',
                ownerComponentId: 'Ledger.Go',
                symbols: [{ name: 'NewEntry', typeOnly: false }],
              },
            ],
            exports: [],
            sutPath: './model.go',
            testCases: [
              {
                id: 'GO-1',
                targetSymbol: 'NewEntry',
                scenario: 'crea asiento',
                expectedOutcome: 'asiento válido',
                category: 'nominal',
              },
            ],
          },
        ],
      },
      'Orders.CSharp': {
        schemaVersion: '1.0',
        componentId: 'Orders.CSharp',
        projectId: 'orders-cs',
        projectRootDir: 'orders-cs',
        archStandard: 'CLEAN_ARCHITECTURE',
        dependsOnComponents: [],
        summary: {
          purpose: 'Dominio de pedidos en C#.',
          approachName: 'Capas limpias C#',
          invariants: ['IDs no vacíos.'],
        },
        externalDependencies: [],
        files: [
          {
            path: 'orders-cs/MyApp.Domain/order.service.cs',
            kind: 'source',
            layer: 'domain',
            responsibility: 'Servicio de pedidos.',
            dependsOnFiles: [],
            imports: [],
            exports: [{ name: 'OrderService', kind: 'class', signature: 'public class OrderService' }],
            pairedTestPath: 'orders-cs/MyApp.Tests/OrderServiceTests.cs',
          },
          {
            path: 'orders-cs/MyApp.Domain/DomainExports.cs',
            kind: 'barrel',
            layer: 'domain',
            responsibility: 'Fachada pública del dominio.',
            dependsOnFiles: ['./order.service'],
            imports: [
              {
                from: './order.service',
                sourceType: 'internal_file',
                ownerComponentId: 'Orders.CSharp',
                symbols: [{ name: 'OrderService', typeOnly: false }],
              },
            ],
            exports: [{ name: 'OrderService', kind: 'class', signature: 'public class OrderService' }],
          },
          {
            path: 'orders-cs/MyApp.Tests/OrderServiceTests.cs',
            kind: 'test',
            layer: 'test',
            responsibility: 'Pruebas unitarias de OrderService.',
            dependsOnFiles: ['MyApp.Domain/order.service.cs'],
            imports: [
              {
                from: '../MyApp.Domain',
                sourceType: 'internal_file',
                ownerComponentId: 'Orders.CSharp',
                symbols: [{ name: 'OrderService', typeOnly: false }],
              },
            ],
            exports: [],
            sutPath: '../MyApp.Domain/order.service.cs',
            testCases: [
              {
                id: 'CS-1',
                targetSymbol: 'OrderService',
                scenario: 'instanciación nominal',
                expectedOutcome: 'servicio listo',
                category: 'nominal',
              },
            ],
          },
        ],
      },
    }

    const multiLangGraph: SDLCStateType['componentsGraph'] = {
      'Inventory.Utils': {
        id: 'Inventory.Utils',
        name: 'Utils',
        description: 'Utilidades Python',
        dependsOn: [],
        status: 'DESIGN_PENDING_APPROVAL',
        projectId: 'inventory',
        projectRootDir: 'inventory',
      },
      'Inventory.Service': {
        id: 'Inventory.Service',
        name: 'Service',
        description: 'Servicio Python',
        dependsOn: ['Inventory.Utils'],
        status: 'DESIGN_PENDING_APPROVAL',
        projectId: 'inventory',
        projectRootDir: 'inventory',
      },
      'Ledger.Go': {
        id: 'Ledger.Go',
        name: 'Ledger',
        description: 'Módulo Go',
        dependsOn: [],
        status: 'DESIGN_PENDING_APPROVAL',
        projectId: 'ledger',
        projectRootDir: 'ledger',
      },
      'Orders.CSharp': {
        id: 'Orders.CSharp',
        name: 'Orders',
        description: 'Módulo C#',
        dependsOn: [],
        status: 'DESIGN_PENDING_APPROVAL',
        projectId: 'orders-cs',
        projectRootDir: 'orders-cs',
      },
    }

    const resMultiLang = validateGlobalSpecsCoherence({
      specsByComponent: {
        'Inventory.Utils': unparsedPyUtils,
        'Inventory.Service': unparsedPyService,
        ...goAndCsharpSpecs,
      },
      componentsGraph: multiLangGraph,
    })
    assert.equal(
      resMultiLang.errorCount,
      0,
      `No debe haber falsos positivos en ningún lenguaje (Python/Go/C#). Errores: ${JSON.stringify(resMultiLang.issues.filter((i) => i.severity === 'ERROR'))}`,
    )

    // 7c. compilePartialFileSpecJson y topologicalSortSpecFiles deben resolver rutas relativas/hermanas
    //     y emitir relativeImportPath limpio
    const sortedPyUtils = topologicalSortSpecFiles(unparsedPyUtils.files)
    const idxIds = sortedPyUtils.findIndex((f) => f.path === 'inventory/src/utils/ids.py')
    const idxOrdering = sortedPyUtils.findIndex((f) => f.path === 'inventory/src/utils/ordering.py')
    const idxBarrel = sortedPyUtils.findIndex((f) => f.path === 'inventory/src/utils/__init__.py')
    assert.ok(idxIds < idxOrdering && idxOrdering < idxBarrel, 'Orden topológico debe respetar rutas ./ y hermanas')

    const { partialJson: handlerTestPartial } = compilePartialFileSpecJson({
      spec: unparsedPyService,
      file: unparsedPyService.files[2],
      mode: 'create',
      allSpecsByComponent: { 'Inventory.Utils': unparsedPyUtils },
    })
    assert.equal(handlerTestPartial.consumedContracts[0].fromPath, 'inventory/src/service/handler.py')
    assert.equal(handlerTestPartial.consumedContracts[0].relativeImportPath, '../../src/service/handler.py')

    // 7d. Autocorrección automática de rutas test -> código con error de profundidad `../`
    //     (ej. `../src/utils/ids.py` o `../../../../src/utils/ids.py` desde `inventory/tests/utils/test_ids.py`)
    const wrongTestDepthSpec = structuredClone(unparsedPyUtils)
    wrongTestDepthSpec.files[1].imports[0].from = '../src/utils/ids.py' // falta un `../`
    const autoFix = autoCorrectTestToCodeSpecPaths({
      specsByComponent: { 'Inventory.Utils': wrongTestDepthSpec },
      componentsGraph: { 'Inventory.Utils': multiLangGraph['Inventory.Utils'] },
      projects: [
        {
          projectId: 'inventory',
          name: 'Inventory',
          rootDir: 'inventory',
          sourceDirectory: 'src',
          testDirectory: 'tests',
          runtime: 'python',
          archetype: 'API_SERVICE',
          frameworkTitle: 'Python + Pytest',
          hasUI: false,
          packageManager: 'pip',
          componentIds: ['Inventory.Utils'],
          buildCmd: 'pytest',
          testCmd: 'pytest',
        },
      ],
    })
    assert.deepEqual(autoFix.correctedComponentIds, ['Inventory.Utils'])
    assert.equal(
      autoFix.updatedSpecsByComponent['Inventory.Utils'].files[1].imports[0].from,
      'inventory/src/utils/ids.py',
      'La autocorrección test->código debe normalizar ../src/utils/ids.py a inventory/src/utils/ids.py',
    )

    const resAutoCorrected = validateGlobalSpecsCoherence({
      specsByComponent: { 'Inventory.Utils': wrongTestDepthSpec },
      componentsGraph: { 'Inventory.Utils': multiLangGraph['Inventory.Utils'] },
      projects: [
        {
          projectId: 'inventory',
          name: 'Inventory',
          rootDir: 'inventory',
          sourceDirectory: 'src',
          testDirectory: 'tests',
          runtime: 'python',
          archetype: 'API_SERVICE',
          frameworkTitle: 'Python + Pytest',
          hasUI: false,
          packageManager: 'pip',
          componentIds: ['Inventory.Utils'],
          buildCmd: 'pytest',
          testCmd: 'pytest',
        },
      ],
    })
    assert.equal(
      resAutoCorrected.errorCount,
      0,
      `Error de profundidad ../ en fichero test->código debe autocorregirse en Fase 2.2: ${JSON.stringify(resAutoCorrected.issues)}`,
    )

    // 7e. Guardrails negativos:
    //     - Un fichero NO-test (kind="source") con profundidad ../ errónea o escape de raíz DEBE fallar
    //     - Un fichero test apuntando a un fichero inexistente o extensión distinta DEBE fallar
    const wrongSourceDepthSpec = structuredClone(unparsedPyUtils)
    wrongSourceDepthSpec.files[2].imports[0].from = '../ids.py' // ordering.py (source) -> inventory/src/ids.py (NO existe)
    const resWrongSourceDepth = validateGlobalSpecsCoherence({
      specsByComponent: { 'Inventory.Utils': wrongSourceDepthSpec },
      componentsGraph: { 'Inventory.Utils': multiLangGraph['Inventory.Utils'] },
    })
    assert.equal(resWrongSourceDepth.ok, false, 'Profundidad ../ incorrecta en fichero source debe seguir fallando')
    assert.ok(resWrongSourceDepth.issues.some((i) => i.code === 'MISSING_INTERNAL_IMPORT_FILE'))

    const escapeSourceSpec = structuredClone(unparsedPyUtils)
    escapeSourceSpec.files[2].imports[0].from = '../../../../src/utils/ids.py'
    const resEscape = validateGlobalSpecsCoherence({
      specsByComponent: { 'Inventory.Utils': escapeSourceSpec },
      componentsGraph: { 'Inventory.Utils': multiLangGraph['Inventory.Utils'] },
    })
    assert.equal(resEscape.ok, false, 'Ruta de código que escapa por encima del workspace debe fallar')
    assert.ok(resEscape.issues.some((i) => i.code === 'MISSING_INTERNAL_IMPORT_FILE'))

    const ghostTestImportSpec = structuredClone(unparsedPyUtils)
    ghostTestImportSpec.files[1].imports[0].from = '../src/utils/ghost.py'
    const resGhostTest = validateGlobalSpecsCoherence({
      specsByComponent: { 'Inventory.Utils': ghostTestImportSpec },
      componentsGraph: { 'Inventory.Utils': multiLangGraph['Inventory.Utils'] },
    })
    assert.equal(resGhostTest.ok, false, 'Un test que importa un fichero inexistente debe seguir fallando')
    assert.ok(resGhostTest.issues.some((i) => i.code === 'MISSING_INTERNAL_IMPORT_FILE'))

    const wrongExtSpec = structuredClone(unparsedPyUtils)
    wrongExtSpec.files[4].imports[1].from = './ordering.rb'
    const resWrongExt = validateGlobalSpecsCoherence({
      specsByComponent: { 'Inventory.Utils': wrongExtSpec },
      componentsGraph: { 'Inventory.Utils': multiLangGraph['Inventory.Utils'] },
    })
    assert.equal(resWrongExt.ok, false, 'Extensión explícita incorrecta no debe resolverse silenciosamente')
    assert.ok(resWrongExt.issues.some((i) => i.code === 'MISSING_INTERNAL_IMPORT_FILE'))

    // 7f. HITL Fase 2.2 -> Opción "Re-validar Fase 2.2": relanza Fase 2.2 desde disco,
    //     autocorrige rutas test->código y aprueba directamente sin forzar rediseño ni llamadas LLM
    {
      clearVirtualFiles()
      const pySpecPath = '.localloop/inventory/doc/fase-2-diseno-tecnico/Inventory.Utils.spec.json'
      await writeWorkspaceFileDirect(pySpecPath, JSON.stringify(wrongTestDepthSpec, null, 2))

      const hitlState = makeState({
        componentsGraph: {
          'Inventory.Utils': {
            ...multiLangGraph['Inventory.Utils'],
            specFilePath: pySpecPath,
          },
        },
        projects: [
          {
            projectId: 'inventory',
            name: 'Inventory',
            rootDir: 'inventory',
            sourceDirectory: 'src',
            testDirectory: 'tests',
            runtime: 'python',
            archetype: 'API_SERVICE',
            frameworkTitle: 'Python + Pytest',
            hasUI: false,
            packageManager: 'pip',
            componentIds: ['Inventory.Utils'],
            buildCmd: 'pytest',
            testCmd: 'pytest',
          },
        ],
        phase2CoordinationPending: true,
        pendingPhase2GatekeeperHitl: {
          componentId: 'Inventory.Utils',
          componentName: 'Utils',
          attemptsUsed: 2,
          conflicts: [
            {
              id: 'L2-1',
              point: '[MISSING_INTERNAL_IMPORT_FILE] ../src/utils/ids.py',
              expectedImpact: 'Módulo no encontrado',
            },
          ],
          summary: 'Error previo antes de corrección',
          createdAt: new Date().toISOString(),
        },
        messages: [{ role: 'user', content: `${PHASE2_HITL_REVALIDATE_MARKER} Componente: \`Inventory.Utils\`` }],
      })

      const revalHitlRes = await node_phase2_coordination_hitl(hitlState)
      assert.equal(revalHitlRes.pendingPhase2GatekeeperHitl, null)
      assert.equal(revalHitlRes.phase2CoordinationPending, true)
      assert.equal((revalHitlRes.phaseEphemeralContext as any)?.phase2CoordinationHitlInstructions, undefined)

      const revalCoordRes = await node_phase2_coordinate_designs({
        ...hitlState,
        ...revalHitlRes,
      })
      assert.equal(revalCoordRes.phase2DesignApproved, true, 'Re-validar desde HITL debe aprobar tras autocorrección')
      assert.equal(revalCoordRes.componentsGraph?.['Inventory.Utils']?.status, 'DESIGN_APPROVED')

      const updatedSpecDisk = JSON.parse(getVirtualFile(pySpecPath) || '{}')
      assert.equal(
        updatedSpecDisk.files[1].imports[0].from,
        'inventory/src/utils/ids.py',
        'Fase 2.2 debe persistir la ruta test->código autocorregida en disco',
      )
    }

    console.log('✓ 7. Regresión agnóstica de lenguaje (Python, Go, C#), autocorrección test->código y Re-validar HITL Fase 2.2 verificada.')
  }

  console.log('\n✅ TODAS LAS PRUEBAS DE CONTRATOS JSON DETERMINISTAS PASARON.')
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err)
  process.exit(1)
})
