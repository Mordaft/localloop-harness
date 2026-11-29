import assert from 'node:assert'
import {
  createSession,
  getSessionById,
  listSessionMessages,
  appendSessionMessage,
  createFileProposal,
  listFileProposals,
  resetSessionFromScratch,
  updateSessionMetrics,
} from '../src/memory/app-db'
import { getSharedIndexedDBSaver } from '../src/memory/indexeddb-saver'
import { SessionStatus, FileProposalStatus } from '../src/enums'
import { executeSessionTurn, resolveStalledSdlcRecovery } from '../src/worker/session-runner'
import { compiledSDLCGraph } from '../src/agent/sdlc-graph'
import {
  resetAgentSessionFromScratch,
  isSessionRunning,
} from '../src/worker/agent-bridge'
import {
  p0State,
  resetP0State,
  restoreP0StateFromData,
  computeSdlcPhasesState,
} from '../src/screens/workspace'

console.log('🧪 Iniciando pruebas de Capacidad de Iniciar el Proceso Desde Cero en Cualquier Momento...')

async function runTests() {
  const checkpointer = getSharedIndexedDBSaver()

  // 1. Crear sesión de prueba con checkpoints, mensajes y propuestas de ficheros
  const sessionId = await createSession({
    title: 'Proyecto E-Commerce',
    goal: 'Construir pasarela de pago y catálogo',
    skill: 'ProjectRigor_Interviewer',
  })

  const initialSession = await getSessionById(sessionId)
  assert(initialSession, 'La sesión inicial debe existir')
  const originalThreadId = initialSession.threadId

  // Simular checkpoints en IndexedDBSaver para el thread
  await checkpointer.put(
    { configurable: { thread_id: originalThreadId } },
    {
      v: 1,
      id: 'cp-step-1',
      ts: new Date().toISOString(),
      channel_values: { currentPhase: '3_COMPONENT_CONSTRUCTION' },
      channel_versions: {},
      versions_seen: {},
      pending_sends: [],
    },
    { source: 'loop', step: 3, writes: {}, parents: {} },
  )

  // Agregar varios mensajes simulando avance del ciclo
  await appendSessionMessage({
    sessionId,
    role: 'assistant',
    content: 'Fase 1: Arquitectura y Grafo DAG definidos',
    tokenUsage: { promptTokens: 1000, completionTokens: 200, totalTokens: 1200 },
  })
  await appendSessionMessage({
    sessionId,
    role: 'assistant',
    content: 'Fase 2: Diseño técnico gatekeeper aprobado',
    tokenUsage: { promptTokens: 1500, completionTokens: 400, totalTokens: 1900 },
  })

  // Crear propuesta de fichero
  await createFileProposal({
    sessionId,
    path: 'src/payment.ts',
    originalContent: '',
    proposedContent: 'export class PaymentService {}',
    reason: 'Implementación del servicio de pago',
    status: FileProposalStatus.PENDING,
  })

  const beforeResetMessages = await listSessionMessages(sessionId)
  const beforeResetProposals = await listFileProposals(sessionId)
  assert.strictEqual(beforeResetMessages.length, 3, 'Debe haber 3 mensajes antes del reset (1 inicial + 2 agénticos)')
  assert.strictEqual(beforeResetProposals.length, 1, 'Debe haber 1 propuesta antes del reset')

  // 2. Ejecutar reinicio del proceso desde cero
  const resetResult = await resetSessionFromScratch(sessionId)
  assert(resetResult, 'El resultado del reset debe devolver la sesión actualizada')

  // Verificaciones de estado limpio
  assert.notStrictEqual(resetResult.threadId, originalThreadId, 'Debe asignar un nuevo threadId para aislar completamente LangGraph')
  assert.strictEqual(resetResult.status, SessionStatus.IDLE, 'El estado debe volver a IDLE')
  assert.strictEqual(resetResult.currentPhase, '0_DISCOVERY_RIGOR', 'La fase debe volver a 0_DISCOVERY_RIGOR')
  assert.strictEqual(resetResult.turnsUsed, 0, 'Los turnos deben reiniciarse a 0')
  assert.strictEqual(resetResult.tokensUsed, 0, 'Los tokens deben reiniciarse a 0')

  // Verificar que los checkpoints del hilo anterior fueron purgados
  const oldCheckpoint = await checkpointer.getTuple({ configurable: { thread_id: originalThreadId } })
  assert.strictEqual(oldCheckpoint, undefined, 'Los checkpoints del thread previo deben haber sido eliminados')

  // Verificar que los mensajes fueron limpiados, quedando solo el mensaje inicial
  const afterResetMessages = await listSessionMessages(sessionId)
  assert.strictEqual(afterResetMessages.length, 1, 'Solo debe quedar el mensaje inicial tras el reset')
  assert.strictEqual(afterResetMessages[0].role, 'user', 'El único mensaje debe ser de rol user')

  // Verificar que las propuestas fueron eliminadas
  const afterResetProposals = await listFileProposals(sessionId)
  assert.strictEqual(afterResetProposals.length, 0, 'Las propuestas de fichero de la sesión deben quedar vacías')

  // 3. Probar reinicio mediante comando de chat en executeSessionTurn ('iniciar desde cero')
  const session2Id = await createSession({
    title: 'Proyecto CRM',
    goal: 'Construir pipeline de ventas',
  })
  await appendSessionMessage({
    sessionId: session2Id,
    role: 'assistant',
    content: 'Avanzando en Fase 2...',
  })

  const turnResult1 = await executeSessionTurn(session2Id, 'iniciar el proceso desde cero')
  assert.strictEqual(turnResult1, SessionStatus.IDLE, 'Debe retornar IDLE tras comando de reinicio')

  const session2After = await getSessionById(session2Id)
  assert.strictEqual(session2After?.currentPhase, '0_DISCOVERY_RIGOR', 'currentPhase debe ser 0_DISCOVERY_RIGOR tras comando en texto')
  assert.strictEqual(session2After?.turnsUsed, 0, 'turnsUsed debe ser 0')

  // Probar comando abreviado /reset
  const turnResult2 = await executeSessionTurn(session2Id, '/reset')
  assert.strictEqual(turnResult2, SessionStatus.IDLE, 'Debe procesar /reset correctamente')

  // 4. Probar reinicio a través de agent-bridge (resetAgentSessionFromScratch)
  const session3Id = await createSession({
    title: 'Proyecto IoT Dashboard',
    goal: 'Métricas de telemetría en tiempo real',
  })
  const resetBridgeResult = await resetAgentSessionFromScratch(session3Id)
  assert(resetBridgeResult, 'resetAgentSessionFromScratch debe retornar la sesión')
  assert.strictEqual(isSessionRunning(session3Id), false, 'La sesión no debe figurar como en ejecución')
  assert.strictEqual(resetBridgeResult.currentPhase, '0_DISCOVERY_RIGOR', 'La fase debe ser 0_DISCOVERY_RIGOR')

  // 5. Probar preservación de la definición de negocio en resetP0State
  p0State.featureTitle = 'Iniciativa Preservada de Negocio'
  p0State.rawBusinessLanguageText = 'Definición manual detallada por el usuario sobre el negocio.'
  p0State.needsList = [{ id: 'NEED-1', description: 'Integración bancaria', expectedImpact: 'Crítico' }]

  // Reset por defecto (conserva la definición manual)
  resetP0State()
  assert.strictEqual(p0State.featureTitle, 'Iniciativa Preservada de Negocio', 'featureTitle debe conservarse por defecto')
  assert.strictEqual(p0State.rawBusinessLanguageText, 'Definición manual detallada por el usuario sobre el negocio.', 'rawBusinessLanguageText debe conservarse')
  assert.strictEqual(p0State.needsList[0].description, 'Integración bancaria', 'needsList debe conservarse intacta')

  // Reset forzado vaciando explícitamente los campos (por ejemplo mediante botón 🗑️ Limpiar Campos)
  resetP0State({ preserveBusinessDefinition: false, initiativeTitle: 'Nueva Iniciativa' })
  assert.strictEqual(p0State.featureTitle, 'Nueva Iniciativa', 'featureTitle debe ser el proporcionado al resetear')
  assert.strictEqual(p0State.rawBusinessLanguageText, '', 'rawBusinessLanguageText debe quedar en blanco al forzar limpieza')
  assert.strictEqual(p0State.needsList.length, 1, 'needsList debe tener 1 elemento limpio')
  assert.strictEqual(p0State.needsList[0].description, '', 'description debe estar vacía al forzar limpieza')

  // 6. Probar cálculo de stepper en sesión reseteada (Fase 0 waiting)
  const stepperState = computeSdlcPhasesState({
    sessionStatus: SessionStatus.IDLE,
    currentPhase: '0_DISCOVERY_RIGOR',
    turnsUsed: 0,
    messages: [{ sessionId: 1, role: 'user', content: 'Nuevo objetivo', createdAt: new Date().toISOString() }],
    running: false,
  })
  assert.strictEqual(stepperState[0].status, 'waiting', 'Fase 0 debe estar en estado waiting (HITL 1 listo)')
  assert.strictEqual(stepperState[1].status, 'pending', 'Fase 1 debe estar pendiente')

  // 7. Probar persistencia y recuperación de phase0Data en la sesión tras reset
  await updateSessionMetrics(sessionId, {
    phase0Data: {
      step1: {
        featureTitle: 'E-Commerce Global',
        rawBusinessLanguageText: 'Plataforma B2B',
        needsList: [{ id: 'NEED-1', description: 'Checkout rápido', expectedImpact: 'Conversión' }],
      },
      step2: {
        marketStandard: 'C4_AND_CLEAN_ARCHITECTURE',
      },
      step3: {
        featureComponentMappings: [
          {
            componentId: 'comp_cart',
            name: 'Carrito',
            action: 'CREATE',
            targetState: 'DESIRED',
            description: 'Lógica del carrito',
            dependsOn: [],
          },
        ],
      },
    },
  })

  // Reiniciar la sesión desde cero
  const resetWithPhase0 = await resetSessionFromScratch(sessionId)
  assert(resetWithPhase0?.phase0Data, 'phase0Data debe conservarse en el registro de la sesión tras el reset')
  assert.strictEqual(resetWithPhase0.phase0Data.step1.featureTitle, 'E-Commerce Global')

  // Restaurar p0State desde la data conservada
  restoreP0StateFromData(resetWithPhase0.phase0Data)
  assert.strictEqual(p0State.featureTitle, 'E-Commerce Global', 'featureTitle restaurado correctamente')
  assert.strictEqual(p0State.rawBusinessLanguageText, 'Plataforma B2B', 'rawBusinessLanguageText restaurado correctamente')
  assert.strictEqual(p0State.components[0].componentId, 'comp_cart', 'Componentes restaurados correctamente')

  // 8. Probar recuperación real de checkpoint detenido con next=[] (p. ej. tras error o recarga de página)
  console.log('🧪 [Test 8] Verificando reanudación real de checkpoint detenido (next=[]) con updateState(..., asNode) + invoke(null)...')
  const stalledThreadId = `thread-stalled-resume-${Date.now()}`
  const stalledConfig = { configurable: { thread_id: stalledThreadId } }

  // Simular un checkpoint existente cuyo grafo se detuvo dejando c1 VERIFIED y c2 atascado en UNIT_TESTING, con next=[]
  await compiledSDLCGraph.updateState(
    stalledConfig,
    {
      sessionId,
      threadId: stalledThreadId,
      workspacePath: process.cwd().replace(/\\/g, '/'),
      discoveryInputValid: true,
      discoveryCompleted: true,
      phase1FrameworkAgreed: true,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      activeComponentId: 'c2',
      componentsGraph: {
        c1: {
          id: 'c1',
          name: 'Módulo C1',
          description: 'Componente ya verificado previamente',
          dependsOn: [],
          status: 'VERIFIED',
          targetPath: 'src/components/c1.ts',
        },
        c2: {
          id: 'c2',
          name: 'Módulo C2',
          description: 'Componente puro de lógica que quedó atascado en UNIT_TESTING',
          dependsOn: ['c1'],
          status: 'UNIT_TESTING',
          targetPath: 'src/components/c2.ts',
        },
      },
      useCases: [
        {
          id: 'UC-RESUME',
          title: 'Reanudar flujo detenido',
          actor: 'Usuario',
          happyPath: ['Reanudar desde c2'],
          exceptions: [],
          expectedBusinessOutcome: 'c2 verificado y paso a Fase 4',
          acceptanceCriteriaGherkin: 'Given c2 detenido, When se reanuda, Then avanza a Fase 4.',
        },
      ],
    },
    'phase6_doc_projection',
  )

  const stateBeforeResume = await compiledSDLCGraph.getState(stalledConfig)
  assert.strictEqual(
    stateBeforeResume.next.length,
    0,
    `El checkpoint detenido debe tener next vacío antes de recuperar (recibido: ${JSON.stringify(stateBeforeResume.next)})`,
  )

  const recoveryPlan = resolveStalledSdlcRecovery(
    stateBeforeResume.values as Record<string, any>,
    '3_COMPONENT_CONSTRUCTION',
    { sessionId, threadId: stalledThreadId },
  )
  assert.strictEqual(recoveryPlan.asNode, 'phase1_confirm_framework', 'Debe reenganchar desde phase1_confirm_framework hacia component_scheduler')
  assert.strictEqual(recoveryPlan.patch.componentsGraph.c1.status, 'VERIFIED', 'Debe preservar c1 como VERIFIED')
  assert.strictEqual(recoveryPlan.patch.componentsGraph.c2.status, 'READY', 'Debe desbloquear c2 de UNIT_TESTING a READY')

  await compiledSDLCGraph.updateState(stalledConfig, recoveryPlan.patch, recoveryPlan.asNode)
  const stateAfterPatch = await compiledSDLCGraph.getState(stalledConfig)
  assert(
    stateAfterPatch.next.includes('component_scheduler'),
    `Tras updateState(..., asNode) LangGraph debe poblar next=['component_scheduler'], recibido: ${JSON.stringify(stateAfterPatch.next)}`,
  )

  const resumedState = await compiledSDLCGraph.invoke(null, stalledConfig)
  assert.strictEqual(
    resumedState.componentsGraph['c2']?.status,
    'VERIFIED',
    'Tras reanudar con invoke(null), c2 debe haberse construido y verificado',
  )
  assert.strictEqual(
    resumedState.currentPhase,
    '4_E2E_BUSINESS_AUDIT',
    'Tras verificar c2, el grafo reanudado debe avanzar hasta la pausa HITL de Fase 4',
  )
  console.log('✓ Reanudación real desde checkpoint detenido (next=[]) verificada con éxito.')

  console.log('✅ Todas las pruebas de Iniciar el Proceso Desde Cero Pasaron Exitosamente.')
}

runTests().catch((err) => {
  console.error('❌ Error en pruebas:', err)
  process.exit(1)
})
