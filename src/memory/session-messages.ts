import { appendSessionMessage, listSessionMessages } from './app-db'

/**
 * Persiste el mensaje del usuario para un turno de sesión evitando duplicados consecutivos
 * o reenvíos idénticos de la Definición Formal de Fase 0.
 * Extraído fuera de `session-runner.ts` para no arrastrar LangGraph/SDLC al bundle UI principal.
 */
export async function persistUserTurnMessage(
  sessionId: number,
  userPrompt?: string,
): Promise<boolean> {
  if (!userPrompt || userPrompt.trim().length === 0) return false
  const trimmedUserPrompt = userPrompt.trim()
  const normPrompt = trimmedUserPrompt.replace(/\s+/g, ' ')
  const existingBeforeAppend = await listSessionMessages(sessionId)
  const isFormalPhase0Prompt = /definici[oó]n formal de fase 0/i.test(trimmedUserPrompt)
  const lastExisting = existingBeforeAppend[existingBeforeAppend.length - 1]
  const isDuplicateConsecutive =
    lastExisting?.role === 'user' && lastExisting.content.trim().replace(/\s+/g, ' ') === normPrompt
  const isDuplicateFormalPhase0 =
    isFormalPhase0Prompt &&
    existingBeforeAppend.some(
      (m) => m.role === 'user' && m.content.trim().replace(/\s+/g, ' ') === normPrompt,
    )

  if (!isDuplicateConsecutive && !isDuplicateFormalPhase0) {
    await appendSessionMessage({
      sessionId,
      role: 'user',
      content: trimmedUserPrompt,
    })
    return true
  }
  return false
}
