import assert from 'node:assert'
import {
  classifyCliFailureKind,
  node_phase3_unit_tests,
  planUnitTestExecutionWithLlm,
  setUnitTestPlannerOverride,
  setUnitTestValidatorOverride,
} from '../src/agent/sdlc'
import {
  analyzeAndAssignMcpCapabilities,
  clearMcpCapabilityCache,
  type McpToolDefinition,
} from '../src/mcp/mcp-client'
import { clearVirtualFiles } from '../src/fs/workspace-fs'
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

    console.log('\n✅ TODAS LAS PRUEBAS DE GENERALIZACIÓN LLM EN FASE 3.2 SUPERADAS.')
  } finally {
    setUnitTestPlannerOverride(null)
    setUnitTestValidatorOverride(null)
    globalThis.fetch = originalFetch
    clearMcpCapabilityCache()
    clearVirtualFiles()
  }
}

runTests().catch((err) => {
  console.error('❌ Error en pruebas de generalización LLM Fase 3.2:', err)
  process.exit(1)
})
