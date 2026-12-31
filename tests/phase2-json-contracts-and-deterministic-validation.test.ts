import assert from 'node:assert/strict'
import {
  applyFixSpecPatchesToComponentSpec,
  autoCompleteRedundantSpecFields,
  autoCorrectTestToCodeSpecPaths,
  buildDefaultComponentTechnicalSpec,
  collectClosedErrorCatalogFromFiles,
  compilePartialFileSpecJson,
  computePhase21MaxToolIterations,
  FINALIZE_FIX_SPEC_TOOL_NAME,
  getPhase2DesignToolSpecs,
  getPhase2IncrementalFixToolSpecs,
  node_phase2_coordinate_designs,
  node_phase2_coordination_hitl,
  node_phase2_design_component,
  node_phase2_implement_component,
  parseComponentFixSpec,
  parseComponentTechnicalSpec,
  parseFixFilePatches,
  PHASE2_HITL_ACCEPT_DEBT_MARKER,
  PHASE2_HITL_INSTRUCTIONS_MARKER,
  PHASE2_HITL_REVALIDATE_MARKER,
  sanitizeAndEnrichFixSpecPreservedContracts,
  setPhase2IncrementalCheckRunnerOverride,
  setSubagentContractAuditorOverride,
  setSubagentRunnerOverride,
  shouldGrantPhase21ConvergenceBonus,
  SUBMIT_COMPONENT_SPEC_TOOL_NAME,
  topologicalSortSpecFiles,
  UPSERT_FIX_FILE_PATCH_TOOL_NAME,
  validateComponentSpecLevel1,
  validateFixSpecAgainstBaseSpec,
  validateGlobalSpecsCoherence,
  validateSpecAntiRegression,
  validateStagedFileAgainstDraft,
  type ComponentFixSpec,
  type ComponentTechnicalSpec,
} from '../src/agent/sdlc'
import { validatePhase1ComponentsCompleteness } from '../src/agent/sdlc/nodes/phase1-plan'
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
      schemaVersion: '2.0',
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
          businessConstants: [],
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
          businessConstants: [],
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
        businessConstants: [],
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
        businessConstants: [],
        pairedTestPath: 'app/tests/b.test.ts',
      },
      {
        path: 'app/src/a.ts',
        kind: 'types',
        layer: 'domain',
        responsibility: 'Types A',
        dependsOnFiles: [],
        imports: [],
        exports: [{ name: 'A', kind: 'interface', dataRole: 'domain_entity', signature: 'interface A { id: string }' }],
        businessConstants: [],
      },
    ])
    assert.deepEqual(
      sorted.map((f) => f.path),
      ['app/src/a.ts', 'app/src/b.ts', 'app/tests/b.test.ts'],
    )
    const { partialJson } = compilePartialFileSpecJson({
      spec: {
        schemaVersion: '2.0',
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
      schemaVersion: '2.0',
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
          businessConstants: [],
          exports: [
            {
              name: 'create_id',
              kind: 'function',
              description: 'Crea un identificador único prefijado.',
              signature: 'def create_id(prefix: str = "id") -> str',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Genera un ID único con prefijo normalizado.',
                behaviorSteps: ['1. Normalizar prefix', '2. Concatenar sufijo único'],
                usedDataEntities: [],
                validations: [],
                failureModes: [],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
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
          businessConstants: [],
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
          businessConstants: [],
          exports: [
            {
              name: 'OrderedItem',
              kind: 'interface',
              dataRole: 'value_object',
              description: 'Elemento ordenable por prioridad entera.',
              signature: 'class OrderedItem(Protocol): id: str; order: int',
              fields: [
                { name: 'id', type: 'str', required: true, description: 'ID del elemento' },
                { name: 'order', type: 'int', required: true, description: 'Posición de ordenación' },
              ],
            },
            {
              name: 'sort_by_order',
              kind: 'function',
              description: 'Ordena elementos de forma estable ascendente.',
              signature: 'def sort_by_order(items: list[OrderedItem]) -> list[OrderedItem]',
              functionBehavior: {
                implementsFeatures: ['F2'],
                purpose: 'Devuelve nueva lista ordenada por campo order.',
                behaviorSteps: ['1. Copiar lista', '2. Ordenar establemente por order ascendente'],
                usedDataEntities: [{ entityName: 'OrderedItem', role: 'value_object', usage: 'read' }],
                validations: [],
                failureModes: [],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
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
          businessConstants: [],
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
          businessConstants: [],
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
      schemaVersion: '2.0',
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
          businessConstants: [],
          exports: [
            {
              name: 'ServiceState',
              kind: 'interface',
              dataRole: 'transport_dto',
              description: 'Estado serializable del servicio.',
              signature: 'class ServiceState(TypedDict): status: str',
              fields: [{ name: 'status', type: 'str', required: true, description: 'Estado actual' }],
            },
          ],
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
          businessConstants: [],
          exports: [
            {
              name: 'handle_command',
              kind: 'function',
              description: 'Procesa un comando de inventario.',
              signature: 'def handle_command(cmd: str) -> str',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Despacha el comando generando ID vía create_id.',
                behaviorSteps: ['1. Invocar create_id', '2. Devolver confirmación'],
                usedDataEntities: [{ entityName: 'ServiceState', role: 'transport_dto', usage: 'read' }],
                validations: [],
                failureModes: [],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [{ target: 'create_id', when: 'Paso 1' }],
              },
            },
          ],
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
          businessConstants: [],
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
        schemaVersion: '2.0',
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
            businessConstants: [],
            exports: [
              {
                name: 'NewEntry',
                kind: 'function',
                description: 'Construye un asiento contable.',
                signature: 'func NewEntry(id string) Entry',
                functionBehavior: {
                  implementsFeatures: ['F1'],
                  purpose: 'Inicializa un asiento válido con ID.',
                  behaviorSteps: ['1. Asignar id al asiento', '2. Devolver Entry'],
                  usedDataEntities: [],
                  validations: [],
                  failureModes: [],
                  sideEffects: ['pure'],
                  mappingRules: [],
                  collaboratorCalls: [],
                },
              },
            ],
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
            businessConstants: [],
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
        schemaVersion: '2.0',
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
            businessConstants: [],
            exports: [
              {
                name: 'OrderService',
                kind: 'class',
                dataRole: 'service_or_logic',
                description: 'Servicio de creación de pedidos.',
                signature: 'public class OrderService',
                methods: [
                  {
                    name: 'CreateOrder',
                    params: [{ name: 'sku', type: 'string', optional: false }],
                    returnType: 'string',
                    async: false,
                    implementsFeatures: ['F1'],
                    purpose: 'Crea un pedido a partir del SKU.',
                    behaviorSteps: ['1. Validar SKU no vacío', '2. Devolver identificador de pedido'],
                    usedDataEntities: [],
                    validations: ['sku debe ser no vacío'],
                    failureModes: [
                      { condition: 'sku vacío', mechanism: 'throw', errorTypeOrCode: 'ArgumentException' },
                    ],
                    sideEffects: ['pure'],
                    mappingRules: [],
                    collaboratorCalls: [],
                  },
                ],
              },
            ],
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
            businessConstants: [],
          },
          {
            path: 'orders-cs/MyApp.Tests/OrderServiceTests.cs',
            kind: 'test',
            layer: 'test',
            responsibility: 'Pruebas unitarias de OrderService.',
            dependsOnFiles: ['MyApp.Domain/order.service.cs', 'MyApp.Domain/DomainExports.cs'],
            imports: [
              {
                from: '../MyApp.Domain',
                sourceType: 'internal_file',
                ownerComponentId: 'Orders.CSharp',
                symbols: [{ name: 'OrderService', typeOnly: false }],
              },
            ],
            exports: [],
            businessConstants: [],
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

  // ---------------------------------------------------------------------------
  // 8. Nuevas reglas deterministas (A.1/A.2/B.1-B.6 + Matices 1-4):
  //    entrypoint/asset, isMarker, struct/trait/protocol/record, stdlib vs external_package
  //    (estrictamente Fase 1.5), barrel, ownerComponentId, dependsOnFiles<->imports,
  //    cross-project block, ExportName.methodName, anti-vaciado en parseo y preservación DAG.
  // ---------------------------------------------------------------------------
  {
    // 8a. parseComponentTechnicalSpec rechaza specs vaciados y nunca pisa dependsOnComponents con []
    const emptiedRaw = {
      componentId: 'Shop.Orders',
      projectId: 'shop',
      projectRootDir: 'shop',
      dependsOnComponents: [],
      summary: { purpose: 'Pedidos', approachName: 'Modular', invariants: [] },
      externalDependencies: [],
      files: [
        {
          path: 'shop/src/orders.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Pedidos vaciados',
          dependsOnFiles: [],
          imports: [],
          exports: [],
        },
      ],
    }
    const parsedEmpty = parseComponentTechnicalSpec(emptiedRaw, {
      componentId: 'Shop.Orders',
      dependsOnComponents: ['Shop.Catalog'],
    })
    assert.equal(parsedEmpty.ok, false, 'parseComponentTechnicalSpec debe rechazar spec vaciado en Intento 1')

    const validWithEmptyDagField = {
      componentId: 'Shop.Orders',
      projectId: 'shop',
      projectRootDir: 'shop',
      dependsOnComponents: [],
      summary: { purpose: 'Pedidos', approachName: 'Modular', invariants: ['Total >= 0'] },
      externalDependencies: [],
      files: [
        {
          path: 'shop/src/main.rs',
          kind: 'entrypoint',
          layer: 'application',
          responsibility: 'Punto de entrada binario',
          dependsOnFiles: [],
          imports: [
            { from: 'std::collections', sourceType: 'stdlib', symbols: [{ name: 'HashMap', typeOnly: false }] },
          ],
          exports: [],
        },
        {
          path: 'shop/assets/theme.css',
          kind: 'asset',
          layer: 'presentation',
          responsibility: 'Estilos estáticos',
          dependsOnFiles: [],
          imports: [],
          exports: [],
        },
      ],
    }
    const parsedValidEntry = parseComponentTechnicalSpec(validWithEmptyDagField, {
      componentId: 'Shop.Orders',
      dependsOnComponents: ['Shop.Catalog'],
    })
    assert.equal(parsedValidEntry.ok, true, 'entrypoint y asset deben parsear sin exports')
    if (!parsedValidEntry.ok) throw new Error(parsedValidEntry.errors.join('; '))
    assert.deepEqual(
      parsedValidEntry.data.dependsOnComponents,
      ['Shop.Catalog'],
      'parseComponentTechnicalSpec no debe sobrescribir dependsOnComponents del DAG con []',
    )

    // 8b. Validación Nivel 1 + Nivel 2: compound exports, isMarker, qualified targetSymbol,
    //     stdlib permitido vs external_package no permitido en Fase 1.5, ownerComponentId, cross-project
    const rustSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Core.Model',
      projectId: 'rust-svc',
      projectRootDir: 'rust-svc',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: [],
      summary: { purpose: 'Modelo Rust', approachName: 'Hexagonal', invariants: ['No NaN'] },
      externalDependencies: [
        { packageName: 'serde', importedSymbols: ['Serialize'], purpose: 'Serialización' },
      ],
      files: [
        {
          path: 'rust-svc/src/model.rs',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Estructuras y traits de dominio',
          dependsOnFiles: [],
          imports: [
            { from: 'std::fmt', sourceType: 'stdlib', symbols: [{ name: 'Display', typeOnly: false }] },
            { from: 'serde', sourceType: 'external_package', symbols: [{ name: 'Serialize', typeOnly: false }] },
          ],
          businessConstants: [],
          exports: [
            {
              name: 'Order',
              kind: 'struct',
              dataRole: 'domain_entity',
              description: 'Entidad de pedido de dominio.',
              signature: 'pub struct Order { pub id: String }',
              fields: [{ name: 'id', type: 'String', required: true, description: 'ID del pedido' }],
              methods: [
                {
                  name: 'validate',
                  params: [],
                  returnType: 'bool',
                  async: false,
                  implementsFeatures: ['F1'],
                  purpose: 'Verifica que el pedido tenga ID no vacío.',
                  behaviorSteps: ['1. Comprobar que id no sea vacío'],
                  usedDataEntities: [{ entityName: 'Order', role: 'domain_entity', usage: 'validate' }],
                  validations: ['id no vacío'],
                  failureModes: [{ condition: 'id vacío', mechanism: 'return_result', errorTypeOrCode: 'false' }],
                  sideEffects: ['pure'],
                  mappingRules: [],
                  collaboratorCalls: [],
                },
              ],
            },
            {
              name: 'DomainMarker',
              kind: 'trait',
              description: 'Trait marcador de dominio.',
              signature: 'pub trait DomainMarker {}',
              isMarker: true,
            },
          ],
        },
        {
          path: 'rust-svc/src/main.rs',
          kind: 'entrypoint',
          layer: 'application',
          responsibility: 'Arranque del binario',
          dependsOnFiles: ['rust-svc/src/model.rs'],
          imports: [
            {
              from: 'rust-svc/src/model.rs',
              sourceType: 'internal_file',
              ownerComponentId: 'Core.Model',
              symbols: [{ name: 'Order', typeOnly: false }],
            },
          ],
          exports: [],
          businessConstants: [],
        },
        {
          path: 'rust-svc/tests/model_test.rs',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas del modelo',
          dependsOnFiles: ['rust-svc/src/model.rs'],
          imports: [
            {
              from: 'rust-svc/src/model.rs',
              sourceType: 'internal_file',
              ownerComponentId: 'Core.Model',
              symbols: [{ name: 'Order', typeOnly: false }],
            },
          ],
          exports: [],
          businessConstants: [],
          sutPath: 'rust-svc/src/model.rs',
          testCases: [
            {
              id: 'RS-1',
              targetSymbol: 'Order.validate', // Matiz 4: notación cualificada ExportName.methodName
              scenario: 'valida pedido con id no vacío',
              expectedOutcome: 'retorna true',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const rustValid = validateGlobalSpecsCoherence({
      specsByComponent: { 'Core.Model': rustSpec },
      componentsGraph: {
        'Core.Model': {
          id: 'Core.Model',
          name: 'Core Model',
          description: 'Modelo Rust',
          dependsOn: [],
          status: 'DESIGN_PENDING_APPROVAL',
          projectId: 'rust-svc',
          projectRootDir: 'rust-svc',
        },
      },
      projects: [
        {
          projectId: 'rust-svc',
          name: 'Rust Svc',
          rootDir: 'rust-svc',
          sourceDirectory: 'src',
          testDirectory: 'tests',
          runtime: 'rust',
          archetype: 'API_SERVICE',
          frameworkTitle: 'Rust',
          hasUI: false,
          allowedExternalPackages: ['serde'],
          componentIds: ['Core.Model'],
        },
      ],
      projectCodingRules: {
        'rust-svc': {
          projectId: 'rust-svc',
          projectName: 'Rust Svc',
          projectRootDir: 'rust-svc',
          stackTitle: 'Rust',
          analyzedAt: new Date().toISOString(),
          applicable: true,
          summary: 'Rust 2021',
          sourceConfigFiles: ['Cargo.toml'],
          compilerAndLanguageRules: [],
          forbiddenPatterns: [],
          moduleAndImportConventions: [],
          lintAndQualityRules: [],
          testingRules: [],
          allowedExternalPackages: ['serde'],
          checkCommand: 'cargo check',
          requiresExplicitTypeOnlyImports: false,
        },
      },
    })
    assert.equal(
      rustValid.errorCount,
      0,
      `Spec Rust con struct/isMarker/entrypoint/stdlib/Order.validate debe pasar sin errores. Obtenidos: ${JSON.stringify(rustValid.issues)}`,
    )

    // 8c. Errores deterministas: paquete externo no permitido en Fase 1.5 (aunque esté en Fase 1),
    //     empty exports, empty barrel, ownerComponentId incorrecto, cross-project internal_file,
    //     invariants vacío como WARNING y missing component in dependsOnComponents
    const brokenExternalSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Web.Ui',
      projectId: 'web-app',
      projectRootDir: 'web-app',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: [],
      summary: { purpose: 'UI rota', approachName: 'UI', invariants: [] },
      externalDependencies: [
        { packageName: 'invented-pkg', importedSymbols: ['foo'], purpose: 'Alucinado' },
      ],
      files: [
        {
          path: 'web-app/src/empty.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Tipos vacíos',
          dependsOnFiles: [],
          imports: [
            { from: 'invented-pkg', sourceType: 'external_package', symbols: [{ name: 'foo', typeOnly: false }] },
            {
              from: 'rust-svc/src/model.rs',
              sourceType: 'internal_file',
              ownerComponentId: 'Wrong.Owner',
              symbols: [{ name: 'Order', typeOnly: false }],
            },
          ],
          exports: [],
          businessConstants: [],
        },
        {
          path: 'web-app/src/index.ts',
          kind: 'barrel',
          layer: 'domain',
          responsibility: 'Barrel vacío',
          dependsOnFiles: [],
          imports: [],
          exports: [],
          businessConstants: [],
        },
      ],
    }

    const brokenRes = validateGlobalSpecsCoherence({
      specsByComponent: { 'Core.Model': rustSpec, 'Web.Ui': brokenExternalSpec },
      componentsGraph: {
        'Core.Model': {
          id: 'Core.Model',
          name: 'Core Model',
          description: 'Modelo Rust',
          dependsOn: [],
          status: 'DESIGN_PENDING_APPROVAL',
          projectId: 'rust-svc',
          projectRootDir: 'rust-svc',
        },
        'Web.Ui': {
          id: 'Web.Ui',
          name: 'Web UI',
          description: 'Frontend',
          dependsOn: ['Core.Model'],
          status: 'DESIGN_PENDING_APPROVAL',
          projectId: 'web-app',
          projectRootDir: 'web-app',
        },
      },
      declaredDependencies: { 'invented-pkg': '^1.0.0' }, // Aunque estuviera en Fase 1, Fase 1.5 NO lo instaló
      projects: [
        {
          projectId: 'rust-svc',
          name: 'Rust Svc',
          rootDir: 'rust-svc',
          runtime: 'rust',
          archetype: 'API_SERVICE',
          frameworkTitle: 'Rust',
          hasUI: false,
          allowedExternalPackages: ['serde'],
          componentIds: ['Core.Model'],
        },
        {
          projectId: 'web-app',
          name: 'Web App',
          rootDir: 'web-app',
          runtime: 'browser',
          archetype: 'WEB_APP',
          frameworkTitle: 'TS',
          hasUI: true,
          allowedExternalPackages: ['react'],
          componentIds: ['Web.Ui'],
        },
      ],
    })
    const bCodes = new Set(brokenRes.issues.map((i) => i.code))
    assert.ok(bCodes.has('EMPTY_EXPORTS'), 'Debe rechazar types con exports: []')
    assert.ok(bCodes.has('EMPTY_BARREL_CONTRACT'), 'Debe rechazar barrel vacío')
    assert.ok(bCodes.has('DISALLOWED_EXTERNAL_PACKAGE'), 'Debe rechazar paquete ausente en Fase 1.5 aunque esté en Fase 1')
    assert.ok(bCodes.has('MISMATCHED_IMPORT_OWNER_COMPONENT'), 'Debe detectar ownerComponentId incorrecto')
    assert.ok(bCodes.has('IMPORT_MISSING_FROM_DEPENDS_ON_FILES'), 'Debe exigir import interno en dependsOnFiles')
    assert.ok(bCodes.has('CROSS_PROJECT_INTERNAL_IMPORT'), 'Debe bloquear internal_file entre proyectos distintos')
    assert.ok(bCodes.has('MISSING_COMPONENT_IN_DEPENDS_ON'), 'Debe exigir ownerComponentId externo en dependsOnComponents')
    const invWarn = brokenRes.issues.find((i) => i.code === 'EMPTY_INVARIANTS')
    assert.equal(invWarn?.severity, 'WARNING', 'summary.invariants: [] debe ser WARNING')
    console.log('✓ 8. Reglas deterministas A.1/A.2/B.1-B.6 y Matices 1-4 verificadas.')
  }

  // ---------------------------------------------------------------------------
  // 9. Guardia anti-regresión en reintentos de Fase 2.2 (B.7)
  // ---------------------------------------------------------------------------
  {
    const prevSpec = buildDefaultComponentTechnicalSpec({
      comp: makeState().componentsGraph['Billing.Core'],
      projectId: 'billing-app',
      projectRootDir: 'billing-app',
      sourceDir: 'billing-app/src',
      testDir: 'billing-app/tests',
      fileExtension: '.ts',
      archStandard: 'MODULAR_MONOLITH',
    })
    const degradedSpec = structuredClone(prevSpec)
    degradedSpec.summary.invariants = []
    for (const f of degradedSpec.files) {
      f.exports = []
      f.imports = []
      f.dependsOnFiles = []
    }
    const regIssues = validateSpecAntiRegression(prevSpec, degradedSpec)
    assert.ok(regIssues.length >= 4, 'Debe detectar regresión en exports, imports, dependsOnFiles e invariants')
    assert.ok(regIssues.every((i) => i.code === 'SPEC_REGRESSION_DETECTED' && i.severity === 'ERROR'))
    console.log('✓ 9. Guardia anti-regresión (B.7) bloquea degradación de specs en reintentos.')
  }

  // ---------------------------------------------------------------------------
  // 10. Propagación completa de fields[] y methods[] en .partial.spec.json (A.3)
  //     (directa y transitiva a través de barrel)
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
      dependencySpecs: [coreSpec],
    })
    const { partialJson, subagentTask } = compilePartialFileSpecJson({
      spec: apiSpec,
      file: apiSpec.files[0],
      mode: 'create',
      allSpecsByComponent: { 'Billing.Core': coreSpec, 'Billing.Api': apiSpec },
    })
    assert.equal(partialJson.consumedContracts.length, 1)
    const consumedSym = partialJson.consumedContracts[0].symbols[0]
    assert.equal(consumedSym.name, 'BillingCoreResult')
    assert.ok(Array.isArray(consumedSym.fields) && consumedSym.fields.length === 2, 'Debe propagar fields[] completos')
    assert.equal(consumedSym.fields[0].name, 'ok')
    assert.ok(Array.isArray(subagentTask.exports_to_define) && subagentTask.exports_to_define.length > 0)
    assert.ok(Array.isArray(subagentTask.consumed_contracts) && subagentTask.consumed_contracts[0].symbols[0].fields?.length === 2)
    console.log('✓ 10. Propagación completa de fields[] y methods[] en .partial.spec.json verificada.')
  }

  // ---------------------------------------------------------------------------
  // 11. Auditoría contractual post-subagente simétrica (src y tests) + bloqueo
  //     de dependientes/componente + checkCommand incremental en Fase 2.3 (C.1-C.3)
  // ---------------------------------------------------------------------------
  {
    clearVirtualFiles()
    const state = makeState({
      projectCodingRules: {
        'billing-app': {
          projectId: 'billing-app',
          projectName: 'Billing App',
          projectRootDir: 'billing-app',
          stackTitle: 'TypeScript + Node',
          analyzedAt: new Date().toISOString(),
          applicable: true,
          summary: 'TS estricto',
          sourceConfigFiles: ['package.json', 'tsconfig.json'],
          compilerAndLanguageRules: [],
          forbiddenPatterns: [],
          moduleAndImportConventions: [],
          lintAndQualityRules: [],
          testingRules: [],
          allowedExternalPackages: ['zod', 'vitest'],
          checkCommand: 'pnpm exec tsc --noEmit',
        },
      },
    })
    const coreSpec = buildDefaultComponentTechnicalSpec({
      comp: state.componentsGraph['Billing.Core'],
      projectId: 'billing-app',
      projectRootDir: 'billing-app',
      sourceDir: 'billing-app/src',
      testDir: 'billing-app/tests',
      fileExtension: '.ts',
      archStandard: 'MODULAR_MONOLITH',
    })
    const corePath = '.localloop/billing-app/doc/fase-2-diseno-tecnico/Billing.Core.spec.json'
    await writeWorkspaceFileDirect(corePath, JSON.stringify(coreSpec, null, 2))

    const auditedFiles: string[] = []
    try {
      // 11a. Si el auditor contractual detecta deriva en src/ (missing fields),
      //      bloquea src/ y deja el componente en FAILED (sin marcarlo VERIFIED).
      setSubagentRunnerOverride(async ({ task }) => ({
        sourceCode: task.ruta_codigo ? 'export interface BillingCoreResult { wrongField: number }\n' : undefined,
        testCode: task.ruta_test ? 'import { describe, it } from "vitest"; describe("t", () => { it("ok", () => {}) })' : undefined,
      }))
      setSubagentContractAuditorOverride(async ({ filePath, fileKind }) => {
        auditedFiles.push(`${fileKind}:${filePath}`)
        if (fileKind === 'source') {
          return {
            verdict: 'FAIL',
            missingOrDriftedExports: [
              {
                symbolName: 'BillingCoreResult',
                missingFields: ['ok', 'data'],
                missingMethods: [],
                reason: 'La interfaz generada inventó wrongField y omitió ok y data.',
              },
            ],
            invalidInternalImports: [],
            disallowedExternalPackages: [],
          }
        }
        return {
          verdict: 'PASS',
          missingOrDriftedExports: [],
          invalidInternalImports: [],
          disallowedExternalPackages: [],
        }
      })

      const failRes = await node_phase2_implement_component({
        ...state,
        activeComponentId: 'Billing.Core',
        componentsGraph: {
          ...state.componentsGraph,
          'Billing.Core': {
            ...state.componentsGraph['Billing.Core'],
            status: 'IN_BUILD',
            specFilePath: corePath,
          },
        },
      })
      assert.equal(
        failRes.componentsGraph?.['Billing.Core']?.status,
        'FAILED',
        'Un fallo del auditor contractual en src/ debe bloquear el componente como FAILED',
      )
      assert.ok(
        auditedFiles.some((f) => f.startsWith('source:billing-app/src/invoice.ts')),
        'Debe auditar el fichero src/',
      )
      const p23FailMd = getVirtualFile(
        '.localloop/billing-app/doc/fase-2-diseno-tecnico/debug/construccion-fase-2-3.debug.md',
      )
      assert.ok(
        p23FailMd && p23FailMd.includes('Cierre — ❌ FAILED') && p23FailMd.includes('Motivos exactos de `FAILED`'),
        'Fase 2.3 debe persistir diagnóstico en vivo en debug/construccion-fase-2-3.debug.md con motivos exactos de FAILED',
      )
      const p23FailJsonRaw = getVirtualFile(
        '.localloop/billing-app/doc/fase-2-diseno-tecnico/debug/fase-2-3-Billing.Core.json',
      )
      assert.ok(p23FailJsonRaw, 'Fase 2.3 debe persistir snapshot JSON por componente')
      const p23FailJson = JSON.parse(p23FailJsonRaw!)
      assert.equal(p23FailJson.verdict, 'FAILED')
      assert.ok(p23FailJson.failedJobs.length >= 1 && p23FailJson.failureReasons.length >= 1)

      // 11b. checkCommand incremental en Fase 2.3: falla en intento 0 con error del componente,
      //      dispara reparación local y pasa en intento 1 -> componente VERIFIED.
      clearVirtualFiles()
      await writeWorkspaceFileDirect(corePath, JSON.stringify(coreSpec, null, 2))
      let checkCalls = 0
      setSubagentContractAuditorOverride(async () => ({
        verdict: 'PASS',
        missingOrDriftedExports: [],
        invalidInternalImports: [],
        disallowedExternalPackages: [],
      }))
      setSubagentRunnerOverride(async ({ task }) => ({
        sourceCode: task.ruta_codigo
          ? 'export interface BillingCoreResult { ok: boolean; data: string }\nexport class BillingCoreService { execute(input: string): BillingCoreResult { return { ok: true, data: input } } }\n'
          : undefined,
        testCode: task.ruta_test
          ? 'import { describe, it, expect } from "vitest";\nimport { BillingCoreService } from "../src/invoice.ts";\ndescribe("s", () => { it("ok", () => expect(new BillingCoreService().execute("x").ok).toBe(true)) })\n'
          : undefined,
      }))
      setPhase2IncrementalCheckRunnerOverride(async ({ command, attempt }) => {
        checkCalls++
        assert.equal(command, 'pnpm exec tsc --noEmit')
        if (attempt === 0) {
          return {
            ok: false,
            exitCode: 2,
            output: 'billing-app/src/invoice.ts(1,10): error TS2322: Type mismatch temporal',
          }
        }
        return { ok: true, exitCode: 0, output: '' }
      })

      const repairedRes = await node_phase2_implement_component({
        ...state,
        activeComponentId: 'Billing.Core',
        componentsGraph: {
          ...state.componentsGraph,
          'Billing.Core': {
            ...state.componentsGraph['Billing.Core'],
            status: 'IN_BUILD',
            specFilePath: corePath,
          },
        },
      })
      assert.equal(checkCalls, 2, 'Debe ejecutar checkCommand inicial + re-chequeo tras reparación local')
      assert.equal(
        repairedRes.componentsGraph?.['Billing.Core']?.status,
        'VERIFIED',
        'Tras superar checkCommand incremental, el componente pasa a VERIFIED',
      )
      const p23OkMd = getVirtualFile(
        '.localloop/billing-app/doc/fase-2-diseno-tecnico/debug/construccion-fase-2-3.debug.md',
      )
      assert.ok(
        p23OkMd &&
          p23OkMd.includes('Verificación Incremental (pnpm exec tsc --noEmit) — Intento 0 -> Reparación Local') &&
          p23OkMd.includes('Cierre — ✅ VERIFIED'),
        'debug/construccion-fase-2-3.debug.md debe registrar los intentos de checkCommand, reparación local y cierre VERIFIED',
      )
      const p23OkJson = JSON.parse(
        getVirtualFile('.localloop/billing-app/doc/fase-2-diseno-tecnico/debug/fase-2-3-Billing.Core.json') || '{}',
      )
      assert.equal(p23OkJson.verdict, 'VERIFIED')
      assert.equal(p23OkJson.incrementalCheckHistory.length, 2)
    } finally {
      setSubagentRunnerOverride(null)
      setSubagentContractAuditorOverride(null)
      setPhase2IncrementalCheckRunnerOverride(null)
    }
    console.log('✓ 11. Auditor contractual agnóstico simétrico + checkCommand incremental en Fase 2.3 verificados.')
  }

  // ---------------------------------------------------------------------------
  // 12. Contratos v2.0 (Calidad Exponencial de Diseños Fase 1 + Fase 2 + Fase 2.3):
  //     - Completitud funcional Fase 1 (functionalities + dependencyJustifications)
  //     - Reglas 0-LLM v2.0: MISSING_DATA_ROLE, INCOMPLETE_METHOD_BEHAVIOR,
  //       MISSING_FAILURE_SEMANTICS, UNCOVERED_PHASE1_FEATURE, UNDECLARED_USED_DATA_ENTITY,
  //       MISSING_PERSISTENCE_CONTRACT y FORBIDDEN_SOURCE_CODE_IN_SPEC en campos v2.0
  //     - Proyección de expectedTestScenarios + businessConstants + uiSpecs en parcial `source`
  // ---------------------------------------------------------------------------
  {
    // 12a. Validación de completitud funcional en Fase 1
    const phase1Issues = validatePhase1ComponentsCompleteness({
      'Tasks.Core': {
        id: 'Tasks.Core',
        name: 'Core de Tareas',
        description: 'Dominio de tareas',
        dependsOn: [],
        status: 'READY',
        functionalities: [],
      },
      'Tasks.Service': {
        id: 'Tasks.Service',
        name: 'Servicio de Tareas',
        description: 'Casos de uso',
        dependsOn: ['Tasks.Core'],
        status: 'BLOCKED',
        functionalities: [
          {
            id: 'F1',
            name: 'Crear tarea',
            description: 'Valida y crea una nueva tarea.',
            validations: ['Título no vacío'],
            dataUsage: [
              { info: 'Título', howUsed: 'Se recorta y valida longitud', whyRequired: 'Identifica la tarea' },
            ],
          },
        ],
        dependencyJustifications: [],
      },
    })
    assert.equal(phase1Issues.length, 2, 'Debe detectar funcionalidades ausentes y dependencia sin justificar')
    assert.ok(phase1Issues.some((m) => m.includes('Tasks.Core') && m.includes('functionalities')))
    assert.ok(phase1Issues.some((m) => m.includes('Tasks.Service') && m.includes('dependencyJustifications')))

    // 12b. Validación determinista v2.0 en Fase 2.1 / 2.2
    const phase1Features = [
      {
        id: 'F1',
        name: 'Crear tarea',
        description: 'Valida y persiste tarea.',
        validations: ['Título 1..120 chars'],
        dataUsage: [{ info: 'Título', howUsed: 'trim + validar', whyRequired: 'Nombre visible' }],
      },
      {
        id: 'F2',
        name: 'Archivar tarea',
        description: 'Cambia estado a ARCHIVED.',
        validations: ['Solo si existe'],
        dataUsage: [{ info: 'ID', howUsed: 'Búsqueda', whyRequired: 'Localizar registro' }],
      },
    ]

    const incompleteV2Spec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Tasks.Service',
      projectId: 'tasks-app',
      projectRootDir: 'tasks-app',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: [],
      summary: { purpose: 'Gestión de tareas', approachName: 'Modular', invariants: ['Título no vacío'] },
      externalDependencies: [],
      files: [
        {
          path: 'tasks-app/src/tasks.ts',
          kind: 'source',
          layer: 'application',
          responsibility: 'Servicios de tareas',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [{ name: 'MAX_TITLE', valueOrRule: '120', purpose: 'Límite de título' }],
          exports: [
            {
              name: 'TaskRecord',
              kind: 'interface',
              dataRole: 'persistence_entity', // Sin storageContract -> WARNING MISSING_PERSISTENCE_CONTRACT
              signature: 'interface TaskRecord { id: string }',
              fields: [{ name: 'id', type: 'string', required: true, description: 'ID' }],
            },
            {
              name: 'TaskDto',
              kind: 'interface',
              // Sin dataRole -> ERROR MISSING_DATA_ROLE
              signature: 'interface TaskDto { id: string }',
              fields: [{ name: 'id', type: 'string', required: true, description: 'ID' }],
            },
            {
              name: 'TaskService',
              kind: 'class',
              dataRole: 'service_or_logic',
              signature: 'class TaskService',
              methods: [
                {
                  name: 'createTask',
                  params: [{ name: 'title', type: 'string', optional: false }],
                  returnType: 'TaskDto',
                  async: false,
                  implementsFeatures: ['F1'], // F2 queda sin cubrir -> ERROR UNCOVERED_PHASE1_FEATURE
                  purpose: 'Crea una tarea',
                  behaviorSteps: ['export const leak = 1'], // Código prohibido -> ERROR FORBIDDEN_SOURCE_CODE_IN_SPEC
                  usedDataEntities: [{ entityName: 'GhostEntity', role: 'transport_dto', usage: 'read' }], // WARNING UNDECLARED_USED_DATA_ENTITY
                  validations: ['Título no vacío'],
                  failureModes: [], // Validations sin failureModes -> ERROR MISSING_FAILURE_SEMANTICS
                  sideEffects: ['pure'],
                  mappingRules: [],
                  collaboratorCalls: [],
                },
                {
                  name: 'helper',
                  params: [],
                  returnType: 'void',
                  async: false,
                  implementsFeatures: [],
                  behaviorSteps: [], // Falta purpose/steps/features/sideEffects -> ERROR INCOMPLETE_METHOD_BEHAVIOR
                  usedDataEntities: [],
                  validations: [],
                  failureModes: [],
                  sideEffects: [],
                  mappingRules: [],
                  collaboratorCalls: [],
                },
              ],
            },
          ],
          pairedTestPath: 'tasks-app/tests/tasks.test.ts',
        },
        {
          path: 'tasks-app/tests/tasks.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas de TaskService',
          dependsOnFiles: ['tasks-app/src/tasks.ts'],
          imports: [
            {
              from: 'tasks-app/src/tasks.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Tasks.Service',
              symbols: [{ name: 'TaskService', typeOnly: false }],
            },
          ],
          exports: [],
          businessConstants: [],
          sutPath: 'tasks-app/src/tasks.ts',
          testCases: [
            {
              id: 'TC-T1',
              targetSymbol: 'TaskService.createTask',
              scenario: 'Rechaza título vacío',
              expectedOutcome: 'Lanza TaskValidationError',
              category: 'error',
            },
          ],
        },
      ],
    }

    const v2Issues = validateComponentSpecLevel1(incompleteV2Spec, {
      projectRootDir: 'tasks-app',
      expectedPhase1Features: phase1Features,
    })
    const v2Codes = new Set(v2Issues.map((i) => i.code))
    assert.ok(v2Codes.has('MISSING_DATA_ROLE'), 'Debe exigir dataRole en tipos compuestos')
    assert.ok(v2Codes.has('INCOMPLETE_METHOD_BEHAVIOR'), 'Debe exigir purpose/behaviorSteps/implementsFeatures/sideEffects')
    assert.ok(v2Codes.has('MISSING_FAILURE_SEMANTICS'), 'Debe exigir failureModes si hay validations')
    assert.ok(v2Codes.has('UNCOVERED_PHASE1_FEATURE'), 'Debe exigir cobertura 1:1 de funcionalidades Fase 1 (F2)')
    assert.ok(v2Codes.has('FORBIDDEN_SOURCE_CODE_IN_SPEC'), 'Debe detectar código fuente en behaviorSteps')
    assert.ok(v2Codes.has('UNDECLARED_USED_DATA_ENTITY'), 'Debe avisar si usedDataEntities referencia tipo no declarado')
    assert.ok(v2Codes.has('MISSING_PERSISTENCE_CONTRACT'), 'Debe avisar si persistence_entity carece de storageContract')

    // 12c. Proyección de expectedTestScenarios y businessConstants en parcial `source`
    const { partialJson: srcPartial, subagentTask: srcTask } = compilePartialFileSpecJson({
      spec: incompleteV2Spec,
      file: incompleteV2Spec.files[0],
      mode: 'create',
    })
    assert.equal(srcPartial.expectedTestScenarios.length, 1, 'El parcial source debe recibir escenarios del test emparejado')
    assert.equal(srcPartial.expectedTestScenarios[0].id, 'TC-T1')
    assert.equal(srcPartial.businessConstants.length, 1)
    assert.equal(srcTask.business_constants?.[0]?.name, 'MAX_TITLE')
    assert.ok(
      srcTask.expected_test_scenarios?.[0]?.includes('Rechaza título vacío'),
      'SubagentFileTaskInput para source debe recibir expected_test_scenarios',
    )
    console.log('✓ 12. Contratos v2.0 (Fase 1 funcional + reglas 0-LLM Fase 2.2 + proyección source Fase 2.3) verificados.')
  }

  // ---------------------------------------------------------------------------
  // 13. Regresión Prueba 42:
  //     (a) Enums NO-error (allowedValues[] de dominio/UI) excluidos de UNDECLARED_ERROR_CODE
  //     (b) Anti-regresión parcial (fichero eliminado, >50 % exports o exports referenciados,
  //         sharedConventions[] y allowedValues[] eliminados)
  // ---------------------------------------------------------------------------
  {
    const customizeSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Customize',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: [],
      summary: {
        purpose: 'Catálogo de personalización',
        approachName: 'Pure state machine',
        invariants: ['Saldo no negativo'],
        sharedConventions: [
          {
            name: 'ItemStatus',
            rule: 'Usar estados canónicos',
            canonicalValues: ['OWNED', 'LOCKED_INSUFFICIENT_CURRENCY'],
          },
        ],
      },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/customize/types.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Tipos y enums de personalización',
          dependsOnFiles: [],
          imports: [],
          exports: [
            {
              name: 'CustomizeErrorCode',
              kind: 'type',
              dataRole: 'error_type',
              signature: "type CustomizeErrorCode = 'ITEM_NOT_FOUND' | 'INSUFFICIENT_CURRENCY'",
              description: 'Códigos cerrados de error',
              allowedValues: ['ITEM_NOT_FOUND', 'INSUFFICIENT_CURRENCY'],
            },
            {
              name: 'CustomizeItemStatus',
              kind: 'type',
              dataRole: 'value_object',
              signature: "type CustomizeItemStatus = 'OWNED' | 'LOCKED_INSUFFICIENT_CURRENCY'",
              description: 'Estado visual del ítem',
              allowedValues: ['OWNED', 'LOCKED_INSUFFICIENT_CURRENCY'],
            },
            {
              name: 'CustomizeActionType',
              kind: 'type',
              dataRole: 'value_object',
              signature: "type CustomizeActionType = 'SELECT_ITEM' | 'CONFIRM_SELECTION'",
              description: 'Acciones de interfaz',
              allowedValues: ['SELECT_ITEM', 'CONFIRM_SELECTION'],
            },
          ],
          businessConstants: [],
        },
        {
          path: 'demo-app/src/customize/catalog.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Operaciones de compra y selección',
          dependsOnFiles: ['demo-app/src/customize/types.ts'],
          imports: [
            {
              from: 'demo-app/src/customize/types.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Customize',
              symbols: [
                { name: 'CustomizeErrorCode', typeOnly: true },
                { name: 'CustomizeItemStatus', typeOnly: true },
                { name: 'CustomizeActionType', typeOnly: true },
              ],
            },
          ],
          exports: [
            {
              name: 'preparePurchase',
              kind: 'function',
              dataRole: 'service_or_logic',
              signature: 'export function preparePurchase(id: string): CustomizeItemStatus',
              description: 'Prepara compra',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Preparar compra',
                behaviorSteps: ['Verificar saldo', 'Devolver estado'],
                usedDataEntities: [],
                validations: ['saldo suficiente'],
                failureModes: [
                  {
                    condition: 'saldo insuficiente',
                    mechanism: 'throw',
                    errorTypeOrCode: 'INSUFFICIENT_CURRENCY',
                  },
                ],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
            {
              name: 'commitPurchase',
              kind: 'function',
              dataRole: 'service_or_logic',
              signature: 'export function commitPurchase(id: string): void',
              description: 'Confirma compra',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Confirmar compra',
                behaviorSteps: ['Descontar saldo'],
                usedDataEntities: [],
                validations: ['pendiente'],
                failureModes: [
                  {
                    condition: 'no existe',
                    mechanism: 'throw',
                    errorTypeOrCode: 'ITEM_NOT_FOUND',
                  },
                ],
                sideEffects: ['actualiza estado'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
            {
              name: 'cancelPurchase',
              kind: 'function',
              dataRole: 'service_or_logic',
              signature: 'export function cancelPurchase(): void',
              description: 'Cancela compra',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Cancelar compra',
                behaviorSteps: ['Limpiar pendiente'],
                usedDataEntities: [],
                validations: [],
                failureModes: [],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/customize/catalog.test.ts',
        },
        {
          path: 'demo-app/tests/customize/catalog.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas de catálogo',
          dependsOnFiles: ['demo-app/src/customize/catalog.ts'],
          imports: [
            {
              from: 'demo-app/src/customize/catalog.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Customize',
              symbols: [
                { name: 'preparePurchase', typeOnly: false },
                { name: 'commitPurchase', typeOnly: false },
                { name: 'cancelPurchase', typeOnly: false },
              ],
            },
          ],
          exports: [],
          businessConstants: [],
          sutPath: 'demo-app/src/customize/catalog.ts',
          testCases: [
            {
              id: 'CC-4',
              targetSymbol: 'preparePurchase',
              scenario: 'Acción SELECT_ITEM con saldo insuficiente',
              expectedOutcome:
                'Ante SELECT_ITEM el ítem queda en estado LOCKED_INSUFFICIENT_CURRENCY y devuelve error INSUFFICIENT_CURRENCY',
              category: 'error',
            },
            {
              id: 'CC-5',
              targetSymbol: 'commitPurchase',
              scenario: 'Código inventado debe seguir fallando',
              expectedOutcome: 'Devuelve error TOTALLY_INVENTED_CODE',
              category: 'error',
            },
          ],
        },
      ],
    }

    const l1 = validateComponentSpecLevel1(customizeSpec, { projectRootDir: 'demo-app' })
    const undeclared = l1.filter((i) => i.code === 'UNDECLARED_ERROR_CODE')
    assert.equal(
      undeclared.some((i) => i.actual === 'LOCKED_INSUFFICIENT_CURRENCY' || i.actual === 'SELECT_ITEM'),
      false,
      'Los literales de enums no-error (CustomizeItemStatus, CustomizeActionType) NO deben marcarse como UNDECLARED_ERROR_CODE',
    )
    assert.equal(
      undeclared.some((i) => i.actual === 'TOTALLY_INVENTED_CODE'),
      true,
      'Un código de error realmente inexistente (TOTALLY_INVENTED_CODE) SÍ debe seguir detectándose',
    )

    // 13b. Anti-regresión parcial: perder 2/3 exports referenciados + sharedConventions + allowedValues
    const partialLossCandidate: ComponentTechnicalSpec = structuredClone(customizeSpec)
    partialLossCandidate.summary.sharedConventions = []
    partialLossCandidate.files[0].exports[0].allowedValues = []
    partialLossCandidate.files[1].exports = [partialLossCandidate.files[1].exports[0]] // borra commitPurchase y cancelPurchase
    const partialReg = validateSpecAntiRegression(customizeSpec, partialLossCandidate)
    assert.ok(
      partialReg.some((i) => i.message.includes('sharedConventions')),
      'Debe bloquear pérdida de summary.sharedConventions[]',
    )
    assert.ok(
      partialReg.some((i) => i.message.includes('allowedValues')),
      'Debe bloquear pérdida de allowedValues[] en export existente',
    )
    assert.ok(
      partialReg.some((i) => i.message.includes('commitPurchase') && i.message.includes('cancelPurchase')),
      'Debe bloquear pérdida parcial destructiva de exports referenciados por ficheros hermanos',
    )

    // 13c. Anti-regresión: borrar un fichero no-test completo
    const droppedFileCandidate: ComponentTechnicalSpec = structuredClone(customizeSpec)
    droppedFileCandidate.files = droppedFileCandidate.files.filter((f) => f.path !== 'demo-app/src/customize/types.ts')
    const droppedFileReg = validateSpecAntiRegression(customizeSpec, droppedFileCandidate)
    assert.ok(
      droppedFileReg.some((i) => i.message.includes('demo-app/src/customize/types.ts')),
      'Debe bloquear eliminación silenciosa de un fichero no-test previamente aprobado',
    )
    console.log('✓ 13. Regresión Prueba 42: exclusión de enums no-error en UNDECLARED_ERROR_CODE y anti-regresión parcial verificados.')
  }

  // ---------------------------------------------------------------------------
  // 14. Coherencia determinista de sharedConventions (INCONSISTENT_SHARED_CONVENTION):
  //     detecta contradicción literal ('wu' vs 'px') y contradicción de escala (0..1 vs 0..100)
  // ---------------------------------------------------------------------------
  {
    const contradictorySpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Coherence',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: [],
      summary: {
        purpose: 'Verificar coherencia de convenciones compartidas',
        approachName: 'Contrato único',
        invariants: ['Unidad única y escala normalizada'],
        sharedConventions: [
          {
            name: 'Unidad de mundo canónica',
            rule: 'Toda medida se expresa en la unidad canónica WORLD_UNIT.',
            canonicalValues: ['px'],
          },
          {
            name: 'Unidad de volumen',
            rule: 'masterVolume y effectsVolume se expresan en escala lineal normalizada de 0 a 1; nunca en porcentajes.',
            canonicalValues: ['0', '1'],
          },
        ],
      },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/coherence/types.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Tipos base',
          dependsOnFiles: [],
          imports: [],
          exports: [
            {
              name: 'TableDefinition',
              kind: 'interface',
              dataRole: 'value_object',
              signature: "interface TableDefinition { unit: 'wu' }",
              description: 'Definición de mesa',
              fields: [
                {
                  name: 'unit',
                  type: "'wu'",
                  required: true,
                  description: 'Etiqueta de unidad canónica del tablero',
                },
              ],
            },
          ],
          businessConstants: [
            {
              name: 'VOLUME_MIN / VOLUME_MAX',
              valueOrRule: '0..100 (enteros)',
              purpose: 'Rango permitido de volumen general',
            },
          ],
        },
      ],
    }

    const cohIssues = validateComponentSpecLevel1(contradictorySpec, { projectRootDir: 'demo-app' })
    const sharedContradictions = cohIssues.filter((i) => i.code === 'INCONSISTENT_SHARED_CONVENTION')
    assert.equal(
      sharedContradictions.some((i) => i.symbolName === 'TableDefinition.unit' && i.actual === "'wu'"),
      true,
      'Debe detectar contradicción de literal fijo ("wu" vs "px") en fields[].type frente a sharedConventions',
    )
    assert.equal(
      sharedContradictions.some((i) => i.symbolName === 'VOLUME_MIN / VOLUME_MAX'),
      true,
      'Debe detectar contradicción de escala (0..100 vs 0..1) en businessConstants frente a sharedConventions',
    )
    console.log('✓ 14. INCONSISTENT_SHARED_CONVENTION detecta contradicciones literales ("wu" vs "px") y de escala (0..1 vs 0..100).')
  }

  // ---------------------------------------------------------------------------
  // 15. Límite determinista de tamaño por fichero source (OVERSIZED_SOURCE_FILE > 24 KB)
  // ---------------------------------------------------------------------------
  {
    const longStep = 'Validar invariantes de dominio, sincronizar estado interno y propagar métricas sin mutar referencias externas. '.repeat(6)
    const makeOperation = (idx: number) => ({
      name: `executeWorkflowStep${idx}`,
      kind: 'function' as const,
      dataRole: 'service_or_logic' as const,
      signature: `executeWorkflowStep${idx}(input: StepInput): StepResult`,
      description: `Ejecuta el paso ${idx} del flujo principal del componente con trazabilidad determinista.`,
      functionBehavior: {
        implementsFeatures: ['F1'],
        purpose: `Procesar el sub-flujo ${idx} aplicando reglas de negocio y validaciones de borde.`,
        behaviorSteps: [
          `1. ${longStep}`,
          `2. ${longStep}`,
          `3. ${longStep}`,
        ],
        usedDataEntities: [{ entityName: 'StepInput', role: 'transport_dto' as const, usage: 'read' as const }],
        validations: [`Verificar precondiciones obligatorias del paso ${idx} antes de ejecutar la transición.`],
        failureModes: [
          {
            condition: `Entrada inválida en paso ${idx}`,
            mechanism: 'throw' as const,
            errorTypeOrCode: 'INVALID_STEP_INPUT',
          },
        ],
        sideEffects: ['pure' as const],
        mappingRules: [],
        collaboratorCalls: [],
      },
    })

    const oversizedSourceSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Oversized',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: [],
      summary: {
        purpose: 'Verificar límite determinista de 24 KB por fichero source',
        approachName: 'Módulos cohesivos',
        invariants: ['Todo fichero source debe mantenerse acotado'],
      },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/oversized/monolith.ts',
          kind: 'source',
          layer: 'application',
          responsibility: 'Módulo monolítico sobredimensionado intencionalmente para test.',
          dependsOnFiles: [],
          imports: [],
          exports: Array.from({ length: 14 }, (_, i) => makeOperation(i + 1)),
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/oversized/monolith.test.ts',
        },
        {
          path: 'demo-app/src/oversized/catalog.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Catálogo puramente declarativo de constantes (exento del límite de lógica).',
          dependsOnFiles: [],
          imports: [],
          exports: Array.from({ length: 60 }, (_, i) => ({
            name: `PRESET_ENTRY_${i + 1}`,
            kind: 'const' as const,
            dataRole: 'config_or_constant' as const,
            signature: `PRESET_ENTRY_${i + 1}: Readonly<PresetEntry>`,
            description: `Entrada estática de catálogo número ${i + 1}. ${longStep}`,
          })),
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/oversized/catalog.test.ts',
        },
      ],
    }

    const sizeIssues = validateComponentSpecLevel1(oversizedSourceSpec, { projectRootDir: 'demo-app' })
    const oversizedErrors = sizeIssues.filter((i) => i.code === 'OVERSIZED_SOURCE_FILE')
    assert.equal(
      oversizedErrors.length,
      1,
      'Solo el fichero source comportamental > 24 KB debe disparar OVERSIZED_SOURCE_FILE (no el catálogo puro de constantes)',
    )
    assert.equal(oversizedErrors[0].severity, 'ERROR')
    assert.equal(oversizedErrors[0].filePath, 'demo-app/src/oversized/monolith.ts')

    // Reduciendo a 3 operaciones (< 24 KB) no debe disparar el error
    const compactSpec: ComponentTechnicalSpec = structuredClone(oversizedSourceSpec)
    compactSpec.files[0].exports = compactSpec.files[0].exports.slice(0, 3)
    const compactIssues = validateComponentSpecLevel1(compactSpec, { projectRootDir: 'demo-app' })
    assert.equal(
      compactIssues.some((i) => i.code === 'OVERSIZED_SOURCE_FILE'),
      false,
      'Un fichero source por debajo de 24 KB no debe disparar OVERSIZED_SOURCE_FILE',
    )
    console.log('✓ 15. OVERSIZED_SOURCE_FILE bloquea ficheros source comportamentales > 24 KB y permite catálogos puros y módulos compactos.')
  }

  // ---------------------------------------------------------------------------
  // 16. Proyección determinista de parches de ComponentFixSpec (updatedExports /
  //     updatedImports / addedTestCases) sobre partial.spec.json y ficheros hermanos
  // ---------------------------------------------------------------------------
  {
    const baseTypoSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Typography',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: [],
      summary: {
        purpose: 'Tipografía bitmap',
        approachName: 'Contratos modulares',
        invariants: ['Medidas exactas'],
      },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/typography/types.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Tipos base',
          dependsOnFiles: [],
          imports: [],
          exports: [
            {
              name: 'GlyphRowCell',
              kind: 'interface',
              dataRole: 'value_object',
              signature: 'export interface GlyphRowCell',
              description: 'Celda de glifo',
              fields: [{ name: 'char', type: 'string', required: true, description: 'Carácter' }],
            },
            {
              name: 'PreservedType',
              kind: 'type',
              dataRole: 'value_object',
              signature: 'export type PreservedType = string',
              description: 'Tipo intacto que debe preservarse',
            },
          ],
          businessConstants: [],
        },
        {
          path: 'demo-app/src/typography/measurer.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Mide texto',
          dependsOnFiles: ['demo-app/src/typography/types.ts'],
          imports: [
            {
              from: 'demo-app/src/typography/types.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Typography',
              symbols: [{ name: 'GlyphRowCell', typeOnly: true }],
            },
          ],
          exports: [
            {
              name: 'measureRow',
              kind: 'function',
              dataRole: 'service_or_logic',
              signature: 'measureRow(cell: GlyphRowCell): number',
              description: 'Calcula baseline de celda',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Leer baselinePx de GlyphRowCell',
                behaviorSteps: ['1. Devolver cell.baselinePx'],
                usedDataEntities: [{ entityName: 'GlyphRowCell', role: 'value_object', usage: 'read' }],
                validations: [],
                failureModes: [],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/typography/measurer.test.ts',
        },
      ],
    }

    const fixSpec: ComponentFixSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Typography',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      cycleNumber: 1,
      baseSpecPath: '.localloop/demo-app/doc/fase-2-diseno-tecnico/Demo.Typography.spec.json',
      reason: 'Añadir baselinePx a GlyphRowCell manteniendo PreservedType',
      targetFiles: ['demo-app/src/typography/types.ts', 'demo-app/src/typography/measurer.ts'],
      preservedContracts: [
        { filePath: 'demo-app/src/typography/types.ts', symbolName: 'PreservedType', consumerComponentIds: [] },
      ],
      filePatches: [
        {
          filePath: 'demo-app/src/typography/types.ts',
          defects: ['GlyphRowCell carece de baselinePx'],
          changesRequired: ['Añadir campo baselinePx: number a GlyphRowCell'],
          updatedExports: [
            {
              name: 'GlyphRowCell',
              kind: 'interface',
              dataRole: 'value_object',
              signature: 'export interface GlyphRowCell',
              description: 'Celda de glifo con baselinePx',
              fields: [
                { name: 'char', type: 'string', required: true, description: 'Carácter' },
                { name: 'baselinePx', type: 'number', required: true, description: 'Línea base en px' },
              ],
            },
          ],
        },
      ],
    }

    const typesPartial = compilePartialFileSpecJson({
      spec: baseTypoSpec,
      file: baseTypoSpec.files[0],
      mode: 'fix',
      fixSpec,
    }).partialJson

    const patchedGlyphCell = typesPartial.exportsToDefine.find((e) => e.name === 'GlyphRowCell')
    assert.ok(
      patchedGlyphCell?.fields?.some((f) => f.name === 'baselinePx'),
      'compilePartialFileSpecJson debe fusionar updatedExports de fixSpec en exportsToDefine',
    )
    assert.ok(
      typesPartial.exportsToDefine.some((e) => e.name === 'PreservedType'),
      'compilePartialFileSpecJson debe preservar exports no tocados por updatedExports',
    )

    const measurerPartial = compilePartialFileSpecJson({
      spec: baseTypoSpec,
      file: baseTypoSpec.files[1],
      mode: 'fix',
      fixSpec,
    }).partialJson
    const consumedGlyphCell = measurerPartial.consumedContracts[0]?.symbols.find(
      (s) => s.name === 'GlyphRowCell',
    )
    assert.ok(
      consumedGlyphCell?.fields?.some((f) => f.name === 'baselinePx'),
      'Los ficheros hermanos también deben ver los updatedExports del fixSpec en consumedContracts',
    )
    console.log('✓ 16. Proyección determinista de updatedExports del ComponentFixSpec sobre exportsToDefine y consumedContracts verificada.')

    // 16b. Fase 2.3 durante remediación Fase 5 debe unir fixSpec.targetFiles + ficheros ausentes en disco (mode: 'create')
    clearVirtualFiles()
    const remSpec: ComponentTechnicalSpec = structuredClone(baseTypoSpec)
    remSpec.files.push({
      path: 'demo-app/src/typography/index.ts',
      kind: 'barrel',
      layer: 'domain',
      responsibility: 'Barrel del módulo',
      dependsOnFiles: ['demo-app/src/typography/types.ts', 'demo-app/src/typography/measurer.ts'],
      imports: [
        {
          from: 'demo-app/src/typography/types.ts',
          sourceType: 'internal_file',
          ownerComponentId: 'Demo.Typography',
          symbols: [{ name: 'GlyphRowCell', typeOnly: true }],
        },
        {
          from: 'demo-app/src/typography/measurer.ts',
          sourceType: 'internal_file',
          ownerComponentId: 'Demo.Typography',
          symbols: [{ name: 'measureRow', typeOnly: false }],
        },
      ],
      exports: [
        { name: 'GlyphRowCell', kind: 'interface', signature: 'export type { GlyphRowCell }' },
        { name: 'measureRow', kind: 'function', signature: 'export { measureRow }' },
      ],
      businessConstants: [],
    })
    const specPath = '.localloop/demo-app/doc/fase-2-diseno-tecnico/Demo.Typography.spec.json'
    const fixPath = '.localloop/demo-app/doc/fase-2-diseno-tecnico/Demo.Typography.fix.spec.json'
    await writeWorkspaceFileDirect(specPath, JSON.stringify(remSpec, null, 2))
    await writeWorkspaceFileDirect(fixPath, JSON.stringify(fixSpec, null, 2))
    // Solo existen en disco types.ts y measurer.ts; index.ts falta en disco
    await writeWorkspaceFileDirect('demo-app/src/typography/types.ts', 'export interface GlyphRowCell { char: string }\nexport type PreservedType = string\n')
    await writeWorkspaceFileDirect('demo-app/src/typography/measurer.ts', 'export function measureRow(): number { return 0 }\n')

    const dispatched: Array<{ path: string; mode: string }> = []
    setSubagentRunnerOverride(async ({ task }) => {
      const targetPath = task.ruta_codigo || task.ruta_test || ''
      dispatched.push({ path: targetPath, mode: task.mode || 'create' })
      if (targetPath.endsWith('types.ts')) {
        return { sourceCode: 'export interface GlyphRowCell { char: string; baselinePx: number }\nexport type PreservedType = string\n' }
      }
      if (targetPath.endsWith('measurer.ts')) {
        return { sourceCode: "import type { GlyphRowCell } from './types.ts'\nexport function measureRow(cell: GlyphRowCell): number { return cell.baselinePx }\n" }
      }
      return { sourceCode: "export type { GlyphRowCell } from './types.ts'\nexport { measureRow } from './measurer.ts'\n" }
    })
    setSubagentContractAuditorOverride(async () => ({ verdict: 'PASS', issues: [] }))
    try {
      const remState = makeState({
        activeComponentId: 'Demo.Typography',
        projects: [
          {
            projectId: 'demo-app',
            name: 'Demo App',
            rootDir: 'demo-app',
            stack: 'TypeScript',
            sourceDirectory: 'src',
            testDirectory: 'tests',
          } as any,
        ],
        componentsGraph: {
          'Demo.Typography': {
            id: 'Demo.Typography',
            name: 'Typography',
            description: 'Tipografía',
            projectId: 'demo-app',
            dependsOn: [],
            status: 'IN_BUILD',
            specFilePath: specPath,
            fixSpecFilePath: fixPath,
            files: [],
          },
        },
        phase5RemediationPlan: {
          cycleNumber: 1,
          strategy: 'replan_phase2_then_phase3',
          reason: 'Prueba de unión de targetFiles + ficheros ausentes',
          totalDefectsDetected: 1,
          affectedComponentIds: ['Demo.Typography'],
          // Intencionadamente solo menciona types.ts (omite measurer.ts del fixSpec e index.ts ausente)
          affectedFilePaths: ['demo-app/src/typography/types.ts'],
          componentTasks: {
            'Demo.Typography': {
              componentId: 'Demo.Typography',
              targetFiles: ['demo-app/src/typography/types.ts'],
              defectsSummary: 'baselinePx faltante',
              remediationInstructions: 'Añadir baselinePx',
              preferFixMode: true,
            },
          },
          createdAt: new Date().toISOString(),
        },
      })

      await node_phase2_implement_component(remState)
      const byPath = new Map(dispatched.map((d) => [d.path, d.mode]))
      assert.equal(byPath.get('demo-app/src/typography/types.ts'), 'fix', 'types.ts existente debe ir en mode: fix')
      assert.equal(
        byPath.get('demo-app/src/typography/measurer.ts'),
        'fix',
        'measurer.ts de fixSpec.targetFiles debe ejecutarse aunque faltara en phase5RemediationTask.targetFiles',
      )
      assert.equal(
        byPath.get('demo-app/src/typography/index.ts'),
        'create',
        'index.ts ausente en disco debe incluirse automáticamente en mode: create',
      )
      const persistedSpecRaw = getVirtualFile(specPath)
      assert.ok(persistedSpecRaw && persistedSpecRaw.includes('baselinePx'), 'El .spec.json en disco debe sincronizarse con updatedExports del fixSpec')
      console.log('✓ 16b. Fase 2.3 de remediación une fixSpec.targetFiles + ficheros ausentes en disco (create) y sincroniza .spec.json.')
    } finally {
      setSubagentRunnerOverride(null)
      setSubagentContractAuditorOverride(null)
    }
  }

  // ---------------------------------------------------------------------------
  // 17. Regresión Prueba 43:
  //     (a) sharedConventions de códigos de error divergentes NO deben enmascarar
  //         UNDECLARED_ERROR_CODE y deben reportar INCONSISTENT_SHARED_CONVENTION
  //     (b) validateStagedFileAgainstDraft detecta UNDECLARED_ERROR_CODE, tests
  //         desalineados y alertas inversas (source reducido frente a test ya guardado)
  //     (c) computePhase21MaxToolIterations + shouldGrantPhase21ConvergenceBonus
  // ---------------------------------------------------------------------------
  {
    const persistenceTypesFile: ComponentTechnicalSpec['files'][number] = {
      path: 'demo-app/src/persistence/persistence.types.ts',
      kind: 'types',
      layer: 'domain',
      responsibility: 'Tipos y catálogo cerrado de códigos de error de persistencia.',
      dependsOnFiles: [],
      imports: [],
      exports: [
        {
          name: 'PersistenceErrorCode',
          kind: 'type',
          dataRole: 'error_type',
          signature: "type PersistenceErrorCode = 'DB_NOT_OPEN' | 'WRITE_WHILE_READONLY' | 'VALIDATION_FAILED'",
          allowedValues: ['DB_NOT_OPEN', 'WRITE_WHILE_READONLY', 'VALIDATION_FAILED'],
          description: 'Catálogo cerrado de códigos de error de persistencia.',
        },
        {
          name: 'PersistenceError',
          kind: 'class',
          dataRole: 'error_type',
          signature: 'class PersistenceError extends Error { code: PersistenceErrorCode }',
          fields: [{ name: 'code', type: 'PersistenceErrorCode', required: true, description: 'Código de error.' }],
          description: 'Excepción tipada de persistencia.',
        },
      ],
      businessConstants: [],
    }

    const writeTxFile: ComponentTechnicalSpec['files'][number] = {
      path: 'demo-app/src/persistence/write-transaction.ts',
      kind: 'source',
      layer: 'application',
      responsibility: 'Ejecuta transacciones atómicas validando modo de escritura.',
      dependsOnFiles: ['demo-app/src/persistence/persistence.types.ts'],
      imports: [
        {
          from: 'demo-app/src/persistence/persistence.types.ts',
          sourceType: 'internal_file',
          ownerComponentId: 'Demo.Persistence',
          symbols: [
            { name: 'PersistenceError', typeOnly: false },
            { name: 'PersistenceErrorCode', typeOnly: true },
          ],
        },
      ],
      exports: [
        {
          name: 'assertWritable',
          kind: 'function',
          dataRole: 'service_or_logic',
          signature: 'assertWritable(readOnly: boolean): void',
          description: 'Verifica que la persistencia acepta escrituras.',
          functionBehavior: {
            implementsFeatures: ['F1'],
            purpose: 'Bloquear escritura en modo solo lectura.',
            behaviorSteps: ['1. Comprobar estado', '2. Lanzar error si es solo lectura'],
            usedDataEntities: [{ entityName: 'PersistenceError', role: 'error_type', usage: 'validate' }],
            validations: ['Si readOnly es true, rechazar'],
            failureModes: [
              {
                condition: 'Modo solo lectura activo',
                mechanism: 'throw',
                errorTypeOrCode: "PersistenceError('READ_ONLY_MODE')",
              },
            ],
            sideEffects: ['none'],
            mappingRules: [],
            collaboratorCalls: [],
          },
        },
      ],
      businessConstants: [],
      pairedTestPath: 'demo-app/tests/persistence/write-transaction.test.ts',
    }

    const writeTxTestFile: ComponentTechnicalSpec['files'][number] = {
      path: 'demo-app/tests/persistence/write-transaction.test.ts',
      kind: 'test',
      layer: 'test',
      responsibility: 'Pruebas unitarias de write-transaction.',
      dependsOnFiles: ['demo-app/src/persistence/write-transaction.ts'],
      imports: [
        {
          from: 'demo-app/src/persistence/write-transaction.ts',
          sourceType: 'internal_file',
          ownerComponentId: 'Demo.Persistence',
          symbols: [{ name: 'assertWritable', typeOnly: false }],
        },
      ],
      exports: [],
      businessConstants: [],
      sutPath: 'demo-app/src/persistence/write-transaction.ts',
      testCases: [
        {
          id: 'WT-1',
          targetSymbol: 'assertWritable',
          scenario: 'Rechaza escritura en solo lectura',
          expectedOutcome: 'Lanza PersistenceError',
          category: 'nominal',
        },
      ],
    }

    // 17a: sharedConventions con códigos divergentes NO debe enmascarar UNDECLARED_ERROR_CODE
    const maskedSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Persistence',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'MODULAR_MONOLITH',
      dependsOnComponents: ['Demo.PlatformCore'],
      summary: {
        purpose: 'Capa de persistencia local',
        approachName: 'Adaptador modular',
        invariants: ['Solo códigos cerrados de PersistenceErrorCode'],
        sharedConventions: [
          {
            name: 'Códigos de error de persistencia',
            rule: 'Toda falla usa PersistenceError con un código del catálogo cerrado.',
            canonicalValues: ['DB_NOT_OPEN', 'READ_ONLY_MODE', 'DOMAIN_VALIDATION_FAILED'],
          },
          {
            name: 'Zonas de datos',
            rule: 'Zonas canónicas de notificación.',
            canonicalValues: ['BOARDS_ZONE', 'NOTES_ZONE'],
          },
        ],
      },
      externalDependencies: [],
      files: [persistenceTypesFile, writeTxFile, writeTxTestFile],
    }

    const maskedIssues = validateComponentSpecLevel1(maskedSpec, { projectRootDir: 'demo-app' })
    assert.ok(
      maskedIssues.some(
        (i) =>
          i.code === 'UNDECLARED_ERROR_CODE' &&
          i.filePath === 'demo-app/src/persistence/write-transaction.ts' &&
          i.actual === 'READ_ONLY_MODE',
      ),
      'READ_ONLY_MODE debe reportarse como UNDECLARED_ERROR_CODE aunque figure en una sharedConvention de códigos de error divergente',
    )
    assert.ok(
      maskedIssues.some(
        (i) =>
          i.code === 'INCONSISTENT_SHARED_CONVENTION' &&
          i.symbolName === 'Códigos de error de persistencia',
      ),
      'Una sharedConvention de códigos de error divergente del tipo cerrado debe reportar INCONSISTENT_SHARED_CONVENTION',
    )
    const errCat = collectClosedErrorCatalogFromFiles(maskedSpec.files, maskedSpec.summary.sharedConventions)
    assert.equal(errCat.knownNonErrorIdentifiers.has('BOARDS_ZONE'), true, 'Convenciones no-error siguen protegidas')
    assert.equal(errCat.knownNonErrorIdentifiers.has('READ_ONLY_MODE'), false, 'Convenciones de error NO se añaden a knownNonErrorIdentifiers')

    // 17b: validateStagedFileAgainstDraft — detección temprana directa e inversa
    const earlyErrCheck = validateStagedFileAgainstDraft({
      componentId: 'Demo.Persistence',
      file: writeTxFile,
      stagedFiles: [persistenceTypesFile],
      dependsOnComponents: ['Demo.PlatformCore'],
      projectRootDir: 'demo-app',
    })
    assert.ok(
      earlyErrCheck.blockingErrors.some((e) => e.includes('UNDECLARED_ERROR_CODE') && e.includes('READ_ONLY_MODE')),
      'validateStagedFileAgainstDraft debe bloquear UNDECLARED_ERROR_CODE en el momento del upsert',
    )
    assert.deepEqual(
      earlyErrCheck.errorCatalog?.codes,
      ['DB_NOT_OPEN', 'WRITE_WHILE_READONLY', 'VALIDATION_FAILED'],
      'Debe exponer el catálogo cerrado ya registrado',
    )

    // Detección inversa: backup-coordinator.test.ts ya en borrador, se guarda backup-coordinator.ts más compacto sin listBackups
    const orphanTestFile: ComponentTechnicalSpec['files'][number] = {
      path: 'demo-app/tests/persistence/backup-coordinator.test.ts',
      kind: 'test',
      layer: 'test',
      responsibility: 'Pruebas de respaldo.',
      dependsOnFiles: ['demo-app/src/persistence/backup-coordinator.ts'],
      imports: [
        {
          from: 'demo-app/src/persistence/backup-coordinator.ts',
          sourceType: 'internal_file',
          ownerComponentId: 'Demo.Persistence',
          symbols: [
            { name: 'createBackup', typeOnly: false },
            { name: 'listBackups', typeOnly: false },
          ],
        },
      ],
      exports: [],
      businessConstants: [],
      sutPath: 'demo-app/src/persistence/backup-coordinator.ts',
      testCases: [
        {
          id: 'BC-1',
          targetSymbol: 'createBackup',
          scenario: 'Crea respaldo',
          expectedOutcome: 'Devuelve resumen',
          category: 'nominal',
        },
        {
          id: 'BC-2',
          targetSymbol: 'listBackups',
          scenario: 'Lista respaldos',
          expectedOutcome: 'Devuelve lista',
          category: 'nominal',
        },
      ],
    }
    const slimmerSourceFile: ComponentTechnicalSpec['files'][number] = {
      path: 'demo-app/src/persistence/backup-coordinator.ts',
      kind: 'source',
      layer: 'application',
      responsibility: 'Coordina creación y poda de respaldos.',
      dependsOnFiles: [],
      imports: [],
      exports: [
        {
          name: 'createBackup',
          kind: 'function',
          dataRole: 'service_or_logic',
          signature: 'createBackup(): Promise<void>',
          description: 'Crea un respaldo.',
          functionBehavior: {
            implementsFeatures: ['F4'],
            purpose: 'Crear respaldo local.',
            behaviorSteps: ['1. Capturar instantánea', '2. Guardar respaldo'],
            usedDataEntities: [],
            validations: [],
            failureModes: [],
            sideEffects: ['writes_storage'],
            mappingRules: [],
            collaboratorCalls: [],
          },
        },
      ],
      businessConstants: [],
      pairedTestPath: 'demo-app/tests/persistence/backup-coordinator.test.ts',
    }

    const reverseCheck = validateStagedFileAgainstDraft({
      componentId: 'Demo.Persistence',
      file: slimmerSourceFile,
      stagedFiles: [orphanTestFile],
      dependsOnComponents: [],
      projectRootDir: 'demo-app',
    })
    assert.equal(reverseCheck.blockingErrors.length, 0, 'Guardar el source compacto no debe quedar atrapado por el test obsoleto')
    assert.ok(
      reverseCheck.coherenceAlerts.some(
        (a) => a.includes('SIBLING_ALIGNMENT_REQUIRED') && a.includes('listBackups') && a.includes('backup-coordinator.test.ts'),
      ),
      'Debe emitir alerta temprana de desalineación del test hermano para parchearlo antes de finalize',
    )

    // Detección directa: subir un test que referencia símbolos inexistentes cuando el source ya está en borrador -> blockingError
    const forwardTestCheck = validateStagedFileAgainstDraft({
      componentId: 'Demo.Persistence',
      file: orphanTestFile,
      stagedFiles: [slimmerSourceFile],
      dependsOnComponents: [],
      projectRootDir: 'demo-app',
    })
    assert.ok(
      forwardTestCheck.blockingErrors.some((e) => e.includes('MISSING_EXPORTED_SYMBOL') && e.includes('listBackups')),
      'Subir un test contra un source ya guardado sin ese export debe bloquearse inmediatamente',
    )
    assert.ok(
      forwardTestCheck.blockingErrors.some((e) => e.includes('TEST_TARGET_SYMBOL_NOT_EXPORTED') && e.includes('BC-2')),
      'Subir un test con targetSymbol inexistente contra un source ya guardado debe bloquearse inmediatamente',
    )

    // 17c: Presupuesto dinámico y bono de convergencia
    assert.equal(computePhase21MaxToolIterations(2, false), 20)
    assert.equal(computePhase21MaxToolIterations(6, false), 28)
    assert.equal(computePhase21MaxToolIterations(10, false), 30)
    assert.equal(computePhase21MaxToolIterations(6, true), 8)
    assert.equal(computePhase21MaxToolIterations(6, true, 3), 10)
    assert.equal(computePhase21MaxToolIterations(6, true, 9), 18)

    assert.equal(
      shouldGrantPhase21ConvergenceBonus({
        isPhase5Remediation: false,
        bonusAlreadyUsed: false,
        prevBlockingErrorCount: 13,
        currentBlockingErrorCount: 9,
        currentAffectedFilesCount: 1,
        hasUncoveredPhase1Features: false,
        hasZodValidSpec: true,
      }),
      true,
      'Debe conceder +1 intento de convergencia cuando todas las F1..Fn están cubiertas y solo queda 1 fichero con error',
    )
    assert.equal(
      shouldGrantPhase21ConvergenceBonus({
        isPhase5Remediation: false,
        bonusAlreadyUsed: false,
        prevBlockingErrorCount: 13,
        currentBlockingErrorCount: 13,
        currentAffectedFilesCount: 4,
        hasUncoveredPhase1Features: true,
        hasZodValidSpec: true,
      }),
      false,
      'NO debe conceder bono si siguen faltando funcionalidades de Fase 1',
    )
    assert.equal(
      shouldGrantPhase21ConvergenceBonus({
        isPhase5Remediation: false,
        bonusAlreadyUsed: true,
        prevBlockingErrorCount: 9,
        currentBlockingErrorCount: 3,
        currentAffectedFilesCount: 1,
        hasUncoveredPhase1Features: false,
        hasZodValidSpec: true,
      }),
      false,
      'NO debe conceder más de un intento bonus',
    )
    console.log('✓ 17. Regresión Prueba 43: no enmascaramiento de error codes, coherencia temprana bidireccional en upsert y bono de convergencia verificados.')
  }

  // ---------------------------------------------------------------------------
  // 18. Regresión Prueba 43 (Remediación Fase 5 -> Fase 2.1/2.2):
  //     - sanitizeAndEnrichFixSpecPreservedContracts elimina prosa, rutas fantasma
  //       de Fase 1 y normaliza kinds estructurales compatibles (type <-> interface)
  //       enriqueciendo automáticamente los contratos consumidos reales.
  //     - validateFixSpecAgainstBaseSpec rechaza en Fase 2.1 rutas fantasma en
  //       targetFiles/filePatches que no existen en baseSpec.files.
  //     - validateGlobalSpecsCoherence no emite falsos positivos FIX_BROKEN_PRESERVED_CONTRACT
  //       pero sigue bloqueando si realmente se elimina un símbolo consumido por otro componente.
  // ---------------------------------------------------------------------------
  {
    const domainRulesSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'WorkBoardApp.DomainRules',
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: [],
      summary: { purpose: 'Reglas de dominio puras', approachName: 'Functional Core', invariants: [] },
      externalDependencies: [],
      files: [
        {
          path: 'work-board-app/src/domain/types.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Tipos base del tablero.',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [],
          exports: [
            {
              name: 'ValidationIssue',
              kind: 'type',
              dataRole: 'value_object',
              description: 'Incidencia de validación.',
              signature: 'type ValidationIssue = { code: string; message: string }',
              fields: [
                { name: 'code', type: 'string', required: true, description: 'Código de error' },
                { name: 'message', type: 'string', required: true, description: 'Mensaje' },
              ],
            },
            {
              name: 'Board',
              kind: 'type',
              dataRole: 'domain_entity',
              description: 'Entidad de tablero.',
              signature: 'type Board = { id: string; name: string }',
              fields: [
                { name: 'id', type: 'string', required: true, description: 'Identificador' },
                { name: 'name', type: 'string', required: true, description: 'Nombre' },
              ],
            },
          ],
        },
        {
          path: 'work-board-app/src/domain/validator.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Valida tableros.',
          dependsOnFiles: ['work-board-app/src/domain/types.ts'],
          imports: [
            {
              from: 'work-board-app/src/domain/types.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'WorkBoardApp.DomainRules',
              symbols: [
                { name: 'Board', typeOnly: true },
                { name: 'ValidationIssue', typeOnly: true },
              ],
            },
          ],
          businessConstants: [],
          exports: [
            {
              name: 'validateBoard',
              kind: 'function',
              dataRole: 'service_or_logic',
              description: 'Valida un tablero.',
              signature: 'validateBoard(board: Board): ValidationIssue[]',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Comprobar invariantes del tablero.',
                behaviorSteps: ['1. Validar nombre no vacío'],
                usedDataEntities: [{ entityName: 'Board', role: 'domain_entity', usage: 'input' }],
                validations: ['name.trim().length > 0'],
                failureModes: [],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
        },
      ],
    }

    const persistenceSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'WorkBoardApp.Persistence',
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: ['WorkBoardApp.DomainRules'],
      summary: { purpose: 'Persistencia local', approachName: 'Adapter', invariants: [] },
      externalDependencies: [],
      files: [
        {
          path: 'work-board-app/src/persistence/storage.ts',
          kind: 'source',
          layer: 'infrastructure',
          responsibility: 'Guarda tableros validados.',
          dependsOnFiles: [
            'work-board-app/src/domain/types.ts',
            'work-board-app/src/domain/validator.ts',
          ],
          imports: [
            {
              from: 'work-board-app/src/domain/types.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'WorkBoardApp.DomainRules',
              symbols: [{ name: 'Board', typeOnly: true }],
            },
            {
              from: 'work-board-app/src/domain/validator.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'WorkBoardApp.DomainRules',
              symbols: [{ name: 'validateBoard', typeOnly: false }],
            },
          ],
          businessConstants: [],
          exports: [
            {
              name: 'saveBoard',
              kind: 'function',
              dataRole: 'service_or_logic',
              description: 'Persiste el tablero.',
              signature: 'saveBoard(board: Board): void',
              functionBehavior: {
                implementsFeatures: ['F2'],
                purpose: 'Guardar tablero.',
                behaviorSteps: ['1. Validar con validateBoard', '2. Guardar en almacenamiento'],
                usedDataEntities: [{ entityName: 'Board', role: 'domain_entity', usage: 'input' }],
                validations: [],
                failureModes: [],
                sideEffects: ['writes_storage'],
                mappingRules: [],
                collaboratorCalls: [{ target: 'validateBoard', purpose: 'Validar antes de guardar' }],
              },
            },
          ],
        },
      ],
    }

    const domainFixSpec: ComponentFixSpec = {
      schemaVersion: '2.0-fix',
      componentId: 'WorkBoardApp.DomainRules',
      baseSpecPath: '.localloop/work-board-app/doc/fase-2-diseno-tecnico/WorkBoardApp.DomainRules.spec.json',
      remediationCycle: 1,
      rootCauseSummary: 'Ajustar mensaje de validación en validateBoard.',
      targetFiles: ['work-board-app/src/domain/validator.ts'],
      preservedContracts: [
        {
          filePath: 'work-board-app/src/domain/types.ts',
          symbolName: 'ValidationIssue',
          kind: 'interface', // Discrepancia estructural con 'type' en baseSpec
          consumerComponentIds: [],
        },
        {
          filePath: 'work-board-app/src/domain/index.ts',
          symbolName: 'barrel WorkBoardApp.DomainRules', // Prosa no-identificador
          kind: 'module',
          consumerComponentIds: [],
        },
      ],
      filePatches: [
        {
          filePath: 'work-board-app/src/domain/validator.ts',
          defectSummary: 'Mensaje de validación incompleto.',
          behaviorChanges: ['Incluir código de error en el mensaje devuelto.'],
        },
      ],
      addedInvariants: ['ValidationIssue siempre incluye código no vacío.'],
    }

    const persistenceGhostFixSpec: ComponentFixSpec = {
      schemaVersion: '2.0-fix',
      componentId: 'WorkBoardApp.Persistence',
      baseSpecPath: '.localloop/work-board-app/doc/fase-2-diseno-tecnico/WorkBoardApp.Persistence.spec.json',
      remediationCycle: 1,
      rootCauseSummary: 'Corregir guardado.',
      targetFiles: ['work-board-app/src/WorkBoardApp.Persistence.ts'], // Ruta fantasma de Fase 1
      preservedContracts: [
        {
          filePath: 'work-board-app/src/WorkBoardApp.Persistence.ts',
          symbolName: 'IWorkBoardAppPersistenceService',
          kind: 'interface',
          consumerComponentIds: [],
        },
      ],
      filePatches: [
        {
          filePath: 'work-board-app/src/WorkBoardApp.Persistence.ts',
          defectSummary: 'Defecto sobre ruta fantasma.',
          behaviorChanges: ['Ajustar método execute.'],
        },
      ],
      addedInvariants: [],
    }

    // 18a. validateFixSpecAgainstBaseSpec rechaza rutas fantasma y acepta rutas reales
    const ghostTargetCheck = validateFixSpecAgainstBaseSpec({
      fixSpec: persistenceGhostFixSpec,
      baseSpec: persistenceSpec,
    })
    assert.equal(ghostTargetCheck.ok, false)
    assert.ok(
      ghostTargetCheck.errors.some(
        (e) =>
          e.includes('INVALID_FIX_TARGET_FILE') &&
          e.includes('work-board-app/src/WorkBoardApp.Persistence.ts') &&
          e.includes('work-board-app/src/persistence/storage.ts'),
      ),
      'validateFixSpecAgainstBaseSpec debe rechazar rutas fantasma y mostrar rutas reales del baseSpec',
    )
    const validTargetCheck = validateFixSpecAgainstBaseSpec({
      fixSpec: domainFixSpec,
      baseSpec: domainRulesSpec,
    })
    assert.equal(validTargetCheck.ok, true)
    assert.equal(validTargetCheck.errors.length, 0, 'validateFixSpecAgainstBaseSpec debe aceptar targetFiles existentes en baseSpec')

    // 18b. sanitizeAndEnrichFixSpecPreservedContracts depura prosa, rutas fantasma, normaliza kind y enriquece consumidores reales
    const sanitizedDomain = sanitizeAndEnrichFixSpecPreservedContracts({
      fixSpec: domainFixSpec,
      baseSpec: domainRulesSpec,
      allSpecsByComponent: {
        'WorkBoardApp.DomainRules': domainRulesSpec,
        'WorkBoardApp.Persistence': persistenceSpec,
      },
      preserveExistingNonGhostEntries: true,
    })
    assert.ok(
      !sanitizedDomain.fixSpec.preservedContracts.some((c) => c.symbolName.includes(' ')),
      'Debe eliminar entradas de prosa como "barrel WorkBoardApp.DomainRules"',
    )
    const normalizedIssue = sanitizedDomain.fixSpec.preservedContracts.find(
      (c) => c.symbolName === 'ValidationIssue',
    )
    assert.equal(normalizedIssue?.kind, 'type', 'Debe normalizar kind interface -> type según el baseSpec')
    assert.ok(
      sanitizedDomain.fixSpec.preservedContracts.some(
        (c) =>
          c.symbolName === 'validateBoard' &&
          c.consumerComponentIds.includes('WorkBoardApp.Persistence'),
      ),
      'Debe enriquecer automáticamente preservedContracts con los símbolos realmente consumidos por otros componentes',
    )

    const sanitizedPersistence = sanitizeAndEnrichFixSpecPreservedContracts({
      fixSpec: persistenceGhostFixSpec,
      baseSpec: persistenceSpec,
      allSpecsByComponent: {
        'WorkBoardApp.DomainRules': domainRulesSpec,
        'WorkBoardApp.Persistence': persistenceSpec,
      },
      preserveExistingNonGhostEntries: true,
    })
    assert.equal(
      sanitizedPersistence.fixSpec.preservedContracts.length,
      0,
      'Debe descartar rutas fantasma de Fase 1 que no existen en baseSpec ni son consumidas por terceros',
    )

    // 18c. validateGlobalSpecsCoherence: sin falsos positivos tras saneamiento, pero SÍ bloquea si falta un símbolo consumido real
    const globalOk = validateGlobalSpecsCoherence({
      specsByComponent: {
        'WorkBoardApp.DomainRules': domainRulesSpec,
        'WorkBoardApp.Persistence': persistenceSpec,
      },
      fixSpecsByComponent: {
        'WorkBoardApp.DomainRules': domainFixSpec,
        'WorkBoardApp.Persistence': {
          ...persistenceGhostFixSpec,
          targetFiles: ['work-board-app/src/persistence/storage.ts'],
          filePatches: [
            {
              filePath: 'work-board-app/src/persistence/storage.ts',
              defectSummary: 'Corregir guardado.',
              behaviorChanges: ['Guardar estado actualizado.'],
            },
          ],
        },
      },
      componentsGraph: {
        'WorkBoardApp.DomainRules': {
          id: 'WorkBoardApp.DomainRules',
          projectId: 'work-board-app',
          dependencies: [],
          targetPath: 'work-board-app/src/domain/types.ts',
        },
        'WorkBoardApp.Persistence': {
          id: 'WorkBoardApp.Persistence',
          projectId: 'work-board-app',
          dependencies: ['WorkBoardApp.DomainRules'],
          targetPath: 'work-board-app/src/persistence/storage.ts',
        },
      },
    })
    assert.equal(
      globalOk.issues.filter((e) => e.code === 'FIX_BROKEN_PRESERVED_CONTRACT').length,
      0,
      'No debe emitir falsos positivos FIX_BROKEN_PRESERVED_CONTRACT por type/interface, prosa ni rutas fantasma',
    )

    // Ruptura real A: si updatedExports cambia incompatiblemente el kind de validateBoard (function -> type),
    // debe detectarse como FIX_BROKEN_PRESERVED_CONTRACT sobre el contrato enriquecido desde baseSpec
    const brokenKindFixSpec: ComponentFixSpec = {
      ...domainFixSpec,
      filePatches: [
        {
          filePath: 'work-board-app/src/domain/validator.ts',
          defectSummary: 'Cambiar erróneamente kind de validateBoard a type.',
          behaviorChanges: ['Cambiar símbolo a tipo puro.'],
          updatedExports: [
            {
              name: 'validateBoard',
              kind: 'type',
              dataRole: 'value_object',
              description: 'Símbolo convertido erróneamente en tipo.',
              signature: 'type validateBoard = ValidationIssue[]',
              fields: [],
            },
          ],
        },
      ],
    }
    const globalBrokenKind = validateGlobalSpecsCoherence({
      specsByComponent: {
        'WorkBoardApp.DomainRules': domainRulesSpec,
        'WorkBoardApp.Persistence': persistenceSpec,
      },
      fixSpecsByComponent: {
        'WorkBoardApp.DomainRules': brokenKindFixSpec,
      },
      componentsGraph: {
        'WorkBoardApp.DomainRules': {
          id: 'WorkBoardApp.DomainRules',
          projectId: 'work-board-app',
          dependencies: [],
          targetPath: 'work-board-app/src/domain/types.ts',
        },
        'WorkBoardApp.Persistence': {
          id: 'WorkBoardApp.Persistence',
          projectId: 'work-board-app',
          dependencies: ['WorkBoardApp.DomainRules'],
          targetPath: 'work-board-app/src/persistence/storage.ts',
        },
      },
    })
    assert.ok(
      globalBrokenKind.issues.some(
        (e) =>
          e.code === 'FIX_BROKEN_PRESERVED_CONTRACT' &&
          e.message.includes('validateBoard'),
      ),
      'Debe bloquear con FIX_BROKEN_PRESERVED_CONTRACT si updatedExports cambia incompatiblemente el kind de un símbolo consumido',
    )

    // Ruptura real B: si activeSpec eliminó validateBoard mientras WorkBoardApp.Persistence sigue consumiéndolo
    const domainSpecMissingValidateBoard: ComponentTechnicalSpec = {
      ...domainRulesSpec,
      files: domainRulesSpec.files.map((f) =>
        f.path.endsWith('validator.ts') ? { ...f, exports: [] } : f,
      ),
    }
    const globalMissingConsumed = validateGlobalSpecsCoherence({
      specsByComponent: {
        'WorkBoardApp.DomainRules': domainSpecMissingValidateBoard,
        'WorkBoardApp.Persistence': persistenceSpec,
      },
      fixSpecsByComponent: {
        'WorkBoardApp.DomainRules': domainFixSpec,
      },
      componentsGraph: {
        'WorkBoardApp.DomainRules': {
          id: 'WorkBoardApp.DomainRules',
          projectId: 'work-board-app',
          dependencies: [],
          targetPath: 'work-board-app/src/domain/types.ts',
        },
        'WorkBoardApp.Persistence': {
          id: 'WorkBoardApp.Persistence',
          projectId: 'work-board-app',
          dependencies: ['WorkBoardApp.DomainRules'],
          targetPath: 'work-board-app/src/persistence/storage.ts',
        },
      },
    })
    assert.ok(
      globalMissingConsumed.issues.some(
        (e) =>
          e.code === 'FIX_BROKEN_PRESERVED_CONTRACT' &&
          e.message.includes('validateBoard'),
      ),
      'Debe bloquear con FIX_BROKEN_PRESERVED_CONTRACT si falta un símbolo realmente consumido por otro componente',
    )
    console.log('✓ 18. Regresión Prueba 43 (Remediación Fase 5 -> 2.1/2.2): saneamiento preservedContracts, validación targetFiles y detección de rotura real verificados.')
  }

  // ---------------------------------------------------------------------------
  // 19. Regresión Prueba 43 (Fase 2.1/2.3 calidad de código y pruebas):
  //     - INCOMPLETE_INTERFACE_IMPLEMENTATION bloquea clases que omiten métodos de su interfaz
  //     - INCONSISTENT_ENUM_CATALOG_CONSTANT bloquea contradicciones tipo unión <-> constante catálogo
  //     - compilePartialFileSpecJson propaga fields[] de constantes tipadas a través de barrels hacia tests
  // ---------------------------------------------------------------------------
  {
    const mkMethod = (name: string) => ({
      name,
      params: [],
      returnType: 'void',
      async: false,
      implementsFeatures: ['F1'],
      purpose: `Ejecuta ${name}.`,
      behaviorSteps: [`1. Ejecutar ${name}`],
      usedDataEntities: [],
      validations: [],
      failureModes: [],
      sideEffects: ['pure' as const],
      mappingRules: [],
      collaboratorCalls: [],
    })

    // 19a. INCOMPLETE_INTERFACE_IMPLEMENTATION (caso PlatformCoreService sin listItems/getSnapshot)
    const incompleteImplSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.PlatformCore',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: [],
      summary: { purpose: 'Plataforma', approachName: 'Adapter', invariants: ['Estado consistente'] },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/platform/ports.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Puertos de plataforma.',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [],
          exports: [
            {
              name: 'IPlatformCoreService',
              kind: 'type',
              dataRole: 'service_or_logic',
              description: 'Contrato de plataforma.',
              signature: 'type IPlatformCoreService = { execute: () => void; listItems: () => string[]; getSnapshot: () => object }',
              fields: [
                { name: 'execute', type: '() => void', required: true, description: 'Ejecuta comando' },
                { name: 'listItems', type: '() => string[]', required: true, description: 'Lista avisos' },
                { name: 'getSnapshot', type: '() => object', required: true, description: 'Instantánea' },
              ],
            },
          ],
        },
        {
          path: 'demo-app/src/platform/PlatformCoreService.ts',
          kind: 'source',
          layer: 'application',
          responsibility: 'Implementación del servicio.',
          dependsOnFiles: ['demo-app/src/platform/ports.ts'],
          imports: [
            {
              from: 'demo-app/src/platform/ports.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.PlatformCore',
              symbols: [{ name: 'IPlatformCoreService', typeOnly: true }],
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/platform/PlatformCoreService.test.ts',
          exports: [
            {
              name: 'PlatformCoreService',
              kind: 'class',
              dataRole: 'service_or_logic',
              description: 'Servicio principal.',
              signature: 'export class PlatformCoreService implements IPlatformCoreService',
              methods: [mkMethod('execute')],
            },
          ],
        },
        {
          path: 'demo-app/tests/platform/PlatformCoreService.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Tests del servicio.',
          dependsOnFiles: ['demo-app/src/platform/PlatformCoreService.ts'],
          imports: [
            {
              from: 'demo-app/src/platform/PlatformCoreService.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.PlatformCore',
              symbols: [{ name: 'PlatformCoreService', typeOnly: false }],
            },
          ],
          businessConstants: [],
          exports: [],
          sutPath: 'demo-app/src/platform/PlatformCoreService.ts',
          testCases: [
            {
              id: 'PC-1',
              targetSymbol: 'PlatformCoreService.execute',
              scenario: 'Ejecuta',
              expectedOutcome: 'OK',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const implIssues = validateComponentSpecLevel1(incompleteImplSpec, { projectRootDir: 'demo-app' })
    assert.ok(
      implIssues.some(
        (i) =>
          i.code === 'INCOMPLETE_INTERFACE_IMPLEMENTATION' &&
          i.message.includes('listItems') &&
          i.message.includes('getSnapshot'),
      ),
      'Debe bloquear con INCOMPLETE_INTERFACE_IMPLEMENTATION cuando una clase omite métodos de su interfaz',
    )

    // Al añadir listItems y getSnapshot, desaparece el error
    incompleteImplSpec.files[1].exports[0].methods!.push(mkMethod('listItems'), mkMethod('getSnapshot'))
    const implIssuesFixed = validateComponentSpecLevel1(incompleteImplSpec, { projectRootDir: 'demo-app' })
    assert.equal(
      implIssuesFixed.filter((i) => i.code === 'INCOMPLETE_INTERFACE_IMPLEMENTATION').length,
      0,
      'Con todos los métodos de la interfaz declarados, no debe emitir INCOMPLETE_INTERFACE_IMPLEMENTATION',
    )

    // 19b. INCONSISTENT_ENUM_CATALOG_CONSTANT (casos LinkKind <-> LINK_KINDS y CardPriority <-> CARD_PRIORITIES)
    const inconsistentCatalogSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.DomainRules',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: [],
      summary: { purpose: 'Reglas de dominio', approachName: 'Pure', invariants: ['Catálogos cerrados'] },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/domain/types.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Tipos cerrados.',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [],
          exports: [
            {
              name: 'LinkKind',
              kind: 'type',
              dataRole: 'value_object',
              description: 'Tipos de enlace.',
              signature: "export type LinkKind = 'related' | 'blocks' | 'blockedBy' | 'parent' | 'child' | 'reference'",
              allowedValues: ['related', 'blocks', 'blockedBy', 'parent', 'child', 'reference'],
            },
            {
              name: 'CardPriority',
              kind: 'type',
              dataRole: 'value_object',
              description: 'Prioridades.',
              signature: "export type CardPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent'",
              allowedValues: ['none', 'low', 'medium', 'high', 'urgent'],
            },
          ],
        },
        {
          path: 'demo-app/src/domain/constants.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Constantes de catálogo.',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [],
          exports: [
            {
              name: 'LINK_KINDS',
              kind: 'const',
              dataRole: 'config_or_constant',
              description: 'Lista de enlaces.',
              signature: "export const LINK_KINDS: readonly ['related', 'blocks', 'copies-to', 'references']",
            },
            {
              name: 'CARD_PRIORITIES',
              kind: 'const',
              dataRole: 'config_or_constant',
              description: 'Lista de prioridades.',
              signature: "export const CARD_PRIORITIES: readonly ['low', 'medium', 'high', 'urgent']",
            },
          ],
        },
      ],
    }

    const catalogIssues = validateComponentSpecLevel1(inconsistentCatalogSpec, { projectRootDir: 'demo-app' })
    const catErrs = catalogIssues.filter((i) => i.code === 'INCONSISTENT_ENUM_CATALOG_CONSTANT')
    assert.equal(
      catErrs.length,
      2,
      `Debe detectar contradicción tanto en LINK_KINDS como en CARD_PRIORITIES (detectados: ${catErrs.length})`,
    )

    // Al alinear ambos catálogos, desaparecen los errores
    inconsistentCatalogSpec.files[1].exports[0].signature =
      "export const LINK_KINDS: readonly ['related', 'blocks', 'blockedBy', 'parent', 'child', 'reference']"
    inconsistentCatalogSpec.files[1].exports[1].signature =
      "export const CARD_PRIORITIES: readonly ['none', 'low', 'medium', 'high', 'urgent']"
    const catalogIssuesFixed = validateComponentSpecLevel1(inconsistentCatalogSpec, { projectRootDir: 'demo-app' })
    assert.equal(
      catalogIssuesFixed.filter((i) => i.code === 'INCONSISTENT_ENUM_CATALOG_CONSTANT').length,
      0,
      'Con catálogos alineados no debe emitir INCONSISTENT_ENUM_CATALOG_CONSTANT',
    )

    // 19c. Propagación de claves reales (`fields[]`) de constantes tipadas a través de un barrel hacia tests
    const barrelTokensSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.DesignTokens',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: [],
      summary: { purpose: 'Tokens visuales', approachName: 'Static Tokens', invariants: ['WCAG AA'] },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/tokens/palette.ts',
          kind: 'types',
          layer: 'presentation',
          responsibility: 'Paleta de colores.',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [],
          exports: [
            {
              name: 'CvColorBaseTokens',
              kind: 'interface',
              dataRole: 'config_or_constant',
              description: 'Estructura de colores base.',
              signature: 'export interface CvColorBaseTokens { bgBase: string; inkPrimary: string }',
              fields: [
                { name: 'bgBase', type: 'string', required: true, description: 'Fondo base' },
                { name: 'inkPrimary', type: 'string', required: true, description: 'Tinta principal' },
              ],
            },
            {
              name: 'CV_COLOR_BASE',
              kind: 'const',
              dataRole: 'config_or_constant',
              description: 'Mapa de colores base.',
              signature: 'export const CV_COLOR_BASE: CvColorBaseTokens',
            },
          ],
        },
        {
          path: 'demo-app/src/tokens/index.ts',
          kind: 'barrel',
          layer: 'presentation',
          responsibility: 'Barrel público de tokens.',
          dependsOnFiles: ['demo-app/src/tokens/palette.ts'],
          imports: [
            {
              from: 'demo-app/src/tokens/palette.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.DesignTokens',
              symbols: [{ name: 'CV_COLOR_BASE', typeOnly: false }],
            },
          ],
          businessConstants: [],
          exports: [
            {
              name: 'CV_COLOR_BASE',
              kind: 'const',
              dataRole: 'config_or_constant',
              description: 'Re-export de paleta.',
              signature: 'export { CV_COLOR_BASE }',
            },
          ],
        },
        {
          path: 'demo-app/tests/tokens/index.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas del barrel.',
          dependsOnFiles: ['demo-app/src/tokens/index.ts'],
          imports: [
            {
              from: 'demo-app/src/tokens/index.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.DesignTokens',
              symbols: [{ name: 'CV_COLOR_BASE', typeOnly: false }],
            },
          ],
          businessConstants: [],
          exports: [],
          sutPath: 'demo-app/src/tokens/index.ts',
          testCases: [
            {
              id: 'IDX-1',
              targetSymbol: 'CV_COLOR_BASE',
              scenario: 'Comprueba claves reales del mapa base',
              expectedOutcome: 'Contiene bgBase e inkPrimary',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const { partialJson: barrelTestPartial } = compilePartialFileSpecJson({
      spec: barrelTokensSpec,
      file: barrelTokensSpec.files[2],
      mode: 'create',
    })
    const colorSym = barrelTestPartial.consumedContracts[0]?.symbols.find((s) => s.name === 'CV_COLOR_BASE')
    assert.ok(
      colorSym?.fields?.some((f) => f.name === 'bgBase') &&
        colorSym?.fields?.some((f) => f.name === 'inkPrimary'),
      'compilePartialFileSpecJson debe propagar los fields reales (bgBase, inkPrimary) de constantes tipadas a través de barrels hacia tests',
    )

    // 19d. Validación 100 % estructural `implementsContracts[]` (agnóstica a sintaxis de lenguaje, p. ej. Go/Python)
    //      tanto en Nivel 1 como entre componentes en Nivel 2 (`validateGlobalSpecsCoherence`)
    const portComponentSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Ports',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: [],
      summary: { purpose: 'Contratos de almacenamiento', approachName: 'Hexagonal', invariants: ['Puertos puros'] },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/ports.py',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Protocolo agnóstico de repositorio.',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [],
          exports: [
            {
              name: 'StoragePort',
              kind: 'protocol',
              dataRole: 'service_or_logic',
              description: 'Puerto de almacenamiento.',
              signature: 'class StoragePort(Protocol): ...',
              methods: [mkMethod('save'), mkMethod('load'), mkMethod('delete')],
            },
          ],
        },
      ],
    }
    const adapterComponentSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Adapter',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: ['Demo.Ports'],
      summary: { purpose: 'Adaptador', approachName: 'Hexagonal', invariants: ['Implementa StoragePort'] },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/adapter.py',
          kind: 'source',
          layer: 'infrastructure',
          responsibility: 'Adaptador concreto (sin keyword implements en la firma).',
          dependsOnFiles: ['demo-app/src/ports.py'],
          imports: [
            {
              from: 'demo-app/src/ports.py',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Ports',
              symbols: [{ name: 'StoragePort', typeOnly: true }],
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/test_adapter.py',
          exports: [
            {
              name: 'LocalStorageAdapter',
              kind: 'class',
              dataRole: 'service_or_logic',
              description: 'Implementación estructural del puerto.',
              signature: 'class LocalStorageAdapter:', // Sin keyword implements: 100 % estructural vía implementsContracts[]
              implementsContracts: ['StoragePort'],
              methods: [mkMethod('save'), mkMethod('load')], // Falta `delete`
            },
          ],
        },
        {
          path: 'demo-app/tests/test_adapter.py',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas del adaptador.',
          dependsOnFiles: ['demo-app/src/adapter.py'],
          imports: [
            {
              from: 'demo-app/src/adapter.py',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Adapter',
              symbols: [{ name: 'LocalStorageAdapter', typeOnly: false }],
            },
          ],
          businessConstants: [],
          exports: [],
          sutPath: 'demo-app/src/adapter.py',
          testCases: [
            {
              id: 'AD-1',
              targetSymbol: 'LocalStorageAdapter.save',
              scenario: 'Guarda',
              expectedOutcome: 'OK',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const crossImplCheck = validateGlobalSpecsCoherence({
      specsByComponent: {
        'Demo.Ports': portComponentSpec,
        'Demo.Adapter': adapterComponentSpec,
      },
      componentsGraph: {
        'Demo.Ports': { id: 'Demo.Ports', projectId: 'demo-app', dependsOn: [], targetPath: 'demo-app/src/ports.py' },
        'Demo.Adapter': {
          id: 'Demo.Adapter',
          projectId: 'demo-app',
          dependsOn: ['Demo.Ports'],
          targetPath: 'demo-app/src/adapter.py',
        },
      },
    })
    assert.ok(
      crossImplCheck.issues.some(
        (i) =>
          i.code === 'INCOMPLETE_INTERFACE_IMPLEMENTATION' &&
          i.componentId === 'Demo.Adapter' &&
          i.message.includes('delete'),
      ),
      'validateGlobalSpecsCoherence debe detectar métodos faltantes en implementsContracts[] entre componentes sin depender de sintaxis de lenguaje',
    )

    console.log('✓ 19. Regresión Prueba 43 (Fase 2.1/2.3): INCOMPLETE_INTERFACE_IMPLEMENTATION (L1+L2 estructural), INCONSISTENT_ENUM_CATALOG_CONSTANT y propagación de fields en barrels verificados.')
  }

  // ---------------------------------------------------------------------------
  // 20. Regresión Prueba 44:
  //     - 20a. `submit_fix_spec` publica el esquema anidado completo de `updatedExports`,
  //            `updatedImports` y `addedTestCases`, y `parseComponentFixSpec` normaliza alias
  //            en `collaboratorCalls` y `addedTestCases`.
  //     - 20b. `autoCompleteRedundantSpecFields` auto-enlaza en `imports[]` y `dependsOnFiles[]`
  //            clases/tipos de error del propio componente referenciados en `failureModes[]`
  //            (evitando el Catch-22 de `storage-clock.ts` -> `StorageError`).
  // ---------------------------------------------------------------------------
  {
    // 20a. Esquema completo de `submit_fix_spec` + normalización de alias
    const fixTools = getPhase2DesignToolSpecs(true)
    const fpProps = (fixTools[0]?.function?.parameters as any)?.properties?.filePatches?.items?.properties
    assert.ok(
      fpProps?.addedTestCases?.items?.properties?.targetSymbol &&
        fpProps?.addedTestCases?.items?.properties?.expectedOutcome &&
        fpProps?.updatedExports?.items?.properties?.functionBehavior &&
        fpProps?.updatedImports?.items?.properties?.symbols,
      'submit_fix_spec debe publicar el esquema anidado completo de updatedExports, updatedImports y addedTestCases',
    )

    const parsedFix = parseComponentFixSpec(
      {
        componentId: 'WorkBoardApp.DesignSystem',
        reason: 'Corregir contraste en tema de alto contraste',
        targetFiles: ['work-board-app/src/design-system/theme.ts'],
        filePatches: [
          {
            filePath: 'work-board-app/src/design-system/theme.ts',
            defects: ['Alto contraste devuelve mismos valores que estándar'],
            changesRequired: ['Diferenciar variables de alto contraste'],
            updatedExports: [
              {
                name: 'buildThemeDeclarations',
                kind: 'function',
                signature: 'buildThemeDeclarations(mode: string): Record<string, string>',
                functionBehavior: {
                  implementsFeatures: ['F1'],
                  purpose: 'Construye mapa CSS.',
                  behaviorSteps: ['1. Resolver paleta según modo'],
                  usedDataEntities: [],
                  validations: ['mode válido'],
                  failureModes: [],
                  sideEffects: ['pure'],
                  mappingRules: [],
                  collaboratorCalls: [{ callee: 'resolveTokens', purpose: 'Obtener tokens del modo' }],
                },
              },
            ],
            addedTestCases: [
              {
                symbol: 'buildThemeDeclarations',
                description: 'Modo alto contraste difiere del estándar',
                expected: 'Variables CSS distintas entre ambos modos',
              },
            ],
          },
        ],
      },
      {
        projectId: 'work-board-app',
        projectRootDir: 'work-board-app',
        cycleNumber: 1,
        baseSpecPath: '.localloop/work-board-app/doc/fase-2-diseno-tecnico/WorkBoardApp.DesignSystem.spec.json',
      },
    )
    assert.equal(parsedFix.ok, true, `parseComponentFixSpec debe aceptar y normalizar alias en collaboratorCalls y addedTestCases: ${parsedFix.ok ? '' : parsedFix.errors.join('; ')}`)
    if (parsedFix.ok) {
      const call0 = parsedFix.data.filePatches[0].updatedExports?.[0]?.functionBehavior?.collaboratorCalls?.[0]
      assert.equal(call0?.target, 'resolveTokens')
      assert.equal(call0?.when, 'Obtener tokens del modo')
      const tc0 = parsedFix.data.filePatches[0].addedTestCases?.[0]
      assert.equal(tc0?.id, 'FIX-TC-1')
      assert.equal(tc0?.targetSymbol, 'buildThemeDeclarations')
    }

    // 20b. Auto-enlace de `error_type` intra-componente referenciado en `failureModes[]` (caso `storage-clock.ts`)
    const clockMissingErrSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'WorkBoardApp.Storage',
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: [],
      summary: { purpose: 'Almacenamiento local', approachName: 'Modular', invariants: ['Timestamps ISO'] },
      externalDependencies: [],
      files: [
        {
          path: 'work-board-app/src/storage/storage-errors.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Errores de almacenamiento.',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [],
          pairedTestPath: 'work-board-app/tests/storage/storage-errors.test.ts',
          exports: [
            {
              name: 'StorageError',
              kind: 'class',
              dataRole: 'error_type',
              signature: 'export class StorageError extends Error',
              fields: [{ name: 'code', type: 'string', required: true }],
              methods: [],
            },
          ],
        },
        {
          path: 'work-board-app/src/storage/storage-clock.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Reloj determinista.',
          dependsOnFiles: [], // Falta storage-errors.ts a propósito
          imports: [],
          businessConstants: [],
          pairedTestPath: 'work-board-app/tests/storage/storage-clock.test.ts',
          exports: [
            {
              name: 'compareIsoTimestamps',
              kind: 'function',
              dataRole: 'service_or_logic',
              signature: 'export function compareIsoTimestamps(a: string, b: string): number',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Comparar marcas ISO.',
                behaviorSteps: ['1. Validar ISO', '2. Comparar'],
                usedDataEntities: [],
                validations: ['Ambas cadenas deben ser ISO-8601 válidas'],
                failureModes: [
                  {
                    condition: 'Timestamp inválido',
                    mechanism: 'throw',
                    errorTypeOrCode: 'StorageError(INVALID_TIMESTAMP)',
                  },
                ],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
        },
      ],
    }

    const completed = autoCompleteRedundantSpecFields(clockMissingErrSpec)
    const clockFile = completed.spec.files.find((f) => f.path.endsWith('storage-clock.ts'))!
    assert.ok(
      clockFile.dependsOnFiles.includes('work-board-app/src/storage/storage-errors.ts'),
      'autoCompleteRedundantSpecFields debe añadir storage-errors.ts a dependsOnFiles[] cuando failureModes referencia StorageError',
    )
    assert.ok(
      clockFile.imports.some(
        (i) =>
          i.from === 'work-board-app/src/storage/storage-errors.ts' &&
          i.symbols.some((s) => s.name === 'StorageError' && s.typeOnly === false),
      ),
      'autoCompleteRedundantSpecFields debe enlazar el import de StorageError desde storage-errors.ts',
    )
    console.log('✓ 20. Regresión Prueba 44: esquema completo submit_fix_spec, normalización de alias y auto-enlace de error_type en failureModes verificados.')
  }

  // ---------------------------------------------------------------------------
  // 21. Regresión Prueba 44 (WorkBoardApp.Storage HITL en remediación Fase 5):
  //     - 21a. Bono de convergencia habilitado en remediación ante reducción real de
  //            errores o pocos errores residuales (<= 3), acotado a 1 bono y rechazado
  //            cuando hay estancamiento amplio.
  //     - 21b. Saneamiento estructural recursivo en `parseComponentFixSpec` y
  //            `parseFixFilePatches`: rescata `filePatches` hermanos anidados dentro
  //            de `updatedExports` (por omisión de `]` en JSON largos) y eleva
  //            `addedTestCases` desplazados dentro de un export o como objeto suelto.
  //     - 21c. Herramientas incrementales de remediación (`upsert_fix_file_patch` +
  //            `finalize_fix_spec`) + `submit_fix_spec` compacto (`compactFilesRef`).
  // ---------------------------------------------------------------------------
  {
    // 21a. Bono de convergencia en remediación
    assert.equal(
      shouldGrantPhase21ConvergenceBonus({
        isPhase5Remediation: true,
        bonusAlreadyUsed: false,
        prevBlockingErrorCount: 6,
        currentBlockingErrorCount: 3,
        currentAffectedFilesCount: 1,
        hasUncoveredPhase1Features: false,
        hasZodValidSpec: false,
      }),
      true,
      'Remediación debe conceder bono cuando hay reducción de errores o <=3 errores residuales',
    )
    assert.equal(
      shouldGrantPhase21ConvergenceBonus({
        isPhase5Remediation: true,
        bonusAlreadyUsed: false,
        prevBlockingErrorCount: 5,
        currentBlockingErrorCount: 5,
        currentAffectedFilesCount: 4,
        hasUncoveredPhase1Features: false,
        hasZodValidSpec: false,
      }),
      false,
      'Remediación NO debe conceder bono si está estancada (>=4 errores en >=3 ficheros)',
    )
    assert.equal(
      shouldGrantPhase21ConvergenceBonus({
        isPhase5Remediation: true,
        bonusAlreadyUsed: true,
        prevBlockingErrorCount: 4,
        currentBlockingErrorCount: 1,
        currentAffectedFilesCount: 1,
        hasUncoveredPhase1Features: false,
        hasZodValidSpec: true,
      }),
      false,
      'Remediación NO debe conceder más de un bono',
    )

    // 21b. Saneamiento estructural recursivo (caso real WorkBoardApp.Storage.attempt-3.json)
    const nestedBrokenFix = {
      componentId: 'WorkBoardApp.Storage',
      reason: 'Materializar módulos faltantes y desacoplar storage-service.ts',
      targetFiles: [
        'work-board-app/src/storage/storage-transaction.ts',
        'work-board-app/src/storage/storage-changes.ts',
        'work-board-app/src/storage/index.ts',
      ],
      filePatches: [
        {
          filePath: 'work-board-app/src/storage/storage-transaction.ts',
          defects: ['Transacciones sin rollback atómico'],
          changesRequired: ['Garantizar atomicidad'],
          updatedExports: [
            {
              name: 'applyStorageUnitOfWork',
              kind: 'function',
              signature: 'export function applyStorageUnitOfWork(): Promise<void>',
              // Desplazado dentro del export por omisión de cierre `]`
              addedTestCases: [
                {
                  id: 'TX-1',
                  targetSymbol: 'applyStorageUnitOfWork',
                  scenario: 'Revierte en caso de error',
                  expectedOutcome: 'Sin cambios parciales',
                  category: 'error',
                },
              ],
            },
            // Parche hermano anidado recursivamente dentro de updatedExports
            {
              filePath: 'work-board-app/src/storage/storage-changes.ts',
              defects: ['Falta notificación entre pestañas'],
              changesRequired: ['Difundir mediante BroadcastChannel'],
              updatedExports: [
                {
                  name: 'publishStorageChange',
                  kind: 'function',
                  signature: 'export function publishStorageChange(scope: string): void',
                },
                // Objeto huérfano solo con addedTestCases dentro de updatedExports
                {
                  addedTestCases: [
                    {
                      symbol: 'publishStorageChange',
                      description: 'Notifica oyentes locales',
                      expected: 'Invoca listeners registrados',
                    },
                  ],
                },
                // Segundo nivel de anidación recursiva
                {
                  filePath: 'work-board-app/src/storage/index.ts',
                  defects: ['Barrel ausente'],
                  changesRequired: ['Re-exportar API pública'],
                  updatedImports: [
                    {
                      from: 'work-board-app/src/storage/storage-changes.ts',
                      sourceType: 'internal_file',
                      ownerComponentId: 'WorkBoardApp.Storage',
                      symbols: [{ name: 'publishStorageChange', typeOnly: false }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }

    const rescued = parseComponentFixSpec(nestedBrokenFix, {
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      cycleNumber: 2,
      baseSpecPath: '.localloop/work-board-app/doc/fase-2-diseno-tecnico/WorkBoardApp.Storage.spec.json',
    })
    assert.equal(
      rescued.ok,
      true,
      `parseComponentFixSpec debe rescatar filePatches anidados y addedTestCases desplazados: ${rescued.ok ? '' : rescued.errors.join('; ')}`,
    )
    if (rescued.ok) {
      assert.equal(rescued.data.filePatches.length, 3, 'Debe elevar los 2 parches hermanos anidados al nivel raíz (total 3)')
      assert.deepEqual(
        rescued.data.filePatches.map((p) => p.filePath),
        [
          'work-board-app/src/storage/storage-transaction.ts',
          'work-board-app/src/storage/storage-changes.ts',
          'work-board-app/src/storage/index.ts',
        ],
      )
      assert.equal(rescued.data.filePatches[0].updatedExports?.length, 1)
      assert.equal(rescued.data.filePatches[0].addedTestCases?.length, 1)
      assert.equal(rescued.data.filePatches[1].updatedExports?.length, 1)
      assert.equal(rescued.data.filePatches[1].addedTestCases?.length, 1)
      assert.equal(rescued.data.filePatches[2].updatedImports?.length, 1)
    }

    // 21c. Herramientas incrementales de remediación + parseFixFilePatches
    const incFixTools = getPhase2IncrementalFixToolSpecs()
    assert.deepEqual(
      incFixTools.map((t) => t.function.name),
      [UPSERT_FIX_FILE_PATCH_TOOL_NAME, FINALIZE_FIX_SPEC_TOOL_NAME],
    )
    const upsertFpProps = (incFixTools[0].function.parameters as any).properties.filePatches.items.properties
    assert.ok(
      upsertFpProps.updatedExports?.items?.properties?.functionBehavior &&
        upsertFpProps.addedTestCases?.items?.properties?.targetSymbol,
      'upsert_fix_file_patch debe publicar el esquema completo de updatedExports, updatedImports y addedTestCases',
    )
    const compactSubmitFix = getPhase2DesignToolSpecs(true, { compactFilesRef: true })
    assert.equal(
      (compactSubmitFix[0].function.parameters as any).properties.filePatches.items.properties,
      undefined,
      'submit_fix_spec con compactFilesRef=true no debe duplicar el esquema completo de filePatches',
    )
    const parsedIncBatch = parseFixFilePatches(nestedBrokenFix.filePatches[0], {
      projectRootDir: 'work-board-app',
    })
    assert.equal(parsedIncBatch.ok, true)
    if (parsedIncBatch.ok) {
      assert.equal(parsedIncBatch.data.length, 3, 'parseFixFilePatches también debe rescatar parches hermanos anidados')
    }

    console.log('✓ 21. Regresión Prueba 44 (Storage HITL): presupuesto/bono flexible en remediación, saneamiento recursivo de filePatches anidados y herramientas incrementales de remediación verificados.')
  }

  // ---------------------------------------------------------------------------
  // 22. Regresión Prueba 44 (Pipeline limpio: builtins + proyección conservadora):
  //     - 22a. `compilePartialFileSpecJson` separa `sourceType: "builtin"` de
  //            `externalImports` y emite restricción de API nativa del runtime
  //            (evitando `import { BroadcastChannel } from 'dom'`).
  //     - 22b. `applyFixSpecPatchesToComponentSpec` fusiona de forma estrictamente
  //            conservadora `updatedExports` (`methods[]`, `fields[]`, `allowedValues[]`),
  //            fusiona `updatedImports` + sincroniza `dependsOnFiles[]`, enruta
  //            `addedTestCases` al `pairedTestPath` (`kind: "test"`) y limpia `testCases`
  //            espurios en ficheros `source`.
  // ---------------------------------------------------------------------------
  {
    // 22a. Separación de `sourceType: "builtin"` vs `externalImports`
    const builtinSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Broadcast',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: [],
      summary: { purpose: 'Notificación entre pestañas', approachName: 'Hub', invariants: ['No emitir si vacío'] },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/changes.ts',
          kind: 'source',
          layer: 'infrastructure',
          responsibility: 'Difusión de cambios.',
          dependsOnFiles: [],
          imports: [
            {
              from: 'dom',
              sourceType: 'builtin',
              symbols: [{ name: 'BroadcastChannel', typeOnly: false }],
            },
            {
              from: 'dexie',
              sourceType: 'external_package',
              symbols: [{ name: 'Dexie', typeOnly: false }],
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/changes.test.ts',
          exports: [
            {
              name: 'publishChange',
              kind: 'function',
              dataRole: 'service_or_logic',
              signature: 'export function publishChange(scope: string): void',
            },
          ],
        },
      ],
    }

    const { partialJson: builtinPartial } = compilePartialFileSpecJson({
      spec: builtinSpec,
      file: builtinSpec.files[0],
      mode: 'create',
    })
    assert.equal(
      builtinPartial.externalImports.some((i) => i.from === 'dom'),
      false,
      'compilePartialFileSpecJson NO debe incluir sourceType="builtin" dentro de externalImports',
    )
    assert.equal(
      builtinPartial.externalImports.some((i) => i.from === 'dexie'),
      true,
      'compilePartialFileSpecJson debe conservar external_package reales en externalImports',
    )
    assert.ok(
      builtinPartial.constraints.some((c) => c.includes('BroadcastChannel') && c.includes('dom')),
      'compilePartialFileSpecJson debe documentar los símbolos builtin en constraints[] indicando no emitir import externo inexistente',
    )

    // 22b. Proyección estrictamente conservadora en `applyFixSpecPatchesToComponentSpec`
    const mkSvcMethod = (name: string) => ({
      name,
      params: [],
      returnType: 'Promise<void>',
      async: true,
      implementsFeatures: ['F1'],
      purpose: `Ejecuta ${name}`,
      behaviorSteps: [`Paso ${name}`],
      usedDataEntities: [],
      validations: [],
      failureModes: [],
      sideEffects: ['pure'],
      mappingRules: [],
      collaboratorCalls: [],
    })
    const baseStorageSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Storage',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: [],
      summary: { purpose: 'Almacenamiento', approachName: 'Modular', invariants: ['Contratos estables'] },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/storage-errors.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Errores',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [],
          exports: [
            {
              name: 'StorageErrorCode',
              kind: 'type',
              dataRole: 'error_type',
              signature: "export type StorageErrorCode = 'NOT_OPEN' | 'QUOTA_EXCEEDED'",
              allowedValues: ['NOT_OPEN', 'QUOTA_EXCEEDED'],
            },
          ],
        },
        {
          path: 'demo-app/src/storage-service.ts',
          kind: 'source',
          layer: 'application',
          responsibility: 'Servicio',
          dependsOnFiles: ['demo-app/src/storage-errors.ts'],
          imports: [
            {
              from: 'demo-app/src/storage-errors.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Storage',
              symbols: [{ name: 'StorageErrorCode', typeOnly: true }],
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/storage-service.test.ts',
          // Simular testCase espurio arrastrado en un source
          testCases: [
            {
              id: 'STRAY-1',
              targetSymbol: 'IStorageService.open',
              scenario: 'Espurio',
              expectedOutcome: 'Debe retirarse de source',
              category: 'nominal',
            },
          ],
          exports: [
            {
              name: 'IStorageService',
              kind: 'interface',
              dataRole: 'service_or_logic',
              signature: 'export interface IStorageService',
              fields: [
                { name: 'status', type: 'string', required: true },
                { name: 'version', type: 'number', required: true },
              ],
              methods: [mkSvcMethod('open'), mkSvcMethod('reset'), mkSvcMethod('close')],
            },
          ],
        },
        {
          path: 'demo-app/tests/storage-service.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas del servicio',
          dependsOnFiles: ['demo-app/src/storage-service.ts'],
          imports: [
            {
              from: 'demo-app/src/storage-service.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Storage',
              symbols: [{ name: 'IStorageService', typeOnly: true }],
            },
          ],
          businessConstants: [],
          exports: [],
          sutPath: 'demo-app/src/storage-service.ts',
          testCases: [
            {
              id: 'SVC-1',
              targetSymbol: 'IStorageService.reset',
              scenario: 'Resetea datos',
              expectedOutcome: 'Limpia tablas',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const partialFix: ComponentFixSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Storage',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      cycleNumber: 1,
      baseSpecPath: '.localloop/demo-app/doc/fase-2-diseno-tecnico/Demo.Storage.spec.json',
      reason: 'Añadir nuevo código de error y actualizar open()',
      targetFiles: ['demo-app/src/storage-errors.ts', 'demo-app/src/storage-service.ts'],
      preservedContracts: [],
      filePatches: [
        {
          filePath: 'demo-app/src/storage-errors.ts',
          defects: ['Falta código TIMEOUT'],
          changesRequired: ['Añadir TIMEOUT'],
          updatedExports: [
            {
              name: 'StorageErrorCode',
              kind: 'type',
              signature: "export type StorageErrorCode = 'NOT_OPEN' | 'QUOTA_EXCEEDED' | 'TIMEOUT'",
              allowedValues: ['TIMEOUT'], // Parcial: no debe borrar NOT_OPEN ni QUOTA_EXCEEDED
            },
          ],
        },
        {
          filePath: 'demo-app/src/storage-service.ts',
          defects: ['open() no documenta timeout'],
          changesRequired: ['Actualizar open() y añadir test'],
          updatedExports: [
            {
              name: 'IStorageService',
              kind: 'interface',
              signature: 'export interface IStorageService',
              // Parcial: solo menciona open y status; NO debe borrar reset, close ni version
              fields: [{ name: 'status', type: "'ready' | 'closed'", required: true }],
              methods: [mkSvcMethod('open')],
            },
          ],
          updatedImports: [
            {
              from: 'demo-app/src/storage-errors.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Storage',
              // Parcial: añade StorageError sin repetir StorageErrorCode
              symbols: [{ name: 'StorageError', typeOnly: false }],
            },
            {
              from: 'demo-app/src/storage-clock.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Storage',
              symbols: [{ name: 'nowIso', typeOnly: false }],
            },
          ],
          addedTestCases: [
            {
              id: 'SVC-2',
              targetSymbol: 'IStorageService.open',
              scenario: 'Falla por timeout al abrir',
              expectedOutcome: 'Devuelve StorageError(TIMEOUT)',
              category: 'error',
            },
          ],
        },
      ],
    }

    const projected = applyFixSpecPatchesToComponentSpec(baseStorageSpec, partialFix)
    const errExp = projected.files[0].exports.find((e) => e.name === 'StorageErrorCode')!
    assert.deepEqual(
      errExp.allowedValues,
      ['NOT_OPEN', 'QUOTA_EXCEEDED', 'TIMEOUT'],
      'updatedExports debe fusionar allowedValues[] sin borrar códigos existentes',
    )
    const svcFile = projected.files[1]
    const svcExp = svcFile.exports.find((e) => e.name === 'IStorageService')!
    assert.deepEqual(
      svcExp.methods?.map((m) => m.name),
      ['open', 'reset', 'close'],
      'updatedExports debe conservar métodos existentes (reset, close) al parchear solo open',
    )
    assert.deepEqual(
      svcExp.fields?.map((f) => f.name),
      ['status', 'version'],
      'updatedExports debe conservar campos existentes (version) al parchear solo status',
    )
    assert.equal(svcExp.dataRole, 'service_or_logic', 'Debe preservar dataRole base si el parche lo omite')
    const errImp = svcFile.imports.find((i) => i.from === 'demo-app/src/storage-errors.ts')!
    assert.deepEqual(
      errImp.symbols.map((s) => s.name),
      ['StorageErrorCode', 'StorageError'],
      'updatedImports debe fusionar símbolos del mismo módulo sin perder los previos',
    )
    assert.ok(
      svcFile.dependsOnFiles.includes('demo-app/src/storage-clock.ts'),
      'updatedImports internos nuevos deben sincronizarse automáticamente en dependsOnFiles[]',
    )
    assert.equal(
      svcFile.testCases,
      undefined,
      'applyFixSpecPatchesToComponentSpec NO debe dejar ni añadir testCases en ficheros source',
    )
    const svcTestFile = projected.files[2]
    assert.deepEqual(
      svcTestFile.testCases?.map((tc) => tc.id),
      ['SVC-1', 'SVC-2'],
      'addedTestCases de un parche source deben enrutarse al fichero test emparejado (pairedTestPath)',
    )

    console.log('✓ 22. Regresión Prueba 44: separación builtin/externalImports y fusión estrictamente conservadora en applyFixSpecPatchesToComponentSpec verificadas.')
  }

  // ---------------------------------------------------------------------------
  // 23. Regresión Prueba 44 (Avisos endurecidos a ERROR sin falsos positivos):
  //     - `MISSING_PERSISTENCE_CONTRACT` es ERROR bloqueante en entidades concretas
  //       (BoardRecord), pero NO dispara falsos positivos en interfaces base extendidas
  //       (StorageBaseRecord), uniones (`kind: "type"` StorageAnyRecord) ni callbacks
  //       (`StorageTableListener`).
  //     - `UNDECLARED_USED_DATA_ENTITY` es ERROR bloqueante si el símbolo no existe,
  //       pero acepta constantes declaradas en `businessConstants[]` o `sharedConventions[]`.
  // ---------------------------------------------------------------------------
  {
    const persistenceSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.PersistenceStrict',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'CLEAN_ARCHITECTURE',
      dependsOnComponents: [],
      summary: {
        purpose: 'Esquema persistente estricto',
        approachName: 'Schema',
        invariants: ['PK obligatoria'],
        sharedConventions: [
          { name: 'TOKEN_PREFIX', rule: 'Prefijo de tokens CSS', canonicalValues: ['--wb-'] },
        ],
      },
      externalDependencies: [],
      files: [
        {
          path: 'demo-app/src/schema.ts',
          kind: 'types',
          layer: 'domain',
          responsibility: 'Registros persistentes',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [
            { name: 'MAX_ITEMS', valueOrRule: '100', purpose: 'Límite máximo' },
          ],
          exports: [
            {
              name: 'StorageBaseRecord',
              kind: 'interface',
              dataRole: 'persistence_entity',
              signature: 'export interface StorageBaseRecord { id: string }',
              fields: [{ name: 'id', type: 'string', required: true }],
            },
            {
              name: 'BoardRecord',
              kind: 'interface',
              dataRole: 'persistence_entity',
              signature: 'export interface BoardRecord extends StorageBaseRecord { title: string }',
              fields: [
                { name: 'id', type: 'string', required: true },
                { name: 'title', type: 'string', required: true },
              ],
              // Falta storageContract -> DEBE ser ERROR
            },
            {
              name: 'StorageAnyRecord',
              kind: 'type',
              dataRole: 'persistence_entity',
              signature: 'export type StorageAnyRecord = BoardRecord',
            },
            {
              name: 'StorageTableListener',
              kind: 'type',
              dataRole: 'persistence_entity',
              signature: 'export type StorageTableListener = (table: string) => void',
            },
          ],
        },
        {
          path: 'demo-app/src/service.ts',
          kind: 'source',
          layer: 'application',
          responsibility: 'Servicio de muestra',
          dependsOnFiles: ['demo-app/src/schema.ts'],
          imports: [
            {
              from: 'demo-app/src/schema.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.PersistenceStrict',
              symbols: [{ name: 'BoardRecord', typeOnly: true }],
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/service.test.ts',
          exports: [
            {
              name: 'formatBoardKey',
              kind: 'function',
              dataRole: 'service_or_logic',
              signature: 'export function formatBoardKey(b: BoardRecord): string',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Formatea clave',
                behaviorSteps: ['Prefija con TOKEN_PREFIX respetando MAX_ITEMS'],
                usedDataEntities: [
                  { entityName: 'BoardRecord', role: 'persistence_entity', usage: 'read' },
                  { entityName: 'TOKEN_PREFIX', role: 'config_or_constant', usage: 'read' },
                  { entityName: 'MAX_ITEMS', role: 'config_or_constant', usage: 'read' },
                  { entityName: 'GHOST_SYMBOL', role: 'config_or_constant', usage: 'read' },
                ],
                validations: [],
                failureModes: [],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
        },
        {
          path: 'demo-app/tests/service.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Tests',
          dependsOnFiles: ['demo-app/src/service.ts'],
          imports: [
            {
              from: 'demo-app/src/service.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.PersistenceStrict',
              symbols: [{ name: 'formatBoardKey', typeOnly: false }],
            },
          ],
          businessConstants: [],
          exports: [],
          sutPath: 'demo-app/src/service.ts',
          testCases: [
            {
              id: 'S-1',
              targetSymbol: 'formatBoardKey',
              scenario: 'Formatea clave válida',
              expectedOutcome: 'Devuelve clave prefijada',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const strictIssues = validateComponentSpecLevel1(persistenceSpec, { projectRootDir: 'demo-app' })
    const persistenceErrs = strictIssues.filter((i) => i.code === 'MISSING_PERSISTENCE_CONTRACT')
    assert.equal(persistenceErrs.length, 1, `Solo BoardRecord debe disparar MISSING_PERSISTENCE_CONTRACT (obtenidos: ${persistenceErrs.map((e) => e.symbolName).join(', ')})`)
    assert.equal(persistenceErrs[0].symbolName, 'BoardRecord')
    assert.equal(persistenceErrs[0].severity, 'ERROR', 'MISSING_PERSISTENCE_CONTRACT debe ser ERROR bloqueante')

    const undeclaredErrs = strictIssues.filter((i) => i.code === 'UNDECLARED_USED_DATA_ENTITY')
    assert.equal(undeclaredErrs.length, 1, `Solo GHOST_SYMBOL debe disparar UNDECLARED_USED_DATA_ENTITY (obtenidos: ${undeclaredErrs.map((e) => e.actual).join(', ')})`)
    assert.equal(undeclaredErrs[0].actual, 'GHOST_SYMBOL')
    assert.equal(undeclaredErrs[0].severity, 'ERROR', 'UNDECLARED_USED_DATA_ENTITY debe ser ERROR bloqueante')

    console.log('✓ 23. Regresión Prueba 44: MISSING_PERSISTENCE_CONTRACT y UNDECLARED_USED_DATA_ENTITY endurecidos a ERROR sin falsos positivos.')
  }

  // ---------------------------------------------------------------------------
  // 24. Regresión Prueba 45 (Bloque B): Trazabilidad en vivo de Fase 2.2
  //     (`debug/coordinacion-fase-2-2.debug.md`, `debug/coordinacion-ronda-<N>.json`)
  //     y preservación no destructiva de `debug/<comp>.debug.md` en rebotes (`.ronda-<N>`)
  // ---------------------------------------------------------------------------
  {
    clearVirtualFiles()
    const provSpecPath = '.localloop/demo-app/doc/fase-2-diseno-tecnico/Demo.Provider.spec.json'
    const consSpecPath = '.localloop/demo-app/doc/fase-2-diseno-tecnico/Demo.Consumer.spec.json'
    const origConsDebugPath = '.localloop/demo-app/doc/fase-2-diseno-tecnico/debug/Demo.Consumer.debug.md'
    const coordDebugMdPath = '.localloop/demo-app/doc/fase-2-diseno-tecnico/debug/coordinacion-fase-2-2.debug.md'
    const round1DumpPath = '.localloop/demo-app/doc/fase-2-diseno-tecnico/debug/coordinacion-ronda-1.json'

    const providerSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Provider',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'CLEAN_HEXAGONAL',
      dependsOnComponents: [],
      summary: {
        purpose: 'Proveedor base',
        approachName: 'Pure',
        invariants: ['Exporta computeScore'],
      },
      businessConstants: [],
      sharedConventions: [],
      files: [
        {
          path: 'demo-app/src/provider.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Calcula score',
          dependsOnFiles: [],
          imports: [],
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/provider.test.ts',
          exports: [
            {
              name: 'computeScore',
              kind: 'function',
              dataRole: 'service_or_logic',
              signature: 'export function computeScore(n: number): number',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Calcula score',
                behaviorSteps: ['Devuelve n * 2'],
                usedDataEntities: [],
                validations: [],
                failureModes: [],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
        },
        {
          path: 'demo-app/tests/provider.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Tests provider',
          dependsOnFiles: ['demo-app/src/provider.ts'],
          imports: [
            {
              from: 'demo-app/src/provider.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Provider',
              symbols: [{ name: 'computeScore', typeOnly: false }],
            },
          ],
          businessConstants: [],
          exports: [],
          sutPath: 'demo-app/src/provider.ts',
          testCases: [
            { id: 'P-1', targetSymbol: 'computeScore', scenario: 'nominal', expectedOutcome: 'n*2', category: 'nominal' },
          ],
        },
      ],
    }

    const brokenConsumerSpec: ComponentTechnicalSpec = {
      schemaVersion: '2.0',
      componentId: 'Demo.Consumer',
      projectId: 'demo-app',
      projectRootDir: 'demo-app',
      archStandard: 'CLEAN_HEXAGONAL',
      dependsOnComponents: ['Demo.Provider'],
      summary: {
        purpose: 'Consumidor de score',
        approachName: 'Pure',
        invariants: ['Usa proveedor'],
      },
      businessConstants: [],
      sharedConventions: [],
      files: [
        {
          path: 'demo-app/src/consumer.ts',
          kind: 'source',
          layer: 'application',
          responsibility: 'Consume score',
          dependsOnFiles: ['demo-app/src/provider.ts'],
          imports: [
            {
              from: 'demo-app/src/provider.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Provider',
              symbols: [{ name: 'missingHelper', typeOnly: false }],
            },
          ],
          businessConstants: [],
          pairedTestPath: 'demo-app/tests/consumer.test.ts',
          exports: [
            {
              name: 'runConsumer',
              kind: 'function',
              dataRole: 'service_or_logic',
              signature: 'export function runConsumer(n: number): number',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Llama proveedor',
                behaviorSteps: ['Invoca helper'],
                usedDataEntities: [],
                validations: [],
                failureModes: [],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
        },
        {
          path: 'demo-app/tests/consumer.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Tests consumer',
          dependsOnFiles: ['demo-app/src/consumer.ts'],
          imports: [
            {
              from: 'demo-app/src/consumer.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'Demo.Consumer',
              symbols: [{ name: 'runConsumer', typeOnly: false }],
            },
          ],
          businessConstants: [],
          exports: [],
          sutPath: 'demo-app/src/consumer.ts',
          testCases: [
            { id: 'C-1', targetSymbol: 'runConsumer', scenario: 'nominal', expectedOutcome: 'returns score', category: 'nominal' },
          ],
        },
      ],
    }

    await writeWorkspaceFileDirect(provSpecPath, JSON.stringify(providerSpec, null, 2))
    await writeWorkspaceFileDirect(consSpecPath, JSON.stringify(brokenConsumerSpec, null, 2))
    await writeWorkspaceFileDirect(origConsDebugPath, '# ORIGINAL PHASE 2.1 DEBUG SNAPSHOT\n')

    const traceState = makeState({
      projects: [
        {
          projectId: 'demo-app',
          name: 'Demo App',
          rootDir: 'demo-app',
          stack: 'TypeScript',
          sourceDirectory: 'src',
          testDirectory: 'tests',
        } as any,
      ],
      componentsGraph: {
        'Demo.Provider': {
          id: 'Demo.Provider',
          name: 'Provider',
          description: 'Proveedor',
          projectId: 'demo-app',
          dependsOn: [],
          status: 'DESIGN_PENDING_APPROVAL',
          specFilePath: provSpecPath,
          files: [],
        },
        'Demo.Consumer': {
          id: 'Demo.Consumer',
          name: 'Consumer',
          description: 'Consumidor',
          projectId: 'demo-app',
          dependsOn: ['Demo.Provider'],
          status: 'DESIGN_PENDING_APPROVAL',
          specFilePath: consSpecPath,
          files: [],
        },
      },
    })

    // Ronda 0 -> rebote a Fase 2.1 (Ronda 1)
    const bounceRes = await node_phase2_coordinate_designs(traceState)
    assert.equal(bounceRes.componentsGraph?.['Demo.Consumer']?.status, 'READY', 'Debe rebotar Demo.Consumer a Fase 2.1')
    const coordMdR0 = getVirtualFile(coordDebugMdPath) || ''
    assert.ok(coordMdR0.includes('Ronda 0 — Inicio + Capa 1 Determinista'), 'Debe registrar inicio + Capa 1 en coordinacion-fase-2-2.debug.md')
    assert.ok(coordMdR0.includes('Rebote a Fase 2.1 (Ronda 1/'), 'Debe registrar el rebote a Fase 2.1 en coordinacion-fase-2-2.debug.md')

    const round1DumpRaw = getVirtualFile(round1DumpPath)
    assert.ok(round1DumpRaw, 'Debe persistir debug/coordinacion-ronda-1.json con los hallazgos completos')
    const round1Dump = JSON.parse(round1DumpRaw!)
    assert.equal(round1Dump.round, 1)
    assert.ok(round1Dump.affectedComponentIds.includes('Demo.Consumer'))
    assert.ok(round1Dump.errorCount >= 1)

    // Ejecutar Fase 2.1 en Ronda 1 sobre Demo.Consumer y confirmar que NO sobrescribe el debug original de Fase 2.1
    await node_phase2_design_component({
      ...traceState,
      activeComponentId: 'Demo.Consumer',
      componentsGraph: bounceRes.componentsGraph || traceState.componentsGraph,
      phaseEphemeralContext: bounceRes.phaseEphemeralContext || {},
    })
    assert.equal(
      getVirtualFile(origConsDebugPath),
      '# ORIGINAL PHASE 2.1 DEBUG SNAPSHOT\n',
      'El rebote Ronda 1 de Fase 2.2 NO debe sobrescribir debug/Demo.Consumer.debug.md original',
    )
    const ronda1DebugPath = '.localloop/demo-app/doc/fase-2-diseno-tecnico/debug/Demo.Consumer.ronda-1.debug.md'
    assert.ok(
      Boolean(getVirtualFile(ronda1DebugPath)),
      'El rebote Ronda 1 debe escribir su diagnóstico separado en debug/Demo.Consumer.ronda-1.debug.md',
    )

    // Corregir Demo.Consumer y re-ejecutar Fase 2.2 -> APPROVED acumulando trazas de ambas rondas
    const fixedConsumerSpec: ComponentTechnicalSpec = {
      ...brokenConsumerSpec,
      files: brokenConsumerSpec.files.map((f) =>
        f.path === 'demo-app/src/consumer.ts'
          ? {
              ...f,
              imports: [
                {
                  from: 'demo-app/src/provider.ts',
                  sourceType: 'internal_file',
                  ownerComponentId: 'Demo.Provider',
                  symbols: [{ name: 'computeScore', typeOnly: false }],
                },
              ],
            }
          : f,
      ),
    }
    await writeWorkspaceFileDirect(consSpecPath, JSON.stringify(fixedConsumerSpec, null, 2))
    const approvedRes = await node_phase2_coordinate_designs({
      ...traceState,
      componentsGraph: {
        ...traceState.componentsGraph,
        'Demo.Consumer': { ...traceState.componentsGraph['Demo.Consumer'], status: 'DESIGN_PENDING_APPROVAL' },
      },
      phaseEphemeralContext: bounceRes.phaseEphemeralContext || {},
    })
    assert.equal(approvedRes.phase2DesignApproved, true, 'Fase 2.2 debe aprobar tras corregir Demo.Consumer')
    const coordMdFinal = getVirtualFile(coordDebugMdPath) || ''
    assert.ok(coordMdFinal.includes('Ronda 0 — Inicio + Capa 1 Determinista'), 'Debe conservar trazas de Ronda 0')
    assert.ok(coordMdFinal.includes('Ronda 1 — Inicio + Capa 1 Determinista'), 'Debe acumular trazas de Ronda 1')
    assert.ok(coordMdFinal.includes('Cierre Final — ✅ APPROVED'), 'Debe registrar el cierre final APPROVED')
    console.log('✓ 24. Regresión Prueba 45 (Bloque B): trazabilidad en vivo de Fase 2.2 y preservación de debug por ronda verificadas.')
  }

  // ---------------------------------------------------------------------------
  // 25. Regresión Prueba 45 (Terminal wrap 120 cols + bono por progreso en checkCommand)
  // ---------------------------------------------------------------------------
  {
    const {
      parseBuildAndTestErrorsByFile,
      unwrapTerminalHardWrappedLines,
    } = await import('../src/agent/sdlc/nodes/phase3-qa-builder')

    // 25a. Recomposición de líneas partidas por consola ConPTY a 120 columnas
    const wrappedLine1 =
      "src/assets/bake.ts(465,7): error TS2353: Object literal may only specify known properties, and 'key' does not exist in t"
    assert.equal(wrappedLine1.length, 120)
    const wrappedOutput = [
      wrappedLine1,
      "ype 'BakedTextureEntry'.",
      "src/world/RackLayout.ts(245,5): error TS2353: Object literal may only specify known properties, and 'ballId' does not ex",
      "ist in type 'BallPlacement'.",
    ].join('\n')

    const unwrapped = unwrapTerminalHardWrappedLines(wrappedOutput)
    assert.ok(
      unwrapped.includes("does not exist in type 'BakedTextureEntry'."),
      `Debe recomponer la palabra partida en 120 cols (bake.ts): ${unwrapped}`,
    )
    assert.ok(
      unwrapped.includes("does not exist in type 'BallPlacement'."),
      `Debe recomponer la palabra partida en 120 cols (RackLayout.ts): ${unwrapped}`,
    )
    const parsedWrap = parseBuildAndTestErrorsByFile({
      stage: 'build',
      output: wrappedOutput,
      knownPaths: ['kawaii-billiard/src/assets/bake.ts', 'kawaii-billiard/src/world/RackLayout.ts'],
      projectRootDir: 'kawaii-billiard',
    })
    assert.ok(
      (parsedWrap.errorsByFile['kawaii-billiard/src/assets/bake.ts']?.[0] || '').includes("BakedTextureEntry"),
      'parseBuildAndTestErrorsByFile debe entregar el tipo completo BakedTextureEntry al sub-agente reparador',
    )
    assert.ok(
      (parsedWrap.errorsByFile['kawaii-billiard/src/world/RackLayout.ts']?.[0] || '').includes("BallPlacement"),
      'parseBuildAndTestErrorsByFile debe entregar el tipo completo BallPlacement al sub-agente reparador',
    )

    // 25b. Bono flexible por progreso en checkCommand incremental (3 -> 2 -> 1 -> 0 pasa en intento 3 -> VERIFIED)
    clearVirtualFiles()
    const bonusState = makeState()
    bonusState.projectCodingRules = {
      'billing-app': {
        projectId: 'billing-app',
        language: 'TypeScript',
        checkCommand: 'pnpm exec tsc --noEmit',
        rules: [],
      } as any,
    }
    const bonusSpec = buildDefaultComponentTechnicalSpec({
      comp: bonusState.componentsGraph['Billing.Core'],
      projectId: 'billing-app',
      projectRootDir: 'billing-app',
      sourceDir: 'billing-app/src',
      testDir: 'billing-app/tests',
      fileExtension: '.ts',
      archStandard: 'MODULAR_MONOLITH',
    })
    const bonusSpecPath = '.localloop/billing-app/doc/fase-2-diseno-tecnico/Billing.Core.spec.json'
    await writeWorkspaceFileDirect(bonusSpecPath, JSON.stringify(bonusSpec, null, 2))

    let bonusCheckCalls = 0
    setSubagentContractAuditorOverride(async () => ({
      verdict: 'PASS',
      missingOrDriftedExports: [],
      invalidInternalImports: [],
      disallowedExternalPackages: [],
    }))
    setSubagentRunnerOverride(async ({ task }) => ({
      sourceCode: task.ruta_codigo
        ? 'export interface BillingCoreResult { ok: boolean; data: string }\nexport class BillingCoreService { execute(input: string): BillingCoreResult { return { ok: true, data: input } } }\n'
        : undefined,
      testCode: task.ruta_test
        ? 'import { describe, it, expect } from "vitest";\nimport { BillingCoreService } from "../src/invoice.ts";\ndescribe("s", () => { it("ok", () => expect(new BillingCoreService().execute("x").ok).toBe(true)) })\n'
        : undefined,
    }))
    setPhase2IncrementalCheckRunnerOverride(async ({ attempt }) => {
      bonusCheckCalls++
      if (attempt === 0) {
        return {
          ok: false,
          exitCode: 2,
          output: [
            'billing-app/src/invoice.ts(1,1): error TS2339: e1',
            'billing-app/src/invoice.ts(2,1): error TS2339: e2',
            'billing-app/src/invoice.ts(3,1): error TS2339: e3',
          ].join('\n'),
        }
      }
      if (attempt === 1) {
        return {
          ok: false,
          exitCode: 2,
          output: [
            'billing-app/src/invoice.ts(1,1): error TS2339: e1',
            'billing-app/src/invoice.ts(2,1): error TS2339: e2',
          ].join('\n'),
        }
      }
      if (attempt === 2) {
        return {
          ok: false,
          exitCode: 2,
          output: 'billing-app/src/invoice.ts(1,1): error TS2339: e1',
        }
      }
      return { ok: true, exitCode: 0, output: '' }
    })
    try {
      const bonusRes = await node_phase2_implement_component({
        ...bonusState,
        activeComponentId: 'Billing.Core',
        componentsGraph: {
          ...bonusState.componentsGraph,
          'Billing.Core': {
            ...bonusState.componentsGraph['Billing.Core'],
            status: 'IN_BUILD',
            specFilePath: bonusSpecPath,
          },
        },
      })
      assert.equal(bonusCheckCalls, 4, 'Debe conceder bono por progreso (3->2->1->0) y ejecutar el intento 3')
      assert.equal(
        bonusRes.componentsGraph?.['Billing.Core']?.status,
        'VERIFIED',
        'El componente debe cerrar VERIFIED tras converger en el intento de bono por progreso',
      )
    } finally {
      setSubagentRunnerOverride(null)
      setSubagentContractAuditorOverride(null)
      setPhase2IncrementalCheckRunnerOverride(null)
    }
    console.log('✓ 25. Regresión Prueba 45: unwrap ConPTY 120 cols y bono por progreso en checkCommand verificados.')
  }

  console.log('\n✅ TODAS LAS PRUEBAS DE CONTRATOS JSON DETERMINISTAS PASARON.')
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err)
  process.exit(1)
})
