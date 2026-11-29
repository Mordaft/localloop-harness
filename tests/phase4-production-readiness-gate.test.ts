import assert from 'node:assert'
import {
  resolveProductionQualityGateStages,
  runStaticCrossComponentIntegrationAudit,
  verifyAndRepairApplicationCompilation,
} from '../src/agent/sdlc/verification/compilation-verifier'
import { node_phase4_business_compile } from '../src/agent/sdlc/nodes/phase4-e2e-audit'
import { node_phase2_gatekeeper, node_phase2_technical_design } from '../src/agent/sdlc/nodes/phase2-design'
import {
  deriveRcaFromEvidence,
  formatProductionGateEvidenceForContext,
  identifyTargetComponentForRemediation,
  node_phase5_resilience,
} from '../src/agent/sdlc/nodes/phase5-resilience'
import {
  analyzeAndAssignMcpCapabilities,
  clearMcpCapabilityCache,
  type McpToolDefinition,
} from '../src/mcp/mcp-client'
import { clearVirtualFiles, writeWorkspaceFileDirect } from '../src/fs/workspace-fs'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { compiledSDLCGraph } from '../src/agent/sdlc-graph'
import { isForceRerunPhase4Command } from '../src/worker/session-runner'

async function runPhase4ProductionReadinessGateTests(): Promise<void> {
  console.log('=== Iniciando Pruebas del Gate de Calidad para Producción (Fase 4) ===\n')

  clearVirtualFiles()
  clearMcpCapabilityCache(true)

  // ---------------------------------------------------------------------------
  // Test 1: Auditoría estática detecta imports rotos, exports incompatibles y deps no declaradas
  // ---------------------------------------------------------------------------
  console.log('[Test 1] Verificando detección estática de errores de integración entre componentes...')
  await writeWorkspaceFileDirect(
    'package.json',
    JSON.stringify({ name: 'prod-gate-app', dependencies: { lit: '^3.0.0' } }),
  )

  const brokenState = {
    sessionId: 404,
    currentPhase: '4_E2E_BUSINESS_AUDIT',
    componentsGraph: {
      c1: {
        id: 'c1',
        name: 'Core',
        description: 'Core',
        dependsOn: [],
        status: 'VERIFIED',
        targetPath: 'src/components/c1.ts',
        files: [
          {
            path: 'src/components/c1.ts',
            content: 'export class CoreService { run() { return true } }',
          },
        ],
      },
      c2: {
        id: 'c2',
        name: 'Consumer',
        description: 'Consumer',
        dependsOn: ['c1'],
        status: 'VERIFIED',
        targetPath: 'src/components/c2.ts',
        files: [
          {
            path: 'src/components/c2.ts',
            content: [
              `import { NonExistentExport } from './c1'`,
              `import { ghost } from './does-not-exist'`,
              `import { z } from 'zod'`,
              `export const useAll = () => [NonExistentExport, ghost, z]`,
            ].join('\n'),
          },
        ],
      },
    },
    useCases: [],
    unitEvidences: {},
    technicalDebtList: [],
    messages: [],
  } as unknown as SDLCStateType

  const auditFail = await runStaticCrossComponentIntegrationAudit(brokenState)
  assert.strictEqual(auditFail.ok, false, 'La auditoría estática debe fallar ante errores de integración')
  assert(
    auditFail.issues.some((i) => i.kind === 'MISSING_NAMED_EXPORT' && i.symbol === 'NonExistentExport'),
    'Debe detectar MISSING_NAMED_EXPORT entre c2 y c1',
  )
  assert(
    auditFail.issues.some((i) => i.kind === 'MISSING_RELATIVE_MODULE' && i.targetRef === './does-not-exist'),
    'Debe detectar MISSING_RELATIVE_MODULE',
  )
  assert(
    auditFail.issues.some((i) => i.kind === 'UNDECLARED_DEPENDENCY' && i.targetRef === 'zod'),
    'Debe detectar UNDECLARED_DEPENDENCY para paquete no declarado en package.json',
  )
  console.log('✓ Auditoría estática detecta módulos faltantes, exports rotos y dependencias no declaradas.')

  // ---------------------------------------------------------------------------
  // Test 2: Fase 4 BLOQUEA la pantalla HITL y deriva a Fase 5 (Resiliencia) incluso sin Tether
  // ---------------------------------------------------------------------------
  console.log('[Test 2] Verificando que Fase 4 bloquea HITL y activa Fase 5 (RCA) ante fallos de integración sin Tether...')
  const phase4Out = await node_phase4_business_compile(brokenState)
  assert.strictEqual(
    phase4Out.currentPhase,
    '5_STRATEGIC_RESILIENCE',
    'Fase 4 debe bloquear Aprobación de Negocio y derivar a 5_STRATEGIC_RESILIENCE',
  )
  assert.strictEqual(
    phase4Out.e2eEvidences?.productionReadinessGate?.passed,
    false,
    'productionReadinessGate.passed debe quedar en false',
  )
  console.log('✓ Bloqueo de Fase 4 hacia Fase 5 verificado.')

  // ---------------------------------------------------------------------------
  // Test 3: Planificador multi-etapa 100% agnóstico de tecnología (sin hardcodear tsc/npm/pnpm/vite)
  // ---------------------------------------------------------------------------
  console.log('[Test 3] Verificando que resolveProductionQualityGateStages es 100% agnóstico y usa solo comandos del proyecto...')
  const stagesGo = resolveProductionQualityGateStages(
    {
      ...brokenState,
      frameworkConfig: {
        framework: 'Go + Fiber',
        buildCommand: 'go build ./...',
        testCommand: 'go test ./...',
        projectStructureSummary: '',
        setupScriptsGenerated: true,
      },
    },
    'go build ./...',
  )
  assert.deepStrictEqual(
    stagesGo.map((s) => ({ stage: s.stage, command: s.command })),
    [
      { stage: 'build', command: 'go build ./...' },
      { stage: 'test', command: 'go test ./...' },
    ],
    'Debe ejecutar exclusivamente los comandos declarados por el proyecto Go sin inyectar herramientas de otras tecnologías',
  )
  assert(
    !stagesGo.some((s) => /\b(tsc|npm|pnpm|vite)\b/i.test(s.command)),
    'Nunca debe inyectar tsc/npm/pnpm/vite de forma hardcodeada',
  )
  console.log('✓ Planificador de etapas 100% agnóstico de tecnología verificado.')

  // ---------------------------------------------------------------------------
  // Test 4: Con Tether activo, aunque `build` pase, un fallo de regresión en la suite global de `test` bloquea el Gate
  // ---------------------------------------------------------------------------
  console.log('[Test 4] Verificando que un fallo de regresión en la suite global de pruebas del proyecto bloquea el Gate...')
  clearVirtualFiles()
  const cleanStaticState = {
    ...brokenState,
    frameworkConfig: {
      framework: 'Go Microservice',
      buildCommand: 'go build ./...',
      testCommand: 'go test ./...',
      projectStructureSummary: '',
      setupScriptsGenerated: true,
    },
    componentsGraph: {
      c1: {
        id: 'c1',
        name: 'Core',
        description: 'Core',
        dependsOn: [],
        status: 'VERIFIED',
        targetPath: 'internal/core/core.go',
        files: [{ path: 'internal/core/core.go', content: 'package core\nfunc Run() bool { return true }' }],
      },
    },
  } as unknown as SDLCStateType

  const tetherExecTool: McpToolDefinition = {
    serverName: 'tether',
    serverUrl: 'http://127.0.0.1:7432/mcp',
    name: 'session_exec',
    qualifiedName: 'mcp_tether_session_exec',
    description: '[MCP: tether] Execute command',
    inputSchema: {
      type: 'object',
      required: ['session_id', 'shell', 'command'],
      properties: {
        session_id: { type: 'string' },
        shell: { type: 'string', enum: ['cmd.exe'] },
        command: { type: 'string' },
      },
    },
  }
  await analyzeAndAssignMcpCapabilities({ preDiscoveredTools: [tetherExecTool], forceRefresh: true })

  const executedCmds: string[] = []
  const origFetch = globalThis.fetch
  try {
    globalThis.fetch = (async (url: any, init: any) => {
      const urlStr = String(url)
      if (urlStr.includes('7432/mcp')) {
        const body = JSON.parse(String(init?.body || '{}'))
        const cmd = String(body.params?.arguments?.command || '')
        executedCmds.push(cmd)
        if (cmd.includes('go test')) {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      session_id: 'sess-p4',
                      shell: 'cmd.exe',
                      exit_code: 1,
                      output: '--- FAIL: TestCoreIntegration (0.01s)\nFAIL\tinternal/core\t0.02s',
                    }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    session_id: 'sess-p4',
                    shell: 'cmd.exe',
                    exit_code: 0,
                    output: 'build ok',
                  }),
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      throw new Error('Offline LLM')
    }) as typeof fetch

    const res = await verifyAndRepairApplicationCompilation(cleanStaticState, { maxRepairIterations: 1 })
    assert.strictEqual(res.ok, false, 'Debe fallar cuando la regresión global (`go test ./...`) falla aunque `go build` haya pasado')
    assert(executedCmds.some((c) => c.includes('go build ./...')), 'Debe haber ejecutado go build ./...')
    assert(executedCmds.some((c) => c.includes('go test ./...')), 'Debe haber ejecutado go test ./...')
    assert(
      res.qualityStages?.some((s) => s.stage === 'build' && s.ok) &&
        res.qualityStages?.some((s) => s.stage === 'test' && !s.ok),
      'Debe registrar build=PASS y test=FAIL en qualityStages',
    )
    console.log('✓ Gate agnóstico multi-etapa detecta regresiones en componentes previamente verificados.')
  } finally {
    globalThis.fetch = origFetch
    clearMcpCapabilityCache(true)
    clearVirtualFiles()
  }

  // ---------------------------------------------------------------------------
  // Test 5: Relanzamiento forzado de Fase 4 (comando y reposicionamiento en grafo)
  // ---------------------------------------------------------------------------
  console.log('[Test 5] Verificando detección y reposicionamiento de relanzamiento forzado de Fase 4...')
  assert.strictEqual(isForceRerunPhase4Command('/rerun-phase4'), true)
  assert.strictEqual(isForceRerunPhase4Command('/fase4'), true)
  assert.strictEqual(isForceRerunPhase4Command('relanzar fase 4'), true)
  assert.strictEqual(isForceRerunPhase4Command('Forzar el relanzamiento de la fase 4'), true)
  assert.strictEqual(isForceRerunPhase4Command('rerun phase 4'), true)
  assert.strictEqual(isForceRerunPhase4Command('/resume'), false)
  assert.strictEqual(isForceRerunPhase4Command('Aprobación formal de negocio concedida.'), false)

  const rerunThread = { configurable: { thread_id: `test-force-phase4-${Date.now()}` } }
  await compiledSDLCGraph.updateState(
    rerunThread,
    {
      sessionId: 405,
      threadId: rerunThread.configurable.thread_id,
      currentPhase: '4_E2E_BUSINESS_AUDIT',
      activeComponentId: null,
      businessApproval: null,
      e2eEvidences: null,
    },
    'component_scheduler',
  )
  const rerunSnapshot = await compiledSDLCGraph.getState(rerunThread)
  assert(
    Array.isArray(rerunSnapshot.next) && rerunSnapshot.next.includes('phase4_e2e_runner'),
    `Tras reposicionar con asNode='component_scheduler', next debe contener phase4_e2e_runner (obtenido: ${JSON.stringify(rerunSnapshot.next)})`,
  )
  console.log('✓ Relanzamiento forzado de Fase 4 enruta directamente a phase4_e2e_runner.')

  // ---------------------------------------------------------------------------
  // Test 6: Ingeniería del Contexto Fase 4 -> Fase 5 (RCA) -> Fase 3 (Remediación)
  // ---------------------------------------------------------------------------
  console.log('[Test 6] Verificando propagación de evidencia del Gate de Fase 4 al contexto de Fase 5 y Fase 3...')
  const phase4GateFailedState: SDLCStateType = {
    ...brokenState,
    messages: [{ role: 'user', content: '/rerun-phase4' }],
    e2eEvidences: {
      allAssertionsPassed: false,
      error: "src/components/c2.ts importa 'createLegacyItem' desde 'src/components/c1.ts', pero dicho símbolo no se exporta.",
      productionReadinessGate: {
        passed: false,
        usedTether: false,
        command: '',
        implicatedPaths: ['src/components/c2.ts', 'src/components/c1.ts'],
        stages: [
          {
            stage: 'static_integration',
            ok: false,
            outputSummary:
              "src/components/c2.ts importa 'createLegacyItem' desde 'src/components/c1.ts', pero dicho símbolo no se exporta.",
          },
        ],
        diagnosticOutput:
          "src/components/c2.ts importa 'createLegacyItem' desde 'src/components/c1.ts', pero dicho símbolo no se exporta.",
      },
    },
  }

  const rcaDerived = deriveRcaFromEvidence(phase4GateFailedState)
  assert.strictEqual(rcaDerived.rootCauseCategory, 'TECH_DEFECT')
  assert(
    rcaDerived.detail.includes('createLegacyItem') && !rcaDerived.detail.includes('/rerun-phase4'),
    'RCA derivado debe incluir el diagnóstico real del Gate sin contaminarse con el comando /rerun-phase4',
  )

  const targetComp = identifyTargetComponentForRemediation(phase4GateFailedState, '')
  assert(
    targetComp === 'c2' || targetComp === 'c1',
    `Debe identificar el componente implicado por el error del Gate (obtenido: ${targetComp})`,
  )

  const formattedGateCtx = formatProductionGateEvidenceForContext(phase4GateFailedState.e2eEvidences)
  assert(
    formattedGateCtx.includes('EVIDENCIA DEL GATE DE CALIDAD PARA PRODUCCIÓN') &&
      formattedGateCtx.includes('createLegacyItem') &&
      formattedGateCtx.includes('src/components/c2.ts'),
    'El bloque formateado de contexto debe incluir etapas, rutas implicadas y salida diagnóstica',
  )

  const origFetchCtx = globalThis.fetch
  try {
    globalThis.fetch = (async () => {
      throw new Error('Offline LLM')
    }) as typeof fetch
    const phase5Out = await node_phase5_resilience(phase4GateFailedState)
    assert.strictEqual(
      phase5Out.currentPhase,
      '2_TECHNICAL_DESIGN_GATE',
      'Ante fallo del Gate de Fase 4, Fase 5 debe activar Modo 2 (Iteración transversal Fase 2 + Fase 3)',
    )
    const remedyId = phase5Out.activeComponentId!
    assert(remedyId && remedyId.startsWith('integration_remedy_iter_'), `Debe crear nodo transversal (obtenido: ${remedyId})`)
    assert.strictEqual(
      phase5Out.componentsGraph?.[remedyId]?.remediationScope,
      'cross_component_integration',
      'El nodo creado debe tener remediationScope=cross_component_integration',
    )
    assert.strictEqual(phase5Out.componentsGraph?.c1?.status, 'VERIFIED', 'c1 debe permanecer VERIFIED sin reset en cascada')
    assert.strictEqual(phase5Out.componentsGraph?.c2?.status, 'VERIFIED', 'c2 debe permanecer VERIFIED sin reset en cascada')

    const p4Remedy = (phase5Out.phaseEphemeralContext as any)?.phase4GateRemediation
    assert(p4Remedy && p4Remedy.crossComponentMode === true, 'Fase 5 debe propagar phase4GateRemediation con crossComponentMode=true')
    assert(
      String(p4Remedy.formattedEvidenceMarkdown || '').includes('createLegacyItem'),
      'phase4GateRemediation debe contener la evidencia formateada del Gate',
    )
    assert(
      Array.isArray(p4Remedy.implicatedPaths) && p4Remedy.implicatedPaths.includes('src/components/c2.ts'),
      'phase4GateRemediation debe preservar implicatedPaths',
    )

    // Verificar que Fase 2 (Diseño + Gatekeeper) mantiene la evidencia del Gate hacia Fase 3
    const stateInPhase2: SDLCStateType = {
      ...phase4GateFailedState,
      ...phase5Out,
      componentsGraph: phase5Out.componentsGraph!,
      technicalDesigns: phase4GateFailedState.technicalDesigns || {},
      gatekeeperDecisions: phase4GateFailedState.gatekeeperDecisions || {},
      technicalDebtList: phase4GateFailedState.technicalDebtList || [],
    }
    const phase2DesignOut = await node_phase2_technical_design(stateInPhase2)
    const phase2GateOut = await node_phase2_gatekeeper({
      ...stateInPhase2,
      ...phase2DesignOut,
    })
    assert.strictEqual(phase2GateOut.currentPhase, '3_COMPONENT_CONSTRUCTION')
    const p4RemedyAfterPhase2 = (phase2GateOut.phaseEphemeralContext as any)?.phase4GateRemediation
    assert(
      p4RemedyAfterPhase2 &&
        String(p4RemedyAfterPhase2.formattedEvidenceMarkdown || '').includes('createLegacyItem') &&
        Boolean(p4RemedyAfterPhase2.approvedRemediationPlan),
      'Fase 2 debe preservar phase4GateRemediation y añadir approvedRemediationPlan hacia Fase 3',
    )
  } finally {
    globalThis.fetch = origFetchCtx
  }
  console.log('✓ Modo 2 (Iteración transversal Fase 5 -> Fase 2 -> Fase 3) y propagación de contexto verificados.')

  console.log('\n=== ¡Todas las pruebas del Gate de Calidad para Producción (Fase 4) pasaron con éxito! ===')
}

void runPhase4ProductionReadinessGateTests().catch((err) => {
  console.error('Error en phase4-production-readiness-gate.test.ts:', err)
  process.exit(1)
})
