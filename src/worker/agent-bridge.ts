import type { Phase0ThreeStepData } from '../agent/sdlc-state'
import { trace } from '../diagnostics'
import { SessionStatus } from '../enums'
import { getActiveWorkspacePath, getWorkspaceDirectoryHandle } from '../fs/workspace-fs'
import { getLlmConfig } from '../llm/llm-config'
import { resetSessionFromScratch, updateSessionMetrics, type AgentSession } from '../memory/app-db'
import { persistUserTurnMessage } from '../memory/session-messages'
import { executeBrowserSandbox } from '../sandbox/browser-sandbox'
import type { WorkerInboundMessage, WorkerOutboundMessage } from './agent.worker'
import type { AgentThinkingState } from './session-runner'

let fallbackSessionRunner: typeof import('./session-runner') | null = null

type ProgressListener = (sessionId: number) => void
type ThinkingListener = (state: AgentThinkingState) => void

export interface AgentStreamChunkEvent {
  sessionId: number
  contentSoFar: string
  delta: string
  thought?: string
  phase?: string
  sdlcPhase?: string
  tokenUsage?: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }
  isFinal?: boolean
}

type StreamChunkListener = (event: AgentStreamChunkEvent) => void

const progressListeners = new Set<ProgressListener>()
const thinkingListeners = new Set<ThinkingListener>()
const streamChunkListeners = new Set<StreamChunkListener>()
const thinkingStateBySession = new Map<number, AgentThinkingState>()
const runningSessionsInUi = new Set<number>()

let workerInstance: Worker | null = null
let workerInitFailed = false

function notifyProgress(sessionId: number): void {
  for (const listener of progressListeners) {
    listener(sessionId)
  }
}

function updateThinkingState(state: AgentThinkingState): void {
  if (!state.isThinking) {
    thinkingStateBySession.delete(state.sessionId)
  } else {
    thinkingStateBySession.set(state.sessionId, state)
  }
  for (const listener of thinkingListeners) {
    listener(state)
  }
}

function getOrCreateWorker(): Worker | null {
  if (workerInitFailed || typeof Worker === 'undefined') {
    return null
  }
  if (workerInstance) {
    return workerInstance
  }
  try {
    workerInstance = new Worker(new URL('./agent.worker.ts', import.meta.url), {
      type: 'module',
    })
    workerInstance.onmessage = (event: MessageEvent<WorkerOutboundMessage>) => {
      const msg = event.data
      if (!msg) return
      switch (msg.type) {
        case 'WORKER_READY': {
          trace('worker.bridge.ready')
          syncWorkerEnvironment()
          break
        }
        case 'AGENT_THINKING': {
          updateThinkingState(msg.state)
          break
        }
        case 'AGENT_STREAM_CHUNK': {
          for (const listener of streamChunkListeners) {
            listener({
              sessionId: msg.sessionId,
              contentSoFar: msg.contentSoFar,
              delta: msg.delta,
              thought: msg.thought,
              phase: msg.phase,
              sdlcPhase: msg.sdlcPhase,
              tokenUsage: msg.tokenUsage,
              isFinal: msg.isFinal,
            })
          }
          break
        }
        case 'AGENT_STEP_UPDATE':
        case 'PROPOSAL_CREATED': {
          notifyProgress(msg.sessionId)
          break
        }
        case 'BROWSER_SANDBOX_REQUEST': {
          void (async () => {
            const result = await executeBrowserSandbox(msg.options)
            postToWorker({
              type: 'BROWSER_SANDBOX_RESPONSE',
              requestId: msg.requestId,
              result,
            })
            for (const sId of runningSessionsInUi) {
              notifyProgress(sId)
            }
          })()
          break
        }
        case 'AGENT_COMPLETED':
        case 'AGENT_ERROR': {
          runningSessionsInUi.delete(msg.sessionId)
          updateThinkingState({
            sessionId: msg.sessionId,
            isThinking: false,
            thought: '',
            phase: 'completed',
            updatedAt: Date.now(),
          })
          notifyProgress(msg.sessionId)
          break
        }
      }
    }
    workerInstance.onerror = (err) => {
      console.warn('[AgentBridge] Web Worker error, falling back to in-process loop:', err)
    }
    return workerInstance
  } catch (err) {
    workerInitFailed = true
    console.warn('[AgentBridge] No se pudo crear el Web Worker, usando modo en hilo:', err)
    return null
  }
}

function postToWorker(msg: WorkerInboundMessage): boolean {
  const worker = getOrCreateWorker()
  if (!worker) return false
  try {
    worker.postMessage(msg)
    return true
  } catch {
    return false
  }
}

/**
 * Synchronizes current `LlmConfig` and `FileSystemDirectoryHandle` with the background Web Worker.
 */
export function syncWorkerEnvironment(): void {
  const config = getLlmConfig()
  postToWorker({ type: 'SYNC_CONFIG', config })
  const handle = getWorkspaceDirectoryHandle()
  const workspacePath = getActiveWorkspacePath()
  if (handle || workspacePath) {
    postToWorker({ type: 'SET_DIRECTORY_HANDLE', handle, workspacePath })
  }
}

export function onAgentProgress(listener: ProgressListener): () => void {
  progressListeners.add(listener)
  return () => progressListeners.delete(listener)
}

export function onAgentThinking(listener: ThinkingListener): () => void {
  thinkingListeners.add(listener)
  return () => thinkingListeners.delete(listener)
}

export function onAgentStreamChunk(listener: StreamChunkListener): () => void {
  streamChunkListeners.add(listener)
  return () => streamChunkListeners.delete(listener)
}

export function getSessionThinkingState(sessionId: number): AgentThinkingState | undefined {
  return thinkingStateBySession.get(sessionId)
}

export function isSessionRunning(sessionId: number): boolean {
  return (
    runningSessionsInUi.has(sessionId) ||
    Boolean(fallbackSessionRunner?.isSessionCurrentlyRunning(sessionId))
  )
}

export interface RunAgentSessionTurnOptions {
  /**
   * Hook ejecutado tras persistir el mensaje del usuario y marcar la sesión como RUNNING,
   * pero estrictamente ANTES de despachar cualquier actividad al Web Worker o al grafo.
   */
  beforeDispatch?: () => Promise<void> | void
}

export async function runAgentSessionTurn(
  sessionId: number,
  userPrompt?: string,
  phase0Data?: Phase0ThreeStepData,
  options?: RunAgentSessionTurnOptions,
): Promise<void> {
  if (isSessionRunning(sessionId)) return

  runningSessionsInUi.add(sessionId)
  try {
    if (userPrompt && userPrompt.trim().length > 0) {
      await persistUserTurnMessage(sessionId, userPrompt)
    }
    await updateSessionMetrics(sessionId, { status: SessionStatus.RUNNING })
    if (options?.beforeDispatch) {
      await options.beforeDispatch()
    } else {
      notifyProgress(sessionId)
    }
  } catch (err) {
    runningSessionsInUi.delete(sessionId)
    trace(`[AgentBridge] Error preparando turno de sesión RUNNING: ${err}`)
    return
  }
  syncWorkerEnvironment()

  const sentToWorker = postToWorker({
    type: 'RUN_AGENT_SESSION',
    sessionId,
    prompt: userPrompt,
    phase0Data,
  })

  if (sentToWorker) {
    return
  }

  // Fallback for environments where Web Worker is unavailable (lazy-loaded to keep main bundle lean)
  try {
    const runner = fallbackSessionRunner ?? (await import('./session-runner'))
    fallbackSessionRunner = runner
    await runner.executeSessionTurn(
      sessionId,
      userPrompt,
      {
        onThinking: (state) => updateThinkingState(state),
        onStepUpdate: (id) => notifyProgress(id),
        onStreamChunk: (id, contentSoFar, delta, thought, phase, sdlcPhase, tokenUsage, isFinal) => {
          for (const listener of streamChunkListeners) {
            listener({
              sessionId: id,
              contentSoFar,
              delta,
              thought,
              phase,
              sdlcPhase,
              tokenUsage,
              isFinal,
            })
          }
        },
        onProposalCreated: (sId) => notifyProgress(sId),
      },
      phase0Data,
    )
  } finally {
    runningSessionsInUi.delete(sessionId)
  }
}

export function cancelAgentSession(sessionId: number): void {
  runningSessionsInUi.delete(sessionId)
  fallbackSessionRunner?.abortRunningSession(sessionId)
  postToWorker({ type: 'CANCEL_SESSION', sessionId })
  updateThinkingState({
    sessionId,
    isThinking: false,
    thought: '',
    phase: 'completed',
    updatedAt: Date.now(),
  })
  notifyProgress(sessionId)
}

/**
 * Cancela cualquier ejecución en curso y reinicia el proceso de la sesión desde cero.
 */
export async function resetAgentSessionFromScratch(
  sessionId: number,
  newGoal?: string,
): Promise<AgentSession | undefined> {
  cancelAgentSession(sessionId)
  const session = await resetSessionFromScratch(sessionId, newGoal)
  notifyProgress(sessionId)
  return session
}
