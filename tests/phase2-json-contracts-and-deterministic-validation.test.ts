import assert from 'node:assert/strict'
import {
  buildDefaultComponentTechnicalSpec,
  compilePartialFileSpecJson,
  node_phase2_coordinate_designs,
  node_phase2_coordination_hitl,
  node_phase2_design_component,
  node_phase2_implement_component,
  PHASE2_HITL_ACCEPT_DEBT_MARKER,
  PHASE2_HITL_INSTRUCTIONS_MARKER,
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

  console.log('\n✅ TODAS LAS PRUEBAS DE CONTRATOS JSON DETERMINISTAS PASARON.')
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err)
  process.exit(1)
})
