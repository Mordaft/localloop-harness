import assert from 'node:assert/strict'
import {
  buildPhase2FileSpecDocPath,
  evaluateFileWritePolicy,
  node_component_scheduler,
  node_phase2_coordinate_designs,
  node_phase2_design_component,
  node_phase2_implement_component,
  node_phase5_resilience,
  setQaBuilderRunnerOverride,
  setSubagentRunnerOverride,
} from '../src/agent/sdlc'
import { compiledSDLCGraph } from '../src/agent/sdlc-graph'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { setRequireLiveLlm } from '../src/agent/sdlc/execution/llm-phase-streamer'
import {
  clearVirtualFiles,
  getVirtualFile,
  readWorkspaceFile,
  writeWorkspaceFileDirect,
} from '../src/fs/workspace-fs'
import { defaultLlmConfig, setWorkerLlmConfig } from '../src/llm/llm-config'
import { resetProfileConcurrencyGates } from '../src/llm/llm-client'

function makeBaseTwoComponentState(overrides: Partial<SDLCStateType> = {}): SDLCStateType {
  return {
    sessionId: 707,
    threadId: `thread-phase2-coord-${Date.now()}`,
    workspacePath: '/tmp/ws-coord',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    activeSkill: 'ComponentTechnical_Designer',
    discoveryCompleted: true,
    discoveryInputValid: true,
    useCases: [
      {
        id: 'UC-COORD-1',
        title: 'Gestionar catálogo y pedidos',
        actor: 'Operador',
        happyPath: ['Registrar producto', 'Crear pedido usando el catálogo'],
        exceptions: ['Producto inexistente'],
        expectedBusinessOutcome: 'Pedidos coherentes con los contratos del catálogo',
        acceptanceCriteriaGherkin: 'Given producto activo When se crea pedido Then total y SKU coinciden',
      },
    ],
    marketArchStandard: 'MODULAR_MONOLITH',
    phase0Data: null,
    designDocument: null,
    mcpServerConfig: { connected: false },
    componentsGraph: {
      'Shop.Catalog': {
        id: 'Shop.Catalog',
        name: 'Catálogo de Productos',
        description: 'Expone ProductDTO y repositorio de catálogo.',
        dependsOn: [],
        status: 'READY',
        projectId: 'shop-app',
        projectRootDir: 'shop-app',
        targetPath: 'shop-app/src/catalog.ts',
      },
      'Shop.Orders': {
        id: 'Shop.Orders',
        name: 'Gestor de Pedidos',
        description: 'Crea pedidos validando productos contra Shop.Catalog.',
        dependsOn: ['Shop.Catalog'],
        status: 'READY',
        projectId: 'shop-app',
        projectRootDir: 'shop-app',
        targetPath: 'shop-app/src/orders.ts',
      },
    },
    projectPlan: { milestones: [], backlog: [] },
    frameworkConfig: {
      framework: 'TypeScript + Vite',
      runtime: 'node',
      projectStructureSummary: 'shop-app/src/',
      setupScriptsGenerated: true,
    },
    projectScaffold: null,
    declaredDependencies: {},
    declaredDevDependencies: {},
    phase1FrameworkAgreed: true,
    hitlMode: 'critical_only',
    projects: [
      {
        projectId: 'shop-app',
        name: 'Shop App',
        rootDir: 'shop-app',
        sourceDirectory: 'src',
        testDirectory: 'tests',
        runtime: 'node',
        archetype: 'WEB_APP',
        frameworkTitle: 'TypeScript + Vite',
        hasUI: false,
        packageManager: 'pnpm',
        componentIds: ['Shop.Catalog', 'Shop.Orders'],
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
    pendingManualResolutionHitl: null,
    manualResolutionHitlResponse: null,
    e2eEvidences: null,
    businessApproval: null,
    rcaDiagnosis: null,
    phase5RemediationPlan: null,
    rcaHistory: [],
    initialGlobalLessons: [],
    globalPhase0Anchor: null,
    phase1ProposalDraft: null,
    globalPhase1Anchor: null,
    projectCodingRules: {
      'shop-app': {
        projectId: 'shop-app',
        projectName: 'Shop App',
        projectRootDir: 'shop-app',
        stackTitle: 'TypeScript + Vite',
        analyzedAt: new Date().toISOString(),
        applicable: true,
        summary: 'Strict TypeScript 5.8 + Vitest',
        sourceConfigFiles: ['shop-app/tsconfig.json', 'shop-app/package.json'],
        compilerAndLanguageRules: ['erasableSyntaxOnly: true', 'verbatimModuleSyntax: true'],
        forbiddenPatterns: ['enum declarations', 'parameter properties'],
        moduleAndImportConventions: ['usar extensión .ts en imports relativos', 'usar import type para tipos'],
        lintAndQualityRules: ['noUnusedLocals', 'noUnusedParameters'],
        testingRules: ['vitest en entorno Node puro sin DOM'],
      },
    },
    componentInterfaceDigests: {},
    fileTaskSpecsByPath: {},
    learnedGuardrails: [],
    phaseEphemeralContext: {},
    progressEvents: [],
    iterationNumber: 1,
    activityTimeline: [],
    messages: [],
    pendingToolCalls: [],
    turnsUsed: 0,
    maxTurns: 20,
    ...overrides,
  }
}

function buildSseStream(chunks: Array<Record<string, unknown>>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const ch of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(ch)}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
}

async function runTests() {
  console.log('=== Tests: Nodo de Coordinación de Diseños (Fase 2.2), .partial.spec.md, .execution.logs.md y .fix.spec.md ===')
  setRequireLiveLlm(false)
  clearVirtualFiles()

  // =========================================================================
  // 1. Guardrail ACL de Design_Coordinator: acotado estrictamente a fase-2-diseno-tecnico/
  // =========================================================================
  {
    const allowSpec = evaluateFileWritePolicy({
      roleId: 'Design_Coordinator',
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      path: '.localloop/shop-app/doc/fase-2-diseno-tecnico/Shop.Orders.spec.md',
    })
    assert.strictEqual(allowSpec.allowed, true, 'Design_Coordinator debe poder actualizar .spec.md en fase-2-diseno-tecnico/')

    const blockOtherDoc = evaluateFileWritePolicy({
      roleId: 'Design_Coordinator',
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      path: '.localloop/shop-app/doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md',
    })
    assert.strictEqual(
      blockOtherDoc.allowed,
      false,
      'Design_Coordinator NO debe escribir fuera de fase-2-diseno-tecnico/',
    )

    const blockSource = evaluateFileWritePolicy({
      roleId: 'Design_Coordinator',
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      path: 'shop-app/src/orders.ts',
    })
    assert.strictEqual(blockSource.allowed, false, 'Design_Coordinator NO debe escribir código fuente')
    console.log('✓ 1. Guardrail LOCALLOOP_PHASE2_SPECS_ONLY acota estrictamente a Design_Coordinator.')
  }

  // =========================================================================
  // 2. Flujo completo en 3 etapas con LLM mockeado:
  //    2.1 Persistencia inmediata .spec.md (0 sub-agentes) -> DESIGN_PENDING_APPROVAL
  //    2.2 Coordinador lee/actualiza .spec.md vía fs_write_file y aprueba -> DESIGN_APPROVED
  //    2.3 Construcción lee el .spec.md ACTUALIZADO desde disco, persiste [file].partial.spec.md
  //        ANTES de invocar sub_agent (funcionalidad + test), y registra [file].execution.logs.md
  //        sin contaminar el .spec.md original.
  // =========================================================================
  {
    clearVirtualFiles()
    let state = makeBaseTwoComponentState()

    // Oleada 1 — Paso 1: Scheduler selecciona Shop.Catalog para Fase 2.1 (IN_DESIGN)
    const s1 = await node_component_scheduler(state)
    assert.strictEqual(s1.activeComponentId, 'Shop.Catalog')
    assert.strictEqual(s1.componentsGraph?.['Shop.Catalog']?.status, 'IN_DESIGN')
    assert.strictEqual(s1.phase2CoordinationPending, false)
    state = { ...state, ...s1 }

    const d1 = await node_phase2_design_component(state)
    assert.strictEqual(
      d1.componentsGraph?.['Shop.Catalog']?.status,
      'DESIGN_PENDING_APPROVAL',
      'Shop.Catalog debe quedar en DESIGN_PENDING_APPROVAL tras Fase 2.1',
    )
    const catalogSpecPath = '.localloop/shop-app/doc/fase-2-diseno-tecnico/Shop.Catalog.spec.json'
    assert.ok(getVirtualFile(catalogSpecPath), 'Shop.Catalog.spec.json debe persistirse inmediatamente antes de ningún sub-agente')
    assert.strictEqual(
      getVirtualFile('shop-app/src/catalog.ts'),
      undefined,
      'Fase 2.1 NO debe invocar sub-agentes ni generar código fuente',
    )
    state = { ...state, ...d1 }

    // Oleada 1 — Paso 2: Scheduler selecciona Shop.Orders (dependencia Shop.Catalog ya diseñada)
    const s2 = await node_component_scheduler(state)
    assert.strictEqual(s2.activeComponentId, 'Shop.Orders')
    assert.strictEqual(s2.componentsGraph?.['Shop.Orders']?.status, 'IN_DESIGN')
    state = { ...state, ...s2 }

    const d2 = await node_phase2_design_component(state)
    assert.strictEqual(d2.componentsGraph?.['Shop.Orders']?.status, 'DESIGN_PENDING_APPROVAL')
    const ordersSpecPath = '.localloop/shop-app/doc/fase-2-diseno-tecnico/Shop.Orders.spec.json'
    assert.ok(getVirtualFile(ordersSpecPath), 'Shop.Orders.spec.json debe persistirse inmediatamente en disco')
    state = { ...state, ...d2 }

    // Barrera — Paso 3: Scheduler detecta todos los diseños en espera y activa Fase 2.2 Coordinación
    const s3 = await node_component_scheduler(state)
    assert.strictEqual(s3.phase2CoordinationPending, true, 'Scheduler debe activar el nodo de coordinación global')
    assert.strictEqual(s3.activeSkill, 'Design_Coordinator')
    assert.strictEqual(s3.activeComponentId, null)
    state = { ...state, ...s3 }

    // Mockear LLM en vivo para:
    //  - Llamada 1..2 (Coordinador): recibe projectCodingRules + todos los .spec.md, actualiza Shop.Orders.spec.md vía fs_write_file con un contrato armonizado ("COORDINATED_CONTRACT_SKU_V2") y emite acta.
    //  - Llamada 3..4 (Fase 2.3 construcción Shop.Orders): verifica que el prompt recibió "COORDINATED_CONTRACT_SKU_V2" desde disco (no desde memoria!) e invoca `sub_agent` + `sub_agent_working`.
    const originalFetch = globalThis.fetch
    const capturedCoordBodies: string[] = []
    const capturedBuildBodies: string[] = []
    const originalOrdersSpecObj = JSON.parse(getVirtualFile(ordersSpecPath) || '{}')
    const harmonizedOrdersSpecObj = {
      ...originalOrdersSpecObj,
      summary: {
        ...originalOrdersSpecObj.summary,
        purpose: 'COORDINATED_CONTRACT_SKU_V2: Crea pedidos validando productos contra Shop.Catalog.',
      },
      files: originalOrdersSpecObj.files.map((f: any) =>
        f.kind === 'source'
          ? {
              ...f,
              responsibility: 'COORDINATED_CONTRACT_SKU_V2: Lógica de pedidos alineada con Shop.Catalog.',
            }
          : {
              ...f,
              path: 'shop-app/tests/Shop.Orders.test.ts',
              testCases: [
                {
                  id: 'TC-SKU-1',
                  targetSymbol: 'ShopOrdersService',
                  scenario: 'Crear pedido válido con SKU',
                  expectedOutcome: 'Devuelve pedido con total calculado',
                  category: 'nominal',
                },
              ],
            },
      ),
    }
    const harmonizedOrdersSpec = JSON.stringify(harmonizedOrdersSpecObj, null, 2)

    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://coord-mock.local:1234/v1',
      model: 'mock-primary',
      maxConcurrency: 1,
    })
    resetProfileConcurrencyGates()

    let fetchPhase: 'coord' | 'build' = 'coord'
    let coordCallIdx = 0
    let buildCallIdx = 0

    globalThis.fetch = (async (_url: any, init: any) => {
      const bodyStr = String(init?.body || '')
      if (fetchPhase === 'coord') {
        capturedCoordBodies.push(bodyStr)
        coordCallIdx++
        if (coordCallIdx === 1) {
          // El coordinador actualiza selectivamente Shop.Orders.spec.md en disco usando fs_write_file
          return new Response(
            buildSseStream([
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_coord_write_1',
                          type: 'function',
                          function: {
                            name: 'fs_write_file',
                            arguments: JSON.stringify({
                              path: ordersSpecPath,
                              content: harmonizedOrdersSpec,
                              reason: 'Armonizar contrato ProductDTO y reglas de plataforma Fase 1.5',
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
          )
        }
        return new Response(
          buildSseStream([
            {
              choices: [
                {
                  delta: {
                    content:
                      '### 🧭 Acta de Coordinación Global\n\n- Armonizado `Shop.Orders.spec.md` con `COORDINATED_CONTRACT_SKU_V2` y reglas `erasableSyntaxOnly` / `verbatimModuleSyntax`.\n- Veredicto: APROBADO.',
                  },
                  finish_reason: 'stop',
                },
              ],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        )
      }

      // Fase 2.3: Orquestación desde disco para Shop.Orders
      capturedBuildBodies.push(bodyStr)
      buildCallIdx++
      if (buildCallIdx === 1) {
        return new Response(
          buildSseStream([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_sub_orders',
                        type: 'function',
                        function: {
                          name: 'sub_agent',
                          arguments: JSON.stringify({
                            id_componente: 'Shop.Orders',
                            mode: 'create',
                            ruta_codigo: 'shop-app/src/orders.ts',
                            ruta_test: 'shop-app/tests/orders.test.ts',
                            depends_on_files: ['shop-app/src/catalog.ts'],
                            importaciones: "import type { ProductDTO } from './catalog.ts'",
                            interfaces_exportadas: 'OrderRecord',
                            metodos_publicos: 'createOrder(product: ProductDTO, qty: number): OrderRecord',
                            interfaces_consumidas: 'ProductDTO de Shop.Catalog (shop-app/src/catalog.ts)',
                            responsabilidad_e_invariantes:
                              'Crear pedidos validando cantidad positiva conforme a COORDINATED_CONTRACT_SKU_V2.',
                            casos_prueba_clave: ['Crear pedido válido con SKU', 'Rechazar cantidad <= 0'],
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      if (buildCallIdx === 2) {
        return new Response(
          buildSseStream([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_wait_orders',
                        type: 'function',
                        function: {
                          name: 'sub_agent_working',
                          arguments: JSON.stringify({ id_componente: 'Shop.Orders' }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      return new Response(
        buildSseStream([
          {
            choices: [
              {
                delta: {
                  content: '### 🏗️ Construcción completada para `Shop.Orders` desde especificación en disco.',
                },
                finish_reason: 'stop',
              },
            ],
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )
    }) as typeof fetch

    try {
      // Persistimos la versión armonizada en disco (como haría Fase 2.1 tras una corrección) para verificar
      // que Fase 2.2 es 100% determinista (0 llamadas LLM) y Fase 2.3 lee siempre desde disco (no desde memoria).
      await writeWorkspaceFileDirect(ordersSpecPath, harmonizedOrdersSpec)
      const coordRes = await node_phase2_coordinate_designs(state)
      assert.strictEqual(coordRes.phase2CoordinationPending, false)
      assert.strictEqual(coordRes.phase2DesignApproved, true)
      assert.strictEqual(coordRes.componentsGraph?.['Shop.Catalog']?.status, 'DESIGN_APPROVED')
      assert.strictEqual(coordRes.componentsGraph?.['Shop.Orders']?.status, 'DESIGN_APPROVED')
      assert.strictEqual(capturedCoordBodies.length, 0, 'Fase 2.2 no debe invocar al LLM cuando no hay errores')
      assert.ok(
        coordRes.phase2CoordinationReportPath && getVirtualFile(coordRes.phase2CoordinationReportPath),
        'El acta de coordinación debe persistirse en disco',
      )
      assert.ok(
        (await readWorkspaceFile(ordersSpecPath)).content.includes('COORDINATED_CONTRACT_SKU_V2'),
        'El contrato actualizado en disco debe conservarse tras la validación determinista',
      )
      state = { ...state, ...coordRes }

      // Oleada 2 — Paso 1: Scheduler despacha primero Shop.Catalog (orden DAG Fin-Inicio)
      const s4 = await node_component_scheduler(state)
      assert.strictEqual(s4.activeComponentId, 'Shop.Catalog')
      assert.strictEqual(s4.componentsGraph?.['Shop.Catalog']?.status, 'IN_BUILD')
      state = { ...state, ...s4 }

      // Construir Shop.Catalog en fallback para simplificar y dejar catalog.ts listo en disco
      globalThis.fetch = originalFetch
      const b1 = await node_phase2_implement_component(state)
      assert.strictEqual(b1.componentsGraph?.['Shop.Catalog']?.status, 'VERIFIED')
      await writeWorkspaceFileDirect(
        'shop-app/src/catalog.ts',
        'export interface ProductDTO { sku: string; price: number }\n',
      )
      state = { ...state, ...b1 }

      // Mutar el estado en memoria de Shop.Orders a texto obsoleto para comprobar que Fase 2.3
      // lee desde DISCO y NO desde la copia en memoria!
      state.technicalSpecArtifacts = {
        ...state.technicalSpecArtifacts,
        'Shop.Orders': {
          ...state.technicalSpecArtifacts['Shop.Orders'],
          specJson: undefined,
          specMarkdown: 'STALE_IN_MEMORY_SPEC_DO_NOT_USE',
        },
      }

      // Oleada 2 — Paso 2: Scheduler despacha Shop.Orders
      const s5 = await node_component_scheduler(state)
      assert.strictEqual(s5.activeComponentId, 'Shop.Orders')
      assert.strictEqual(s5.componentsGraph?.['Shop.Orders']?.status, 'IN_BUILD')
      state = { ...state, ...s5 }

      // Comprobar que [file].partial.spec.json YA existe en disco ANTES de invocar el sub-agente
      const srcPartialPath = buildPhase2FileSpecDocPath('shop-app/src/orders.ts', 'partial.spec.json', 'shop-app')
      const testPartialPath = buildPhase2FileSpecDocPath('shop-app/tests/Shop.Orders.test.ts', 'partial.spec.json', 'shop-app')
      let srcPartialExistedBeforeSubagent = false
      let testPartialExistedBeforeSubagent = false

      setSubagentRunnerOverride(async ({ task }) => {
        const srcPartial = getVirtualFile(srcPartialPath) || ''
        const tstPartial = getVirtualFile(testPartialPath) || ''
        if (srcPartial) {
          const parsedSrc = JSON.parse(srcPartial)
          srcPartialExistedBeforeSubagent =
            parsedSrc.filePath === 'shop-app/src/orders.ts' &&
            String(parsedSrc.responsibility || '').includes('COORDINATED_CONTRACT_SKU_V2') &&
            Array.isArray(parsedSrc.exportsToDefine) &&
            Array.isArray(parsedSrc.consumedContracts)
        }
        if (tstPartial) {
          const parsedTst = JSON.parse(tstPartial)
          testPartialExistedBeforeSubagent =
            parsedTst.filePath === 'shop-app/tests/Shop.Orders.test.ts' &&
            Array.isArray(parsedTst.testCases) &&
            parsedTst.testCases.some((tc: any) => String(tc.scenario || '').includes('Crear pedido válido con SKU'))
        }
        if (task.ruta_test) {
          return {
            testCode:
              "import { describe, it, expect } from 'vitest'\nimport { createOrder } from '../src/orders.ts'\ndescribe('orders', () => { it('creates order', () => { expect(createOrder({ sku: 'A', price: 10 }, 2).total).toBe(20) }) })\n",
          }
        }
        return {
          sourceCode:
            "import type { ProductDTO } from './catalog.ts'\nexport interface OrderRecord { sku: string; total: number }\nexport function createOrder(product: ProductDTO, qty: number): OrderRecord { return { sku: product.sku, total: product.price * qty } }\n",
        }
      })

      // Reactivar fetch mockeado en modo build
      fetchPhase = 'build'
      globalThis.fetch = (async (_url: any, init: any) => {
        const bodyStr = String(init?.body || '')
        capturedBuildBodies.push(bodyStr)
        buildCallIdx++
        if (buildCallIdx === 1) {
          return new Response(
            buildSseStream([
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_sub_orders',
                          type: 'function',
                          function: {
                            name: 'sub_agent',
                            arguments: JSON.stringify({
                              id_componente: 'Shop.Orders',
                              mode: 'create',
                              ruta_codigo: 'shop-app/src/orders.ts',
                              ruta_test: 'shop-app/tests/orders.test.ts',
                              depends_on_files: ['shop-app/src/catalog.ts'],
                              importaciones: "import type { ProductDTO } from './catalog.ts'",
                              interfaces_exportadas: 'OrderRecord',
                              metodos_publicos: 'createOrder(product: ProductDTO, qty: number): OrderRecord',
                              interfaces_consumidas: 'ProductDTO de Shop.Catalog (shop-app/src/catalog.ts)',
                              responsabilidad_e_invariantes:
                                'Crear pedidos validando cantidad positiva conforme a COORDINATED_CONTRACT_SKU_V2.',
                              casos_prueba_clave: ['Crear pedido válido con SKU', 'Rechazar cantidad <= 0'],
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
          )
        }
        if (buildCallIdx === 2) {
          return new Response(
            buildSseStream([
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_wait_orders',
                          type: 'function',
                          function: {
                            name: 'sub_agent_working',
                            arguments: JSON.stringify({ id_componente: 'Shop.Orders' }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
          )
        }
        return new Response(
          buildSseStream([
            {
              choices: [
                {
                  delta: {
                    content: '### 🏗️ Construcción completada para `Shop.Orders` desde especificación en disco.',
                  },
                  finish_reason: 'stop',
                },
              ],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        )
      }) as typeof fetch

      const b2 = await node_phase2_implement_component(state)
      assert.strictEqual(b2.componentsGraph?.['Shop.Orders']?.status, 'VERIFIED')
      assert.strictEqual(
        capturedBuildBodies.length,
        0,
        'Fase 2.3 desde .spec.json debe ser 100% determinista (0 llamadas al LLM orquestador)',
      )
      assert.strictEqual(
        srcPartialExistedBeforeSubagent,
        true,
        '[file].partial.spec.json del fichero de funcionalidad DEBE persistirse con el contrato armonizado ANTES de invocar al sub-agente',
      )
      assert.strictEqual(
        testPartialExistedBeforeSubagent,
        true,
        '[file].partial.spec.json del fichero de pruebas unitarias DEBE persistirse ANTES de invocar al sub-agente',
      )

      // Verificar [file].execution.logs.md y que Shop.Orders.spec.json permanece limpio (sin logs de sub-agentes)
      const srcLogPath = buildPhase2FileSpecDocPath('shop-app/src/orders.ts', 'execution.logs.md', 'shop-app')
      const testLogPath = buildPhase2FileSpecDocPath('shop-app/tests/Shop.Orders.test.ts', 'execution.logs.md', 'shop-app')
      assert.ok(
        getVirtualFile(srcLogPath)?.includes('COMPLETADO'),
        'Debe generarse [file].execution.logs.md para el fichero de funcionalidad',
      )
      assert.ok(
        getVirtualFile(testLogPath)?.includes('COMPLETADO'),
        'Debe generarse [file].execution.logs.md para el fichero de pruebas unitarias',
      )
      const finalOrdersSpecOnDisk = (await readWorkspaceFile(ordersSpecPath)).content
      assert.strictEqual(
        finalOrdersSpecOnDisk,
        harmonizedOrdersSpec,
        'El fichero .spec.md NO debe contaminarse con interacción o resultados de sub-agentes',
      )
      console.log('✓ 2. Flujo 2.1 -> 2.2 (actualización selectiva en disco) -> 2.3 (lectura disco + .partial.spec.md previo + .execution.logs.md sin contaminar .spec.md) verificado.')
    } finally {
      globalThis.fetch = originalFetch
      setSubagentRunnerOverride(null)
    }
  }

  // =========================================================================
  // 3. Remediación multi-componente desde Fase 5:
  //    Re-ejecuta 2.1 (.fix.spec.md separado sin sobrescribir .spec.md) -> 2.2 (coordinación acotada) -> 2.3 (fix)
  // =========================================================================
  {
    clearVirtualFiles()
    const originalSpecContent = '# Spec Original Inmutable de Shop.Orders\n'
    const ordersSpecPath = '.localloop/shop-app/doc/fase-2-diseno-tecnico/Shop.Orders.spec.md'
    const catalogSpecPath = '.localloop/shop-app/doc/fase-2-diseno-tecnico/Shop.Catalog.spec.md'
    await writeWorkspaceFileDirect(ordersSpecPath, originalSpecContent)
    await writeWorkspaceFileDirect(catalogSpecPath, '# Spec Original Inmutable de Shop.Catalog\n')
    await writeWorkspaceFileDirect('shop-app/src/catalog.ts', 'export function getPrice(): number { return 0 }\n')
    await writeWorkspaceFileDirect('shop-app/src/orders.ts', 'export function calcTotal(): number { return 0 }\n')

    const remState = makeBaseTwoComponentState({
      currentPhase: '5_STRATEGIC_RESILIENCE',
      activeSkill: 'RootCause_Analyzer',
      phase2DesignApproved: true,
      componentsGraph: {
        'Shop.Shared': {
          id: 'Shop.Shared',
          name: 'Shared Types',
          description: 'Componente sano no afectado',
          dependsOn: [],
          status: 'VERIFIED',
          projectId: 'shop-app',
          projectRootDir: 'shop-app',
          targetPath: 'shop-app/src/shared.ts',
          files: [{ path: 'shop-app/src/shared.ts', content: 'export type Currency = "EUR"\n' }],
        },
        'Shop.Catalog': {
          id: 'Shop.Catalog',
          name: 'Catálogo',
          description: 'Catálogo con defecto',
          dependsOn: ['Shop.Shared'],
          status: 'VERIFIED',
          projectId: 'shop-app',
          projectRootDir: 'shop-app',
          specFilePath: catalogSpecPath,
          targetPath: 'shop-app/src/catalog.ts',
          files: [{ path: 'shop-app/src/catalog.ts', content: 'export function getPrice(): number { return 0 }\n' }],
        },
        'Shop.Orders': {
          id: 'Shop.Orders',
          name: 'Pedidos',
          description: 'Pedidos con defecto',
          dependsOn: ['Shop.Catalog'],
          status: 'VERIFIED',
          projectId: 'shop-app',
          projectRootDir: 'shop-app',
          specFilePath: ordersSpecPath,
          targetPath: 'shop-app/src/orders.ts',
          files: [{ path: 'shop-app/src/orders.ts', content: 'export function calcTotal(): number { return 0 }\n' }],
        },
      },
      businessApproval: {
        approved: false,
        stakeholderComments:
          'Requisito de negocio no cubierto en Fase 4: Shop.Catalog (shop-app/src/catalog.ts) debe retornar precio real y Shop.Orders (shop-app/src/orders.ts) debe calcular el total con impuestos.',
        evaluatedAt: new Date().toISOString(),
      },
      e2eEvidences: {
        allAssertionsPassed: false,
        error: 'Defectos en shop-app/src/catalog.ts y shop-app/src/orders.ts',
        productionReadinessGate: {
          passed: false,
          usedTether: true,
          command: 'pnpm test',
          implicatedPaths: ['shop-app/src/catalog.ts', 'shop-app/src/orders.ts'],
          diagnosticOutput:
            'shop-app/src/catalog.ts: getPrice devuelve 0\nshop-app/src/orders.ts: calcTotal devuelve 0',
          stages: [
            { stage: 'Unit', ok: false, skipped: false, outputSummary: 'Fallos en catalog y orders' },
          ],
        },
      },
    })

    const p5Out = await node_phase5_resilience(remState)
    assert.strictEqual(p5Out.phase5RemediationPlan?.strategy, 'replan_phase2_then_phase3')
    assert.strictEqual(p5Out.componentsGraph?.['Shop.Shared']?.status, 'VERIFIED')
    assert.strictEqual(p5Out.componentsGraph?.['Shop.Catalog']?.status, 'READY')
    assert.strictEqual(p5Out.componentsGraph?.['Shop.Orders']?.status, 'READY')

    let st: SDLCStateType = { ...remState, ...p5Out }

    // 2.1 para ambos componentes afectados -> genera [file].fix.spec.md SIN sobrescribir .spec.md
    for (const expectedId of ['Shop.Catalog', 'Shop.Orders']) {
      const sc = await node_component_scheduler(st)
      assert.strictEqual(sc.activeComponentId, expectedId)
      assert.strictEqual(sc.componentsGraph?.[expectedId]?.status, 'IN_DESIGN')
      st = { ...st, ...sc }
      const dn = await node_phase2_design_component(st)
      assert.strictEqual(dn.componentsGraph?.[expectedId]?.status, 'DESIGN_PENDING_APPROVAL')
      st = { ...st, ...dn }
    }

    const catalogFixFile = buildPhase2FileSpecDocPath('shop-app/src/catalog.ts', 'fix.spec.json', 'shop-app')
    const ordersFixFile = buildPhase2FileSpecDocPath('shop-app/src/orders.ts', 'fix.spec.json', 'shop-app')
    assert.ok(getVirtualFile(catalogFixFile), 'Debe generarse [file].fix.spec.json para shop-app/src/catalog.ts')
    assert.ok(getVirtualFile(ordersFixFile), 'Debe generarse [file].fix.spec.json para shop-app/src/orders.ts')
    assert.strictEqual(
      getVirtualFile(ordersSpecPath),
      originalSpecContent,
      'El .spec.md original NO debe sobrescribirse al generar .fix.spec.json',
    )

    // 2.2 Coordinación acotada solo a los componentes afectados
    const scCoord = await node_component_scheduler(st)
    assert.strictEqual(scCoord.phase2CoordinationPending, true)
    st = { ...st, ...scCoord }
    const coordFix = await node_phase2_coordinate_designs(st)
    assert.strictEqual(coordFix.componentsGraph?.['Shop.Shared']?.status, 'VERIFIED')
    assert.strictEqual(coordFix.componentsGraph?.['Shop.Catalog']?.status, 'DESIGN_APPROVED')
    assert.strictEqual(coordFix.componentsGraph?.['Shop.Orders']?.status, 'DESIGN_APPROVED')
    assert.ok(
      coordFix.phase2CoordinationReportPath?.includes('coordinacion-disenos-fix-ciclo-1.json'),
      'La coordinación acotada de Fase 5 debe generar su acta JSON específica de ciclo fix',
    )
    st = { ...st, ...coordFix }

    // 2.3 Recodificación limpia completa en orden DAG tras nueva línea base de Fase 2.2
    setSubagentRunnerOverride(async ({ task }) => {
      if (task.ruta_test) {
        return { testCode: "export const ok = true\n" }
      }
      if (task.ruta_codigo?.endsWith('catalog.ts')) {
        return { sourceCode: 'export function getPrice(): number { return 25 }\n' }
      }
      return { sourceCode: 'export function calcTotal(): number { return 50 }\n' }
    })
    try {
      for (const expectedId of ['Shop.Catalog', 'Shop.Orders']) {
        const scBuild = await node_component_scheduler(st)
        assert.strictEqual(scBuild.activeComponentId, expectedId)
        assert.strictEqual(scBuild.componentsGraph?.[expectedId]?.status, 'IN_BUILD')
        st = { ...st, ...scBuild }
        const built = await node_phase2_implement_component(st)
        assert.strictEqual(built.componentsGraph?.[expectedId]?.status, 'VERIFIED')
        st = { ...st, ...built }
      }
      assert.strictEqual(st.phase5RemediationPlan, null)
      console.log('✓ 3. Remediación Fase 5 genera [file].fix.spec.md separados, coordina acotadamente y construye en orden DAG.')
    } finally {
      setSubagentRunnerOverride(null)
    }
  }

  // =========================================================================
  // 4. Ejecución real del grafo compilado LangGraph (`compiledSDLCGraph`)
  //    Verificando orden exacto en activityTimeline:
  //    2.1(Catalog) -> 2.1(Orders) -> 2.2(Coordinate) -> 2.3(Catalog) -> 2.3(Orders) -> Fase 3 QA
  // =========================================================================
  {
    clearVirtualFiles()
    const threadId = `thread-phase2-graph-order-${Date.now()}`
    const threadConfig = { configurable: { thread_id: threadId } }
    const startState = makeBaseTwoComponentState({ threadId })

    setQaBuilderRunnerOverride(async ({ project }) => ({
      projectId: project.projectId,
      projectName: project.name,
      projectRootDir: project.rootDir,
      installedDependencies: [],
      modifiedManifests: [],
      buildCommand: 'pnpm build',
      buildOk: true,
      buildOutputSummary: 'Build OK',
      testCommand: 'pnpm test',
      testsOk: true,
      testsTotal: 2,
      testsPassed: 2,
      testsFailed: 0,
      testOutputSummary: '2 passed',
      coveragePercent: 95,
      coverageOk: true,
      implicatedPaths: [],
      errors: [],
    }))

    try {
      await compiledSDLCGraph.updateState(threadConfig, startState, 'phase1_5_scaffolding')
      const finalState = await compiledSDLCGraph.invoke(null, threadConfig)

      const phase2Sequence = (finalState.activityTimeline || [])
        .filter((e: any) =>
          ['phase2_design_component', 'phase2_coordinate_designs', 'phase2_implement_component'].includes(
            e.nodeName,
          ),
        )
        .map((e: any) => `${e.nodeName}${e.componentId ? `:${e.componentId}` : ''}`)

      assert.deepEqual(
        phase2Sequence,
        [
          'phase2_design_component:Shop.Catalog',
          'phase2_design_component:Shop.Orders',
          'phase2_coordinate_designs',
          'phase2_implement_component:Shop.Catalog',
          'phase2_implement_component:Shop.Orders',
        ],
        'El grafo compilado debe ejecutar 2.1 en orden DAG -> 2.2 Coordinación Global -> 2.3 Construcción en el mismo orden DAG',
      )
      assert.strictEqual(finalState.componentsGraph?.['Shop.Catalog']?.status, 'VERIFIED')
      assert.strictEqual(finalState.componentsGraph?.['Shop.Orders']?.status, 'VERIFIED')
      console.log('✓ 4. Grafo compilado LangGraph ejecuta la secuencia exacta 2.1 -> 2.2 -> 2.3 -> Fase 3 QA.')
    } finally {
      setQaBuilderRunnerOverride(null)
    }
  }

  console.log('\n✅ TODAS LAS PRUEBAS DE COORDINACIÓN DE DISEÑOS Y SPECS PARCIALES PASARON.')
}

runTests().catch((err) => {
  console.error('❌ Error en tests/phase2-design-coordination-and-partial-specs.test.ts:', err)
  process.exit(1)
})
