import { trace } from '../../../diagnostics'
import { appendSessionMessage, listSessionMessages, updateSessionMetrics } from '../../../memory/app-db'
import { getSessionCallbacks } from '../../agent-graph'
import type { SdlcPhase } from '../../sdlc-state'

/**
 * Notifica el avance en tiempo real a Dexie (app-db) y a la UI mediante los callbacks de sesión
 */
export async function emitSDLCProgress(
  sessionId: number | undefined,
  message: { role: 'assistant'; content: string; thought?: string },
  thinkingText?: string,
  sdlcPhase?: SdlcPhase,
  tokenUsage?: { promptTokens: number; completionTokens: number; totalTokens: number },
  phaseName?: string,
): Promise<void> {
  if (!sessionId) return
  try {
    if (sdlcPhase) {
      await updateSessionMetrics(sessionId, { currentPhase: sdlcPhase })
    }
    const existingMessages = await listSessionMessages(sessionId).catch(() => [])
    const normalizedIncoming = message.content.trim()
    const isDuplicate = existingMessages.some(
      (m) => m.role === message.role && m.content.trim() === normalizedIncoming,
    )
    if (!isDuplicate) {
      await appendSessionMessage({
        sessionId,
        role: message.role,
        content: message.content,
        thought: message.thought,
        tokenUsage,
        phaseName,
      })
    }
    const callbacks = getSessionCallbacks(sessionId)
    if (normalizedIncoming.length > 0) {
      callbacks?.onStreamChunk?.({
        sessionId,
        contentSoFar: message.content,
        delta: '',
        thought: message.thought,
        phase: phaseName || thinkingText || 'Fase SDLC',
        sdlcPhase,
        tokenUsage,
        isFinal: true,
      })
    }
    if (thinkingText) {
      callbacks?.onThinking?.({
        sessionId,
        thought: thinkingText,
        phase: 'executing_tools',
        sdlcPhase,
      })
    }
    callbacks?.onStepUpdate?.(sessionId)
    // Pequeño retardo asíncrono para que el Web Worker procese el evento y el hilo principal actualice la UI
    await new Promise((resolve) => setTimeout(resolve, 200))
  } catch (err) {
    trace(`[SDLCGraph] Error en emitSDLCProgress: ${err}`)
  }
}
