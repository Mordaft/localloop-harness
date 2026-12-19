import assert from 'node:assert'
import {
  computeSdlcPhasesState,
  filterVisibleSessionMessages,
  formatUserMessageForDisplay,
  normalizeStreamingPhaseKey,
  renderLifecycleStepperHtml,
  renderMessageItem,
  StreamingQueueBatcher,
  updateHeaderStatusInDom,
} from '../src/screens/workspace'
import { PHASE1_DIRECT_APPROVAL_MARKER, TETHER_CONNECTED_RETRY_MARKER } from '../src/agent/sdlc'
import { persistUserTurnMessage } from '../src/worker/session-runner'
import { renderSessionCard } from '../src/screens/dashboard'
import { SessionStatus } from '../src/enums'
import {
  createSession,
  getSessionById,
  appendSessionMessage,
  listSessionMessages,
  type StoredChatMessage,
} from '../src/memory/app-db'

console.log('🧪 Iniciando pruebas de Stepper Dinámico y Cola Selectiva de Streaming...')

// 1. Prueba de Stepper en Fase 0 esperando interacción HITL
const phases0 = computeSdlcPhasesState({
  sessionStatus: SessionStatus.IDLE,
  turnsUsed: 0,
  messages: [
    {
      sessionId: 1,
      role: 'assistant',
      content: 'Fase 0: Descubrimiento Riguroso...',
      createdAt: new Date().toISOString(),
    },
  ],
  running: false,
})

assert.strictEqual(phases0.length, 7, 'Debe haber 7 fases del ciclo de vida')
assert.strictEqual(phases0[0].status, 'waiting', 'Fase 0 debe estar en estado waiting (HITL 1)')
assert.strictEqual(phases0[1].status, 'pending', 'Fase 1 debe estar pendiente')

const html0 = renderLifecycleStepperHtml(phases0)
assert(html0.includes('0. Descubrimiento'), 'Debe incluir Fase 0')
assert(html0.includes('border-amber-500'), 'Debe tener estilo waiting con amber-500')

// 2. Prueba de Stepper con ejecución activa en Fase 2 (Diseño & Gatekeeper)
const phases2 = computeSdlcPhasesState({
  sessionStatus: SessionStatus.RUNNING,
  turnsUsed: 2,
  messages: [
    {
      sessionId: 1,
      role: 'user',
      content: 'Definición Formal de Fase 0 (3 Pasos Completados)',
      createdAt: new Date().toISOString(),
    },
    {
      sessionId: 1,
      role: 'assistant',
      content: 'Fase 1: Alineamiento Estratégico & DAG completado',
      createdAt: new Date().toISOString(),
    },
  ],
  running: true,
  liveStreamPhase: 'Fase 2: Diseño Técnico de Componentes',
  thinkingThought: 'Generando contratos de interfaz y arquitectura limpia',
})

assert.strictEqual(phases2[0].status, 'completed', 'Fase 0 debe estar completada')
assert.strictEqual(phases2[1].status, 'completed', 'Fase 1 debe estar completada')
assert.strictEqual(phases2[2].status, 'active', 'Fase 2 debe estar activa')
assert.strictEqual(phases2[3].status, 'pending', 'Fase 3 debe estar pendiente')

const html2 = renderLifecycleStepperHtml(phases2)
assert(html2.includes('border-primary'), 'Fase activa debe incluir border-primary')
assert(html2.includes('animate-pulse'), 'Fase activa debe incluir animate-pulse')

// 3. Prueba de Stepper en Fase 4 esperando Aprobación Formal de Negocio (HITL 2)
const phases4 = computeSdlcPhasesState({
  sessionStatus: SessionStatus.WAITING_APPROVAL,
  turnsUsed: 5,
  messages: [
    {
      sessionId: 1,
      role: 'assistant',
      content: 'Fase 4: Solicitud de Aprobación Formal de Negocio. Pruebas E2E completadas con éxito.',
      createdAt: new Date().toISOString(),
    },
  ],
  running: false,
})

assert.strictEqual(phases4[4].status, 'waiting', 'Fase 4 debe estar waiting (HITL 2)')
const html4 = renderLifecycleStepperHtml(phases4)
assert(html4.includes('4. Evaluación & E2E'), 'Debe renderizar Fase 4')
assert(html4.includes('border-amber-500'), 'Fase 4 waiting debe tener estilo amber-500')

// 4. Prueba de Stepper en Sesión Completada (Todas completas)
const phasesCompleted = computeSdlcPhasesState({
  sessionStatus: SessionStatus.COMPLETED,
  turnsUsed: 8,
  messages: [
    {
      sessionId: 1,
      role: 'assistant',
      content: 'Ciclo de desarrollo completado con éxito. Documentación y código proyectados.',
      createdAt: new Date().toISOString(),
    },
  ],
  running: false,
})

assert(
  phasesCompleted.every((p) => p.status === 'completed'),
  'Todas las fases deben estar en completed cuando la sesión está terminada',
)
const htmlCompleted = renderLifecycleStepperHtml(phasesCompleted)
assert(!htmlCompleted.includes('animate-pulse'), 'Ninguna fase debe tener animate-pulse al completar')

// 5. Prueba de que en Fase 3 durante la ejecución de herramientas (pensamiento sin palabra clave) NO salta a Fase 0
const phases3RunningWithToolThought = computeSdlcPhasesState({
  sessionStatus: SessionStatus.RUNNING,
  currentPhase: '3_COMPONENT_CONSTRUCTION',
  turnsUsed: 3,
  messages: [
    {
      sessionId: 1,
      role: 'assistant',
      content: 'Fase 1: Alineamiento DAG completado.',
      createdAt: new Date().toISOString(),
    },
    {
      sessionId: 1,
      role: 'assistant',
      content: 'Fase 2: Dictamen Gatekeeper aprobado.',
      createdAt: new Date().toISOString(),
    },
  ],
  running: true,
  liveStreamPhase: undefined,
  thinkingThought: 'Ejecutando herramienta run_sandboxed_js...',
})

assert.strictEqual(phases3RunningWithToolThought[0].status, 'completed', 'Fase 0 debe estar completada')
assert.strictEqual(phases3RunningWithToolThought[1].status, 'completed', 'Fase 1 debe estar completada')
assert.strictEqual(phases3RunningWithToolThought[2].status, 'completed', 'Fase 2 debe estar completada')
assert.strictEqual(phases3RunningWithToolThought[3].status, 'active', 'Fase 3 debe permanecer activa, NO saltar a Fase 0')
assert.strictEqual(phases3RunningWithToolThought[4].status, 'pending', 'Fase 4 debe estar pendiente')

// 6. Prueba de que tras Fase 6 con mensaje final generado por LLM en vivo no vuelve a Fase 0
const phasesCompletedLiveLlm = computeSdlcPhasesState({
  sessionStatus: SessionStatus.IDLE,
  currentPhase: 'COMPLETED',
  turnsUsed: 8,
  messages: [
    {
      sessionId: 1,
      role: 'assistant',
      content:
        '# Informe de Entrega Final: Sistema de Facturación Electrónica (LocalLoop)\n' +
        'Estado del Proyecto: COMPLETADO Y VERIFICADO\n' +
        '¡Felicidades al Equipo de Desarrollo!\n' +
        'Ciclo de Desarrollo LocalLoop - Fase 6 Finalizada.',
      createdAt: new Date().toISOString(),
    },
  ],
  running: false,
})

assert(
  phasesCompletedLiveLlm.every((p) => p.status === 'completed'),
  'Todas las fases deben estar en completed tras el cierre de Fase 6',
)

// 7. Prueba de que el pensamiento <think> con palabras como "cierre", "proyección", "resiliencia" NO hace saltar el stepper al final
const phases1WithComplexThought = computeSdlcPhasesState({
  sessionStatus: SessionStatus.RUNNING,
  currentPhase: '1_STRATEGY_AND_PLAN',
  turnsUsed: 2,
  messages: [
    {
      sessionId: 1,
      role: 'assistant',
      content: '### 🎯 Fase 0: Calibración de Rigor completada',
      createdAt: new Date().toISOString(),
    },
  ],
  running: true,
  liveStreamPhase: '1_STRATEGY_AND_PLAN',
  thinkingThought:
    'Analizando la proyección de arquitectura, contratos de construcción, resiliencia del sistema y criterios de cierre del proyecto...',
})

assert.strictEqual(phases1WithComplexThought[0].status, 'completed', 'Fase 0 debe estar completada')
assert.strictEqual(
  phases1WithComplexThought[1].status,
  'active',
  'Fase 1 debe permanecer activa aunque <think> mencione cierre o proyección',
)
assert.strictEqual(
  phases1WithComplexThought[5].status,
  'pending',
  'Fase 5 & 6 NO debe activarse ni saltar al final por palabras en <think>',
)

// 8. Prueba de estado waiting en Fase 1 (HITL de Marco de Referencia y DAG)
const phases1Waiting = computeSdlcPhasesState({
  sessionStatus: SessionStatus.WAITING_APPROVAL,
  currentPhase: '1_STRATEGY_AND_PLAN',
  turnsUsed: 2,
  messages: [
    {
      sessionId: 1,
      role: 'assistant',
      content: '### 🗺️ Fase 1: Propuesta de Solución Técnica y Grafo de Dependencias (DAG)',
      createdAt: new Date().toISOString(),
    },
  ],
  running: false,
})

assert.strictEqual(phases1Waiting[0].status, 'completed', 'Fase 0 debe estar completada al llegar a HITL de Fase 1')
assert.strictEqual(phases1Waiting[1].status, 'waiting', 'Fase 1 debe estar en estado waiting durante HITL de Fase 1')
assert.strictEqual(phases1Waiting[1].sublabel, 'DAG / HITL', 'Sublabel de Fase 1 waiting debe ser DAG / HITL')

// 9. Prueba de resiliencia del Stepper ante iteraciones entre componentes (Fase 2 de comp_2 no reinicia Fase 3 previa a pending)
const phasesIteration = computeSdlcPhasesState({
  sessionStatus: SessionStatus.RUNNING,
  currentPhase: '2_TECHNICAL_DESIGN_GATE',
  turnsUsed: 4,
  messages: [
    {
      sessionId: 1,
      role: 'assistant',
      content: '### 🔨 Fase 3: Construcción & Pruebas Unitarias — comp_core verificado',
      createdAt: new Date().toISOString(),
    },
  ],
  running: true,
  liveStreamPhase: 'Fase 2: Dictamen Gatekeeper — comp_service',
})

assert.strictEqual(phasesIteration[2].status, 'active', 'Fase 2 debe estar activa durante el diseño de comp_service')
assert.strictEqual(phasesIteration[3].status, 'completed', 'Fase 3 debe permanecer completed debido a la evidencia previa de comp_core')

// 10. Prueba de renderMessageItem con métricas de tokens de Contexto y Salida
const messageHtml = renderMessageItem({
  sessionId: 1,
  role: 'assistant',
  content: '### Fase 2: Dictamen Gatekeeper\nPropuesta aprobada con éxito.',
  phaseName: 'Fase 2: Dictamen Gatekeeper (comp_core)',
  tokenUsage: {
    promptTokens: 1450,
    completionTokens: 380,
    totalTokens: 1830,
  },
  createdAt: new Date().toISOString(),
})

assert(messageHtml.includes(`Contexto: <strong class="text-text-primary">${(1450).toLocaleString()}</strong>`), 'Debe mostrar tokens de contexto')
assert(messageHtml.includes(`Salida: <strong class="text-text-primary">${(380).toLocaleString()}</strong>`), 'Debe mostrar tokens de salida')
assert(messageHtml.includes('Fase 2: Dictamen Gatekeeper (comp_core)'), 'Debe incluir el tag de la fase')

// 11. Prueba de formateo de tokens y turnos en la tarjeta de sesión de la pantalla de sesiones (dashboard)
const sessionCardHtml = renderSessionCard({
  id: 42,
  threadId: 'test-thread-42',
  title: 'Sesión de Prueba de Tokens',
  goal: 'Verificar telemetría de tokens en la pastilla',
  status: SessionStatus.RUNNING,
  turnsUsed: 3,
  maxTurns: 12,
  tokensUsed: 8450,
  maxTokenBudget: 64000,
  model: 'qwen2.5-coder',
  createdAt: new Date().toISOString(),
  updated: new Date().toISOString(),
})

assert(sessionCardHtml.includes('Turno 3/12'), 'La tarjeta de sesión debe reemplazar {turns}/{maxTurns} sin dejar placeholders')
assert(!sessionCardHtml.includes('{turns}'), 'No debe quedar el placeholder {turns} en el DOM')
assert(!sessionCardHtml.includes('{maxTurns}'), 'No debe quedar el placeholder {maxTurns} en el DOM')
assert(sessionCardHtml.includes(`${(8450).toLocaleString()} tokens`), 'Debe mostrar la estadística de tokens consumidos formateada')

// 12. Prueba de limpieza y actualización reactiva de la barra superior con updateHeaderStatusInDom
const mockStatusBadge: any = {
  dataset: { sessionStatus: String(SessionStatus.WAITING_APPROVAL) },
  className: 'old-class',
  textContent: 'Esperando confirmación',
}
const mockStepper: any = {
  dataset: { sessionStatus: String(SessionStatus.WAITING_APPROVAL) },
}
const mockRoot: any = {
  querySelector: (sel: string) => {
    if (sel === '[data-session-status]') return mockStatusBadge
    if (sel === '#sdlc-lifecycle-stepper') return mockStepper
    return null
  },
}

updateHeaderStatusInDom(mockRoot, SessionStatus.RUNNING)
assert.strictEqual(mockStatusBadge.dataset.sessionStatus, String(SessionStatus.RUNNING), 'El badge de estado debe actualizarse a RUNNING')
assert.strictEqual(mockStatusBadge.textContent, 'Ejecutando bucle', 'El texto del badge debe limpiar la espera y mostrar Ejecutando bucle')
assert(mockStatusBadge.className.includes('bg-primary/15'), 'El estilo del badge debe cambiar al color primary de ejecución')
assert.strictEqual(mockStepper.dataset.sessionStatus, String(SessionStatus.RUNNING), 'El stepper debe reflejar el estado RUNNING')

// 13. Prueba de acumulación automática de tokensUsed en app-db al registrar mensajes con tokenUsage
async function testTokenAccumulation() {
  const sessionId = await createSession({
    title: 'Sesión DB Tokens',
    goal: 'Probar acumulación en memoria',
  })
  const initial = await getSessionById(sessionId)
  assert.strictEqual(initial?.tokensUsed, 0, 'Tokens iniciales deben ser 0')

  await appendSessionMessage({
    sessionId,
    role: 'assistant',
    content: 'Paso 1',
    tokenUsage: { promptTokens: 500, completionTokens: 150, totalTokens: 650 },
  })
  const afterFirst = await getSessionById(sessionId)
  assert.strictEqual(afterFirst?.tokensUsed, 650, 'Debe acumular 650 tokens')

  await appendSessionMessage({
    sessionId,
    role: 'assistant',
    content: 'Paso 2',
    tokenUsage: { promptTokens: 1200, completionTokens: 300, totalTokens: 1500 },
  })
  const afterSecond = await getSessionById(sessionId)
  assert.strictEqual(afterSecond?.tokensUsed, 2150, 'Debe acumular 2150 tokens totales')
}

// 14. Prueba de deduplicación de "Definición Formal de Fase 0" en el detalle de sesión
const duplicatedPhase0Messages: StoredChatMessage[] = [
  {
    sessionId: 99,
    role: 'user',
    content: 'Definición y elaboración de software con SDLC Graph',
    createdAt: '2026-01-01T10:00:00.000Z',
  },
  {
    sessionId: 99,
    role: 'user',
    content: '## Definición Formal de Fase 0 (3 Pasos Completados)\n\n### 1. Necesidades de Negocio\n* Iniciativa: Borrador',
    createdAt: '2026-01-01T10:01:00.000Z',
  },
  {
    sessionId: 99,
    role: 'assistant',
    content: '### Fase 0: Descubrimiento y Calibración de Rigor\n\nPara garantizar que el desarrollo cumpla...',
    createdAt: '2026-01-01T10:01:05.000Z',
  },
  {
    sessionId: 99,
    role: 'user',
    content: '## Definición Formal de Fase 0 (3 Pasos Completados)\n\n### 1. Necesidades de Negocio\n* Iniciativa: Definitiva',
    createdAt: '2026-01-01T10:02:00.000Z',
  },
  {
    sessionId: 99,
    role: 'assistant',
    content: '### Fase 1: Estrategia y Planificación',
    createdAt: '2026-01-01T10:03:00.000Z',
  },
  {
    sessionId: 99,
    role: 'user',
    content: 'Confirmo el marco de referencia.',
    createdAt: '2026-01-01T10:04:00.000Z',
  },
  {
    sessionId: 99,
    role: 'user',
    content: 'Confirmo el marco de referencia.',
    createdAt: '2026-01-01T10:04:01.000Z',
  },
]

const filteredPhase0Msgs = filterVisibleSessionMessages(duplicatedPhase0Messages)
const formalPhase0Matches = filteredPhase0Msgs.filter(
  (m) => m.role === 'user' && m.content.includes('Definición Formal de Fase 0'),
)
assert.strictEqual(
  formalPhase0Matches.length,
  1,
  'No debe pintar repeticiones de "Definición Formal de Fase 0" en el detalle de sesión',
)
assert(
  formalPhase0Matches[0].content.includes('Iniciativa: Definitiva'),
  'Debe conservar la última Definición Formal de Fase 0 enviada por el usuario',
)
assert.strictEqual(
  filteredPhase0Msgs[0].role,
  'assistant',
  'El mensaje de calibración de Fase 0 debe aparecer antes de la Definición Formal de Fase 0 definitiva',
)
assert.strictEqual(
  filteredPhase0Msgs.filter((m) => m.content === 'Confirmo el marco de referencia.').length,
  1,
  'Debe deduplicar mensajes de usuario idénticos consecutivos',
)

// 15. Prueba de formateo legible de marcadores HITL internos en mensajes de usuario
assert.strictEqual(
  formatUserMessageForDisplay(PHASE1_DIRECT_APPROVAL_MARKER).includes('[LOCALLOOP_PHASE1_APPROVE]'),
  false,
  'No debe mostrar el marcador interno [LOCALLOOP_PHASE1_APPROVE] en bruto al usuario',
)
assert(
  formatUserMessageForDisplay(PHASE1_DIRECT_APPROVAL_MARKER).includes('Fase 1'),
  'Debe mostrar una confirmación humana legible para la aprobación directa de Fase 1',
)
const renderedPhase1ApprovalHtml = renderMessageItem({
  sessionId: 99,
  role: 'user',
  content: PHASE1_DIRECT_APPROVAL_MARKER,
  createdAt: new Date().toISOString(),
})
assert(
  renderedPhase1ApprovalHtml.includes('data-message-content="[LOCALLOOP_PHASE1_APPROVE]"'),
  'Debe conservar el contenido original en data-message-content',
)
assert(
  !renderedPhase1ApprovalHtml.includes('>[LOCALLOOP_PHASE1_APPROVE]<'),
  'El cuerpo renderizado debe mostrar texto humano legible',
)
assert.strictEqual(
  formatUserMessageForDisplay(`${TETHER_CONNECTED_RETRY_MARKER}\nHe conectado Tether MCP.`),
  'He conectado Tether MCP.',
  'Debe limpiar el prefijo interno TETHER_CONNECTED_RETRY_MARKER en la visualización',
)

// 16. Prueba de regresión: StreamingQueueBatcher acumula intermedios solo en memoria,
//     pinta únicamente al finalizar (isFinal / stop), no crea tarjetas vacías ni duplica Fase 2.2
{
  class MockDomNode {
    id = ''
    className = ''
    textContent = ''
    attributes: Record<string, string> = {}
    children: MockDomNode[] = []
    parent: MockDomNode | null = null
    scrollTop = 0
    scrollHeight = 100
    clientHeight = 100
    private _innerHTML = ''

    get classList() {
      return {
        contains: (cls: string) => this.className.split(/\s+/).includes(cls),
      }
    }

    get innerHTML(): string {
      return this._innerHTML
    }

    set innerHTML(val: string) {
      this._innerHTML = val
      this.children = []
      if (val.includes('stream-phase-title')) {
        const title = new MockDomNode()
        title.id = 'stream-phase-title'
        const badge = new MockDomNode()
        badge.id = 'stream-status-badge'
        badge.textContent = val.includes('>Completado<') ? 'Completado' : 'En curso'
        const contentBox = new MockDomNode()
        contentBox.id = 'stream-content-box'
        const contentMatch = val.match(/id="stream-content-box"[^>]*>([\s\S]*?)<\/div>/)
        if (contentMatch) {
          contentBox._innerHTML = contentMatch[1]
        }
        this.appendChild(title)
        this.appendChild(badge)
        this.appendChild(contentBox)
      }
    }

    setAttribute(k: string, v: string) {
      this.attributes[k] = v
    }

    removeAttribute(k: string) {
      if (k === 'id') this.id = ''
      delete this.attributes[k]
    }

    appendChild(child: MockDomNode) {
      child.parent = this
      this.children.push(child)
      return child
    }

    insertBefore(child: MockDomNode, ref: MockDomNode) {
      child.parent = this
      const idx = this.children.indexOf(ref)
      if (idx >= 0) this.children.splice(idx, 0, child)
      else this.children.push(child)
      return child
    }

    remove() {
      if (!this.parent) return
      const idx = this.parent.children.indexOf(this)
      if (idx >= 0) this.parent.children.splice(idx, 1)
      this.parent = null
    }

    querySelector(selector: string): MockDomNode | null {
      const all = this.querySelectorAll(selector)
      return all[0] ?? null
    }

    querySelectorAll(selector: string): MockDomNode[] {
      const matches: MockDomNode[] = []
      const visit = (node: MockDomNode) => {
        for (const child of node.children) {
          let ok = false
          if (selector.startsWith('#')) {
            ok = child.id === selector.slice(1)
          } else if (selector.startsWith('.')) {
            const cls = selector.slice(1).split(':')[0]
            ok = child.className.split(/\s+/).includes(cls)
          } else if (selector.startsWith('[data-sealed-phase="true"]')) {
            ok = child.attributes['data-sealed-phase'] === 'true'
          } else if (selector.startsWith('[data-thinking-pill=')) {
            ok = Boolean(child.attributes['data-thinking-pill'])
          }
          if (ok) matches.push(child)
          visit(child)
        }
      }
      visit(this)
      return matches
    }
  }

  const origDoc = (globalThis as any).document
  ;(globalThis as any).document = {
    createElement: () => new MockDomNode(),
  }

  try {
    const createMockRoot = () => {
      const root = new MockDomNode()
      const scroll = new MockDomNode()
      scroll.id = 'chat-messages-scroll'
      root.appendChild(scroll)
      return { root, scroll }
    }

    const batcher = new StreamingQueueBatcher()
    const phase1Title =
      'Fase 1: Propuesta de Solución Técnica y DAG —[Skill: Arquitecto de Solución Técnica y Planificador DAG]'

    // 1. Mensajes intermedios (sin isFinal) se acumulan SOLO en memoria sin pintar nada en el DOM
    const { root: root1, scroll: scroll1 } = createMockRoot()
    batcher.start(77, root1 as unknown as HTMLElement)
    batcher.enqueue({
      sessionId: 77,
      contentSoFar: '## Borrador intermedio 1',
      delta: 'Borrador',
      phase: phase1Title,
      sdlcPhase: '1_STRATEGY_AND_PLAN',
    })
    assert.strictEqual(
      scroll1.children.length,
      0,
      'Los mensajes intermedios NO deben pintar nada en el DOM durante el streaming',
    )

    // 2. Repintado del workspace durante el streaming mantiene el acumulado en memoria sin pintar prematuramente
    const { root: root2, scroll: scroll2 } = createMockRoot()
    batcher.start(77, root2 as unknown as HTMLElement)
    assert.strictEqual(
      scroll2.children.length,
      0,
      'start() tras repintado no debe pintar mensajes intermedios antes de que termine el streaming',
    )

    // 3. Si el buffer solo tiene texto vacío y se llama a stop(), no deja tarjetas vacías
    batcher.enqueue({
      sessionId: 77,
      contentSoFar: '',
      delta: '',
      phase: phase1Title,
      sdlcPhase: '1_STRATEGY_AND_PLAN',
    })
    batcher.stop()
    assert.strictEqual(
      scroll2.children.length,
      0,
      'stop() no debe dejar una tarjeta vacía marcada como Completado',
    )

    // 4. Al finalizar el streaming (isFinal: true), se pinta una única tarjeta completada con métricas de tokens
    batcher.start(77, root2 as unknown as HTMLElement)
    batcher.enqueue({
      sessionId: 77,
      contentSoFar: '## Arquitectura de Solución\nContenido parcial...',
      delta: 'parcial',
      phase: phase1Title,
      sdlcPhase: '1_STRATEGY_AND_PLAN',
    })
    assert.strictEqual(scroll2.children.length, 0, 'Sigue sin pintar mientras llegan chunks intermedios')

    batcher.enqueue({
      sessionId: 77,
      contentSoFar: '## Arquitectura de Solución\nContenido real completo de Fase 1.',
      delta: '',
      phase: phase1Title,
      sdlcPhase: '1_STRATEGY_AND_PLAN',
      tokenUsage: { promptTokens: 1200, completionTokens: 450, totalTokens: 1650 },
      isFinal: true,
    })
    assert.strictEqual(scroll2.children.length, 1, 'Al finalizar (isFinal: true) pinta una única tarjeta completada')
    assert.strictEqual(scroll2.querySelectorAll('[data-sealed-phase="true"]').length, 1)
    assert.strictEqual(scroll2.querySelector('#stream-status-badge')?.textContent, 'Completado')
    assert(
      scroll2.children[0].innerHTML.includes('stream-tokens-pill'),
      'La tarjeta completada debe incluir la pastilla de tokens cuando llega tokenUsage',
    )
    batcher.stop()

    // 5. Si quedaron datos reales en memoria sin isFinal explícito, stop() los pinta una única vez al finalizar
    const { root: rootStop, scroll: scrollStop } = createMockRoot()
    batcher.start(79, rootStop as unknown as HTMLElement)
    batcher.enqueue({
      sessionId: 79,
      contentSoFar: '## Resumen Final en Memoria',
      delta: 'Resumen',
      phase: 'Fase 1: Resumen',
      sdlcPhase: '1_STRATEGY_AND_PLAN',
    })
    assert.strictEqual(scrollStop.children.length, 0, 'Antes de stop() no hay pintado en DOM')
    batcher.stop()
    assert.strictEqual(scrollStop.children.length, 1, 'Al invocar stop() se pinta el resultado acumulado en memoria')
    assert.strictEqual(scrollStop.querySelectorAll('[data-sealed-phase="true"]').length, 1)

    // 6. Regresión Fase 2.2: StreamingQueueBatcher NO debe duplicar la tarjeta de Fase 2.2 cuando
    //    `emitSDLCProgress` envía el cierre con etiqueta sin `[Skill: ...]` o con sufijo `— Ajuste Requerido`,
    //    pero SÍ debe crear tarjetas separadas al cambiar de fase (2.1 -> 2.2) o de componente (comp_a -> comp_b).
    assert.strictEqual(
      normalizeStreamingPhaseKey(
        'Fase 2.2: Validación Gatekeeper — comp_orders [Skill: Gatekeeper de Arquitectura Empresarial]',
      ),
      normalizeStreamingPhaseKey('Fase 2.2: Validación Gatekeeper (comp_orders)'),
      'La clave normalizada debe coincidir entre streaming y cierre de Fase 2.2 para el mismo componente',
    )
    assert.strictEqual(
      normalizeStreamingPhaseKey('Fase 2.2: Validación Gatekeeper (comp_orders)'),
      normalizeStreamingPhaseKey('Fase 2.2: Validación Gatekeeper (comp_orders) — Ajuste Requerido'),
      'El sufijo de veredicto no debe romper la identidad de la tarjeta de Fase 2.2',
    )
    assert.notStrictEqual(
      normalizeStreamingPhaseKey('Fase 2.1: Diseño Técnico (comp_orders)'),
      normalizeStreamingPhaseKey('Fase 2.2: Validación Gatekeeper (comp_orders)'),
      'Fase 2.1 y Fase 2.2 del mismo componente deben seguir siendo tarjetas distintas',
    )
    assert.notStrictEqual(
      normalizeStreamingPhaseKey('Fase 2.2: Validación Gatekeeper (comp_orders)'),
      normalizeStreamingPhaseKey('Fase 2.2: Validación Gatekeeper (comp_payments)'),
      'Fase 2.2 de componentes distintos debe generar tarjetas separadas',
    )

    const { root: root3, scroll: scroll3 } = createMockRoot()
    batcher.start(78, root3 as unknown as HTMLElement)
    batcher.enqueue({
      sessionId: 78,
      contentSoFar: '### 🛡️ Fase 2.2: Validación Gatekeeper — `comp_orders`\n- **Veredicto:** APROBADO',
      delta: '',
      phase: 'Fase 2.2: Validación Gatekeeper — comp_orders [Skill: Gatekeeper de Arquitectura Empresarial]',
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      isFinal: true,
    })
    batcher.enqueue({
      sessionId: 78,
      contentSoFar: '### 🛡️ Fase 2.2: Validación Gatekeeper — `comp_orders`\n- **Veredicto:** APROBADO',
      delta: '',
      phase: 'Fase 2.2: Validación Gatekeeper (comp_orders)',
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      isFinal: true,
    })
    assert.strictEqual(
      scroll3.children.length,
      1,
      'Fase 2.2 NO debe duplicarse en pantalla al llegar el cierre de emitSDLCProgress',
    )
    assert.strictEqual(
      scroll3.querySelectorAll('[data-sealed-phase="true"]').length,
      1,
      'La tarjeta de Fase 2.2 debe actualizarse in-place como tarjeta completada sin duplicarse',
    )
    batcher.enqueue({
      sessionId: 78,
      contentSoFar: '### 🛡️ Fase 2.2: Validación Gatekeeper — `comp_payments`\n- **Veredicto:** APROBADO',
      delta: '',
      phase: 'Fase 2.2: Validación Gatekeeper (comp_payments)',
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      isFinal: true,
    })
    assert.strictEqual(
      scroll3.children.length,
      2,
      'Un componente distinto debe pintar una nueva tarjeta completada',
    )
    batcher.stop()
  } finally {
    if (origDoc === undefined) delete (globalThis as any).document
    else (globalThis as any).document = origDoc
  }
}

// 17. Prueba de persistencia previa inmediata y deduplicación de respuestas humanas HITL
async function testHitlImmediatePersistence() {
  const sessionId = await createSession({
    title: 'Sesión HITL Inmediata',
    goal: 'Definición y elaboración de software con SDLC Graph',
  })
  assert.ok(sessionId, 'La sesión HITL debe tener ID')

  const reply = 'Aprobación de Fase 1 con ajuste en la persistencia.'
  const insertedFirst = await persistUserTurnMessage(sessionId, reply)
  assert.strictEqual(insertedFirst, true, 'La respuesta HITL debe persistirse inmediatamente antes de iniciar el Worker')

  const msgsBeforeWorker = await listSessionMessages(sessionId)
  assert.strictEqual(
    msgsBeforeWorker[msgsBeforeWorker.length - 1]?.content,
    reply,
    'La conversación ya debe contener la respuesta humana antes de cualquier actividad del Worker',
  )

  // Cuando el Worker invoca persistUserTurnMessage con el mismo prompt, debe deduplicar
  const insertedSecond = await persistUserTurnMessage(sessionId, reply)
  assert.strictEqual(insertedSecond, false, 'El Worker no debe duplicar el mensaje humano ya persistido por la UI')

  const msgsAfterWorker = await listSessionMessages(sessionId)
  assert.strictEqual(
    msgsAfterWorker.filter((m) => m.role === 'user' && m.content === reply).length,
    1,
    'La respuesta humana debe aparecer exactamente una vez en el historial',
  )
}

Promise.all([testTokenAccumulation(), testHitlImmediatePersistence()])
  .then(() => {
    console.log('✅ Todas las pruebas de Stepper Dinámico, Resiliencia de Iteraciones, HITL Inmediato y Telemetría de Tokens pasaron exitosamente.')
  })
  .catch((err) => {
    console.error('❌ Error en pruebas:', err)
    process.exit(1)
  })

