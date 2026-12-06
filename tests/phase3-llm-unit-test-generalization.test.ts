import assert from 'node:assert'
import {
  buildUnitTestCommandTemplate,
  classifyCliFailureKind,
  node_phase3_implement_component,
  node_phase3_unit_tests,
  planUnitTestExecutionWithLlm,
  setUnitTestPlannerOverride,
  setUnitTestValidatorOverride,
  UNIT_TEST_FILE_PLACEHOLDER,
} from '../src/agent/sdlc'
import {
  buildGlobalPhase0Anchor,
  buildGlobalPhase1Anchor,
  buildScopedPhase1ComponentTestContext,
  extractPublicImportedPackagesFromFiles,
} from '../src/agent/context/context-assembler'
import { defaultLlmConfig, setWorkerLlmConfig } from '../src/llm/llm-config'
import { resetProfileConcurrencyGates } from '../src/llm/llm-client'
import {
  analyzeAndAssignMcpCapabilities,
  clearMcpCapabilityCache,
  type McpToolDefinition,
} from '../src/mcp/mcp-client'
import { clearVirtualFiles, getVirtualFile } from '../src/fs/workspace-fs'
import type { ComponentNode, SDLCStateType } from '../src/agent/sdlc-state'

async function runTests(): Promise<void> {
  console.log('=== Pruebas: Generalización LLM de Fase 3.2 (Pruebas Unitarias Agnósticas, Shell Explícito y Re-planificación) ===\n')

  const originalFetch = globalThis.fetch
  clearVirtualFiles()
  clearMcpCapabilityCache()

  try {
    // =========================================================================
    // [Test 1] Planificación LLM multi-lenguaje (Flutter mobile + Java Maven)
    // =========================================================================
    console.log('[Test 1] Verificando planUnitTestExecutionWithLlm en stacks arbitrarios (Flutter y Java/Maven)...')

    const flutterComp: ComponentNode = {
      id: 'wallet_card',
      name: 'Wallet Card Widget',
      description: 'Componente mobile UI en Flutter/Dart',
      dependsOn: [],
      status: 'IN_BUILD',
      projectId: 'mobile',
      projectRootDir: 'apps/mobile',
      files: [
        { path: 'apps/mobile/lib/wallet_card.dart', content: 'class WalletCard {}' },
        { path: 'apps/mobile/test/wallet_card_test.dart', content: 'void main() {}' },
      ],
    }

    const flutterPlan = await planUnitTestExecutionWithLlm({
      compId: 'wallet_card',
      comp: flutterComp,
      state: {
        projects: [
          {
            projectId: 'mobile',
            name: 'Mobile App',
            rootDir: 'apps/mobile',
            sourceDirectory: 'lib',
            testDirectory: 'test',
            runtime: 'dart',
            archetype: 'MOBILE_APP',
            frameworkTitle: 'Flutter 3 + Dart',
            hasUI: true,
            componentIds: ['wallet_card'],
          },
        ],
      },
      tetherAvailable: true,
      availableShells: ['powershell.exe', 'pwsh', 'cmd.exe'],
      defaultSandboxMethod: 'browser_iframe_sandbox',
      customPlanner: async () => ({
        strategy: 'tether_cli',
        shell: 'pwsh',
        workingDir: 'apps/mobile',
        command: 'flutter test test/wallet_card_test.dart',
        expectedOutcome: 'All tests passed!',
        reason: 'Componente Flutter/Dart requiere ejecución nativa mediante Tether CLI en pwsh.',
      }),
    })

    assert.strictEqual(flutterPlan.strategy, 'tether_cli', 'Debe priorizar tether_cli para Flutter cuando Tether está activo')
    assert.strictEqual(flutterPlan.shell, 'pwsh', 'Debe respetar el shell explícito elegido por el LLM')
    assert.ok(
      flutterPlan.command.includes('Push-Location "apps\\mobile"') &&
        flutterPlan.command.includes('flutter test test/wallet_card_test.dart'),
      `Debe acotar automáticamente el comando a workingDir con sintaxis PowerShell (obtenido: ${flutterPlan.command})`,
    )

    // Si Tether NO está activo, un plan `tether_cli` se degrada automáticamente a `hitl` conservando shell/command
    const javaPlanOffline = await planUnitTestExecutionWithLlm({
      compId: 'order_service',
      comp: {
        id: 'order_service',
        name: 'Order Service',
        description: 'Microservicio Spring Boot Java',
        dependsOn: [],
        status: 'IN_BUILD',
        projectId: 'orders',
        projectRootDir: 'services/orders',
        files: [
          { path: 'services/orders/src/main/java/OrderService.java', content: 'class OrderService {}' },
          { path: 'services/orders/src/test/java/OrderServiceTest.java', content: 'class OrderServiceTest {}' },
        ],
      },
      state: {},
      tetherAvailable: false,
      availableShells: ['bash'],
      defaultSandboxMethod: 'js_sandbox',
      customPlanner: async () => ({
        strategy: 'tether_cli',
        shell: 'bash',
        workingDir: 'services/orders',
        command: 'mvn -q test -Dtest=OrderServiceTest',
        reason: 'Requiere JVM/Maven',
      }),
    })
    assert.strictEqual(javaPlanOffline.strategy, 'hitl', 'Sin Tether activo, tether_cli debe degradarse limpiamente a hitl')
    assert.strictEqual(javaPlanOffline.shell, 'bash')
    assert.ok(javaPlanOffline.command.includes('cd "services/orders" && mvn -q test -Dtest=OrderServiceTest'))
    console.log('✓ Test 1 superado: planificación agnóstica con shell y comando explícitos.')

    // =========================================================================
    // [Test 2] Clasificador de fallos COMMAND_OR_ENV_ERROR vs CODE_OR_TEST_DEFECT
    // =========================================================================
    console.log('\n[Test 2] Verificando classifyCliFailureKind...')
    assert.strictEqual(
      classifyCliFailureKind('powershell.exe does not support "&&" statement chaining'),
      'COMMAND_OR_ENV_ERROR',
    )
    assert.strictEqual(
      classifyCliFailureKind("The token '&&' is not a valid statement separator in this version."),
      'COMMAND_OR_ENV_ERROR',
    )
    assert.strictEqual(
      classifyCliFailureKind('Error: invalid shell "fish"'),
      'COMMAND_OR_ENV_ERROR',
    )
    assert.strictEqual(
      classifyCliFailureKind('FAIL tests/order.test.ts\nAssertionError: expected 42 to equal 43'),
      'CODE_OR_TEST_DEFECT',
    )
    console.log('✓ Test 2 superado: clasificación precisa de error de comando/shell frente a defecto de código.')

    // =========================================================================
    // [Test 3] node_phase3_unit_tests: Prioridad Tether + shell explícito +
    //          re-planificación ante COMMAND_OR_ENV_ERROR + evaluación de cobertura
    // =========================================================================
    console.log('\n[Test 3] Verificando node_phase3_unit_tests con Tether CLI, re-planificación de shell y cobertura...')

    const tetherToolDef: McpToolDefinition = {
      serverName: 'tether',
      serverUrl: 'http://localhost:7434/mcp',
      name: 'session_exec',
      qualifiedName: 'mcp_tether_session_exec',
      description: '[MCP: tether] Ejecuta comandos CLI en el host',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          shell: { type: 'string', enum: ['powershell.exe', 'pwsh', 'cmd.exe'] },
        },
        required: ['command', 'shell'],
      },
    }

    await analyzeAndAssignMcpCapabilities({
      preDiscoveredTools: [tetherToolDef],
      forceRefresh: true,
    })

    const receivedCalls: Array<{ command: string; shell: string }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const bodyText = typeof init?.body === 'string' ? init.body : ''
      if (url.includes('7434') && bodyText.includes('tools/call')) {
        const parsed = JSON.parse(bodyText)
        const args = parsed.params?.arguments || {}
        receivedCalls.push({ command: String(args.command || ''), shell: String(args.shell || '') })

        // Intento 1: falla por flag desconocido en el comando (error COMMAND_OR_ENV_ERROR)
        if (String(args.command || '').includes('--invalid-runner-flag')) {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: parsed.id || 'call-1',
              result: {
                exitCode: 1,
                stdout: '',
                stderr: 'Could not find an option named "invalid-runner-flag". unknown flag --invalid-runner-flag',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        // Intento 2 (tras re-planificación a pwsh y comando corregido): pasa con cobertura >85%
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id || 'call-2',
            result: {
              exitCode: 0,
              stdout: 'All tests passed! (12/12)\nlib/wallet_card.dart: 93.4% lines covered',
              stderr: '',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return originalFetch(input, init)
    }) as typeof fetch

    let plannerInvocations = 0
    setUnitTestPlannerOverride(async (params) => {
      plannerInvocations++
      if (!params.priorFailureContext) {
        return {
          strategy: 'tether_cli',
          shell: 'powershell.exe',
          workingDir: 'apps/mobile',
          command: 'Push-Location "apps\\mobile"; try { flutter test --invalid-runner-flag test/wallet_card_test.dart } finally { Pop-Location }',
          expectedOutcome: 'All tests passed!',
          reason: 'Ejecutar Flutter test vía Tether CLI.',
        }
      }
      // Re-planificación tras COMMAND_OR_ENV_ERROR: cambia a pwsh y elimina el flag inválido
      return {
        strategy: 'tether_cli',
        shell: 'pwsh',
        workingDir: 'apps/mobile',
        command: 'Push-Location "apps\\mobile"; try { flutter test test/wallet_card_test.dart --coverage } finally { Pop-Location }',
        expectedOutcome: 'All tests passed!',
        reason: 'Eliminado flag inválido y cambiado shell a pwsh.',
      }
    })

    setUnitTestValidatorOverride(async ({ exitCode }) => {
      if (exitCode !== 0) {
        return {
          isValid: false,
          reason: 'Flag desconocido --invalid-runner-flag en runner flutter test',
          failureKind: 'COMMAND_OR_ENV_ERROR',
          validatedBy: 'custom_validator',
        }
      }
      return {
        isValid: true,
        reason: 'Suite Flutter completada sin errores.',
        fileCoverages: [{ filePath: 'apps/mobile/lib/wallet_card.dart', linePercent: 93.4 }],
        validatedBy: 'custom_validator',
      }
    })

    const state = {
      sessionId: 0,
      threadId: 'thread-p3-gen',
      workspacePath: process.cwd().replace(/\\/g, '/'),
      activeComponentId: 'wallet_card',
      activeSkill: 'UnitTest_Engineer',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      projects: [
        {
          projectId: 'mobile',
          name: 'Mobile App',
          rootDir: 'apps/mobile',
          sourceDirectory: 'lib',
          testDirectory: 'test',
          runtime: 'dart',
          archetype: 'MOBILE_APP',
          frameworkTitle: 'Flutter 3 + Dart',
          hasUI: true,
          componentIds: ['wallet_card'],
        },
      ],
      componentsGraph: {
        wallet_card: flutterComp,
      },
      unitEvidences: {},
      progressEvents: [],
      messages: [],
      componentRepairCounts: {},
    } as unknown as SDLCStateType

    const result = await node_phase3_unit_tests(state)

    assert.strictEqual(plannerInvocations, 2, 'El planificador LLM debe haberse invocado inicialmente y una vez más al re-planificar el COMMAND_OR_ENV_ERROR')
    assert.strictEqual(receivedCalls.length, 2, 'Tether CLI debe haberse ejecutado dos veces (intento inicial + re-planificado)')
    assert.strictEqual(receivedCalls[0].shell, 'powershell.exe', 'El intento 1 debe pasar el shell explícito del plan')
    assert.strictEqual(receivedCalls[1].shell, 'pwsh', 'El intento 2 debe pasar el shell re-planificado (pwsh)')
    assert.strictEqual(result.componentsGraph?.wallet_card?.status, 'VERIFIED', 'El componente debe quedar VERIFIED tras la re-planificación exitosa')
    assert.strictEqual((result.unitEvidences?.wallet_card as any)?.modo, 'tether_cli')
    assert.strictEqual((result.unitEvidences?.wallet_card as any)?.shell, 'pwsh')
    assert.strictEqual((result.unitEvidences?.wallet_card as any)?.coverageStatus, 'PASS')
    console.log('✓ Test 3 superado: prioridad Tether, shell explícito, re-planificación sin tocar código y cobertura verificada.')

    // =========================================================================
    // [Test 4] Sin Tether activo: HITL directo planificado por LLM (sin pasar por sandbox)
    // =========================================================================
    console.log('\n[Test 4] Verificando pausa HITL directa planificada por LLM cuando Tether no está conectado...')
    clearMcpCapabilityCache()
    await analyzeAndAssignMcpCapabilities({ preDiscoveredTools: [], forceRefresh: true })

    setUnitTestPlannerOverride(async () => ({
      strategy: 'hitl',
      shell: 'bash',
      workingDir: 'services/orders',
      command: 'cd "services/orders" && mvn -q test -Dtest=OrderServiceTest',
      userInstructions: 'Ejecuta Maven dentro de services/orders y pega la salida.',
      expectedOutcome: 'BUILD SUCCESS',
      reason: 'Proyecto Java/Maven requiere JVM local y Tether no está conectado.',
    }))

    const hitlRes = await node_phase3_unit_tests({
      ...state,
      activeComponentId: 'order_service',
      componentsGraph: {
        order_service: {
          id: 'order_service',
          name: 'Order Service',
          description: 'Backend Java/Maven',
          dependsOn: [],
          status: 'IN_BUILD',
          projectId: 'orders',
          projectRootDir: 'services/orders',
          files: [{ path: 'services/orders/src/main/java/OrderService.java', content: 'class OrderService {}' }],
        },
      },
    } as unknown as SDLCStateType)

    assert.ok(hitlRes.pendingAssistedExecution, 'Debe pausar directamente en HITL con pendingAssistedExecution')
    assert.strictEqual(hitlRes.pendingAssistedExecution?.shell, 'bash', 'La solicitud HITL debe incluir el shell recomendado por el LLM')
    assert.strictEqual(hitlRes.pendingAssistedExecution?.workingDir, 'services/orders')
    assert.ok(hitlRes.pendingAssistedExecution?.command.includes('mvn -q test -Dtest=OrderServiceTest'))
    assert.ok(hitlRes.pendingAssistedExecution?.userInstructions?.includes('Maven'))
    console.log('✓ Test 4 superado: HITL directo con shell, workingDir, comando e instrucciones del LLM.')

    // =========================================================================
    // [Test 5] Contexto acotado de Fase 1 (solo el componente concreto, sin Fase 0 ni otros componentes)
    // =========================================================================
    console.log('\n[Test 5] Verificando buildScopedPhase1ComponentTestContext (solo slice Fase 1 del componente)...')
    const p0Anchor = buildGlobalPhase0Anchor({
      phase0Data: {
        step1: {
          featureTitle: 'Plataforma ERP Secreta',
          rawBusinessLanguageText: 'NARRATIVA_FASE_0_EXTENSA_QUE_NO_DEBE_ENTRAR_EN_3_2',
          needsList: [{ id: 'N1', description: 'Necesidad negocio', expectedImpact: 'Alto' }],
        },
        step2: {
          marketStandard: 'CLEAN_ARCHITECTURE',
          currentSituation: { title: 'As-Is', description: '', limitationsOrCapabilities: [] },
          desiredSituation: { title: 'To-Be', description: '', limitationsOrCapabilities: [] },
        },
        step3: { featureComponentMappings: [] },
      },
      useCases: [],
      marketArchStandard: 'CLEAN_ARCHITECTURE',
    })
    const p1Anchor = buildGlobalPhase1Anchor({
      proposalDraft: 'OVERVIEW_GLOBAL_FASE_1_KILOMETRICO_QUE_NO_DEBE_ENTRAR_EN_3_2',
      userHitlDirectives: 'Usar Vitest estricto con cobertura >85%.',
      frameworkConfig: {
        framework: 'TypeScript + Vite',
        packageManager: 'pnpm',
        bundler: 'vite',
        testRunner: 'vitest',
        projectStructureSummary: 'src/',
        setupScriptsGenerated: true,
        runtime: 'node',
        archetype: 'WEB_APP',
        hasUI: false,
      },
      scaffold: {
        runtime: 'node',
        archetype: 'WEB_APP',
        hasUI: false,
        frameworkTitle: 'TypeScript + Vite',
        packageManager: 'pnpm',
        componentDirectory: 'src/components',
        serviceDirectory: 'src/services',
        testDirectory: 'tests',
        fileExtension: 'ts',
        manifestFiles: [{ path: 'package.json', content: '{}', purpose: 'manifest' }],
        configFiles: [],
        skeletonFiles: [],
        dependencies: { runtime: {}, devOrTest: { vitest: '^2.0.0' } },
        testing: { unitTestRunner: 'vitest', unitTestDir: 'tests', e2eTestRunner: 'vitest', e2eTestDir: 'tests' },
        lifecycle: {
          setupCmd: 'pnpm install',
          setupSh: 'pnpm install',
          startCmd: 'pnpm dev',
          startSh: 'pnpm dev',
          testCmd: 'pnpm exec vitest run',
          testSh: 'pnpm exec vitest run',
        },
      },
      componentsGraph: {
        comp_target: {
          id: 'comp_target',
          name: 'Motor de Cálculo Fiscal',
          description: 'Calcula impuestos y retenciones.',
          dependsOn: [],
          status: 'IN_BUILD',
          targetPath: 'src/services/comp_target.ts',
        },
        comp_other: {
          id: 'comp_other',
          name: 'Módulo de Notificaciones Push Ajeno',
          description: 'BLUEPRINT_OTRO_COMPONENTE_QUE_NO_DEBE_ENTRAR',
          dependsOn: [],
          status: 'READY',
          targetPath: 'src/services/comp_other.ts',
        },
      },
    })

    const compTarget: ComponentNode = {
      id: 'comp_target',
      name: 'Motor de Cálculo Fiscal',
      description: 'Calcula impuestos y retenciones.',
      dependsOn: [],
      status: 'IN_BUILD',
      targetPath: 'src/services/comp_target.ts',
      files: [
        { path: 'src/services/comp_target.ts', content: 'export const calc = (n: number) => n * 0.21' },
        { path: 'tests/comp_target.test.ts', content: 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1))' },
      ],
    }

    const scopedCtx = buildScopedPhase1ComponentTestContext({
      state: { globalPhase0Anchor: p0Anchor, globalPhase1Anchor: p1Anchor },
      compId: 'comp_target',
      comp: compTarget,
    })
    assert.ok(scopedCtx.contextMarkdown.includes('comp_target'), 'Debe incluir el blueprint del componente objetivo')
    assert.ok(scopedCtx.contextMarkdown.includes('tests/comp_target.test.ts'), 'Debe listar el fichero de test del componente')
    assert.ok(!scopedCtx.contextMarkdown.includes('NARRATIVA_FASE_0_EXTENSA'), 'NO debe arrastrar narrativa completa de Fase 0')
    assert.ok(!scopedCtx.contextMarkdown.includes('OVERVIEW_GLOBAL_FASE_1_KILOMETRICO'), 'NO debe arrastrar architectureOverview global')
    assert.ok(!scopedCtx.contextMarkdown.includes('BLUEPRINT_OTRO_COMPONENTE'), 'NO debe arrastrar blueprints de otros componentes')
    console.log('✓ Test 5 superado: contexto de Fase 3.2 estrictamente acotado al componente en Fase 1.')

    // =========================================================================
    // [Test 6] Paso 3.2 usa modelo principal (primary), contexto acotado,
    //          0 lecturas de ficheros, 0 llamada LLM de reporte, y reutiliza cachedRecipe
    // =========================================================================
    console.log('\n[Test 6] Verificando enrutamiento a modelo primary, 0 prefills de reporte/lectura y reutilización de receta...')
    setUnitTestPlannerOverride(null)
    setUnitTestValidatorOverride(null)
    clearMcpCapabilityCache()
    await analyzeAndAssignMcpCapabilities({ preDiscoveredTools: [tetherToolDef], forceRefresh: true })

    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://primary.local:11434/v1',
      model: 'primary-architect-model',
      codingModel: {
        enabled: true,
        baseUrl: 'http://coder.local:1234/v1',
        model: 'dedicated-coder-model',
        maxConcurrency: 2,
      },
    })
    resetProfileConcurrencyGates()

    const llmCallsPhase32: Array<{ url: string; model: string; sys: string; usr: string; toolsCount: number }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : ''
      if (url.includes('/auth/connect')) {
        return new Response(JSON.stringify({ status: 'authorized', token: 'tok-test-p32' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('7434') && bodyText.includes('tools/call')) {
        const parsed = JSON.parse(bodyText)
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id || 'call-p32',
            result: {
              exitCode: 0,
              stdout: '✓ tests/comp_target.test.ts (2 tests) 8ms\nTest Files  1 passed (1)\nTests  2 passed (2)',
              stderr: '',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (!url.includes('/chat/completions')) {
        return new Response('', { status: 404 })
      }
      const parsedLlm = JSON.parse(bodyText || '{}')
      const sys = String(parsedLlm.messages?.[0]?.content || '')
      const usr = String(parsedLlm.messages?.[1]?.content || '')
      llmCallsPhase32.push({
        url,
        model: String(parsedLlm.model || ''),
        sys,
        usr,
        toolsCount: Array.isArray(parsedLlm.tools) ? parsedLlm.tools.length : 0,
      })

      const replyContent =
        llmCallsPhase32.length === 1
          ? JSON.stringify({
              strategy: 'tether_cli',
              shell: 'pwsh',
              workingDir: '.',
              command: 'pnpm exec vitest run tests/comp_target.test.ts',
              expectedOutcome: 'Test Files 1 passed',
              reason: 'Ejecutar Vitest vía Tether CLI en pwsh.',
            })
          : JSON.stringify({
              isValid: true,
              reason: 'Suite Vitest completada con 2/2 tests en PASS.',
            })
      const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: replyContent } }] })}\n\ndata: [DONE]\n\n`
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch

    const p32Result = await node_phase3_unit_tests({
      sessionId: 0,
      threadId: 'thread-p32-primary',
      workspacePath: process.cwd().replace(/\\/g, '/'),
      activeComponentId: 'comp_target',
      activeSkill: 'UnitTest_Engineer',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      globalPhase0Anchor: p0Anchor,
      globalPhase1Anchor: p1Anchor,
      componentsGraph: { comp_target: compTarget },
      unitEvidences: {},
      progressEvents: [],
      messages: [],
      componentRepairCounts: {},
    } as unknown as SDLCStateType)

    assert.strictEqual(p32Result.componentsGraph?.comp_target?.status, 'VERIFIED')
    assert.strictEqual(
      llmCallsPhase32.length,
      2,
      `Paso 3.2 debe hacer solo 2 llamadas cortas (planner + validator) y 0 llamadas de reporte/lectura (realizadas: ${llmCallsPhase32.length})`,
    )
    assert.ok(
      llmCallsPhase32.every((c) => c.url.includes('primary.local') && c.model === 'primary-architect-model'),
      `Todas las llamadas LLM de Paso 3.2 deben ejecutarse en el modelo principal (obtenido: ${JSON.stringify(llmCallsPhase32.map((c) => c.model))})`,
    )
    assert.ok(
      llmCallsPhase32.every((c) => c.toolsCount === 0),
      'Paso 3.2 no debe publicar herramientas de lectura/FS al LLM',
    )
    assert.ok(
      !llmCallsPhase32[0].sys.includes('NARRATIVA_FASE_0_EXTENSA') &&
        !llmCallsPhase32[0].usr.includes('BLUEPRINT_OTRO_COMPONENTE'),
      'El planificador de Paso 3.2 debe recibir únicamente el contexto acotado de Fase 1 del componente',
    )

    // Verificar parametrización y reutilización directa de cachedRecipe (0 llamadas LLM en el siguiente componente)
    const templateCmd = buildUnitTestCommandTemplate(
      'pnpm exec vitest run tests/comp_target.test.ts',
      'tests/comp_target.test.ts',
      '',
    )
    assert.strictEqual(templateCmd, `pnpm exec vitest run ${UNIT_TEST_FILE_PLACEHOLDER}`)
    const callsBeforeReuse = llmCallsPhase32.length
    const reusedPlan = await planUnitTestExecutionWithLlm({
      compId: 'comp_second',
      comp: {
        id: 'comp_second',
        name: 'Segundo Componente',
        description: 'Otro componente del mismo proyecto',
        dependsOn: [],
        status: 'IN_BUILD',
        files: [{ path: 'tests/comp_second.test.ts', content: 'it("ok", () => {})' }],
      },
      state: { globalPhase1Anchor: p1Anchor },
      tetherAvailable: true,
      availableShells: ['pwsh'],
      defaultSandboxMethod: 'js_sandbox',
      cachedRecipe: {
        projectKey: 'default',
        strategy: 'tether_cli',
        shell: 'pwsh',
        workingDir: '.',
        commandTemplate: templateCmd,
        updatedAt: new Date().toISOString(),
      },
    })
    assert.strictEqual(reusedPlan.plannedBy, 'cached_project_recipe')
    assert.strictEqual(reusedPlan.command, 'pnpm exec vitest run tests/comp_second.test.ts')
    assert.strictEqual(llmCallsPhase32.length, callsBeforeReuse, 'Reutilizar cachedRecipe debe consumir 0 llamadas LLM')
    console.log('✓ Test 6 superado: Paso 3.2 en modelo primary, 0 fs_read_file, 0 prefills de reporte y reutilización de receta.')

    // =========================================================================
    // [Test 7] Paso 3.1 (codificación integral en un solo paso):
    //          pre-inyecta spec de Fase 2 + fileInventory, no ofrece sub-agentes,
    //          escribe implementación + test en 1 turno y NO dispara turno extra de Tether CLI
    // =========================================================================
    console.log('\n[Test 7] Verificando Paso 3.1 (codificación código + tests en un solo paso sin turno extra CLI)...')
    clearVirtualFiles()
    const p31Requests: Array<{ url: string; model: string; userPrompt: string; toolNames: string[] }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body || '{}'))
      p31Requests.push({
        url,
        model: String(body.model || ''),
        userPrompt: String(body.messages?.[1]?.content || ''),
        toolNames: (body.tools || []).map((t: any) => String(t.function?.name || '')),
      })
      if (p31Requests.length === 1) {
        const sse = `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'tc_impl_1',
                    type: 'function',
                    function: {
                      name: 'fs_write_file',
                      arguments: JSON.stringify({
                        path: 'src/services/tax_calc.ts',
                        content: 'export function calculateVat(amount: number): number { return Math.round(amount * 0.21 * 100) / 100; }\n',
                      }),
                    },
                  },
                  {
                    index: 1,
                    id: 'tc_test_1',
                    type: 'function',
                    function: {
                      name: 'fs_write_file',
                      arguments: JSON.stringify({
                        path: 'tests/tax_calc.test.ts',
                        content: 'import { describe, it, expect } from "vitest";\nimport { calculateVat } from "../src/services/tax_calc";\ndescribe("calculateVat", () => { it("computes 21%", () => { expect(calculateVat(100)).toBe(21); }); });\n',
                      }),
                    },
                  },
                ],
              },
            },
          ],
        })}\n\ndata: [DONE]\n\n`
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }
      const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: 'Codificación completada.' } }] })}\n\ndata: [DONE]\n\n`
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch

    const p31Res = await node_phase3_implement_component({
      sessionId: 0,
      threadId: 'thread-p31-single-step',
      workspacePath: process.cwd().replace(/\\/g, '/'),
      activeComponentId: 'tax_calc',
      activeSkill: 'Component_Implementer',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      globalPhase0Anchor: p0Anchor,
      globalPhase1Anchor: p1Anchor,
      technicalSpecArtifacts: {
        tax_calc: {
          componentId: 'tax_calc',
          specFilePath: '.localloop/doc/fase-2-diseno-tecnico/tax_calc.md',
          specMarkdown: '## Spec Fase 2 TaxCalc\nRedondeo a 2 decimales con IVA 21%.',
          fileInventory: [
            {
              path: 'src/services/tax_calc.ts',
              classesOrSymbols: ['calculateVat'],
              responsibility: 'Cálculo de IVA al 21%',
              dddLayer: 'domain',
            },
            {
              path: 'tests/tax_calc.test.ts',
              classesOrSymbols: ['calculateVat'],
              responsibility: 'Suite unitaria de calculateVat',
              dddLayer: 'test',
            },
          ],
          updatedAt: new Date().toISOString(),
        },
      },
      componentsGraph: {
        tax_calc: {
          id: 'tax_calc',
          name: 'Calculadora IVA',
          description: 'Calcula IVA 21%.',
          dependsOn: [],
          status: 'DESIGN_APPROVED',
          targetPath: 'src/services/tax_calc.ts',
          fileInventory: [
            {
              path: 'src/services/tax_calc.ts',
              classesOrSymbols: ['calculateVat'],
              responsibility: 'Cálculo de IVA al 21%',
              dddLayer: 'domain',
            },
            {
              path: 'tests/tax_calc.test.ts',
              classesOrSymbols: ['calculateVat'],
              responsibility: 'Suite unitaria de calculateVat',
              dddLayer: 'test',
            },
          ],
        },
      },
      technicalDesigns: {},
      unitEvidences: {},
      progressEvents: [],
      messages: [],
    } as unknown as SDLCStateType)

    assert.ok(p31Requests.length >= 1 && p31Requests.length <= 2, `Paso 3.1 debe completarse en 1 paso sin fallbacks extra (llamadas: ${p31Requests.length})`)
    assert.ok(p31Requests[0].url.includes('coder.local'), 'Paso 3.1 debe ejecutarse en el modelo dedicado de programación (coding)')
    assert.ok(p31Requests[0].userPrompt.includes('Spec Fase 2 TaxCalc'), 'Paso 3.1 debe pre-inyectar la especificación de Fase 2 en el prompt')
    assert.ok(p31Requests[0].userPrompt.includes('tests/tax_calc.test.ts'), 'Paso 3.1 debe incluir la ruta de pruebas unitarias en el objetivo del mismo paso')
    assert.ok(
      !p31Requests[0].toolNames.includes('plan_and_delegate_tasks') &&
        !p31Requests[0].toolNames.includes('delegate_subagent_scope'),
      'Paso 3.1 no debe ofrecer delegación en sub-agentes individuales por fichero',
    )
    assert.ok(getVirtualFile('src/services/tax_calc.ts')?.includes('calculateVat'))
    assert.ok(getVirtualFile('tests/tax_calc.test.ts')?.includes('calculateVat'))
    assert.strictEqual(p31Res.componentsGraph?.tax_calc?.files?.length, 2)
    console.log('✓ Test 7 superado: Paso 3.1 genera implementación y tests en un solo paso con spec pre-inyectada.')

    // =========================================================================
    // [Test 8] Defecto real de código en Paso 3.2 NO edita código ni invoca coding LLM:
    //          devuelve FAILED + unitFailureRemediation para realimentar limpiamente al Paso 3.1
    // =========================================================================
    console.log('\n[Test 8] Verificando que un CODE_OR_TEST_DEFECT en Paso 3.2 deriva limpiamente al Paso 3.1 sin editar código internamente...')
    clearMcpCapabilityCache()
    await analyzeAndAssignMcpCapabilities({ preDiscoveredTools: [tetherToolDef], forceRefresh: true })
    setUnitTestPlannerOverride(async () => ({
      strategy: 'tether_cli',
      shell: 'pwsh',
      workingDir: '.',
      command: 'pnpm exec vitest run tests/broken_calc.test.ts',
      expectedOutcome: 'Test Files 1 passed',
      reason: 'Ejecutar Vitest para broken_calc.',
    }))
    setUnitTestValidatorOverride(async () => ({
      isValid: false,
      reason: 'AssertionError: expected 20 to be 21',
      failureKind: 'CODE_OR_TEST_DEFECT',
      validatedBy: 'custom_validator',
    }))

    let codingLlmCallsDuringStep32 = 0
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : ''
      if (url.includes('/auth/connect')) {
        return new Response(JSON.stringify({ status: 'authorized', token: 'tok-test-p32-fail' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('7434') && bodyText.includes('tools/call')) {
        const parsed = JSON.parse(bodyText)
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id || 'call-fail-1',
            result: {
              exitCode: 1,
              stdout: 'FAIL tests/broken_calc.test.ts\nAssertionError: expected 20 to be 21',
              stderr: '',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('coder.local')) {
        codingLlmCallsDuringStep32++
      }
      return new Response('', { status: 404 })
    }) as typeof fetch

    const brokenFailRes = await node_phase3_unit_tests({
      sessionId: 0,
      threadId: 'thread-p32-defect-feedback',
      workspacePath: process.cwd().replace(/\\/g, '/'),
      activeComponentId: 'broken_calc',
      activeSkill: 'UnitTest_Engineer',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      globalPhase1Anchor: p1Anchor,
      componentsGraph: {
        broken_calc: {
          id: 'broken_calc',
          name: 'Broken Calc',
          description: 'Componente con defecto de cálculo',
          dependsOn: [],
          status: 'IN_BUILD',
          files: [
            { path: 'src/services/broken_calc.ts', content: 'export const calc = () => 20' },
            { path: 'tests/broken_calc.test.ts', content: 'import { expect, it } from "vitest"; it("fails", () => expect(20).toBe(21))' },
          ],
        },
      },
      unitEvidences: {},
      progressEvents: [],
      messages: [],
      componentRepairCounts: {},
    } as unknown as SDLCStateType)

    assert.strictEqual(codingLlmCallsDuringStep32, 0, 'Paso 3.2 NO debe invocar al modelo coding ni editar archivos internamente')
    assert.strictEqual(brokenFailRes.componentsGraph?.broken_calc?.status, 'FAILED')
    assert.strictEqual(brokenFailRes.activeComponentId, 'broken_calc')
    assert.strictEqual(brokenFailRes.activeSkill, 'Component_Implementer')
    assert.strictEqual(brokenFailRes.currentPhase, '3_COMPONENT_CONSTRUCTION')
    assert.ok(
      (brokenFailRes.phaseEphemeralContext as any)?.unitFailureRemediation?.componentId === 'broken_calc',
      'Debe inyectar unitFailureRemediation para realimentar limpiamente al Paso 3.1',
    )
    console.log('✓ Test 8 superado: defecto real en Paso 3.2 devuelve FAILED + unitFailureRemediation hacia Paso 3.1 sin editar código.')

    // =========================================================================
    // [Test 9] Orden estricto: Instalación librerías públicas -> Build obligatorio -> Tests Unitarios
    //          + detección de missingDeclaredPackages + invalidación de cachedRecipe con nueva librería
    // =========================================================================
    console.log('\n[Test 9] Verificando orden estricto Install -> Build -> Unit Tests y detección de librerías públicas...')
    const compWithZod: ComponentNode = {
      id: 'comp_zod_schema',
      name: 'Validador Zod',
      description: 'Valida payloads usando zod',
      dependsOn: [],
      status: 'IN_BUILD',
      files: [
        {
          path: 'src/services/zod_schema.ts',
          content: `import { z } from 'zod';\nimport path from 'node:path';\nexport const schema = z.object({ name: z.string() });\nexport const base = path.basename('a/b');`,
        },
        {
          path: 'tests/zod_schema.test.ts',
          content: `import { describe, it, expect } from 'vitest';\nimport { schema } from '../src/services/zod_schema';\ndescribe('schema', () => { it('ok', () => expect(schema.parse({ name: 'a' })).toBeTruthy()); });`,
        },
      ],
    }

    const detectedPkgs = extractPublicImportedPackagesFromFiles(compWithZod.files!)
    assert.deepStrictEqual(detectedPkgs, ['vitest', 'zod'], 'Debe detectar vitest y zod excluyendo node:path y relativos')

    const scopedZodCtx = buildScopedPhase1ComponentTestContext({
      state: { globalPhase1Anchor: p1Anchor },
      compId: 'comp_zod_schema',
      comp: compWithZod,
    })
    assert.deepStrictEqual(
      scopedZodCtx.missingDeclaredPackages,
      ['zod'],
      'zod no está en p1Anchor (solo vitest) y debe marcarse como missingDeclaredPackages',
    )
    assert.ok(scopedZodCtx.contextMarkdown.includes('zod'), 'El contexto acotado debe avisar explícitamente de zod')

    // Verificar que una cachedRecipe sin 'zod' en knownPackages NO se reutiliza ciegamente
    let plannerCalledForNewPkg = false
    const origFetchBefore9 = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/chat/completions')) {
        plannerCalledForNewPkg = true
        const sse = `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  strategy: 'tether_cli',
                  shell: 'pwsh',
                  workingDir: '.',
                  installCommand: 'pnpm add zod',
                  buildCommand: 'pnpm run build',
                  command: 'pnpm exec vitest run tests/zod_schema.test.ts',
                  expectedOutcome: 'Build y tests en PASS',
                  reason: 'Instalar zod antes de build y tests.',
                }),
              },
            },
          ],
        })}\n\ndata: [DONE]\n\n`
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }
      return origFetchBefore9(input, init)
    }) as typeof fetch

    const planForNewPkg = await planUnitTestExecutionWithLlm({
      compId: 'comp_zod_schema',
      comp: compWithZod,
      state: { globalPhase1Anchor: p1Anchor },
      tetherAvailable: true,
      availableShells: ['pwsh'],
      defaultSandboxMethod: 'js_sandbox',
      cachedRecipe: {
        projectKey: 'default',
        strategy: 'tether_cli',
        shell: 'pwsh',
        workingDir: '.',
        buildCommand: 'pnpm run build',
        commandTemplate: `pnpm exec vitest run ${UNIT_TEST_FILE_PLACEHOLDER}`,
        knownPackages: ['vitest'],
        updatedAt: new Date().toISOString(),
      },
    })
    assert.strictEqual(plannerCalledForNewPkg, true, 'Ante una nueva librería pública no presente en knownPackages, debe consultar al planner primary')
    assert.strictEqual(planForNewPkg.installCommand, 'pnpm add zod')
    assert.strictEqual(planForNewPkg.buildCommand, 'pnpm run build')
    assert.strictEqual(planForNewPkg.command, 'pnpm exec vitest run tests/zod_schema.test.ts')

    // Ahora ejecutar el flujo completo Install -> Build -> Unit Tests en node_phase3_unit_tests
    const executedOrder: string[] = []
    setUnitTestPlannerOverride(async () => ({
      strategy: 'tether_cli',
      shell: 'pwsh',
      workingDir: '.',
      installCommand: 'pnpm add zod',
      buildCommand: 'pnpm run build',
      command: 'pnpm exec vitest run tests/zod_schema.test.ts',
      expectedOutcome: 'Build y tests OK',
      reason: 'Instalar zod, validar build y ejecutar tests.',
    }))
    setUnitTestValidatorOverride(async ({ command }) => ({
      isValid: true,
      reason: `Etapa OK: ${command}`,
      validatedBy: 'custom_validator',
    }))

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : ''
      if (url.includes('/auth/connect')) {
        return new Response(JSON.stringify({ status: 'authorized', token: 'tok-order-9' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('7434') && bodyText.includes('tools/call')) {
        const parsed = JSON.parse(bodyText)
        executedOrder.push(String(parsed.params?.arguments?.command || ''))
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id || 'call-order',
            result: { exitCode: 0, stdout: 'OK', stderr: '' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('', { status: 404 })
    }) as typeof fetch

    const orderRes = await node_phase3_unit_tests({
      sessionId: 0,
      threadId: 'thread-p32-order',
      workspacePath: process.cwd().replace(/\\/g, '/'),
      activeComponentId: 'comp_zod_schema',
      activeSkill: 'UnitTest_Engineer',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      globalPhase1Anchor: p1Anchor,
      componentsGraph: { comp_zod_schema: compWithZod },
      unitEvidences: {},
      progressEvents: [],
      messages: [],
      componentRepairCounts: {},
    } as unknown as SDLCStateType)

    assert.deepStrictEqual(
      executedOrder,
      ['pnpm add zod', 'pnpm run build', 'pnpm exec vitest run tests/zod_schema.test.ts'],
      `El orden de ejecución DEBE ser estrictamente install -> build -> unit_test (obtenido: ${JSON.stringify(executedOrder)})`,
    )
    assert.strictEqual(orderRes.componentsGraph?.comp_zod_schema?.status, 'VERIFIED')
    const orderReport = String(orderRes.messages?.[orderRes.messages.length - 1]?.content || '')
    assert.ok(orderReport.includes('Instalación previa de librerías públicas') && orderReport.includes('Build / Compilación obligatoria'))
    console.log('✓ Test 9 superado: orden estricto Install -> Build -> Unit Tests y detección de librerías públicas verificados.')

    // =========================================================================
    // [Test 10] Fallo en Build obligatorio bloquea los tests y deriva a Paso 3.1
    // =========================================================================
    console.log('\n[Test 10] Verificando que un fallo de Build bloquea tests unitarios y devuelve control al Paso 3.1...')
    const executedOnBuildFail: string[] = []
    setUnitTestValidatorOverride(async ({ command, exitCode }) => {
      if (command.includes('build') || exitCode !== 0) {
        return {
          isValid: false,
          reason: 'error TS2322: Type string is not assignable to number',
          failureKind: 'CODE_OR_TEST_DEFECT',
          validatedBy: 'custom_validator',
        }
      }
      return { isValid: true, reason: 'OK', validatedBy: 'custom_validator' }
    })

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : ''
      if (url.includes('/auth/connect')) {
        return new Response(JSON.stringify({ status: 'authorized', token: 'tok-build-fail' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('7434') && bodyText.includes('tools/call')) {
        const parsed = JSON.parse(bodyText)
        const cmd = String(parsed.params?.arguments?.command || '')
        executedOnBuildFail.push(cmd)
        const isBuild = cmd.includes('build')
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id || 'call-bf',
            result: {
              exitCode: isBuild ? 1 : 0,
              stdout: isBuild ? 'src/services/zod_schema.ts(3,1): error TS2322' : 'OK',
              stderr: '',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('', { status: 404 })
    }) as typeof fetch

    const buildFailRes = await node_phase3_unit_tests({
      sessionId: 0,
      threadId: 'thread-p32-build-fail',
      workspacePath: process.cwd().replace(/\\/g, '/'),
      activeComponentId: 'comp_zod_schema',
      activeSkill: 'UnitTest_Engineer',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      globalPhase1Anchor: p1Anchor,
      componentsGraph: { comp_zod_schema: compWithZod },
      unitEvidences: {},
      progressEvents: [],
      messages: [],
      componentRepairCounts: {},
    } as unknown as SDLCStateType)

    assert.deepStrictEqual(
      executedOnBuildFail,
      ['pnpm add zod', 'pnpm run build'],
      'Si el build falla por defecto de código, NO debe ejecutar los tests unitarios',
    )
    assert.strictEqual(buildFailRes.componentsGraph?.comp_zod_schema?.status, 'FAILED')
    assert.strictEqual(buildFailRes.activeSkill, 'Component_Implementer')
    assert.ok(
      String((buildFailRes.phaseEphemeralContext as any)?.unitFailureRemediation?.error || '').includes('Build / Compilación'),
      'La realimentación hacia Paso 3.1 debe señalar claramente el fallo de Build / Compilación',
    )
    console.log('✓ Test 10 superado: fallo de Build bloquea tests y deriva limpiamente al Paso 3.1.')

    // =========================================================================
    // [Test 11] HITL sin Tether incluye installCommand y buildCommand en orden
    // =========================================================================
    console.log('\n[Test 11] Verificando que HITL sin Tether solicita Install -> Build -> Tests en orden...')
    clearMcpCapabilityCache()
    await analyzeAndAssignMcpCapabilities({ preDiscoveredTools: [], forceRefresh: true })
    setUnitTestPlannerOverride(async () => ({
      strategy: 'hitl',
      shell: 'pwsh',
      workingDir: '.',
      installCommand: 'pnpm add zod',
      buildCommand: 'pnpm run build',
      command: 'pnpm exec vitest run tests/zod_schema.test.ts',
      expectedOutcome: 'Build y tests OK',
      reason: 'Tether desconectado; requiere ejecución asistida.',
    }))

    const hitl3StageRes = await node_phase3_unit_tests({
      sessionId: 0,
      threadId: 'thread-p32-hitl-3stage',
      workspacePath: process.cwd().replace(/\\/g, '/'),
      activeComponentId: 'comp_zod_schema',
      activeSkill: 'UnitTest_Engineer',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      globalPhase1Anchor: p1Anchor,
      componentsGraph: { comp_zod_schema: compWithZod },
      unitEvidences: {},
      progressEvents: [],
      messages: [],
      componentRepairCounts: {},
    } as unknown as SDLCStateType)

    assert.strictEqual(hitl3StageRes.pendingAssistedExecution?.installCommand, 'pnpm add zod')
    assert.strictEqual(hitl3StageRes.pendingAssistedExecution?.buildCommand, 'pnpm run build')
    assert.strictEqual(hitl3StageRes.pendingAssistedExecution?.command, 'pnpm exec vitest run tests/zod_schema.test.ts')
    const hitlMsg = String(hitl3StageRes.messages?.[hitl3StageRes.messages.length - 1]?.content || '')
    assert.ok(
      hitlMsg.includes('Instalación Previa de Librerías Públicas') &&
        hitlMsg.includes('Build / Compilación Obligatoria') &&
        hitlMsg.includes('Comando de Pruebas Unitarias'),
      'El mensaje HITL debe mostrar claramente las 3 etapas ordenadas',
    )
    console.log('✓ Test 11 superado: pausa HITL presenta Install -> Build -> Tests en orden.')

    console.log('\n✅ TODAS LAS PRUEBAS DE GENERALIZACIÓN LLM EN FASE 3 (2 PASOS + INSTALL/BUILD/TEST) SUPERADAS.')
  } finally {
    setUnitTestPlannerOverride(null)
    setUnitTestValidatorOverride(null)
    setWorkerLlmConfig({ ...defaultLlmConfig })
    resetProfileConcurrencyGates()
    globalThis.fetch = originalFetch
    clearMcpCapabilityCache()
    clearVirtualFiles()
  }
}

runTests().catch((err) => {
  console.error('❌ Error en pruebas de generalización LLM Fase 3.2:', err)
  process.exit(1)
})
