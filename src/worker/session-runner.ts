import {
  defaultAgentWorkflow,
  registerSessionCallbacks,
  unregisterSessionCallbacks,
} from '../agent/agent-graph'
import { compiledSDLCGraph, buildLiveSdlcTimeline } from '../agent/sdlc-graph'
import type { LiveSdlcTimelineModel } from '../agent/sdlc/timeline/live-timeline-projector'
import {
  parseAssistedExecutionUserResponse,
  parsePhase2BuildHitlUserResponse,
  parsePhase2GatekeeperHitlUserResponse,
} from '../agent/sdlc'
import type { Phase0ThreeStepData, SdlcPhase } from '../agent/sdlc-state'
import { trace } from '../diagnostics'
import { SessionStatus, type SessionStatus as SessionStatusType } from '../enums'
import {
  getWorkspaceDirectoryHandle,
  restoreSavedWorkspaceDirectory,
  setActiveWorkspacePath,
} from '../fs/workspace-fs'
import { SlmConcurrencyGate, type ChatMessage } from '../llm/llm-client'
import { getLlmConfig } from '../llm/llm-config'
import { closeAllTetherSessions } from '../mcp/mcp-client'
import {
  appendSessionMessage,
  getSessionById,
  listSessionMessages,
  resetSessionFromScratch,
  updateSessionMetrics,
} from '../memory/app-db'
import { persistUserTurnMessage } from '../memory/session-messages'
export { persistUserTurnMessage }

export interface AgentThinkingState {
  sessionId: number
  isThinking: boolean
  thought: string
  phase: 'thinking' | 'executing_tools' | 'completed'
  sdlcPhase?: SdlcPhase | string
  activeTool?: string
  turnsUsed?: number
  maxTurns?: number
  tokensUsed?: number
  updatedAt: number
}

export interface SessionRunHooks {
  onThinking?: (state: AgentThinkingState) => void
  onStepUpdate?: (sessionId: number) => void
  onStreamChunk?: (
    sessionId: number,
    contentSoFar: string,
    delta: string,
    thought?: string,
    phase?: string,
    sdlcPhase?: SdlcPhase | string,
    tokenUsage?: { promptTokens: number; completionTokens: number; totalTokens: number },
    isFinal?: boolean,
  ) => void
  onProposalCreated?: (sessionId: number, proposalId: number, path: string) => void
}

const activeAbortControllers = new Map<number, AbortController>()
let activeRunningSessionId: number | null = null
let sessionExecutionGate = new SlmConcurrencyGate(1)

export function getActiveRunningSessionId(): number | null {
  return activeRunningSessionId
}

export function resetSessionExecutionGate(): void {
  sessionExecutionGate = new SlmConcurrencyGate(1)
  activeRunningSessionId = null
}

export function abortRunningSession(sessionId: number): void {
  const ctrl = activeAbortControllers.get(sessionId)
  if (ctrl) {
    ctrl.abort()
    activeAbortControllers.delete(sessionId)
  }
  void closeAllTetherSessions({ includeRemoteList: false }).catch(() => {})
}

export function isSessionCurrentlyRunning(sessionId: number): boolean {
  return activeAbortControllers.has(sessionId)
}

/**
 * Lee el checkpoint vivo del grafo SDLC en IndexedDB para el `threadId` indicado y proyecta
 * el modelo completo del Mapa & Timeline (fases macro, DAG expandido, tiempos e iteraciones).
 */
export async function getLiveSdlcTimelineForThread(
  threadId: string,
  options?: {
    fallbackPhase?: SdlcPhase
    phase0Data?: Phase0ThreeStepData | null
    sessionCreatedAt?: string
  },
): Promise<LiveSdlcTimelineModel> {
  const graphState = await compiledSDLCGraph
    .getState({ configurable: { thread_id: threadId } })
    .catch(() => null)
  const rawValues = (graphState?.values || {}) as Record<string, any>
  const mergedState = {
    ...rawValues,
    currentPhase: rawValues.currentPhase || options?.fallbackPhase || '0_DISCOVERY_RIGOR',
    ...(rawValues.phase0Data ? {} : options?.phase0Data ? { phase0Data: options.phase0Data } : {}),
  }
  const nextNodes = Array.isArray(graphState?.next)
    ? (graphState.next as string[]).filter(Boolean)
    : []
  return buildLiveSdlcTimeline(mergedState, nextNodes, {
    sessionCreatedAt: options?.sessionCreatedAt,
  })
}

export interface StalledSdlcRecoveryPlan {
  asNode?: string
  restartFromStart?: boolean
  patch: Record<string, any>
  description: string
}

/**
 * Calcula cómo reenganchar un checkpoint SDLC que tiene estado guardado (`values`) pero sin nodos
 * pendientes en `next` (`next: []`) — situación habitual tras una excepción en un nodo, recarga de
 * página, aborto del worker o parada prematura en `END`.
 * Usar `updateState(threadConfig, patch, asNode)` hace que LangGraph recalcule las aristas salientes
 * desde `asNode` y vuelva a poblar `next` sin perder el trabajo ya verificado en fases anteriores.
 */
export function resolveStalledSdlcRecovery(
  storedValues: Record<string, any>,
  currentPhase: string | undefined,
  updatePayload: Record<string, any>,
): StalledSdlcRecoveryPlan {
  const phase = currentPhase || storedValues.currentPhase || '0_DISCOVERY_RIGOR'

  if (phase === '0_DISCOVERY_RIGOR') {
    if (storedValues.discoveryInputValid) {
      return {
        asNode: 'phase0_process_discovery',
        patch: { ...updatePayload, discoveryInputValid: true },
        description: 'Reanudando desde Fase 1 (Estrategia y Planificación) tras descubrimiento validado.',
      }
    }
    return {
      restartFromStart: true,
      patch: { ...storedValues, ...updatePayload },
      description: 'Reevaluando entrada de Fase 0 (Descubrimiento).',
    }
  }

  if (phase === '1_STRATEGY_AND_PLAN') {
    if (storedValues.phase1FrameworkAgreed) {
      return {
        asNode: 'phase1_confirm_framework',
        patch: { ...updatePayload, phase1FrameworkAgreed: true },
        description: 'Reanudando despacho de componentes tras marco de Fase 1 acordado.',
      }
    }
    if (storedValues.phase1ProposalDraft) {
      return {
        asNode: 'phase1_strategy_and_plan',
        patch: { ...updatePayload, phase1FrameworkAgreed: false },
        description: 'Procesando confirmación HITL de Fase 1 sin re-ejecutar el análisis arquitectónico.',
      }
    }
    return {
      asNode: 'phase0_process_discovery',
      patch: { ...updatePayload, discoveryInputValid: true, discoveryCompleted: true },
      description: 'Reanudando Fase 1 (Estrategia y Plan WBS).',
    }
  }

  if (phase === '1_5_PROJECT_SCAFFOLDING') {
    if (storedValues.pendingAssistedExecution && updatePayload.assistedExecutionResponse) {
      return {
        asNode: 'phase3_assisted_execution',
        patch: {
          ...updatePayload,
          pendingAssistedExecution: null,
          activeComponentId: null,
          currentPhase: '1_5_PROJECT_SCAFFOLDING',
          phase1FrameworkAgreed: true,
          phase1_5ScaffoldingCompleted: false,
          ...(storedValues.scaffoldingCursor ? { scaffoldingCursor: storedValues.scaffoldingCursor } : {}),
        },
        description: 'Reanudando Fase 1.5 (Scaffolding por Proyecto) tras asistencia HITL / Tether.',
      }
    }
    return {
      asNode: 'phase3_assisted_execution',
      patch: {
        ...updatePayload,
        phase1FrameworkAgreed: true,
        phase1_5ScaffoldingCompleted: false,
        pendingAssistedExecution: null,
        activeComponentId: null,
        currentPhase: '1_5_PROJECT_SCAFFOLDING',
        ...(storedValues.scaffoldingCursor ? { scaffoldingCursor: storedValues.scaffoldingCursor } : {}),
      },
      description: 'Reanudando Fase 1.5 (Scaffolding por Proyecto) desde el punto actual del cursor sin repetir Fase 1.',
    }
  }

  const rawGraph = (storedValues.componentsGraph || {}) as Record<string, any>
  const recoveredGraph: Record<string, any> = {}
  const repairCounts = { ...((storedValues.componentRepairCounts || {}) as Record<string, number>) }
  let hasUnimplementedComponents = false

  const specArtifacts = (storedValues.technicalSpecArtifacts || {}) as Record<
    string,
    { specFilePath?: string } | undefined
  >

  for (const [id, comp] of Object.entries(rawGraph)) {
    const copy = { ...comp, dependsOn: [...(comp.dependsOn || [])] }
    const hasApprovedDesign =
      Boolean(storedValues.phase2DesignApproved) &&
      (Boolean(copy.specFilePath) || Boolean(specArtifacts[id]?.specFilePath))
    if (copy.status === 'DESIGN_PENDING_APPROVAL' || copy.status === 'DESIGN_APPROVED') {
      // Conservar especificaciones ya persistidas o aprobadas por el nodo de coordinación
      repairCounts[id] = 0
    } else if (
      hasApprovedDesign &&
      (copy.status === 'IN_BUILD' ||
        copy.status === 'IN_DEVELOPMENT' ||
        copy.status === 'UNIT_TESTING' ||
        copy.status === 'FAILED' ||
        copy.status === 'IN_DESIGN' ||
        copy.status === 'READY')
    ) {
      // Cuando Fase 2.2 ya aprobó los contratos (`phase2DesignApproved === true`), recuperar
      // componentes pendientes/fallidos directamente a Fase 2.3 sin regenerar sus `.spec.json`
      // (tanto Fase 2.2 como Fase 5 ponen explícitamente `phase2DesignApproved = false` al pedir rediseño).
      copy.status = 'DESIGN_APPROVED'
      repairCounts[id] = 0
    } else if (
      copy.status === 'IN_DESIGN' ||
      copy.status === 'IN_BUILD' ||
      copy.status === 'IN_DEVELOPMENT' ||
      copy.status === 'UNIT_TESTING' ||
      copy.status === 'FAILED'
    ) {
      copy.status = 'READY'
      repairCounts[id] = 0
    }
    if (copy.status !== 'VERIFIED') {
      hasUnimplementedComponents = true
    }
    recoveredGraph[id] = copy
  }

  const pendingManualResolutionHitl = storedValues.pendingManualResolutionHitl
  if (
    (phase === '3_COMPONENT_CONSTRUCTION' || phase === '4_E2E_BUSINESS_AUDIT') &&
    !hasUnimplementedComponents &&
    pendingManualResolutionHitl &&
    updatePayload.manualResolutionHitlResponse
  ) {
    return {
      asNode:
        pendingManualResolutionHitl.sourcePhase === '3_COMPONENT_CONSTRUCTION' ||
        phase === '3_COMPONENT_CONSTRUCTION'
          ? 'phase3_qa_builder'
          : 'phase4_business_compile',
      patch: {
        ...updatePayload,
        pendingManualResolutionHitl,
      },
      description: 'Reanudando validación en Fase 3 (QA Tester & Builder) tras resolución manual HITL.',
    }
  }

  if (
    phase === '2_TECHNICAL_DESIGN_GATE' ||
    phase === '3_COMPONENT_CONSTRUCTION' ||
    ((phase === '4_E2E_BUSINESS_AUDIT' || phase === '5_STRATEGIC_RESILIENCE') &&
      hasUnimplementedComponents)
  ) {
    if (storedValues.pendingAssistedExecution && updatePayload.assistedExecutionResponse) {
      return {
        asNode: 'phase3_assisted_execution',
        patch: {
          ...updatePayload,
          pendingAssistedExecution: null,
          activeComponentId: storedValues.activeComponentId,
        },
        description: `Reanudando pruebas unitarias asistidas del componente ${storedValues.activeComponentId || ''}.`,
      }
    }

    return {
      asNode: 'phase1_confirm_framework',
      patch: {
        ...updatePayload,
        phase1FrameworkAgreed: true,
        phase1_5ScaffoldingCompleted: true,
        componentsGraph: recoveredGraph,
        componentRepairCounts: repairCounts,
        activeComponentId: null,
        pendingPhase2GatekeeperHitl: null,
        phase2GatekeeperHitlResponse: null,
        pendingPhase2BuildHitl: null,
        phase2BuildHitlResponse: null,
        pendingAssistedExecution: null,
        pendingManualResolutionHitl: null,
        ...(hasUnimplementedComponents
          ? {
              qaBuildReport: null,
              e2eEvidences: null,
              businessApproval: null,
              phase5RcaCycles: 0,
              currentPhase: '2_TECHNICAL_DESIGN_GATE',
              activeSkill: 'ComponentTechnical_Designer',
            }
          : {
              qaBuildReport: null,
              currentPhase: '3_COMPONENT_CONSTRUCTION',
              activeSkill: 'QA_Tester_Builder',
            }),
      },
      description: hasUnimplementedComponents
        ? 'Reanudando implementación de componentes pendientes en Fase 2 antes de ejecutar Fase 3 (QA Tester & Builder).'
        : 'Reanudando Fase 3 (QA Tester & Builder) desde el último estado verificado.',
    }
  }

  if (phase === '4_E2E_BUSINESS_AUDIT') {
    if (storedValues.e2eEvidences && updatePayload.businessApproval) {
      return {
        asNode: 'phase4_business_decision',
        patch: {
          ...updatePayload,
          currentPhase: updatePayload.businessApproval.approved ? '6_DOCUMENTATION_SYNC' : '5_STRATEGIC_RESILIENCE',
        },
        description: updatePayload.businessApproval.approved
          ? 'Reanudando Fase 6 (Proyección Documental y Cierre) tras aprobación de negocio.'
          : 'Reanudando Fase 5 (Resiliencia / RCA) tras rechazo en auditoría de negocio.',
      }
    }
    return {
      asNode: 'component_scheduler',
      patch: { ...updatePayload, currentPhase: '4_E2E_BUSINESS_AUDIT', activeComponentId: null },
      description: 'Reanudando Fase 4 (Validación E2E y Compilación).',
    }
  }

  if (phase === '5_STRATEGIC_RESILIENCE') {
    return {
      asNode: 'phase4_business_compile',
      patch: { ...updatePayload, currentPhase: '5_STRATEGIC_RESILIENCE' },
      description: 'Reanudando Fase 5 (Resiliencia y Análisis de Causa Raíz).',
    }
  }

  return {
    asNode: 'phase1_confirm_framework',
    patch: { ...updatePayload, phase1FrameworkAgreed: true },
    description: 'Reanudando ejecución del grafo SDLC desde el último checkpoint disponible.',
  }
}

/**
 * Detecta si el usuario ha solicitado explícitamente forzar el relanzamiento de la Fase 4
 * (E2E + Gate de Calidad para Producción + Aprobación Formal de Negocio).
 */
export function isForceRerunPhase4Command(prompt: string | undefined): boolean {
  const trimmed = (prompt || '').trim()
  if (!trimmed) return false
  return /^\s*(\/rerun-phase4|\/rerun-fase4|\/phase4|\/fase4|\/relanzar-fase4|\/revalidar-fase4|(?:forzar|relanzar|re-?ejecutar|volver\s+a\s+(?:lanzar|ejecutar)|rerun|force)\s+(?:el\s+relanzamiento\s+de\s+)?(?:la\s+)?(?:fase|phase)\s*4)\s*$/i.test(
    trimmed,
  )
}

/**
 * Runs a complete cyclic LangGraph turn for a given session, persisting checkpoints
 * in IndexedDBSaver and messages in Dexie (`localloop-app-db`).
 */
export async function executeSessionTurn(
  sessionId: number,
  userPrompt: string | undefined,
  hooks: SessionRunHooks = {},
  phase0Data?: Phase0ThreeStepData,
): Promise<SessionStatusType> {
  if (activeAbortControllers.has(sessionId)) {
    return SessionStatus.RUNNING
  }

  const session = await getSessionById(sessionId)
  if (!session) {
    throw new Error(`Sesión #${sessionId} no encontrada.`)
  }

  // Interceptar comando explícito de reinicio / iniciar desde cero en cualquier momento
  if (
    userPrompt &&
    /^\s*(\/reset|\/restart|reiniciar(\s+(el\s+)?(proceso|sesi[oó]n))?|iniciar(\s+(el\s+)?proceso)?\s+desde\s+cero|empezar\s+de\s+nuevo)\s*$/i.test(
      userPrompt.trim(),
    )
  ) {
    await resetSessionFromScratch(sessionId)
    hooks.onThinking?.({
      sessionId,
      isThinking: false,
      thought: '',
      phase: 'completed',
      updatedAt: Date.now(),
    })
    hooks.onStepUpdate?.(sessionId)
    return SessionStatus.IDLE
  }

  const abortController = new AbortController()
  activeAbortControllers.set(sessionId, abortController)

  // Serializar turnos entre sesiones distintas para evitar KV Cache thrashing en el modelo local
  // y condiciones de carrera sobre el estado global del workspace (`activeWorkspacePath`) en el worker.
  let releaseSessionGate: (() => void) | undefined
  if (activeRunningSessionId !== null && activeRunningSessionId !== sessionId) {
    trace('agent.session.queued', {
      sessionId,
      blockedBySessionId: activeRunningSessionId,
      reason: 'preserve_kv_cache_and_workspace_isolation',
    })
    hooks.onThinking?.({
      sessionId,
      isThinking: true,
      thought: `En cola: esperando a que finalice la sesión #${activeRunningSessionId} para preservar la caché K/V del modelo local y aislar el workspace...`,
      phase: 'thinking',
      updatedAt: Date.now(),
    })
  }
  try {
    releaseSessionGate = await sessionExecutionGate.acquire(abortController.signal)
  } catch (queueErr) {
    activeAbortControllers.delete(sessionId)
    const isAbort =
      abortController.signal.aborted ||
      (queueErr instanceof Error && queueErr.name === 'AbortError')
    if (isAbort) {
      await updateSessionMetrics(sessionId, { status: SessionStatus.IDLE }).catch(() => undefined)
      hooks.onThinking?.({
        sessionId,
        isThinking: false,
        thought: '',
        phase: 'completed',
        updatedAt: Date.now(),
      })
      hooks.onStepUpdate?.(sessionId)
      return SessionStatus.IDLE
    }
    throw queueErr
  }
  activeRunningSessionId = sessionId

  // Asegurar que el Web Worker disponga del FileSystemDirectoryHandle y la ruta activa del workspace
  // dentro de la sección crítica de sesión para no sobrescribir el workspace de otra sesión activa.
  if (session.workspacePath) {
    setActiveWorkspacePath(session.workspacePath)
  }
  if (!getWorkspaceDirectoryHandle()) {
    await restoreSavedWorkspaceDirectory().catch(() => undefined)
  }

  const config = getLlmConfig()

  await persistUserTurnMessage(sessionId, userPrompt)

  const storedMessages = await listSessionMessages(sessionId)
  const historyMessages: ChatMessage[] = storedMessages.map((m) => ({
    role: m.role,
    content: m.content,
    thought: m.thought,
    ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
    ...(m.toolName ? { name: m.toolName } : {}),
  }))

  await updateSessionMetrics(sessionId, {
    status: SessionStatus.RUNNING,
    model: config.model,
  })
  hooks.onStepUpdate?.(sessionId)

  registerSessionCallbacks(sessionId, {
    signal: abortController.signal,
    requireLiveLlm: true,
    onThinking: (info) => {
      hooks.onThinking?.({
        sessionId,
        isThinking: info.phase !== 'completed',
        thought: info.thought,
        phase: info.phase,
        sdlcPhase: (info as any).sdlcPhase,
        activeTool: info.activeTool,
        turnsUsed: info.turnsUsed,
        maxTurns: info.maxTurns,
        tokensUsed: info.tokensUsed,
        updatedAt: Date.now(),
      })
    },
    onStreamChunk: (chunk) => {
      hooks.onStreamChunk?.(
        sessionId,
        chunk.contentSoFar,
        chunk.delta,
        chunk.thought,
        chunk.phase,
        chunk.sdlcPhase,
        chunk.tokenUsage,
        chunk.isFinal,
      )
    },
    onStepUpdate: (id) => {
      hooks.onStepUpdate?.(id)
    },
    onProposalCreated: (proposalId, path) => {
      hooks.onProposalCreated?.(sessionId, proposalId, path)
    },
  })

  try {
    if (session.skill === 'ProjectRigor_Interviewer' || session.skill === 'sdlc' || !session.skill || session.skill === 'skill_general') {
      const baseThreadConfig = { configurable: { thread_id: session.threadId } }
      const currentGraphState = await compiledSDLCGraph.getState(baseThreadConfig).catch(() => null)
      const knownCompCount = Math.max(
        Object.keys((currentGraphState?.values as any)?.componentsGraph || {}).length,
        phase0Data?.step3?.featureComponentMappings?.length || 0,
        session.phase0Data?.step3?.featureComponentMappings?.length || 0,
        12,
      )
      const threadConfig = {
        ...baseThreadConfig,
        recursionLimit: Math.max(250, knownCompCount * 20 + 60),
      }
      const storedValues = (currentGraphState?.values || {}) as Record<string, any>
      const pendingNextNodes: string[] = Array.isArray(currentGraphState?.next)
        ? (currentGraphState.next as string[]).filter(Boolean)
        : []
      const hasPendingNodes = pendingNextNodes.length > 0
      const hasStoredState = Object.keys(storedValues).length > 0
      const currentPhase: string | undefined = storedValues.currentPhase || session.currentPhase
      const pendingAssistedExec = storedValues.pendingAssistedExecution
      const pendingPhase2GatekeeperHitl = storedValues.pendingPhase2GatekeeperHitl
      const pendingPhase2BuildHitl = storedValues.pendingPhase2BuildHitl
      const pendingManualResolutionHitl = storedValues.pendingManualResolutionHitl
      const trimmedPrompt = (userPrompt || '').trim()
      const isExplicitResumeCmd =
        /^\s*(\/resume|\/continuar|contin[uú]a|contrin[uú]a|continuar|reanuda|reanudar|seguir|sigue|resume|continue)\s*$/i.test(
          trimmedPrompt,
        )
      const isForcePhase4Cmd = isForceRerunPhase4Command(trimmedPrompt)

      const buildResumeUpdatePayload = (): Record<string, any> => {
        const updatePayload: Record<string, any> = {
          sessionId,
          threadId: session.threadId,
          workspacePath: session.workspacePath,
          messages: historyMessages,
        }
        const lowerPrompt = trimmedPrompt.toLowerCase()
        if (
          pendingPhase2BuildHitl &&
          currentPhase === '2_TECHNICAL_DESIGN_GATE' &&
          trimmedPrompt
        ) {
          updatePayload.phase2BuildHitlResponse = parsePhase2BuildHitlUserResponse(
            trimmedPrompt,
            pendingPhase2BuildHitl,
          )
          updatePayload.businessApproval = null
        } else if (
          pendingPhase2GatekeeperHitl &&
          currentPhase === '2_TECHNICAL_DESIGN_GATE' &&
          trimmedPrompt
        ) {
          updatePayload.phase2GatekeeperHitlResponse = parsePhase2GatekeeperHitlUserResponse(
            trimmedPrompt,
            pendingPhase2GatekeeperHitl,
          )
          updatePayload.businessApproval = null
        } else if (
          pendingAssistedExec &&
          (currentPhase === '3_COMPONENT_CONSTRUCTION' || currentPhase === '1_5_PROJECT_SCAFFOLDING') &&
          trimmedPrompt
        ) {
          updatePayload.assistedExecutionResponse = parseAssistedExecutionUserResponse(
            trimmedPrompt,
            pendingAssistedExec,
          )
          updatePayload.businessApproval = null
        } else if (
          pendingManualResolutionHitl &&
          (currentPhase === '3_COMPONENT_CONSTRUCTION' || currentPhase === '4_E2E_BUSINESS_AUDIT') &&
          trimmedPrompt
        ) {
          updatePayload.manualResolutionHitlResponse = {
            resolvedByUser: true,
            userNotes: trimmedPrompt,
            submittedAt: new Date().toISOString(),
          }
          updatePayload.businessApproval = null
        } else if (currentPhase === '4_E2E_BUSINESS_AUDIT' && trimmedPrompt && !isExplicitResumeCmd) {
          const isExplicitReject =
            /\b(rechazo|rechazar|rechazado|reject|rejected|denegar|denegado|no apruebo|no conforme|resiliencia|resilience|error|falla|fallo|no funciona|no transpila|no compila|corregir|arreglar|reparar|rehacer|incorrecto|incompleto|rca|bug)\b/i.test(
              lowerPrompt,
            )
          const isExplicitApprove =
            /\b(apruebo|aprobado|aprobar|aprobación|conforme|ok|adelante|proceder|accept|accepted|approve|approved|sí|de acuerdo|visto bueno|validado|correcto)\b/i.test(
              lowerPrompt,
            ) || /^\s*si\b/i.test(lowerPrompt)

          if (isExplicitReject) {
            updatePayload.businessApproval = {
              approved: false,
              stakeholderComments: trimmedPrompt,
              evaluatedAt: new Date().toISOString(),
            }
          } else if (isExplicitApprove) {
            updatePayload.businessApproval = {
              approved: true,
              stakeholderComments: trimmedPrompt,
              evaluatedAt: new Date().toISOString(),
            }
          } else {
            // Decisión ambigua: mantener aprobación formal pendiente
            updatePayload.businessApproval = null
          }
        } else if (currentPhase !== '4_E2E_BUSINESS_AUDIT') {
          // Asegurar que respuestas de Fase 0 o Fase 1 nunca auto-aprueben la Fase 4 por adelantado
          updatePayload.businessApproval = null
        }

        if (phase0Data) {
          updatePayload.phase0Data = phase0Data
          if (phase0Data.step1?.designDocument) {
            updatePayload.designDocument = phase0Data.step1.designDocument
          }
          if (phase0Data.step2?.marketStandard) {
            updatePayload.marketArchStandard = phase0Data.step2.marketStandard
          }
          if (phase0Data.step2?.architectureSource === 'STANDARD') {
            updatePayload.mcpServerConfig = {
              connected: false,
              url: undefined,
            }
          } else if (phase0Data.step2?.mcpUrl) {
            updatePayload.mcpServerConfig = {
              connected: true,
              url: phase0Data.step2.mcpUrl,
            }
          }
        }
        return updatePayload
      }

      const HITL_INTERRUPT_NODES = new Set([
        'phase0_process_discovery',
        'phase1_confirm_framework',
        'phase2_coordination_hitl',
        'phase2_build_hitl',
        'phase3_assisted_execution',
        'phase4_business_decision',
        'phase4_manual_resolution_hitl',
      ])
      const storedComps = Object.values((storedValues.componentsGraph || {}) as Record<string, any>)
      const hasUnimplementedStoredComponents =
        storedComps.length > 0 && storedComps.some((c) => c?.status !== 'VERIFIED')
      const isWaitingAtHitlInterrupt = pendingNextNodes.some((n) => HITL_INTERRUPT_NODES.has(n))
      const isPhase4HitlWithMissingComponents =
        (pendingNextNodes.includes('phase4_business_decision') ||
          pendingNextNodes.includes('phase4_manual_resolution_hitl')) &&
        hasUnimplementedStoredComponents
      const canResumeDirectHitl =
        hasPendingNodes && isWaitingAtHitlInterrupt && !isPhase4HitlWithMissingComponents

      let finalState: any
      if (isForcePhase4Cmd && hasStoredState) {
        // Relanzamiento forzado de Fase 4: reenganchamos en `component_scheduler` con `currentPhase = '4_E2E_BUSINESS_AUDIT'`
        // para que LangGraph enrute directamente a `phase4_e2e_runner` -> `phase4_business_compile` (Gate de Calidad para Producción).
        const existingDebts = Array.isArray(storedValues.technicalDebtList)
          ? storedValues.technicalDebtList.filter((d: any) => d?.id !== 'td-compilation-failure')
          : []
        const forcePhase4Patch: Record<string, any> = {
          ...buildResumeUpdatePayload(),
          currentPhase: '4_E2E_BUSINESS_AUDIT',
          activeComponentId: null,
          businessApproval: null,
          pendingAssistedExecution: null,
          assistedExecutionResponse: null,
          e2eEvidences: null,
          technicalDebtList: existingDebts,
        }
        trace('sdlc.phase4.force_rerun', {
          sessionId,
          previousPhase: currentPhase,
        })
        hooks.onThinking?.({
          sessionId,
          isThinking: true,
          thought: 'Forzando relanzamiento completo de Fase 4 (E2E + Gate de Calidad para Producción)...',
          phase: 'thinking',
          sdlcPhase: '4_E2E_BUSINESS_AUDIT',
          updatedAt: Date.now(),
        })
        await compiledSDLCGraph.updateState(threadConfig, forcePhase4Patch, 'component_scheduler')
        finalState = await compiledSDLCGraph.invoke(null, threadConfig)
      } else if (canResumeDirectHitl) {
        // Checkpoint activo en pausa HITL intencional: actualizar estado y reanudar directamente.
        const updatePayload = buildResumeUpdatePayload()
        // En pausas HITL de Fase 1.5 (interruptBefore phase3_assisted_execution), atribuir explícitamente
        // la actualización a `phase1_5_scaffolding` evita ambigüedad de `asNode` en LangGraph y preserva el cursor.
        const explicitAsNode =
          pendingNextNodes.includes('phase3_assisted_execution') && currentPhase === '1_5_PROJECT_SCAFFOLDING'
            ? 'phase1_5_scaffolding'
            : undefined
        if (explicitAsNode) {
          await compiledSDLCGraph.updateState(threadConfig, updatePayload, explicitAsNode)
        } else {
          await compiledSDLCGraph.updateState(threadConfig, updatePayload)
        }
        finalState = await compiledSDLCGraph.invoke(null, threadConfig)
      } else if (hasStoredState && (currentPhase !== 'COMPLETED' || hasUnimplementedStoredComponents)) {
        // Checkpoint detenido o interrumpido tras error en nodo no-HITL / recarga / componentes pendientes:
        // Reenganchamos explícitamente el nodo de origen (`asNode`) recuperando componentes en IN_BUILD/FAILED
        // sin perder ningún componente VERIFIED y sin saltar a Fase 3 antes de completar Fase 2.
        const updatePayload = buildResumeUpdatePayload()
        const recovery = resolveStalledSdlcRecovery(storedValues, currentPhase, updatePayload)
        trace('sdlc.resume.stalled_checkpoint', {
          sessionId,
          currentPhase,
          pendingNextNodes,
          hasUnimplementedStoredComponents,
          asNode: recovery.asNode,
          restartFromStart: Boolean(recovery.restartFromStart),
          description: recovery.description,
        })
        hooks.onThinking?.({
          sessionId,
          isThinking: true,
          thought: recovery.description,
          phase: 'thinking',
          sdlcPhase: recovery.patch?.currentPhase || currentPhase,
          updatedAt: Date.now(),
        })
        if (recovery.restartFromStart) {
          finalState = await compiledSDLCGraph.invoke(recovery.patch, threadConfig)
        } else {
          await compiledSDLCGraph.updateState(threadConfig, recovery.patch, recovery.asNode)
          finalState = await compiledSDLCGraph.invoke(null, threadConfig)
        }
      } else {
        finalState = await compiledSDLCGraph.invoke(
          {
            sessionId,
            threadId: session.threadId,
            workspacePath: session.workspacePath,
            messages: historyMessages,
            ...(phase0Data ? { phase0Data } : {}),
            ...(phase0Data?.step1?.designDocument
              ? { designDocument: phase0Data.step1.designDocument }
              : session.phase0Data?.step1?.designDocument
                ? { designDocument: session.phase0Data.step1.designDocument }
                : {}),
            ...(phase0Data?.step2?.marketStandard ? { marketArchStandard: phase0Data.step2.marketStandard } : {}),
            ...(phase0Data?.step2?.architectureSource !== 'STANDARD' && phase0Data?.step2?.mcpUrl
              ? { mcpServerConfig: { connected: true, url: phase0Data.step2.mcpUrl } }
              : {}),
          },
          threadConfig,
        )
      }

      const storedAfterInvoke = await listSessionMessages(sessionId)
      const normContentKey = (txt: string) => txt.trim().replace(/\s+/g, ' ')
      const storedContents = new Set(storedAfterInvoke.map((m) => normContentKey(m.content)))
      const graphMessages = finalState.messages || []
      for (const gm of graphMessages) {
        const gmContentStr =
          typeof gm.content === 'string'
            ? gm.content
            : Array.isArray(gm.content)
              ? gm.content.map((p: any) => (p.type === 'text' ? p.text : '[Imagen adjunta]')).join('\n')
              : String(gm.content ?? '')
        const key = normContentKey(gmContentStr)
        if (key && !storedContents.has(key)) {
          await appendSessionMessage({
            sessionId,
            role: gm.role,
            content: gmContentStr,
          })
          storedContents.add(key)
        }
      }

      const currentSession = await getSessionById(sessionId)
      let resolvedStatus: SessionStatusType = SessionStatus.COMPLETED
      if (currentSession?.status === SessionStatus.ERROR) {
        resolvedStatus = SessionStatus.ERROR
      } else if (finalState.currentPhase === '0_DISCOVERY_RIGOR' && !finalState.discoveryCompleted) {
        resolvedStatus = SessionStatus.WAITING_APPROVAL
      } else if (finalState.currentPhase === '1_STRATEGY_AND_PLAN' && !finalState.phase1FrameworkAgreed) {
        resolvedStatus = SessionStatus.WAITING_APPROVAL
      } else if (
        finalState.currentPhase === '2_TECHNICAL_DESIGN_GATE' &&
        (Boolean(finalState.pendingPhase2GatekeeperHitl) || Boolean(finalState.pendingPhase2BuildHitl))
      ) {
        resolvedStatus = SessionStatus.WAITING_APPROVAL
      } else if (
        (finalState.currentPhase === '3_COMPONENT_CONSTRUCTION' ||
          finalState.currentPhase === '1_5_PROJECT_SCAFFOLDING') &&
        (Boolean(finalState.pendingAssistedExecution) || Boolean(finalState.pendingManualResolutionHitl))
      ) {
        resolvedStatus = SessionStatus.WAITING_APPROVAL
      } else if (
        finalState.currentPhase === '4_E2E_BUSINESS_AUDIT' &&
        (Boolean(finalState.pendingManualResolutionHitl) || !finalState.businessApproval)
      ) {
        resolvedStatus = SessionStatus.WAITING_APPROVAL
      } else if (finalState.currentPhase !== 'COMPLETED') {
        resolvedStatus = SessionStatus.IDLE
      }

      const allSessionMessages = await listSessionMessages(sessionId)
      const totalTokensFromMsgs = allSessionMessages.reduce((acc, m) => acc + (m.tokenUsage?.totalTokens || 0), 0)
      const finalTokensUsed = Math.max(currentSession?.tokensUsed || 0, totalTokensFromMsgs)

      await updateSessionMetrics(sessionId, {
        status: resolvedStatus,
        turnsUsed: (currentSession?.turnsUsed ?? session.turnsUsed ?? 0) + 1,
        tokensUsed: finalTokensUsed,
        currentPhase: finalState.currentPhase,
      })

      hooks.onThinking?.({
        sessionId,
        isThinking: false,
        thought: '',
        phase: 'completed',
        sdlcPhase: finalState.currentPhase,
        updatedAt: Date.now(),
      })
      hooks.onStepUpdate?.(sessionId)
      return resolvedStatus
    }

    const finalState = await defaultAgentWorkflow.invoke(
      {
        sessionId,
        threadId: session.threadId,
        skill: session.skill || 'skill_general',
        messages: historyMessages,
        turnsUsed: 0,
        maxTurns: config.maxTurns || session.maxTurns || 12,
        tokensUsed: session.tokensUsed || 0,
        maxTokenBudget: config.maxTokenBudget || session.maxTokenBudget || 64000,
        pendingToolCalls: [],
        requiresHumanConfirmation: false,
        status: SessionStatus.RUNNING,
      },
      {
        configurable: {
          thread_id: session.threadId,
        },
      },
    )

    let resolvedStatus: SessionStatusType = finalState.status ?? SessionStatus.COMPLETED
    if (
      resolvedStatus === SessionStatus.COMPLETED &&
      finalState.requiresHumanConfirmation
    ) {
      resolvedStatus = SessionStatus.WAITING_APPROVAL
    }

    const currentSession = await getSessionById(sessionId)
    const allSessionMessages = await listSessionMessages(sessionId)
    const totalTokensFromMsgs = allSessionMessages.reduce((acc, m) => acc + (m.tokenUsage?.totalTokens || 0), 0)
    const finalTokensUsed = Math.max(
      finalState.tokensUsed ?? 0,
      currentSession?.tokensUsed ?? 0,
      totalTokensFromMsgs,
    )

    await updateSessionMetrics(sessionId, {
      status: resolvedStatus,
      turnsUsed: (currentSession?.turnsUsed ?? session.turnsUsed ?? 0) + (finalState.turnsUsed || 0),
      tokensUsed: finalTokensUsed,
    })

    hooks.onThinking?.({
      sessionId,
      isThinking: false,
      thought: '',
      phase: 'completed',
      updatedAt: Date.now(),
    })
    hooks.onStepUpdate?.(sessionId)
    return resolvedStatus
  } catch (err) {
    const isAbort =
      abortController.signal.aborted ||
      (err instanceof Error && err.name === 'AbortError')
    const errorStatus = isAbort ? SessionStatus.IDLE : SessionStatus.ERROR
    const errMsg = err instanceof Error ? err.message : String(err)

    trace('agent.session.error', { sessionId, isAbort, error: errMsg })

    if (!isAbort) {
      await appendSessionMessage({
        sessionId,
        role: 'assistant',
        content: `❌ Error durante el bucle agéntico: ${errMsg}`,
      })
    }

    await updateSessionMetrics(sessionId, {
      status: errorStatus,
    })

    hooks.onThinking?.({
      sessionId,
      isThinking: false,
      thought: '',
      phase: 'completed',
      updatedAt: Date.now(),
    })
    hooks.onStepUpdate?.(sessionId)
    if (!isAbort) throw err
    return errorStatus
  } finally {
    await closeAllTetherSessions({ includeRemoteList: false }).catch(() => {})
    unregisterSessionCallbacks(sessionId)
    activeAbortControllers.delete(sessionId)
    if (activeRunningSessionId === sessionId) {
      activeRunningSessionId = null
    }
    releaseSessionGate?.()
  }
}
