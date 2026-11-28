import {
  defaultAgentWorkflow,
  registerSessionCallbacks,
  unregisterSessionCallbacks,
} from '../agent/agent-graph'
import { compiledSDLCGraph } from '../agent/sdlc-graph'
import { parseAssistedExecutionUserResponse } from '../agent/sdlc'
import type { Phase0ThreeStepData, SdlcPhase } from '../agent/sdlc-state'
import { trace } from '../diagnostics'
import { SessionStatus, type SessionStatus as SessionStatusType } from '../enums'
import {
  getWorkspaceDirectoryHandle,
  restoreSavedWorkspaceDirectory,
  setActiveWorkspacePath,
} from '../fs/workspace-fs'
import type { ChatMessage } from '../llm/llm-client'
import { getLlmConfig } from '../llm/llm-config'
import {
  appendSessionMessage,
  getSessionById,
  listSessionMessages,
  resetSessionFromScratch,
  updateSessionMetrics,
} from '../memory/app-db'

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
  ) => void
  onProposalCreated?: (sessionId: number, proposalId: number, path: string) => void
}

const activeAbortControllers = new Map<number, AbortController>()

export function abortRunningSession(sessionId: number): void {
  const ctrl = activeAbortControllers.get(sessionId)
  if (ctrl) {
    ctrl.abort()
    activeAbortControllers.delete(sessionId)
  }
}

export function isSessionCurrentlyRunning(sessionId: number): boolean {
  return activeAbortControllers.has(sessionId)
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

  // Asegurar que el Web Worker disponga del FileSystemDirectoryHandle y la ruta activa del workspace
  if (session.workspacePath) {
    setActiveWorkspacePath(session.workspacePath)
  }
  if (!getWorkspaceDirectoryHandle()) {
    await restoreSavedWorkspaceDirectory().catch(() => undefined)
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

  const config = getLlmConfig()

  if (userPrompt && userPrompt.trim().length > 0) {
    await appendSessionMessage({
      sessionId,
      role: 'user',
      content: userPrompt.trim(),
    })
  }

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
      const currentPhase: string | undefined =
        (currentGraphState?.values as any)?.currentPhase || session.currentPhase
      const pendingAssistedExec = (currentGraphState?.values as any)?.pendingAssistedExecution
      const hasActiveCheckpoint = Boolean(
        currentGraphState &&
          ((Array.isArray(currentGraphState.next) && currentGraphState.next.length > 0) ||
            (currentGraphState.values && Object.keys(currentGraphState.values).length > 0)),
      )

      let finalState: any
      if (userPrompt && userPrompt.trim().length > 0 && hasActiveCheckpoint) {
        const updatePayload: Record<string, any> = {
          sessionId,
          threadId: session.threadId,
          workspacePath: session.workspacePath,
          messages: historyMessages,
        }
        const lowerPrompt = userPrompt.toLowerCase()
        if (pendingAssistedExec && currentPhase === '3_COMPONENT_CONSTRUCTION') {
          updatePayload.assistedExecutionResponse = parseAssistedExecutionUserResponse(
            userPrompt.trim(),
            pendingAssistedExec,
          )
          updatePayload.businessApproval = null
        } else if (currentPhase === '4_E2E_BUSINESS_AUDIT') {
          const isExplicitReject =
            /\b(rechazo|rechazar|rechazado|reject|rejected|denegar|denegado|no apruebo|no conforme|error|falla|fallo|no funciona|no transpila|no compila|corregir|arreglar|rca|bug)\b/i.test(
              lowerPrompt,
            )
          const isExplicitApprove =
            /\b(apruebo|aprobado|aprobar|aprobación|conforme|ok|adelante|proceder|accept|accepted|approve|approved|sí|si|de acuerdo|visto bueno|validado|correcto)\b/i.test(
              lowerPrompt,
            )

          if (isExplicitReject && !isExplicitApprove) {
            updatePayload.businessApproval = {
              approved: false,
              stakeholderComments: userPrompt.trim(),
              evaluatedAt: new Date().toISOString(),
            }
          } else if (isExplicitApprove && !isExplicitReject) {
            updatePayload.businessApproval = {
              approved: true,
              stakeholderComments: userPrompt.trim(),
              evaluatedAt: new Date().toISOString(),
            }
          } else {
            // Decisión ambigua: mantener aprobación formal pendiente
            updatePayload.businessApproval = null
          }
        } else {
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
          if (phase0Data.step2?.mcpUrl) {
            updatePayload.mcpServerConfig = {
              connected: true,
              url: phase0Data.step2.mcpUrl,
            }
          }
        }
        await compiledSDLCGraph.updateState(threadConfig, updatePayload)
        finalState = await compiledSDLCGraph.invoke(null, threadConfig)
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
            ...(phase0Data?.step2?.mcpUrl ? { mcpServerConfig: { connected: true, url: phase0Data.step2.mcpUrl } } : {}),
          },
          threadConfig,
        )
      }

      const storedAfterInvoke = await listSessionMessages(sessionId)
      const storedContents = new Set(storedAfterInvoke.map((m) => m.content.trim()))
      const graphMessages = finalState.messages || []
      for (const gm of graphMessages) {
        const gmContentStr =
          typeof gm.content === 'string'
            ? gm.content
            : Array.isArray(gm.content)
              ? gm.content.map((p: any) => (p.type === 'text' ? p.text : '[Imagen adjunta]')).join('\n')
              : String(gm.content ?? '')
        if (gmContentStr && !storedContents.has(gmContentStr.trim())) {
          await appendSessionMessage({
            sessionId,
            role: gm.role,
            content: gmContentStr,
          })
          storedContents.add(gmContentStr.trim())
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
        finalState.currentPhase === '3_COMPONENT_CONSTRUCTION' &&
        Boolean(finalState.pendingAssistedExecution)
      ) {
        resolvedStatus = SessionStatus.WAITING_APPROVAL
      } else if (finalState.currentPhase === '4_E2E_BUSINESS_AUDIT' && !finalState.businessApproval) {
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
    unregisterSessionCallbacks(sessionId)
    activeAbortControllers.delete(sessionId)
  }
}
