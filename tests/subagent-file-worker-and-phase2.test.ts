import assert from 'node:assert/strict'
import {
  ComponentSubagentPool,
  DEFAULT_SUB_AGENT_WORKING_TIMEOUT_MS,
  formatSubagentCompletionLine,
  getSubAgentToolSpecs,
  node_component_scheduler,
  node_phase2_implement_component,
  setSubagentRunnerOverride,
  setSubagentWorkingTimeoutOverride,
  SUB_AGENT_TOOL_NAME,
  SUB_AGENT_WORKING_TOOL_NAME,
} from '../src/agent/sdlc'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { setRequireLiveLlm } from '../src/agent/sdlc/execution/llm-phase-streamer'
import { clearVirtualFiles, readWorkspaceFile } from '../src/fs/workspace-fs'

async function runTests() {
  console.log('=== Test: sub_agent / sub_agent_working & Unified Phase 2 Implementation ===')
  setRequireLiveLlm(false)
  clearVirtualFiles()

  // 1. Verificar timeout por defecto = 30s y specs de herramientas
  assert.equal(DEFAULT_SUB_AGENT_WORKING_TIMEOUT_MS, 30_000, 'El timeout inicial de sub_agent_working debe ser 30s')
  const toolSpecs = getSubAgentToolSpecs()
  assert.ok(toolSpecs.some((t) => t.function.name === SUB_AGENT_TOOL_NAME))
  assert.ok(toolSpecs.some((t) => t.function.name === SUB_AGENT_WORKING_TOOL_NAME))

  // 2. Verificar formato silencioso y conciso de conversación
  assert.equal(
    formatSubagentCompletionLine({
      mode: 'create',
      writtenPaths: ['src/a.ts', 'tests/a.test.ts'],
    }),
    'Sub-agent tool ha generado los ficheros src/a.ts y tests/a.test.ts',
  )
  assert.equal(
    formatSubagentCompletionLine({
      mode: 'fix',
      writtenPaths: ['src/a.ts'],
    }),
    'Sub-agent tool ha corregido el fichero src/a.ts',
  )

  // 3. Verificar enriquecimiento automático ([S5] + lecciones aprendidas), ejecución asíncrona,
  //    dependencias internas (`depends_on_files`) y timeout de `sub_agent_working`
  const capturedPrompts: Array<{ jobId: string; systemPrompt: string; userPrompt: string }> = []
  const statusLines: string[] = []
  const executionOrder: string[] = []

  setSubagentWorkingTimeoutOverride(60)
  setSubagentRunnerOverride(async ({ jobId, task, systemPrompt, userPrompt }) => {
    capturedPrompts.push({ jobId, systemPrompt, userPrompt })
    if (task.ruta_codigo?.endsWith('ids.ts')) {
      // Simular latencia > timeout (60ms) para validar que sub_agent_working devuelve pending > 0
      await new Promise((r) => setTimeout(r, 120))
      executionOrder.push('ids')
      return {
        sourceCode: `export type BoardId = string & { readonly __brand: 'BoardId' }\nexport function newBoardId(): BoardId { return 'bw_1' as BoardId }\n`,
        testCode: `import { describe, it, expect } from 'vitest'\nimport { newBoardId } from './ids.ts'\ndescribe('ids', () => { it('creates id', () => { expect(newBoardId()).toBe('bw_1') }) })\n`,
      }
    }
    executionOrder.push('board')
    return {
      sourceCode: `import type { BoardId } from './ids.ts'\nexport interface Board { id: BoardId; name: string }\nexport function createBoard(id: BoardId, name: string): Board { return Object.freeze({ id, name }) }\n`,
      testCode: `import { describe, it, expect } from 'vitest'\nimport { createBoard } from './board.ts'\ndescribe('board', () => { it('freezes board', () => { expect(createBoard('bw_1' as any, 'Q4').name).toBe('Q4') }) })\n`,
    }
  })

  try {
    const pool = new ComponentSubagentPool({
      projectRootDir: 'personal-workboard',
      codingRules: {
        projectId: 'personal-workboard',
        projectName: 'PersonalWorkboard',
        projectRootDir: 'personal-workboard',
        stackTitle: 'TypeScript + Vite',
        analyzedAt: new Date().toISOString(),
        applicable: true,
        summary: 'Strict TS',
        sourceConfigFiles: ['personal-workboard/tsconfig.json'],
        compilerAndLanguageRules: ['erasableSyntaxOnly: prohibido enum'],
        forbiddenPatterns: ['enum'],
        moduleAndImportConventions: ['usar import type con verbatimModuleSyntax'],
        lintAndQualityRules: ['noUnusedLocals'],
        testingRules: ['usar vitest'],
      },
      learnedGuardrails: [
        {
          id: 'lg-1',
          scope: 'global',
          rule: 'Incluir extensión .ts explícita en imports relativos',
          sourcePhase: '1_5_PROJECT_SCAFFOLDING',
          createdAt: new Date().toISOString(),
        },
      ],
      onStatusLine: (line) => statusLines.push(line),
    })

    const ack1 = pool.enqueue({
      id_componente: 'PersonalWorkboard.DomainCore',
      ruta_codigo: 'src/domain-core/shared/ids.ts',
      ruta_test: 'tests/domain-core/shared/ids.test.ts',
      interfaces_exportadas: ['BoardId'],
      metodos_publicos: ['newBoardId(): BoardId'],
      responsabilidad_e_invariantes: 'Fábrica de IDs nominales con prefijo bw_',
    })
    assert.equal(ack1.status, 'queued')

    const ack2 = pool.enqueue({
      id_componente: 'PersonalWorkboard.DomainCore',
      ruta_codigo: 'src/domain-core/entities/board.ts',
      ruta_test: 'tests/domain-core/entities/board.test.ts',
      depends_on_files: ['src/domain-core/shared/ids.ts'],
      importaciones: [{ from: '../shared/ids.ts', symbols: ['BoardId'], type_only: true }],
      interfaces_exportadas: ['Board'],
      metodos_publicos: ['createBoard(id: BoardId, name: string): Board'],
      responsabilidad_e_invariantes: 'Entidad Board inmutable con Object.freeze',
    })
    assert.equal(ack2.status, 'queued')

    // Primera llamada a sub_agent_working -> debe vencer timeout (60ms) y devolver pending > 0 sin romperse
    const firstWait = await pool.waitForWorking('PersonalWorkboard.DomainCore')
    assert.equal(firstWait.timedOut, true, 'La primera espera debe cumplir el timeout configurado')
    assert.ok(firstWait.pending >= 1, 'Debe informar cuántos sub-agentes siguen trabajando')
    assert.match(firstWait.message, /Quedan \d+ sub-agentes trabajando/i)

    // Segunda llamada a sub_agent_working (con timeout amplio) -> debe esperar a que pending === 0
    const secondWait = await pool.waitForWorking('PersonalWorkboard.DomainCore', 2000)
    assert.equal(secondWait.pending, 0, 'Todos los sub-agentes deben haber terminado')
    assert.equal(secondWait.timedOut, false)
    assert.equal(secondWait.completedCount, 2)
    assert.equal(secondWait.failedCount, 0)
    assert.equal(secondWait.completedFiles.length, 4, 'Deben haberse escrito 2 códigos + 2 tests')

    // Verificar orden topológico por depends_on_files: ids antes que board
    assert.deepEqual(executionOrder, ['ids', 'board'])

    // Verificar enriquecimiento automático del harness ([S5] + lecciones aprendidas)
    const idsPrompt = capturedPrompts.find((p) => p.userPrompt.includes('ids.ts'))!
    assert.ok(idsPrompt.systemPrompt.includes('erasableSyntaxOnly: prohibido enum'))
    assert.ok(idsPrompt.systemPrompt.includes('Incluir extensión .ts explícita'))

    // Verificar inyección de firmas reales exportadas de ids.ts al dependiente board.ts
    const boardPrompt = capturedPrompts.find((p) => p.userPrompt.includes('board.ts'))!
    assert.ok(
      boardPrompt.userPrompt.includes('FIRMAS REALES EXPORTADAS') &&
        boardPrompt.userPrompt.includes('newBoardId'),
      'El fichero dependiente debe recibir los exports reales del fichero previo',
    )

    // Verificar salida silenciosa concisa
    assert.ok(
      statusLines.some((l) => l.includes('Sub-agent tool ha generado los ficheros')),
      'Debe emitir una frase concisa de resultado',
    )

    // Verificar escritura física/virtual en workspace
    const writtenBoard = await readWorkspaceFile('personal-workboard/src/domain-core/entities/board.ts')
    assert.ok(writtenBoard.content.includes('createBoard'))
  } finally {
    setSubagentRunnerOverride(null)
    setSubagentWorkingTimeoutOverride(null)
  }

  // 4. Verificar flujo unificado: Scheduler DAG -> Fase 2 Implementación -> Digest determinista -> Fase 3 QA & Builder
  const baseState: SDLCStateType = {
    sessionId: 101,
    threadId: 'thread-phase2-unified',
    workspacePath: '/tmp/ws',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    activeSkill: 'ComponentTechnical_Designer',
    discoveryCompleted: true,
    discoveryInputValid: true,
    useCases: [],
    marketArchStandard: 'Clean Architecture',
    phase0Data: null,
    designDocument: null,
    mcpServerConfig: null,
    enterpriseLandscape: null,
    componentsGraph: {
      'App.Core': {
        id: 'App.Core',
        name: 'App Core',
        description: 'Núcleo de dominio puro',
        dependsOn: [],
        status: 'READY',
      },
      'App.Service': {
        id: 'App.Service',
        name: 'App Service',
        description: 'Casos de uso sobre Core',
        dependsOn: ['App.Core'],
        status: 'BLOCKED',
      },
    },
    projectPlan: { milestones: [], backlog: [] },
    frameworkConfig: {
      framework: 'TypeScript',
      runtime: 'node',
      projectStructureSummary: 'src/',
      setupScriptsGenerated: true,
    },
    projectScaffold: null,
    declaredDependencies: {},
    declaredDevDependencies: {},
    phase1FrameworkAgreed: true,
    hitlMode: 'critical_only',
    projects: [],
    phase2DesignApproved: false,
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
    rcaHistory: [],
    initialGlobalLessons: [],
    globalPhase0Anchor: null,
    phase1ProposalDraft: null,
    globalPhase1Anchor: null,
    projectCodingRules: {},
    componentInterfaceDigests: {},
    learnedGuardrails: [],
    phaseEphemeralContext: {},
    progressEvents: [],
    iterationNumber: 1,
    activityTimeline: [],
    messages: [],
    pendingToolCalls: [],
    turnsUsed: 0,
    maxTurns: 20,
  }

  // Scheduler despacha App.Core primero
  const sched1 = await node_component_scheduler(baseState)
  assert.equal(sched1.activeComponentId, 'App.Core')
  assert.equal(sched1.currentPhase, '2_TECHNICAL_DESIGN_GATE')

  // Fase 2 implementa App.Core y extrae Digest automáticamente (sin pasar por Gatekeeper 2.2)
  const p2Core = await node_phase2_implement_component({
    ...baseState,
    ...sched1,
    componentsGraph: sched1.componentsGraph!,
  })
  assert.equal(p2Core.componentsGraph!['App.Core'].status, 'VERIFIED')
  assert.ok(p2Core.componentInterfaceDigests!['App.Core'], 'Debe extraer ComponentInterfaceDigest al cierre de Fase 2')
  assert.equal(p2Core.activeComponentId, null)

  // Scheduler despacha ahora App.Service (desbloqueado por App.Core)
  const stateAfterCore: SDLCStateType = {
    ...baseState,
    componentsGraph: p2Core.componentsGraph!,
    componentInterfaceDigests: p2Core.componentInterfaceDigests!,
  }
  const sched2 = await node_component_scheduler(stateAfterCore)
  assert.equal(sched2.activeComponentId, 'App.Service')

  // Fase 2 implementa App.Service
  const p2Svc = await node_phase2_implement_component({
    ...stateAfterCore,
    ...sched2,
    componentsGraph: sched2.componentsGraph!,
  })
  assert.equal(p2Svc.componentsGraph!['App.Service'].status, 'VERIFIED')

  // Scheduler detecta todos los componentes implementados -> transiciona a Fase 3 QA Tester & Builder global
  const sched3 = await node_component_scheduler({
    ...stateAfterCore,
    componentsGraph: p2Svc.componentsGraph!,
    componentInterfaceDigests: p2Svc.componentInterfaceDigests!,
  })
  assert.equal(sched3.currentPhase, '3_COMPONENT_CONSTRUCTION')
  assert.equal(sched3.activeSkill, 'QA_Tester_Builder')
  assert.equal(sched3.activeComponentId, null)

  console.log('✅ subagent-file-worker-and-phase2.test.ts PASSED')
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err)
  process.exit(1)
})
