import assert from 'node:assert'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import {
  formatPhase2GatekeeperHitlSubmission,
  MAX_PHASE2_GATEKEEPER_AUTO_RETRIES,
  node_phase2_coordinate_designs,
  node_phase2_design_component,
  node_phase2_gatekeeper,
  node_phase2_gatekeeper_hitl,
  node_phase2_implement_component,
  node_phase2_technical_design,
  parsePhase2GatekeeperHitlUserResponse,
} from '../src/agent/sdlc/nodes/phase2-design'
import { buildLiveSdlcTimeline } from '../src/agent/sdlc/timeline/live-timeline-projector'

function createPhase2BaseState(overrides?: Partial<SDLCStateType>): SDLCStateType {
  return {
    sessionId: 0,
    threadId: 'test-phase2',
    workspacePath: '/tmp/test-ws',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    activeSkill: 'ComponentTechnical_Designer',
    activeComponentId: 'comp_orders',
    marketArchStandard: 'Clean Architecture + DDD',
    messages: [],
    projects: [
      {
        projectId: 'api',
        name: 'Orders API',
        rootDir: 'services/api',
        runtime: 'node',
        archetype: 'API_SERVICE',
        frameworkTitle: 'Node + TypeScript',
        hasUI: false,
        componentIds: ['comp_auth', 'comp_orders'],
      },
    ],
    componentsGraph: {
      comp_auth: {
        id: 'comp_auth',
        name: 'Servicio de Autenticación',
        description: 'Valida JWT y entrega contexto de usuario',
        projectId: 'api',
        projectRootDir: 'services/api',
        dependsOn: [],
        status: 'DESIGN_APPROVED',
      },
      comp_orders: {
        id: 'comp_orders',
        name: 'Gestor de Pedidos',
        description: 'Crea, consulta y cancela pedidos de clientes',
        projectId: 'api',
        projectRootDir: 'services/api',
        dependsOn: ['comp_auth'],
        status: 'IN_DESIGN',
      },
    },
    technicalDesigns: {},
    technicalSpecArtifacts: {},
    gatekeeperDecisions: {},
    phase2RedesignCounts: {},
    pendingPhase2GatekeeperHitl: null,
    phase2GatekeeperHitlResponse: null,
    technicalDebtList: [],
    unitEvidences: {},
    componentRepairCounts: {},
    pendingAssistedExecution: null,
    assistedExecutionResponse: null,
    useCases: [
      {
        id: 'UC-1',
        title: 'Crear pedido autenticado',
        actor: 'Cliente',
        happyPath: ['Validar token en comp_auth', 'Registrar pedido en comp_orders'],
        exceptions: ['Token inválido -> 401'],
        expectedBusinessOutcome: 'Pedido registrado con auditoría',
        acceptanceCriteriaGherkin: 'Given cliente autenticado When crea pedido Then se guarda con estado CREATED',
      },
    ],
    discoveryCompleted: true,
    discoveryInputValid: true,
    phase0Data: null,
    designDocument: null,
    mcpServerConfig: null,
    enterpriseLandscape: null,
    projectPlan: { milestones: [], backlog: [] },
    frameworkConfig: null,
    projectScaffold: null,
    declaredDependencies: {},
    declaredDevDependencies: {},
    phase1FrameworkAgreed: true,
    hitlMode: 'full',
    phase2DesignApproved: false,
    phase1_5ScaffoldingCompleted: true,
    scaffoldingCursor: null,
    coverageWaivers: {},
    coverageEvaluations: {},
    e2eEvidences: null,
    businessApproval: null,
    rcaDiagnosis: null,
    rcaHistory: [],
    initialGlobalLessons: [],
    globalPhase0Anchor: null,
    phase1ProposalDraft: null,
    globalPhase1Anchor: null,
    componentInterfaceDigests: {},
    learnedGuardrails: [],
    phaseEphemeralContext: {},
    progressEvents: [],
    iterationNumber: 1,
    activityTimeline: [],
    pendingToolCalls: [],
    turnsUsed: 0,
    maxTurns: 20,
    ...overrides,
  }
}

async function runTests() {
  console.log('=== Tests Fase 2: Diseño Técnico (2.1), Gatekeeper Breve (2.2) y HITL de Conflictos ===')

  // 1) Fase 2 en 3 etapas: 2.1 Especificación (.spec.md -> DESIGN_PENDING_APPROVAL) -> 2.2 Coordinación (DESIGN_APPROVED) -> 2.3 Construcción (VERIFIED + Digest)
  {
    const baseState = createPhase2BaseState()
    const res21 = await node_phase2_design_component(baseState)
    assert.ok(res21.messages && res21.messages.length === 1, 'Fase 2.1 debe emitir el diseño técnico en state.messages')
    const msg21 = String(res21.messages[0].content || '')
    assert.ok(
      msg21.includes('Fase 2.1: Contrato Técnico Determinista') || msg21.includes('Fase 2.1: Diseño Técnico'),
      'El mensaje de Fase 2.1 debe incluir la especificación técnica',
    )
    assert.ok(res21.technicalSpecArtifacts?.comp_orders?.specMarkdown, 'Fase 2.1 debe guardar specMarkdown')
    assert.strictEqual(
      res21.componentsGraph?.comp_orders?.status,
      'DESIGN_PENDING_APPROVAL',
      'Fase 2.1 debe dejar el componente en DESIGN_PENDING_APPROVAL a la espera del nodo de coordinación',
    )
    assert.strictEqual(res21.activeSkill, 'ComponentTechnical_Designer')

    const stateAfter21: SDLCStateType = {
      ...baseState,
      ...res21,
      messages: res21.messages || [],
    }
    const resCoord = await node_phase2_coordinate_designs(stateAfter21)
    assert.strictEqual(
      resCoord.componentsGraph?.comp_orders?.status,
      'DESIGN_APPROVED',
      'El nodo de coordinación debe aprobar automáticamente el componente a DESIGN_APPROVED',
    )

    const stateAfterCoord: SDLCStateType = {
      ...stateAfter21,
      ...resCoord,
      activeComponentId: 'comp_orders',
    }
    const res23 = await node_phase2_implement_component(stateAfterCoord)
    assert.strictEqual(
      res23.componentsGraph?.comp_orders?.status,
      'VERIFIED',
      'Fase 2.3 debe completar la construcción del componente desde el .spec.md',
    )
    assert.ok(res23.componentInterfaceDigests?.comp_orders, 'Fase 2.3 debe extraer ComponentInterfaceDigest al cierre')
    console.log('✓ 1. Fase 2 (2.1 Especificación -> 2.2 Coordinación -> 2.3 Construcción) persiste spec, coordina, construye y extrae Digest')
  }

  // 2) Fase 2.2 (fallback) emite un dictamen BREVE de validación sin volcar especificación/YAML/diagramas
  {
    const baseState = createPhase2BaseState()
    const res21 = await node_phase2_technical_design(baseState)
    const stateAfter21: SDLCStateType = {
      ...baseState,
      ...res21,
      activeComponentId: 'comp_orders',
      messages: res21.messages || [],
    }
    const res22 = await node_phase2_gatekeeper(stateAfter21)
    assert.strictEqual(res22.componentsGraph?.comp_orders?.status, 'DESIGN_APPROVED')
    assert.strictEqual(res22.gatekeeperDecisions?.comp_orders?.status, 'APPROVED')
    assert.strictEqual(res22.pendingPhase2GatekeeperHitl, null)
    const lastMsg22 = String(res22.messages?.[res22.messages.length - 1]?.content || '')
    assert.ok(lastMsg22.includes('Fase 2.2: Validación Gatekeeper'), 'Fase 2.2 debe rotularse como Validación Gatekeeper')
    assert.ok(!lastMsg22.includes('```yaml'), 'Fase 2.2 NO debe redactar contratos YAML/interfaces')
    assert.ok(!lastMsg22.includes('sequenceDiagram'), 'Fase 2.2 NO debe redactar diagramas de flujo/secuencia')
    console.log('✓ 2. Fase 2.2 emite una validación breve sin interfaces ni diagramas de flujo')
  }

  // 3) Rechazo real del Gatekeeper (mock LLM con tool reject_with_redesign): bucle 2.2 -> 2.1 y escalado HITL tras MAX_PHASE2_GATEKEEPER_AUTO_RETRIES
  {
    const originalFetch = globalThis.fetch
    let llmCallCount = 0

    // Mock streaming SSE que devuelve tool call `reject_with_redesign`
    globalThis.fetch = (async () => {
      llmCallCount++
      const toolArgs = JSON.stringify({
        componentId: 'comp_orders',
        rejectionReasons: [
          'Falta validar el token JWT emitido por comp_auth antes de crear el pedido',
          'No se define contrato de error 401/403 coherente con comp_auth',
        ],
        conflicts: [
          {
            point: 'Falta validar el token JWT emitido por comp_auth antes de crear el pedido',
            expectedImpact: 'Brecha de seguridad y fallo de integración en Fase 3 con comp_auth.',
          },
          {
            point: 'No se define contrato de error 401/403 coherente con comp_auth',
            expectedImpact: 'Inconsistencia en manejo de errores entre servicios.',
          },
        ],
      })
      const ssePayload = [
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: 'Veredicto: RECHAZADO (ACTUALIZAR FASE 2.1).',
                tool_calls: [
                  {
                    index: 0,
                    id: `call_reject_${llmCallCount}`,
                    type: 'function',
                    function: { name: 'reject_with_redesign', arguments: toolArgs },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        })}\n\n`,
        'data: [DONE]\n\n',
      ].join('')

      return new Response(ssePayload, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }) as typeof fetch

    try {
      let state = createPhase2BaseState()

      // Rechazo #1 (< MAX_PHASE2_GATEKEEPER_AUTO_RETRIES): realimenta a Fase 2.1
      const r1 = await node_phase2_gatekeeper(state)
      assert.strictEqual(
        llmCallCount,
        1,
        'Fase 2.2 debe invocar al LLM exactamente UNA vez cuando emite reject_with_redesign (sin _final_synth redundante)',
      )
      assert.strictEqual(r1.gatekeeperDecisions?.comp_orders?.status, 'REJECTED_NEEDS_REDESIGN')
      assert.strictEqual(r1.phase2RedesignCounts?.comp_orders, 1)
      assert.strictEqual(r1.pendingPhase2GatekeeperHitl, null)
      assert.strictEqual(r1.componentsGraph?.comp_orders?.status, 'IN_DESIGN')
      assert.strictEqual(r1.activeSkill, 'ComponentTechnical_Designer')
      const fb1 = (r1.phaseEphemeralContext as any)?.phase2GatekeeperFeedback
      assert.ok(fb1 && fb1.conflicts.length === 2, 'Debe inyectar los 2 conflictos como realimentación para Fase 2.1')

      // Rechazo #2 (alcanza 2/2): sigue realimentando a Fase 2.1 antes del HITL
      state = { ...state, ...r1, messages: r1.messages || [] }
      const r2 = await node_phase2_gatekeeper(state)
      assert.strictEqual(llmCallCount, 2, 'Cada ejecución de Fase 2.2 debe realizar exactamente 1 invocación LLM')
      assert.strictEqual(r2.phase2RedesignCounts?.comp_orders, MAX_PHASE2_GATEKEEPER_AUTO_RETRIES)
      assert.strictEqual(r2.pendingPhase2GatekeeperHitl, null)

      // Rechazo #3 (supera MAX_PHASE2_GATEKEEPER_AUTO_RETRIES): escala a HITL con lista de conflictos e impacto
      state = { ...state, ...r2, messages: r2.messages || [] }
      const r3 = await node_phase2_gatekeeper(state)
      assert.strictEqual(llmCallCount, 3, 'El escalado HITL de Fase 2.2 también debe realizar exactamente 1 invocación LLM')
      assert.ok(r3.pendingPhase2GatekeeperHitl, 'Al superar el límite de reintentos debe pausar en HITL')
      assert.strictEqual(r3.pendingPhase2GatekeeperHitl?.componentId, 'comp_orders')
      assert.strictEqual(r3.pendingPhase2GatekeeperHitl?.conflicts.length, 2)
      assert.ok(
        r3.pendingPhase2GatekeeperHitl?.conflicts[0].expectedImpact.includes('comp_auth'),
        'Cada conflicto HITL debe incluir el impacto previsto en el desarrollo',
      )

      // Verificar que buildLiveSdlcTimeline expone pendingPhase2GatekeeperHitl para la UI
      const timeline = buildLiveSdlcTimeline({ ...state, ...r3 }, ['phase2_gatekeeper_hitl'])
      assert.ok(timeline.pendingPhase2GatekeeperHitl, 'El timeline debe exponer pendingPhase2GatekeeperHitl para la UI')

      // 4) HITL Camino 1: Anotar deuda técnica y aceptar
      const acceptPrompt = formatPhase2GatekeeperHitlSubmission({
        decision: 'accept_with_debt',
        componentId: 'comp_orders',
        generalNotes: 'Aceptado para MVP; se resolverá en Sprint 2.',
      })
      const parsedAccept = parsePhase2GatekeeperHitlUserResponse(acceptPrompt, r3.pendingPhase2GatekeeperHitl!)
      assert.strictEqual(parsedAccept?.decision, 'accept_with_debt')

      const hitlAcceptRes = await node_phase2_gatekeeper_hitl({
        ...state,
        ...r3,
        phase2GatekeeperHitlResponse: parsedAccept,
      })
      assert.strictEqual(hitlAcceptRes.componentsGraph?.comp_orders?.status, 'DESIGN_APPROVED')
      assert.strictEqual(hitlAcceptRes.gatekeeperDecisions?.comp_orders?.status, 'APPROVED_WITH_DEBT')
      assert.strictEqual(hitlAcceptRes.pendingPhase2GatekeeperHitl, null)
      assert.ok(
        (hitlAcceptRes.technicalDebtList || []).some((d) => d.componentId === 'comp_orders' && d.riskLevel === 'ALTO'),
        'El camino 1 debe registrar deuda técnica formal en technicalDebtList',
      )

      // 5) HITL Camino 2: Instrucciones específicas por punto conflictivo -> realimenta a Fase 2.1
      const instrPrompt = formatPhase2GatekeeperHitlSubmission({
        decision: 'provide_instructions',
        componentId: 'comp_orders',
        instructionsByConflict: [
          {
            conflictId: 'CONFLICT-1',
            point: r3.pendingPhase2GatekeeperHitl!.conflicts[0].point,
            instruction: 'Añadir middleware VerifyJwtGuard invocando comp_auth.verifyToken()',
          },
          {
            conflictId: 'CONFLICT-2',
            point: r3.pendingPhase2GatekeeperHitl!.conflicts[1].point,
            instruction: 'Reutilizar AuthErrorDTO de comp_auth para respuestas 401 y 403',
          },
        ],
      })
      const parsedInstr = parsePhase2GatekeeperHitlUserResponse(instrPrompt, r3.pendingPhase2GatekeeperHitl!)
      assert.strictEqual(parsedInstr?.decision, 'provide_instructions')
      assert.strictEqual(parsedInstr?.instructionsByConflict?.length, 2)

      const hitlInstrRes = await node_phase2_gatekeeper_hitl({
        ...state,
        ...r3,
        phase2GatekeeperHitlResponse: parsedInstr,
      })
      assert.strictEqual(hitlInstrRes.componentsGraph?.comp_orders?.status, 'IN_DESIGN')
      assert.strictEqual(hitlInstrRes.phase2RedesignCounts?.comp_orders, 0, 'Debe reiniciar el contador de reintentos tras instrucciones HITL')
      assert.strictEqual(hitlInstrRes.pendingPhase2GatekeeperHitl, null)
      assert.strictEqual(hitlInstrRes.activeSkill, 'ComponentTechnical_Designer')
      const hitlFb = (hitlInstrRes.phaseEphemeralContext as any)?.phase2GatekeeperFeedback
      assert.strictEqual(hitlFb?.fromHumanHitl, true)
      assert.strictEqual(hitlFb?.humanInstructions?.length, 2)
      console.log('✓ 3-5. Bucle 2.2 -> 2.1, escalado HITL y ambos caminos humanos (deuda técnica / instrucciones) verificados')
    } finally {
      globalThis.fetch = originalFetch
    }
  }

  // 6) Aprobación real del Gatekeeper (tool approve_design sin prosa libre): debe invocar al LLM UNA sola vez
  //    (sin _final_synth) y publicar un dictamen breve legible en Markdown
  {
    const originalFetch = globalThis.fetch
    let approveLlmCalls = 0

    globalThis.fetch = (async () => {
      approveLlmCalls++
      const ssePayload = [
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_approve_1',
                    type: 'function',
                    function: {
                      name: 'approve_design',
                      arguments: JSON.stringify({
                        componentId: 'comp_orders',
                        rationale: 'Alineado con arquitectura Clean + DDD y contrato JWT de comp_auth.',
                      }),
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        })}\n\n`,
        'data: [DONE]\n\n',
      ].join('')

      return new Response(ssePayload, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }) as typeof fetch

    try {
      const state = createPhase2BaseState()
      const resApprove = await node_phase2_gatekeeper(state)
      assert.strictEqual(
        approveLlmCalls,
        1,
        'Fase 2.2 con approve_design debe realizar exactamente 1 invocación LLM (sin segunda llamada _final_synth)',
      )
      assert.strictEqual(resApprove.gatekeeperDecisions?.comp_orders?.status, 'APPROVED')
      assert.strictEqual(resApprove.componentsGraph?.comp_orders?.status, 'DESIGN_APPROVED')
      const msg = String(resApprove.messages?.[resApprove.messages.length - 1]?.content || '')
      assert.ok(msg.includes('Fase 2.2: Validación Gatekeeper'), 'Debe emitir cabecera legible de Fase 2.2')
      assert.ok(
        msg.includes('Alineado con arquitectura Clean + DDD'),
        'Debe incluir el rationale de approve_design en el dictamen publicado',
      )
      assert.ok(
        !msg.startsWith('Herramientas ejecutadas:'),
        'No debe publicar el placeholder genérico de herramientas ejecutadas',
      )
      console.log('✓ 6. Fase 2.2 con approve_design ejecuta 1 sola llamada LLM y emite dictamen legible')
    } finally {
      globalThis.fetch = originalFetch
    }
  }

  console.log('ALL PHASE 2 TESTS PASSED ✓')
}

runTests().catch((err) => {
  console.error('PHASE 2 TEST FAILED:', err)
  process.exit(1)
})
