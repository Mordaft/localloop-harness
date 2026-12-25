import {
  resolveEffectiveLlmConfig,
  type LlmModelProfile,
} from './llm-config'
import { trace } from '../diagnostics'
import {
  AgentScopeStorage,
  computeScopeSignature,
  normalizeScopeKeyText,
  toReducedScopeSummary,
  type AgentSkillName,
  type AtomicTaskDeliverable,
  type AtomicTestEvidence,
  type ScopeExecutionResult,
  type ScopeFinding,
  type ScopeTaskDefinition,
  type SubAgentDeliverableSummary,
} from '../memory/engram-memory'
import {
  executeWebGuidanceTool,
  getWebGuidanceToolSpecs,
  hasLoadedWebGuidanceDocs,
} from '../memory/web-guidance-manager'
import {
  callMcpTool,
  getCachedMcpCapabilityReport,
  getMcpToolsForRole,
  type McpAuthConnectContext,
} from '../mcp/mcp-client'
import {
  executeBrowserSandbox,
  extractCleanSourceCode,
  stripMarkdownCodeFences,
} from '../sandbox/browser-sandbox'
import { executeSandboxedJs } from '../sandbox/code-runner'
import { deepUnwrapStringifiedJson, repairJsonString } from '../agent/sdlc/contracts/json-repair'

interface RawToolCallDelta {
  index?: number
  id?: string
  type?: string
  function?: {
    name?: string
    arguments?: string
  }
}

interface ChatCompletionChunk {
  error?:
    | string
    | {
        message?: string
        type?: string
        code?: string | number
      }
  choices?: Array<{
    index?: number
    finish_reason?: string | null
    delta?: {
      role?: string
      content?: string | null
      reasoning_content?: string | null
      reasoning?: string | null
      tool_calls?: RawToolCallDelta[]
    }
    message?: {
      role?: string
      content?: string | null
      reasoning_content?: string | null
      reasoning?: string | null
      tool_calls?: Array<{
        id?: string
        type?: string
        function?: {
          name?: string
          arguments?: string
        }
      }>
    }
  }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
    prompt_tokens_details?: {
      cached_tokens?: number
    }
  }
  timings?: {
    cache_n?: number
    prompt_n?: number
    predicted_n?: number
  }
}

export interface ParsedToolCall {
  id: string
  name: string
  argumentsRaw: string
  args: Record<string, unknown>
}

export interface OpenAiToolSpec {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export type MessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: string } }

export type MessageContent = string | MessageContentPart[]

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: MessageContent
  tool_call_id?: string
  name?: string
  thought?: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: {
      name: string
      arguments: string
    }
  }>
}

export function messageContentToString(content?: MessageContent): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part.type === 'text' ? part.text : `[Imagen: ${part.image_url?.url?.slice(0, 30)}...]`))
      .join('\n')
  }
  return String(content)
}

export interface LlmStreamResponse {
  toolCalls: ParsedToolCall[]
  contentBuffer: string
  thoughtBuffer: string
  finishReason: string | null
  reasoningChars: number
  estimatedTokens: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cachedPromptTokens: number
  cacheHitRatio: number
}

const DEFAULT_STREAM_INACTIVITY_TIMEOUT_MS = 90_000
const MAX_SUBTASKS_PER_SCOPE = 6

/**
 * Request-level concurrency gate (FIFO semaphore) reused from codereview-ai-assisted.
 * Limits simultaneous HTTP requests to the local LLM runtime across the entire execution tree.
 */
export class SlmConcurrencyGate {
  private active = 0
  private readonly queue: Array<() => void> = []
  private readonly limit: number

  constructor(maxConcurrent: number) {
    this.limit = Math.max(1, maxConcurrent)
  }

  getLimit(): number {
    return this.limit
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    if (this.active < this.limit) {
      this.active += 1
      let released = false
      return () => {
        if (released) return
        released = true
        this.release()
      }
    }

    return new Promise<() => void>((resolve, reject) => {
      let settled = false
      const onAbort = () => {
        if (settled) return
        settled = true
        const idx = this.queue.indexOf(wake)
        if (idx >= 0) this.queue.splice(idx, 1)
        reject(new DOMException('Aborted', 'AbortError'))
      }

      const wake = () => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        let released = false
        resolve(() => {
          if (released) return
          released = true
          this.release()
        })
      }

      signal?.addEventListener('abort', onAbort, { once: true })
      this.queue.push(wake)
    })
  }

  private release(): void {
    const next = this.queue.shift()
    if (next) {
      next()
    } else {
      this.active = Math.max(0, this.active - 1)
    }
  }
}

const profileConcurrencyGates: Partial<Record<LlmModelProfile, SlmConcurrencyGate>> = {}

/**
 * Devuelve un `SlmConcurrencyGate` independiente por configuración de modelo (`primary` vs `coding`).
 * Si el modelo de programación no está configurado/habilitado, delega al gate del modelo principal.
 */
export function getConcurrencyGateForProfile(
  profile: LlmModelProfile = 'primary',
): SlmConcurrencyGate {
  const resolved = resolveEffectiveLlmConfig(profile)
  const effectiveProfile: LlmModelProfile = resolved.usesDedicatedCodingModel ? 'coding' : 'primary'
  const existing = profileConcurrencyGates[effectiveProfile]
  if (existing && existing.getLimit() === resolved.maxConcurrency) {
    return existing
  }
  const created = new SlmConcurrencyGate(resolved.maxConcurrency)
  profileConcurrencyGates[effectiveProfile] = created
  return created
}

export function resetProfileConcurrencyGates(): void {
  delete profileConcurrencyGates.primary
  delete profileConcurrencyGates.coding
}

export function completeJsonObjects(content: string): string[] {
  const objects: string[] = []
  for (let start = 0; start < content.length; start += 1) {
    if (content[start] !== '{') continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let index = start; index < content.length; index += 1) {
      const character = content[index]
      if (inString) {
        if (escaped) escaped = false
        else if (character === '\\') escaped = true
        else if (character === '"') inString = false
        continue
      }
      if (character === '"') inString = true
      else if (character === '{') depth += 1
      else if (character === '}') {
        depth -= 1
        if (depth === 0) {
          objects.push(content.slice(start, index + 1))
          start = index
          break
        }
      }
    }
  }
  return objects
}

export function safeParseJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim()
  if (!trimmed) return {}
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return deepUnwrapStringifiedJson(parsed as Record<string, unknown>).value
    }
  } catch {
    const repaired = repairJsonString(trimmed)
    if (repaired.ok && repaired.value && typeof repaired.value === 'object' && !Array.isArray(repaired.value)) {
      return deepUnwrapStringifiedJson(repaired.value as Record<string, unknown>).value
    }
    const objects = completeJsonObjects(trimmed)
    for (const candidate of objects) {
      try {
        const parsed = JSON.parse(candidate) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return deepUnwrapStringifiedJson(parsed as Record<string, unknown>).value
        }
      } catch {
        // Continue trying next object
      }
    }
  }
  return {}
}

/**
 * Estima tokens teniendo en cuenta la mayor densidad de tokens en JSON/código
 * (llaves, comillas, dos puntos, comas y saltos de línea). Para prosa o texto plano
 * sin puntuación estructural se mantiene ~4 chars/token.
 */
function estimateTextTokensRealistic(text: string): number {
  if (!text) return 0
  let structuralCount = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    // { } [ ] " : , ; \n
    if (
      ch === 123 || ch === 125 || ch === 91 || ch === 93 ||
      ch === 34 || ch === 58 || ch === 44 || ch === 59 || ch === 10
    ) {
      structuralCount++
    }
  }
  return Math.max(1, Math.ceil(text.length / 4 + structuralCount * 0.45))
}

export function estimateToolsTokens(tools?: OpenAiToolSpec[]): number {
  if (!tools || tools.length === 0) return 0
  return estimateTextTokensRealistic(JSON.stringify(tools))
}

function getMessageRawChars(m: ChatMessage): number {
  let contentLen = 0
  if (typeof m.content === 'string') {
    contentLen = m.content.length
  } else if (Array.isArray(m.content)) {
    for (const part of m.content) {
      if (part.type === 'text') {
        contentLen += part.text.length
      } else if (part.type === 'image_url') {
        contentLen += 1200
      }
    }
  }
  return contentLen + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0)
}

export function estimateMessageTokens(messages: ChatMessage[], completionText = ''): number {
  let total = 0
  for (const m of messages) {
    if (typeof m.content === 'string') {
      total += estimateTextTokensRealistic(m.content)
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part.type === 'text') {
          total += estimateTextTokensRealistic(part.text)
        } else if (part.type === 'image_url') {
          total += 300
        }
      }
    }
    if (m.tool_calls && m.tool_calls.length > 0) {
      total += estimateTextTokensRealistic(JSON.stringify(m.tool_calls))
    }
  }
  if (completionText) {
    total += estimateTextTokensRealistic(completionText)
  }
  return Math.max(1, total)
}

function isContextOverflowHttpError(errorDetail: string): boolean {
  if (!errorDetail) return false
  return /exceed_context_size|context\s*(?:size|length|window)|n_ctx|maximum\s+context|too\s+many\s+tokens|prompt\s+(?:is\s+)?too\s+long|input\s+.*too\s+long|token\s+limit/i.test(
    errorDetail,
  )
}

function extractReportedContextSize(errorDetail: string): number | null {
  if (!errorDetail) return null
  const patterns = [
    /"n_ctx"\s*:\s*(\d{3,7})/i,
    /available\s+context\s+size\s*\((\d{3,7})\s*tokens?\)/i,
    /maximum\s+context\s+length\s*(?:is|of)?\s*(\d{3,7})/i,
    /context\s+(?:size|length|window)\s*(?:is|of|:)?\s*(\d{3,7})/i,
  ]
  for (const re of patterns) {
    const m = errorDetail.match(re)
    if (m?.[1]) {
      const parsed = Number(m[1])
      if (Number.isFinite(parsed) && parsed >= 512) return parsed
    }
  }
  return null
}

function trimTextPreservingEnds(text: string, maxChars: number, marker: string): string {
  if (text.length <= maxChars) return text
  const safeMax = Math.max(256, maxChars)
  const available = Math.max(128, safeMax - marker.length)
  const headLen = Math.floor(available * 0.65)
  const tailLen = Math.max(0, available - headLen)
  return `${text.slice(0, headLen)}${marker}${tailLen > 0 ? text.slice(text.length - tailLen) : ''}`
}

function setMessageTextContent(msg: ChatMessage, maxChars: number, marker: string): ChatMessage {
  if (typeof msg.content === 'string') {
    if (msg.content.length <= maxChars) return msg
    return { ...msg, content: trimTextPreservingEnds(msg.content, maxChars, marker) }
  }
  if (Array.isArray(msg.content)) {
    let remaining = maxChars
    const nextParts = msg.content.map((part) => {
      if (part.type !== 'text') return part
      if (part.text.length <= remaining) {
        remaining -= part.text.length
        return part
      }
      const trimmed = trimTextPreservingEnds(part.text, Math.max(256, remaining), marker)
      remaining = 0
      return { ...part, text: trimmed }
    })
    return { ...msg, content: nextParts }
  }
  return msg
}

/**
 * Aplica el límite de tokens ÚNICAMENTE a los mensajes de entrada (prompt/contexto),
 * descontando además el coste de los esquemas de `tools` publicados cuando se facilitan.
 * Si el prompt cabe en `maxInputTokens`, devuelve los mensajes intactos para preservar el KV cache.
 * Nunca limita los tokens de salida del modelo.
 */
export function enforceInputTokenLimit(
  messages: ChatMessage[],
  maxInputTokens?: number,
  options?: { tools?: OpenAiToolSpec[] },
): {
  messages: ChatMessage[]
  trimmed: boolean
  originalEstimatedTokens: number
  finalEstimatedTokens: number
} {
  const toolsTokens = estimateToolsTokens(options?.tools)
  const originalMessagesTokens = estimateMessageTokens(messages, '')
  const originalEstimatedTokens = originalMessagesTokens + toolsTokens
  if (
    typeof maxInputTokens !== 'number' ||
    !Number.isFinite(maxInputTokens) ||
    maxInputTokens < 256 ||
    originalEstimatedTokens <= maxInputTokens
  ) {
    return {
      messages,
      trimmed: false,
      originalEstimatedTokens,
      finalEstimatedTokens: originalEstimatedTokens,
    }
  }

  const effectiveMessageBudget = Math.max(256, maxInputTokens - toolsTokens)
  let current: ChatMessage[] = messages.map((m) => ({ ...m }))
  const marker = `\n...[entrada recortada para respetar el límite de ${Math.floor(maxInputTokens)} tokens de entrada]...\n`

  // 1) Compactar resultados de herramientas extensos (más antiguos primero)
  for (let i = 0; i < current.length && estimateMessageTokens(current, '') > effectiveMessageBudget; i++) {
    if (current[i].role === 'tool' && typeof current[i].content === 'string' && current[i].content.length > 1600) {
      current[i] = setMessageTextContent(current[i], 1600, marker)
    }
  }

  // 2) Descartar turnos intermedios más antiguos como unidades atómicas (assistant + sus tool replies),
  //    conservando SIEMPRE el mensaje system (índice 0), el primer mensaje user (para no romper plantillas
  //    de chat como Qwen/Llama que exigen una user query) y al menos el último turno atómico.
  const hasLeadingSystem = current[0]?.role === 'system'
  const systemCount = hasLeadingSystem ? 1 : 0
  let protectedHead = systemCount
  if (current[protectedHead]?.role === 'user') {
    protectedHead += 1
  } else {
    const firstUserIdx = current.findIndex((m, idx) => idx >= systemCount && m.role === 'user')
    if (firstUserIdx !== -1) {
      protectedHead = firstUserIdx + 1
    }
  }

  const getAtomicTurnEnd = (msgs: ChatMessage[], startIdx: number): number => {
    let end = startIdx + 1
    if (msgs[startIdx]?.role === 'assistant') {
      while (end < msgs.length && msgs[end]?.role === 'tool') {
        end++
      }
    }
    return end
  }

  while (estimateMessageTokens(current, '') > effectiveMessageBudget && protectedHead < current.length) {
    const firstTurnEnd = getAtomicTurnEnd(current, protectedHead)
    // Conservar siempre al menos el último turno completo tras `protectedHead`
    if (firstTurnEnd >= current.length) break
    // No eliminar nunca el único mensaje `user` restante en toda la conversación
    const removingUserCount = current
      .slice(protectedHead, firstTurnEnd)
      .filter((m) => m.role === 'user').length
    const totalUserCount = current.filter((m) => m.role === 'user').length
    if (removingUserCount > 0 && totalUserCount - removingUserCount < 1) break
    current.splice(protectedHead, firstTurnEnd - protectedHead)
  }

  // 3) Si aún supera el límite (p.ej. un único prompt user muy largo o turno único con tool calls),
  //    recortar únicamente el contenido textual preservando roles, `user` y pares `assistant`/`tool`.
  const tokensBeforeStep3 = estimateMessageTokens(current, '')
  if (tokensBeforeStep3 > effectiveMessageBudget) {
    const rawCharsTotal = current.reduce((acc, m) => acc + getMessageRawChars(m), 0)
    const effectiveCharsPerToken = Math.max(1.8, Math.min(4.0, rawCharsTotal / Math.max(1, tokensBeforeStep3)))
    const targetChars = Math.max(768, Math.floor(effectiveMessageBudget * effectiveCharsPerToken * 0.96))
    const systemChars = hasLeadingSystem ? getMessageRawChars(current[0]) : 0
    const getTextLen = (m: ChatMessage): number =>
      typeof m.content === 'string'
        ? m.content.length
        : Array.isArray(m.content)
          ? m.content.reduce((s, p) => s + (p.type === 'text' ? p.text.length : 0), 0)
          : 0

    const trimmableNonSystem = current
      .map((m, idx) => ({ idx, len: getTextLen(m) }))
      .filter((item) => item.idx >= systemCount && item.len > 256)

    if (systemChars < targetChars * 0.85 && trimmableNonSystem.length > 0) {
      const remainingForNonSystem = Math.max(512, targetChars - systemChars)
      const totalTrimmableChars = trimmableNonSystem.reduce((acc, item) => acc + item.len, 0)
      for (const item of trimmableNonSystem) {
        const share = Math.max(
          256,
          Math.floor((remainingForNonSystem * item.len) / Math.max(1, totalTrimmableChars)),
        )
        current[item.idx] = setMessageTextContent(current[item.idx], share, marker)
      }
    } else {
      // Último recurso: el propio mensaje system supera el presupuesto de entrada
      const allTrimmable = current
        .map((m, idx) => ({ idx, len: getTextLen(m) }))
        .filter((item) => item.len > 256)
      const totalAllChars = allTrimmable.reduce((acc, item) => acc + item.len, 0)
      for (const item of allTrimmable) {
        const share = Math.max(256, Math.floor((targetChars * item.len) / Math.max(1, totalAllChars)))
        current[item.idx] = setMessageTextContent(current[item.idx], share, marker)
      }
    }
  }

  const finalEstimatedTokens = estimateMessageTokens(current, '') + toolsTokens
  return {
    messages: current,
    trimmed: true,
    originalEstimatedTokens,
    finalEstimatedTokens,
  }
}

/**
 * Core OpenAI-compatible SSE Streaming client reused from codereview-ai-assisted (`callSlmWithTools`).
 * Keeps HTTP SSE `stream: true` for inactivity timeouts and clean cancellation, while accumulating
 * `<think>...</think>`, `delta.reasoning_content`, `delta.content`, and incremental `tool_calls`
 * purely in memory. Optional `onThinking` / `onContentDelta` callbacks are invoked once only when
 * the stream finishes, avoiding per-token UI/bridge flooding.
 */
export async function streamChatCompletion(params: {
  scopeId?: string
  modelProfile?: LlmModelProfile
  promptCacheKey?: string
  messages: ChatMessage[]
  tools?: OpenAiToolSpec[]
  toolChoice?: 'none' | 'auto' | 'required'
  concurrencyGate?: SlmConcurrencyGate
  requestTimeoutMs?: number
  onThinking?: (thought: string) => void | Promise<void>
  onContentDelta?: (contentSoFar: string, delta: string) => void | Promise<void>
  signal?: AbortSignal
}): Promise<LlmStreamResponse> {
  const { messages, tools, onThinking, onContentDelta, signal } = params
  const requestedProfile: LlmModelProfile = params.modelProfile ?? 'primary'
  const effectiveGate = params.concurrencyGate ?? getConcurrencyGateForProfile(requestedProfile)
  const releaseGate = await effectiveGate.acquire(signal)

  const inactivityTimeoutMs = params.requestTimeoutMs ?? DEFAULT_STREAM_INACTIVITY_TIMEOUT_MS
  const requestAbortController = new AbortController()
  let timedOut = false
  let inactivityTimer: ReturnType<typeof setTimeout> | undefined

  const resetInactivityTimer = () => {
    if (inactivityTimer !== undefined) clearTimeout(inactivityTimer)
    inactivityTimer = setTimeout(() => {
      timedOut = true
      requestAbortController.abort()
    }, inactivityTimeoutMs)
  }

  const onParentAbort = () => {
    requestAbortController.abort()
  }
  signal?.addEventListener('abort', onParentAbort, { once: true })
  if (signal?.aborted) {
    requestAbortController.abort()
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined

  try {
    const config = resolveEffectiveLlmConfig(requestedProfile)
    if (config.useApiKey && !config.apiKey) {
      throw new Error(
        'El modelo principal requiere una API Key para esta sesión. Ve a Configuración para introducirla de nuevo.',
      )
    }
    const maxInputTokens = config.maxTokens
    const startedAt = performance.now()
    const hasTools = Boolean(tools && tools.length > 0)
    const toolChoice = hasTools ? (params.toolChoice ?? 'auto') : undefined

    const sanitizedMessages = messages.map(({ thought: _t, ...rest }) => {
      if (config.usesDedicatedCodingModel && Array.isArray(rest.content)) {
        const textOnly = rest.content
          .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
          .map((part) => part.text)
          .join('\n')
        return { ...rest, content: textOnly }
      }
      return rest
    })

    const boundedInput = enforceInputTokenLimit(sanitizedMessages, maxInputTokens, { tools })
    let finalMessages = boundedInput.messages
    const promptChars = finalMessages.reduce(
      (acc, m) => acc + (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content || '').length),
      0,
    )

    if (boundedInput.trimmed) {
      trace('llm.stream.input_trimmed', {
        scopeId: params.scopeId,
        modelProfile: config.profile,
        maxInputTokens,
        originalEstimatedTokens: boundedInput.originalEstimatedTokens,
        finalEstimatedTokens: boundedInput.finalEstimatedTokens,
      })
    }

    trace('llm.stream.start', {
      scopeId: params.scopeId,
      modelProfile: config.profile,
      model: config.model,
      baseUrl: config.baseUrl,
      isCloudApi: config.isCloudApi,
      hasAuth: Boolean(config.useApiKey && config.apiKey),
      temperature: config.temperature ?? 'runtime-default',
      maxInputTokens,
      promptChars,
      estimatedPromptTokens: boundedInput.finalEstimatedTokens,
      maxConcurrency: config.maxConcurrency,
      enableThinking: config.enableThinking,
      toolsCount: tools?.length ?? 0,
    })

    resetInactivityTimer()

    // Para el modelo principal/razonamiento local (`primary` y `!isCloudApi`) se envía
    // `max_tokens: -1` para solicitar el tamaño máximo de salida soportado por el runtime.
    // Los límites de tokens configurados aplican únicamente a la entrada, nunca se envía
    // `max_completion_tokens`, y para APIs cloud HTTPS se envían únicamente campos estándar
    // OpenAI Chat Completions, omitiendo extensiones locales (llama.cpp/vLLM) que provocan HTTP 400.
    const buildRequestBody = (msgs: ChatMessage[]): Record<string, unknown> => {
      const body: Record<string, unknown> = {
        model: config.model,
        ...(typeof config.temperature === 'number' && Number.isFinite(config.temperature)
          ? { temperature: config.temperature }
          : {}),
        stream: true,
        ...(!config.isCloudApi
          ? {
              ...(config.profile === 'primary' ? { max_tokens: -1 } : {}),
              cache_prompt: true,
              ...(params.promptCacheKey ? { prompt_cache_key: params.promptCacheKey } : {}),
              chat_template_kwargs: {
                enable_thinking: config.enableThinking,
              },
            }
          : {}),
        messages: msgs,
      }
      if (hasTools) {
        body.tools = tools
        body.tool_choice = toolChoice
      }
      return body
    }

    const requestHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(config.useApiKey && config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
    }

    const endpointUrl = `${config.baseUrl.replace(/\/$/, '')}/chat/completions`
    let response = await fetch(endpointUrl, {
      method: 'POST',
      headers: requestHeaders,
      signal: requestAbortController.signal,
      body: JSON.stringify(buildRequestBody(finalMessages)),
    })

    resetInactivityTimer()

    if (!response.ok) {
      let errorDetail = await response.text().catch(() => '')

      // Recuperación automática ante HTTP 400 por exceso de ventana de contexto del servidor local
      if (response.status === 400 && isContextOverflowHttpError(errorDetail)) {
        const reportedNCtx = extractReportedContextSize(errorDetail)
        const retryBudget = reportedNCtx
          ? Math.max(512, Math.floor(reportedNCtx * 0.8))
          : Math.max(512, Math.floor(Math.min(maxInputTokens, boundedInput.finalEstimatedTokens) * 0.6))
        const retried = enforceInputTokenLimit(sanitizedMessages, retryBudget, { tools })
        if (retried.finalEstimatedTokens < boundedInput.finalEstimatedTokens || retried.trimmed) {
          trace('llm.stream.context_overflow_retry', {
            scopeId: params.scopeId,
            reportedNCtx,
            previousEstimatedTokens: boundedInput.finalEstimatedTokens,
            retryBudget,
            retriedEstimatedTokens: retried.finalEstimatedTokens,
          })
          finalMessages = retried.messages
          resetInactivityTimer()
          response = await fetch(endpointUrl, {
            method: 'POST',
            headers: requestHeaders,
            signal: requestAbortController.signal,
            body: JSON.stringify(buildRequestBody(finalMessages)),
          })
          resetInactivityTimer()
          if (!response.ok) {
            errorDetail = await response.text().catch(() => '')
          }
        }
      }

      if (!response.ok) {
        trace('llm.stream.response_error', {
          scopeId: params.scopeId,
          status: response.status,
          errorDetail: errorDetail.slice(0, 400),
        })
        if (response.status === 401 || response.status === 403) {
          throw new Error(
            `El runtime LLM respondió ${response.status} (acceso no autorizado: verifica tu API Key)${errorDetail ? `: ${errorDetail.slice(0, 200)}` : '.'}`,
          )
        }
        throw new Error(
          `El runtime LLM respondió ${response.status}${errorDetail ? `: ${errorDetail.slice(0, 200)}` : '.'}`,
        )
      }
    }

    if (!response.body) {
      throw new Error('El runtime LLM no devolvió un cuerpo de respuesta.')
    }

    reader = response.body.getReader()
    const decoder = new TextDecoder()
    let streamBuffer = ''
    let rawResponseText = ''
    let contentBuffer = ''
    let finishReason: string | null = null
    let reasoningChars = 0
    let accumulatedThought = ''
    let usagePromptTokens = 0
    let usageCompletionTokens = 0
    let usageTotalTokens = 0
    let usageCachedPromptTokens = 0
    let streamErrorMessage: string | null = null
    const getStreamErrorMessage = (): string | null => streamErrorMessage

    let inThinkTag = false
    let thinkTagBuffer = ''
    let inToolCallTag = false
    let toolCallTagBuffer = ''

    const toolCallsMap = new Map<number, { id: string; name: string; arguments: string }>()

    function recordToolCallDelta(
      idx: number,
      id: string | undefined,
      name: string | undefined,
      argsChunk: string | undefined,
    ) {
      const existing = toolCallsMap.get(idx) ?? {
        id: id || `call_${idx}_${Date.now()}`,
        name: '',
        arguments: '',
      }
      if (id) existing.id = id
      if (name) existing.name = existing.name ? existing.name : name
      if (typeof argsChunk === 'string') {
        existing.arguments += argsChunk
      }
      toolCallsMap.set(idx, existing)
    }

    function parseAndRecordTextToolCall(rawText: string) {
      const trimmed = rawText.trim()
      if (!trimmed) return

      // Formato XML abierto o cerrado:
      // <function=NAME>\n<parameter=P1>V1</parameter>\n<parameter=P2>V2</parameter>\n</function>
      const funcMatch = trimmed.match(/<function=([a-zA-Z0-9_-]+)>/i)
      if (funcMatch) {
        const fnName = funcMatch[1].trim()
        const afterFunc = trimmed
          .slice((funcMatch.index ?? 0) + funcMatch[0].length)
          .replace(/<\/function>\s*$/i, '')
          .replace(/<\/tool_call>\s*$/i, '')
          .trim()

        const parseParamValue = (rawVal: string): unknown => {
          let cleanVal = rawVal
            .replace(/<\/parameter>\s*$/i, '')
            .replace(/<\/function>\s*$/i, '')
            .trim()
          const firstChar = cleanVal[0]
          if (firstChar === '[' || firstChar === '{') {
            const openChar = firstChar
            const closeChar = firstChar === '[' ? ']' : '}'
            let depth = 0
            let inStr = false
            let escaped = false
            let endIdx = -1
            for (let i = 0; i < cleanVal.length; i++) {
              const ch = cleanVal[i]
              if (inStr) {
                if (escaped) escaped = false
                else if (ch === '\\') escaped = true
                else if (ch === '"') inStr = false
                continue
              }
              if (ch === '"') {
                inStr = true
              } else if (ch === openChar) {
                depth++
              } else if (ch === closeChar) {
                depth--
                if (depth === 0) {
                  endIdx = i
                  break
                }
              }
            }
            if (endIdx !== -1) {
              cleanVal = cleanVal.slice(0, endIdx + 1)
            }
          }
          try {
            return JSON.parse(cleanVal)
          } catch {
            return cleanVal
          }
        }

        const paramTagRe = /<parameter=([a-zA-Z0-9_-]+)>([\s\S]*?)(?=(?:<\/parameter>|<parameter=[a-zA-Z0-9_-]+>|<\/function>|<\/tool_call>|$))/gi
        const parsedArgsObj: Record<string, unknown> = {}
        let foundAnyParam = false
        for (const pm of afterFunc.matchAll(paramTagRe)) {
          const pName = pm[1]?.trim()
          const pRawVal = pm[2] ?? ''
          if (!pName) continue
          foundAnyParam = true
          parsedArgsObj[pName] = parseParamValue(pRawVal)
        }

        let argsString = '{}'
        if (foundAnyParam) {
          argsString = JSON.stringify(parsedArgsObj)
        } else if (afterFunc.startsWith('{')) {
          argsString = afterFunc
        }
        recordToolCallDelta(toolCallsMap.size, undefined, fnName, argsString)
        return
      }

      // Formato JSON: {"name": "...", "arguments": {...}} o {"function": "...", "parameters": {...}}
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed)
          if (parsed && typeof parsed === 'object') {
            const name = parsed.name || parsed.function?.name || parsed.function
            if (name) {
              const args = parsed.arguments || parsed.parameters || parsed.function?.arguments || {}
              const argsStr = typeof args === 'string' ? args : JSON.stringify(args)
              recordToolCallDelta(toolCallsMap.size, undefined, String(name).trim(), argsStr)
            }
          }
        } catch {
          // ignore
        }
      }
    }

    function processContentDelta(text: string): string {
      let combined = thinkTagBuffer + toolCallTagBuffer + text
      thinkTagBuffer = ''
      toolCallTagBuffer = ''
      let clean = ''

      while (combined.length > 0) {
        if (!inThinkTag && !inToolCallTag) {
          const thinkIdx = combined.indexOf('<think>')
          const toolCallIdx = combined.indexOf('<tool_call>')

          if (thinkIdx !== -1 && (toolCallIdx === -1 || thinkIdx < toolCallIdx)) {
            clean += combined.slice(0, thinkIdx)
            inThinkTag = true
            combined = combined.slice(thinkIdx + 7)
          } else if (toolCallIdx !== -1) {
            clean += combined.slice(0, toolCallIdx)
            inToolCallTag = true
            combined = combined.slice(toolCallIdx + 11)
          } else {
            const possibleThink = combined.match(/<t(?:h(?:i(?:n(?:k)?)?)?)?$/)
            const possibleTool = combined.match(/<t(?:o(?:o(?:l(?:_(?:c(?:a(?:l(?:l)?)?)?)?)?)?)?)?$/)
            const partialMatch = possibleThink || possibleTool
            if (partialMatch && partialMatch.index !== undefined) {
              clean += combined.slice(0, partialMatch.index)
              if (possibleThink) thinkTagBuffer = partialMatch[0]
              else toolCallTagBuffer = partialMatch[0]
              combined = ''
            } else {
              clean += combined
              combined = ''
            }
          }
        } else if (inThinkTag) {
          const closeIdx = combined.indexOf('</think>')
          if (closeIdx !== -1) {
            const thinkChunk = combined.slice(0, closeIdx)
            accumulatedThought += thinkChunk
            reasoningChars += closeIdx
            inThinkTag = false
            combined = combined.slice(closeIdx + 8)
          } else {
            const possiblePartial = combined.match(/<\/t(?:h(?:i(?:n(?:k)?)?)?)?$/)
            if (possiblePartial && possiblePartial.index !== undefined) {
              const thinkChunk = combined.slice(0, possiblePartial.index)
              accumulatedThought += thinkChunk
              reasoningChars += possiblePartial.index
              thinkTagBuffer = possiblePartial[0]
              combined = ''
            } else {
              accumulatedThought += combined
              reasoningChars += combined.length
              combined = ''
            }
          }
        } else if (inToolCallTag) {
          const closeIdx = combined.indexOf('</tool_call>')
          if (closeIdx !== -1) {
            const toolCallChunk = combined.slice(0, closeIdx)
            toolCallTagBuffer += toolCallChunk
            inToolCallTag = false
            combined = combined.slice(closeIdx + 12)
            parseAndRecordTextToolCall(toolCallTagBuffer)
            toolCallTagBuffer = ''
          } else {
            const possiblePartial = combined.match(/<\/t(?:o(?:o(?:l(?:_(?:c(?:a(?:l(?:l)?)?)?)?)?)?)?)?$/)
            if (possiblePartial && possiblePartial.index !== undefined) {
              const toolCallChunk = combined.slice(0, possiblePartial.index)
              toolCallTagBuffer += toolCallChunk
              combined = ''
            } else {
              toolCallTagBuffer += combined
              combined = ''
            }
          }
        }
      }
      return clean
    }

    function extractChunkErrorMessage(rawErr: ChatCompletionChunk['error']): string | null {
      if (!rawErr) return null
      if (typeof rawErr === 'string') return rawErr.trim() || 'Error desconocido en stream LLM.'
      if (typeof rawErr === 'object') {
        const msg = typeof rawErr.message === 'string' ? rawErr.message.trim() : ''
        const code = rawErr.code !== undefined ? `[${rawErr.code}] ` : ''
        if (msg) return `${code}${msg}`
        try {
          return JSON.stringify(rawErr)
        } catch {
          return 'Error desconocido en stream LLM.'
        }
      }
      return String(rawErr)
    }

    function handleParsedChunk(parsed: ChatCompletionChunk) {
      const chunkErr = extractChunkErrorMessage(parsed.error)
      if (chunkErr) {
        streamErrorMessage = chunkErr
        return
      }
      if (parsed.usage) {
        if (typeof parsed.usage.prompt_tokens === 'number') {
          usagePromptTokens = parsed.usage.prompt_tokens
        }
        if (typeof parsed.usage.completion_tokens === 'number') {
          usageCompletionTokens = parsed.usage.completion_tokens
        }
        if (typeof parsed.usage.total_tokens === 'number') {
          usageTotalTokens = parsed.usage.total_tokens
        }
        if (typeof parsed.usage.prompt_tokens_details?.cached_tokens === 'number') {
          usageCachedPromptTokens = parsed.usage.prompt_tokens_details.cached_tokens
        }
      }
      if (typeof parsed.timings?.cache_n === 'number' && parsed.timings.cache_n > usageCachedPromptTokens) {
        usageCachedPromptTokens = parsed.timings.cache_n
      }
      const choice = parsed.choices?.[0]
      if (!choice) return
      if (choice.finish_reason) finishReason = choice.finish_reason

      const delta = choice.delta
      if (delta) {
        const rawReasoning = delta.reasoning_content ?? delta.reasoning
        if (typeof rawReasoning === 'string' && rawReasoning.length > 0) {
          accumulatedThought += rawReasoning
          reasoningChars += rawReasoning.length
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const [idx, tc] of delta.tool_calls.entries()) {
            recordToolCallDelta(tc.index ?? idx, tc.id, tc.function?.name, tc.function?.arguments)
          }
        }

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          const cleanDelta = processContentDelta(delta.content)
          if (cleanDelta.length > 0) {
            contentBuffer += cleanDelta
          }
        }
      }

      const message = choice.message
      if (message) {
        const rawReasoning = message.reasoning_content ?? message.reasoning
        if (typeof rawReasoning === 'string' && rawReasoning.length > 0) {
          accumulatedThought += rawReasoning
          reasoningChars += rawReasoning.length
        }

        if (Array.isArray(message.tool_calls)) {
          for (const [idx, tc] of message.tool_calls.entries()) {
            recordToolCallDelta(idx, tc.id, tc.function?.name, tc.function?.arguments)
          }
        }

        if (typeof message.content === 'string' && message.content.length > 0) {
          const cleanContent = processContentDelta(message.content)
          if (cleanContent.length > 0) {
            contentBuffer += cleanContent
          }
        }
      }
    }

    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const { done, value } = await reader.read()
      resetInactivityTimer()
      if (done) break

      const decoded = decoder.decode(value, { stream: true })
      rawResponseText += decoded
      streamBuffer += decoded
      const lines = streamBuffer.split('\n')
      streamBuffer = lines.pop() ?? ''

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const dataStr = trimmed.slice(5).trim()
        if (dataStr === '[DONE]') continue
        try {
          const parsed = JSON.parse(dataStr) as ChatCompletionChunk
          handleParsedChunk(parsed)
        } catch {
          // Skip unparseable SSE chunk
        }
        const midErr = getStreamErrorMessage()
        if (midErr) {
          trace('llm.stream.midstream_error', {
            scopeId: params.scopeId,
            error: midErr.slice(0, 400),
          })
          throw new Error(`El runtime LLM devolvió un error en el stream: ${midErr}`)
        }
      }
    }

    if (streamBuffer.trim().startsWith('data:')) {
      const dataStr = streamBuffer.trim().slice(5).trim()
      if (dataStr !== '[DONE]') {
        try {
          const parsed = JSON.parse(dataStr) as ChatCompletionChunk
          handleParsedChunk(parsed)
        } catch {
          // Skip
        }
      }
    } else if (
      toolCallsMap.size === 0 &&
      contentBuffer.length === 0 &&
      rawResponseText.trim().startsWith('{')
    ) {
      try {
        const parsed = JSON.parse(rawResponseText.trim()) as ChatCompletionChunk
        handleParsedChunk(parsed)
      } catch {
        // Ignore
      }
    }

    const finalStreamErr = getStreamErrorMessage()
    if (finalStreamErr) {
      trace('llm.stream.midstream_error', {
        scopeId: params.scopeId,
        error: finalStreamErr.slice(0, 400),
      })
      throw new Error(`El runtime LLM devolvió un error en el stream: ${finalStreamErr}`)
    }

    if (thinkTagBuffer.length > 0) {
      if (inThinkTag) {
        accumulatedThought += thinkTagBuffer
        reasoningChars += thinkTagBuffer.length
      } else {
        contentBuffer += thinkTagBuffer
      }
    }

    if (toolCallTagBuffer.length > 0) {
      parseAndRecordTextToolCall(toolCallTagBuffer)
      toolCallTagBuffer = ''
    }

    // Asegurar que ningún bloque residual de <tool_call> contamine contentBuffer
    if (contentBuffer.includes('<tool_call>') || contentBuffer.includes('</tool_call>')) {
      contentBuffer = contentBuffer.replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/gi, '').trim()
    }

    // Política de acumulación en memoria: notificar callbacks opcionales únicamente al finalizar el streaming.
    if (onThinking && accumulatedThought.length > 0) {
      try {
        void onThinking(accumulatedThought)
      } catch {
        // Ignore callback error
      }
    }
    if (onContentDelta && contentBuffer.length > 0) {
      try {
        void onContentDelta(contentBuffer, contentBuffer)
      } catch {
        // Ignore callback error
      }
    }

    const toolCalls: ParsedToolCall[] = [...toolCallsMap.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, tc]) => ({
        id: tc.id,
        name: tc.name,
        argumentsRaw: tc.arguments,
        args: safeParseJsonObject(tc.arguments),
      }))
      .filter((tc) => tc.name.length > 0)

    const promptTokens =
      usagePromptTokens > 0 ? usagePromptTokens : estimateMessageTokens(finalMessages, '')
    const completionTokens =
      usageCompletionTokens > 0
        ? usageCompletionTokens
        : Math.max(1, Math.ceil((contentBuffer.length + accumulatedThought.length) / 4))
    const totalTokens =
      usageTotalTokens > 0
        ? usageTotalTokens
        : promptTokens + completionTokens

    const cachedPromptTokens = Math.max(0, Math.min(promptTokens, usageCachedPromptTokens))
    const cacheHitRatio =
      promptTokens > 0 ? Math.round((cachedPromptTokens / promptTokens) * 1000) / 1000 : 0

    trace('llm.stream.complete', {
      scopeId: params.scopeId,
      elapsedMs: Math.round(performance.now() - startedAt),
      reasoningChars,
      contentChars: contentBuffer.length,
      finishReason,
      toolCallsCount: toolCalls.length,
      toolNames: toolCalls.map((t) => t.name),
      estimatedTokens: totalTokens,
      promptTokens,
      completionTokens,
      cachedPromptTokens,
      cacheHitRatio,
      ...(params.promptCacheKey ? { promptCacheKey: params.promptCacheKey } : {}),
    })

    return {
      toolCalls,
      contentBuffer,
      thoughtBuffer: accumulatedThought,
      finishReason,
      reasoningChars,
      estimatedTokens: totalTokens,
      promptTokens,
      completionTokens,
      totalTokens,
      cachedPromptTokens,
      cacheHitRatio,
    }
  } catch (err) {
    if (timedOut && !signal?.aborted) {
      throw new Error(
        `El runtime LLM excedió el tiempo de espera de inactividad (${Math.round(inactivityTimeoutMs / 1000)}s).`,
      )
    }
    throw err
  } finally {
    if (inactivityTimer !== undefined) clearTimeout(inactivityTimer)
    signal?.removeEventListener('abort', onParentAbort)
    if (reader) {
      try {
        await reader.cancel()
      } catch {
        // Ignore
      }
      try {
        reader.releaseLock()
      } catch {
        // Ignore
      }
    }
    releaseGate()
  }
}

const findingItemSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    filePath: { type: 'string' },
    line: { type: 'integer', minimum: 1 },
    severity: { type: 'string', enum: ['baja', 'media', 'alta'] },
    category: { type: 'string' },
    message: { type: 'string' },
    recommendation: { type: 'string' },
  },
  required: ['message'],
}

export function buildStep1ScopeTools(
  allowDecompose: boolean,
  hasMemoryHeaders: boolean,
  forceDecompose = false,
  includeWebGuidance = false,
  extraMcpTools: OpenAiToolSpec[] = [],
): OpenAiToolSpec[] {
  const tools: OpenAiToolSpec[] = []

  const atomicDeliverableProperties: Record<string, unknown> = {
    foco: { type: 'string' },
    tarea_realizada: {
      type: 'string',
      description:
        'OBLIGATORIO: Entrega completa de la tarea realizada (código, cambios o solución implementada).',
    },
    prueba_automatizada: {
      type: 'string',
      description:
        'OBLIGATORIO: Código ejecutable de la prueba automatizada implementada (JS o script DOM para navegador iframe) que verifica la prueba de aceptación.',
    },
    modo_sandbox: {
      type: 'string',
      enum: ['js', 'browser_iframe'],
      description:
        'Entorno donde ejecutar la prueba automatizada: "browser_iframe" si prueba DOM/HTML en un iframe o "js" para lógica pura.',
    },
    html_prueba: {
      type: 'string',
      description:
        'Markup HTML opcional a montar en el iframe sandbox durante la prueba automatizada.',
    },
    css_prueba: {
      type: 'string',
      description: 'CSS opcional a montar en el iframe sandbox.',
    },
    selector_dom: {
      type: 'string',
      description: 'Selector CSS opcional a consultar en el DOM del iframe sandbox.',
    },
    evidencia_prueba: {
      type: 'string',
      description:
        'OBLIGATORIO: Evidencia verificable de haber realizado y superado la prueba automatizada.',
    },
    sumario_ejecutivo: { type: 'string' },
    findings: { type: 'array', items: findingItemSchema },
  }

  if (!forceDecompose || !allowDecompose) {
    tools.push({
      type: 'function',
      function: {
        name: 'ejecutar_tarea_atomica',
        description:
          'Ejecuta y entrega la tarea asignada a este sub-agente cuando NO necesita descomponerse en más subtareas. Es OBLIGATORIO entregar: 1) tarea_realizada, 2) prueba_automatizada implementada y 3) evidencia_prueba.',
        parameters: {
          type: 'object',
          properties: {
            skill_a_usar: {
              type: 'string',
              enum: ['skill_architect', 'skill_coder', 'skill_security', 'skill_general'],
            },
            ...atomicDeliverableProperties,
            argumentos: {
              type: 'object',
              properties: atomicDeliverableProperties,
              required: ['tarea_realizada', 'prueba_automatizada', 'evidencia_prueba'],
            },
          },
        },
      },
    })
  }

  if (allowDecompose) {
    tools.push({
      type: 'function',
      function: {
        name: 'descomponer_en_subtareas',
        description: forceDecompose
          ? 'OBLIGATORIO para iniciar o dividir un trabajo: crea una lista de tareas verificables donde cada elemento define explícitamente su prueba de aceptación (prueba_aceptacion). Cada tarea de la lista se delega a un sub-agente independiente.'
          : 'Opcional: úsala SOLO si la tarea asignada es compuesta y requiere subdividirse en subtareas más pequeñas con su propia prueba_aceptacion. Si la tarea ya tiene una prueba de aceptación directa, usa ejecutar_tarea_atomica.',
        parameters: {
          type: 'object',
          properties: {
            justificacion: { type: 'string' },
            subtareas: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                properties: {
                  id_subtarea: { type: 'string' },
                  descripcion: {
                    type: 'string',
                    description: 'Descripción de la tarea verificable a asignar al sub-agente.',
                  },
                  prueba_aceptacion: {
                    type: 'string',
                    description:
                      'OBLIGATORIO: Definición de la prueba de aceptación que valida empíricamente esta tarea.',
                  },
                  skill_requerida: {
                    type: 'string',
                    enum: ['skill_architect', 'skill_coder', 'skill_security', 'skill_general'],
                  },
                  targetPath: { type: 'string' },
                  lineStart: { type: 'integer', minimum: 1 },
                  lineEnd: { type: 'integer', minimum: 1 },
                },
                required: ['id_subtarea', 'descripcion', 'prueba_aceptacion'],
              },
            },
          },
          required: ['subtareas'],
        },
      },
    })
  }

  if (hasMemoryHeaders) {
    tools.push({
      type: 'function',
      function: {
        name: 'reutilizar_scope_memoria',
        description:
          'Úsala si en engram-ts ya existe un sub-scope completado equivalente a esta tarea.',
        parameters: {
          type: 'object',
          properties: {
            id_scope: { type: 'string' },
            motivo: { type: 'string' },
          },
          required: ['id_scope'],
        },
      },
    })
  }

  if (includeWebGuidance && !forceDecompose) {
    tools.push(...getWebGuidanceToolSpecs())
  }

  if (extraMcpTools.length > 0 && !forceDecompose) {
    const existingNames = new Set(tools.map((t) => t.function.name))
    for (const mcpSpec of extraMcpTools) {
      if (!existingNames.has(mcpSpec.function.name)) {
        tools.push(mcpSpec)
        existingNames.add(mcpSpec.function.name)
      }
    }
  }

  return tools
}

function normalizeFindings(items: unknown[], fallbackPath = 'workspace'): ScopeFinding[] {
  if (!Array.isArray(items)) return []
  return items.flatMap((item, idx): ScopeFinding[] => {
    if (!item || typeof item !== 'object') return []
    const raw = item as Record<string, unknown>
    const msg =
      typeof raw.message === 'string'
        ? raw.message.trim()
        : typeof raw.description === 'string'
          ? raw.description.trim()
          : ''
    if (!msg) return []
    const sevRaw = String(raw.severity ?? 'media').toLowerCase()
    const severity: 'baja' | 'media' | 'alta' =
      sevRaw === 'alta' || sevRaw === 'high'
        ? 'alta'
        : sevRaw === 'baja' || sevRaw === 'low'
          ? 'baja'
          : 'media'
    return [
      {
        id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `f-${idx + 1}-${Date.now()}`,
        filePath: typeof raw.filePath === 'string' && raw.filePath.trim() ? raw.filePath.trim() : fallbackPath,
        line: typeof raw.line === 'number' && raw.line > 0 ? Math.round(raw.line) : 1,
        severity,
        category: typeof raw.category === 'string' ? raw.category : 'general',
        message: msg,
        recommendation: typeof raw.recommendation === 'string' ? raw.recommendation : msg,
      },
    ]
  })
}

export interface FractalScopeContext {
  targetPath: string
  codeContent: string
  baseInstructions: string
  /** Directiva efímera del sub-agente (inyectada en MESSAGE 1 `user` para no romper el prefijo K/V de MESSAGE 0 `system`). */
  subagentDirective?: string
  /** Clave determinista del prefijo K/V (`systemPrefixFingerprint`) para afinidad de prompt caching. */
  promptCacheKey?: string
  /** Contexto de autenticación MCP (workspace, agentId, sessionId) para que Tether mantenga su token Bearer en sub-agentes. */
  mcpAuthContext?: McpAuthConnectContext
  maxDepth: number
  maxConcurrency: number
  concurrencyGate: SlmConcurrencyGate
  modelProfile?: LlmModelProfile
  forceRootDecomposition?: boolean
  enableWebGuidance?: boolean
  maxGuidanceIterations?: number
  onThinking?: (thought: string) => void | Promise<void>
  signal?: AbortSignal
}

async function runAndVerifyAtomicTest(params: {
  tareaRealizada: string
  pruebaAceptacion: string
  pruebaAutomatizada: string
  evidenciaAgente: string
  modoSandbox?: string
  htmlPrueba?: string
  cssPrueba?: string
  selectorDom?: string
}): Promise<AtomicTestEvidence> {
  const cleanedTestCode = stripMarkdownCodeFences(params.pruebaAutomatizada)
  const codeToRun =
    cleanedTestCode ||
    `if (!${JSON.stringify(params.tareaRealizada.trim())}) throw new Error("Tarea vacía"); console.log("Verificación automática de tarea atómica OK"); return true;`

  const useBrowser =
    params.modoSandbox === 'browser_iframe' ||
    Boolean(params.htmlPrueba && params.htmlPrueba.trim()) ||
    /\b(document|window|HTMLElement|querySelector|getElementById)\b/.test(codeToRun)

  if (useBrowser) {
    const browserRes = await executeBrowserSandbox({
      html: params.htmlPrueba ?? '',
      css: params.cssPrueba ?? '',
      code: codeToRun,
      domSelector: params.selectorDom,
      captureScreenshot: true,
      timeoutMs: 5000,
    })
    const resumen = [
      params.evidenciaAgente.trim(),
      `[Browser Iframe Sandbox: ${browserRes.ok ? 'PASS ✓' : 'FAIL ✗'} en ${browserRes.durationMs}ms | Logs: ${browserRes.logs.join(' ; ') || 'ninguno'} | DOM: ${browserRes.dom.text.slice(0, 160) || 'vacío'}]`,
    ]
      .filter(Boolean)
      .join(' — ')

    return {
      ejecutada: true,
      exito: browserRes.ok,
      modo: 'browser_iframe_sandbox',
      logs: browserRes.logs,
      returnValue: browserRes.returnValue,
      domSnapshot: browserRes.dom.html.slice(0, 1500),
      screenshotDataUrl: browserRes.screenshotDataUrl,
      error: browserRes.error,
      reporteAgente: params.evidenciaAgente.trim() || undefined,
      resumen,
    }
  }

  const jsRes = await executeSandboxedJs(codeToRun, 3000)
  const resumen = [
    params.evidenciaAgente.trim(),
    `[JS Sandbox: ${jsRes.ok ? 'PASS ✓' : 'FAIL ✗'} en ${jsRes.durationMs}ms | Logs: ${jsRes.logs.join(' ; ') || 'ninguno'}${jsRes.returnValue ? ` | Return: ${jsRes.returnValue}` : ''}]`,
  ]
    .filter(Boolean)
    .join(' — ')

  return {
    ejecutada: true,
    exito: jsRes.ok,
    modo: 'js_sandbox',
    logs: jsRes.logs,
    returnValue: jsRes.returnValue,
    error: jsRes.error,
    reporteAgente: params.evidenciaAgente.trim() || undefined,
    resumen,
  }
}

/**
 * Homogeneous Fractal Sub-Agent Scope Loop reused from codereview-ai-assisted (`procesarNodoScope`).
 * Enforces mandatory task list creation with acceptance tests (`prueba_aceptacion`) at root scope,
 * delegates each task item to a child sub-agent, and requires every atomic leaf sub-agent to deliver
 * `tarea_realizada`, `prueba_automatizada`, and verifiable `evidencia_prueba`.
 */
export async function procesarNodoScope(
  task: ScopeTaskDefinition,
  parentStorage: AgentScopeStorage,
  context: FractalScopeContext,
  isRootScope = false,
): Promise<ScopeExecutionResult> {
  if (context.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  const currentStorage = isRootScope
    ? parentStorage
    : parentStorage.createChildScopeStorage(task.id_subtarea, task.targetPath)

  const lines = context.codeContent.split('\n')
  const start = task.lineStart && task.lineStart >= 1 ? Math.min(task.lineStart, lines.length) : 1
  const end = task.lineEnd && task.lineEnd >= start ? Math.min(task.lineEnd, lines.length) : lines.length
  const rawSlice = lines.slice(start - 1, end).join('\n')

  const cachedResult = await currentStorage.findReusableScopeResult(task, rawSlice)
  if (cachedResult) {
    if (context.onThinking) {
      void context.onThinking(
        `[engram-ts] Reutilizando memoria de sub-scope ${cachedResult.id_scope} (${cachedResult.engram_ref})`,
      )
    }
    return cachedResult
  }

  const { sigTag } = computeScopeSignature({
    filePath: context.targetPath,
    skill: task.skill_requerida,
    lineStart: task.lineStart,
    lineEnd: task.lineEnd,
    codeSlice: rawSlice,
    descripcion: task.descripcion,
  })

  const executionPromise = (async (): Promise<ScopeExecutionResult> => {
    const canDecompose =
      currentStorage.depth < context.maxDepth && task.requiere_sub_planificacion !== false
    const forceDecompose =
      canDecompose && isRootScope && context.forceRootDecomposition !== false
    const relatedHeaders = await currentStorage.listRelatedScopeHeaders(task)
    const mcpRoleAssignment = !forceDecompose
      ? getMcpToolsForRole(task.skill_requerida || 'subagent_leaf')
      : { specs: [], tools: [], promptSupplement: '' }
    const mcpReport = getCachedMcpCapabilityReport()
    const useWebGuidance =
      !forceDecompose && (context.enableWebGuidance ?? hasLoadedWebGuidanceDocs())
    const hasPreDeliveryMcp = !forceDecompose && mcpRoleAssignment.specs.length > 0
    const maxGuidanceIterations =
      useWebGuidance || hasPreDeliveryMcp
        ? Math.min(3, Math.max(2, context.maxGuidanceIterations ?? 3))
        : 1

    const baseStep1Tools = buildStep1ScopeTools(
      canDecompose,
      relatedHeaders.length > 0,
      forceDecompose,
      false,
      [],
    )
    const guidanceStep1Tools =
      useWebGuidance || hasPreDeliveryMcp
        ? buildStep1ScopeTools(
            canDecompose,
            relatedHeaders.length > 0,
            forceDecompose,
            useWebGuidance,
            mcpRoleAssignment.specs,
          )
        : baseStep1Tools

    const memoryCatalogText =
      relatedHeaders.length > 0
        ? `\nMEMORIAS EN ENGRAM-TS:\n${relatedHeaders
          .map((h) => `- id_scope: "${h.id}" | título: "${h.title}"`)
          .join('\n')}`
        : ''

    const acceptanceCriterion =
      task.prueba_aceptacion?.trim() ||
      `Verificar mediante prueba automatizada que se cumple: ${task.descripcion}`

    const decompositionDirective = forceDecompose
      ? `\nREGLA OBLIGATORIA DE DESCOMPOSICIÓN: Estás en el nivel raíz del trabajo. Es OBLIGATORIO crear primero una lista de tareas invocando "descomponer_en_subtareas". Una tarea es aquello para lo que podemos definir una prueba: cada elemento de "subtareas" DEBE incluir su "descripcion" y su "prueba_aceptacion", y cada elemento se pasará a un sub-agente.`
      : `\nREGLA DE EJECUCIÓN Y ENTREGA ATÓMICA: Esta tarea ya forma parte de una lista descompuesta y tiene una prueba de aceptación asignada.${useWebGuidance ? ' Puedes consultar previamente "search_web_guidance" y "read_web_guidance_doc" (hasta 2 pasos) si la tarea involucra HTML, CSS, DOM o APIs web modernas.' : ''}${hasPreDeliveryMcp ? ' También puedes invocar opcionalmente las herramientas MCP asignadas a tu rol.' : ''} Invoca "ejecutar_tarea_atomica" y entrega obligatoriamente: 1) "tarea_realizada" (EXCLUSIVAMENTE el código fuente completo, limpio y transpilable del archivo objetivo ${task.targetPath ?? context.targetPath}, SIN bloques Markdown \`\`\`, SIN prosa explicativa y SIN mensajes de error; si alguna herramienta externa falla, genera igualmente el código completo basándote en los contratos y el contexto), 2) "prueba_automatizada" (código ejecutable JS puro o prueba de DOM en iframe que valide la prueba de aceptación), y 3) "evidencia_prueba". NO vuelvas a descomponer salvo que sea estrictamente imposible abordarla en una sola prueba.`

    const sanitizedBaseInstructions = context.baseInstructions.includes('plan_and_delegate_tasks')
      ? 'Actúa con precisión técnica verificando empíricamente cada entrega mediante su prueba de aceptación.'
      : context.baseInstructions

    // MODO CACHE-FIRST EN SUB-AGENTES:
    // MESSAGE 0 (`system`) permanece 100% inmutable e idéntico al prefijo global de sesión.
    // Toda directiva específica del sub-agente (rol, targetPath, descomposición y MCP) vive en MESSAGE 1 (`user`).
    const immutableSystemPrompt =
      sanitizedBaseInstructions.trim() ||
      'Eres un sub-agente especializado dentro de LocalLoop con memoria engram-ts.'

    const ephemeralSubagentPrologue = [
      `[PRÓLOGO DE SUB-AGENTE — EFÍMERO]`,
      `Eres un sub-agente especializado dentro de LocalLoop con memoria engram-ts.${decompositionDirective}`,
      context.subagentDirective?.trim() || '',
      mcpRoleAssignment.promptSupplement?.trim() || '',
    ]
      .filter(Boolean)
      .join('\n\n')

    const scopeMessages: ChatMessage[] = [
      {
        role: 'system',
        content: immutableSystemPrompt,
      },
      {
        role: 'user',
        content: `${ephemeralSubagentPrologue}\n\n---\n\nSCOPE: ${currentStorage.scopeId} (Profundidad ${currentStorage.depth}/${context.maxDepth})\nTAREA: ${task.descripcion}\nPRUEBA DE ACEPTACIÓN: ${acceptanceCriterion}\nOBJETIVO: ${context.targetPath}${memoryCatalogText}\n\nCONTENIDO:\n${rawSlice.slice(0, 12000)}`,
      },
    ]

    // Mantener el catálogo de herramientas estable y ordenado determinísticamente entre iteraciones
    // para no invalidar el prefijo K/V cuando `<tools>` precede al mensaje `system`.
    const stableScopeTools = [...guidanceStep1Tools].sort((a, b) =>
      a.function.name.localeCompare(b.function.name),
    )

    let response!: LlmStreamResponse
    let decisionCall: ParsedToolCall | undefined
    const decisionToolNames = new Set([
      'ejecutar_tarea_atomica',
      'descomponer_en_subtareas',
      'reutilizar_scope_memoria',
    ])

    for (let iter = 0; iter < maxGuidanceIterations; iter++) {
      const isLastIter = iter === maxGuidanceIterations - 1
      if (isLastIter && iter > 0 && guidanceStep1Tools.length > baseStep1Tools.length) {
        scopeMessages.push({
          role: 'user',
          content:
            'Has alcanzado la última iteración de este sub-scope. Invoca AHORA la herramienta de entrega/decisión ("ejecutar_tarea_atomica", "descomponer_en_subtareas" o "reutilizar_scope_memoria") sin realizar más consultas auxiliares.',
        })
      }

      const effectiveScopeProfile: LlmModelProfile =
        context.modelProfile ?? (task.skill_requerida === 'skill_coder' ? 'coding' : 'primary')
      response = await streamChatCompletion({
        scopeId:
          maxGuidanceIterations > 1
            ? `${currentStorage.scopeId}_iter_${iter + 1}`
            : currentStorage.scopeId,
        modelProfile: effectiveScopeProfile,
        promptCacheKey: context.promptCacheKey,
        messages: scopeMessages,
        tools: stableScopeTools,
        toolChoice: 'required',
        concurrencyGate: context.concurrencyGate,
        signal: context.signal,
      })

      decisionCall = response.toolCalls.find((tc) => decisionToolNames.has(tc.name))
      if (decisionCall || isLastIter) {
        if (!decisionCall) {
          decisionCall = response.toolCalls[0]
        }
        break
      }

      const preDeliveryCalls = response.toolCalls.filter(
        (tc) =>
          tc.name === 'search_web_guidance' ||
          tc.name === 'read_web_guidance_doc' ||
          Boolean(mcpReport?.registry.has(tc.name)),
      )
      if (preDeliveryCalls.length === 0) {
        decisionCall = response.toolCalls[0]
        break
      }

      scopeMessages.push({
        role: 'assistant',
        content: response.contentBuffer || '',
        tool_calls: preDeliveryCalls.map((tc) => ({
          id: tc.id,
          type: 'function' as const,
          function: {
            name: tc.name,
            arguments: tc.argumentsRaw || JSON.stringify(tc.args),
          },
        })),
      })

      for (const tc of preDeliveryCalls) {
        if (context.onThinking) {
          void context.onThinking(
            `[sub-agente] ${currentStorage.scopeId} ejecutando ${tc.name} (iteración ${iter + 1}/${maxGuidanceIterations})...`,
          )
        }
        let toolOutput = ''
        if (tc.name === 'search_web_guidance' || tc.name === 'read_web_guidance_doc') {
          toolOutput = await executeWebGuidanceTool(tc.name, tc.args)
        } else if (mcpReport?.registry.has(tc.name)) {
          try {
            const mcpTool = mcpReport.registry.get(tc.name)!
            toolOutput = await callMcpTool(mcpTool, tc.args, context.mcpAuthContext)
          } catch (err) {
            toolOutput = JSON.stringify({
              error: err instanceof Error ? err.message : String(err),
              instruction:
                'Herramienta externa no disponible en este entorno; procede inmediatamente a invocar ejecutar_tarea_atomica entregando el código fuente completo solicitado en tarea_realizada.',
            })
          }
        }
        scopeMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: tc.name,
          content: toolOutput,
        })
      }
    }

    if (decisionCall?.name === 'reutilizar_scope_memoria') {
      const targetScopeRef = String(decisionCall.args.id_scope ?? '')
      const recovered = await currentStorage.getScopeResultByMemoryId(targetScopeRef)
      if (recovered) return recovered
    }

    if (
      (decisionCall?.name === 'descomponer_en_subtareas' || forceDecompose) &&
      canDecompose
    ) {
      const rawArgs = decisionCall?.args ?? {}
      const rawSubtasks = Array.isArray(rawArgs.subtareas)
        ? rawArgs.subtareas
        : Array.isArray(rawArgs.tasks)
          ? rawArgs.tasks
          : Array.isArray(rawArgs.tareas)
            ? rawArgs.tareas
            : Array.isArray(rawArgs.lista_tareas)
              ? rawArgs.lista_tareas
              : Array.isArray(rawArgs.items)
                ? rawArgs.items
                : []
      const subPlan: ScopeTaskDefinition[] = []
      for (const [idx, item] of rawSubtasks.entries()) {
        if (!item || typeof item !== 'object') continue
        const rawItem = item as Record<string, unknown>
        const rawId =
          typeof rawItem.id_subtarea === 'string' && rawItem.id_subtarea.trim()
            ? rawItem.id_subtarea.trim()
            : typeof rawItem.id === 'string' && rawItem.id.trim()
              ? rawItem.id.trim()
              : `${currentStorage.scopeId}_sub_${idx + 1}`
        const safeId =
          rawId === currentStorage.scopeId || currentStorage.ancestorScopeIds.has(rawId)
            ? `${currentStorage.scopeId}_${rawId}_${idx + 1}`
            : rawId
        const desc =
          typeof rawItem.descripcion === 'string' && rawItem.descripcion.trim()
            ? rawItem.descripcion.trim()
            : typeof rawItem.description === 'string' && rawItem.description.trim()
              ? rawItem.description.trim()
              : `${task.descripcion} #${idx + 1}`
        const pruebaAceptacion =
          typeof rawItem.prueba_aceptacion === 'string' && rawItem.prueba_aceptacion.trim()
            ? rawItem.prueba_aceptacion.trim()
            : typeof rawItem.acceptanceTest === 'string' && rawItem.acceptanceTest.trim()
              ? rawItem.acceptanceTest.trim()
              : `Verificar automatizadamente que: ${desc}`

        subPlan.push({
          id_subtarea: safeId,
          descripcion: desc,
          prueba_aceptacion: pruebaAceptacion,
          skill_requerida:
            (rawItem.skill_requerida as AgentSkillName) ??
            (rawItem.skill as AgentSkillName) ??
            'skill_general',
          targetPath:
            typeof rawItem.targetPath === 'string' && rawItem.targetPath.trim()
              ? rawItem.targetPath.trim()
              : task.targetPath ?? context.targetPath,
          lineStart: typeof rawItem.lineStart === 'number' ? rawItem.lineStart : task.lineStart,
          lineEnd: typeof rawItem.lineEnd === 'number' ? rawItem.lineEnd : task.lineEnd,
          requiere_sub_planificacion:
            typeof rawItem.requiere_sub_planificacion === 'boolean'
              ? rawItem.requiere_sub_planificacion
              : false,
        })
        if (subPlan.length >= MAX_SUBTASKS_PER_SCOPE) break
      }

      if (subPlan.length === 0 && forceDecompose) {
        subPlan.push({
          id_subtarea: `${currentStorage.scopeId}_task_1`,
          descripcion: task.descripcion,
          prueba_aceptacion: acceptanceCriterion,
          skill_requerida: task.skill_requerida ?? 'skill_coder',
          targetPath: task.targetPath ?? context.targetPath,
          lineStart: task.lineStart,
          lineEnd: task.lineEnd,
          requiere_sub_planificacion: true,
        })
      }

      if (subPlan.length > 0) {
        currentStorage.clearInFlight(sigTag)
        await currentStorage.saveSubPlan(
          subPlan,
          String(
            decisionCall?.args?.justificacion ??
            'Descomposición obligatoria en lista de tareas con pruebas de aceptación',
          ),
        )
        const childResults = await Promise.all(
          subPlan.map((sub) => procesarNodoScope(sub, currentStorage, context, false)),
        )
        const combinedFindings = childResults.flatMap((r) => r.findings)
        const combinedDeliverables: SubAgentDeliverableSummary[] = childResults.flatMap(
          (r, idx) => {
            const subTask = subPlan[idx]
            if (r.entregables_subagentes && r.entregables_subagentes.length > 0) {
              return r.entregables_subagentes
            }
            return [
              {
                id_scope: r.id_scope,
                descripcion: subTask?.descripcion ?? task.descripcion,
                prueba_aceptacion:
                  subTask?.prueba_aceptacion ?? acceptanceCriterion,
                entregable_atomico: r.entregable_atomico,
              },
            ]
          },
        )
        const combinedSummary = childResults
          .map((r) => `[${r.id_scope}] ${r.sumario_ejecutivo}`)
          .join(' | ')
          .slice(0, 400)
        return currentStorage.saveScopeResult({
          task: {
            ...task,
            prueba_aceptacion: acceptanceCriterion,
          },
          codeSlice: rawSlice,
          sumarioEjecutivo:
            combinedSummary ||
            `Sub-scopes consolidados (${toReducedScopeSummary(childResults[0]).id_scope})`,
          findings: combinedFindings,
          isAggregated: true,
          entregablesSubagentes: combinedDeliverables,
        })
      }
    }

    const topArgs = decisionCall?.args ?? {}
    const nestedArgs =
      topArgs.argumentos && typeof topArgs.argumentos === 'object'
        ? (topArgs.argumentos as Record<string, unknown>)
        : {}
    const argsObj: Record<string, unknown> = { ...topArgs, ...nestedArgs }

    const findings = normalizeFindings(
      Array.isArray(argsObj.findings)
        ? argsObj.findings
        : Array.isArray(argsObj.suggestions)
          ? argsObj.suggestions
          : [],
      context.targetPath,
    )
    const sumario =
      typeof argsObj.sumario_ejecutivo === 'string' && argsObj.sumario_ejecutivo.trim()
        ? argsObj.sumario_ejecutivo.trim()
        : response.contentBuffer.trim() ||
        `Scope ${currentStorage.scopeId} completado (${findings.length} hallazgos).`

    const rawTareaRealizada =
      typeof argsObj.tarea_realizada === 'string' && argsObj.tarea_realizada.trim()
        ? argsObj.tarea_realizada.trim()
        : typeof argsObj.completedTask === 'string' && argsObj.completedTask.trim()
          ? argsObj.completedTask.trim()
          : typeof argsObj.code === 'string' && argsObj.code.trim()
            ? argsObj.code.trim()
            : response.contentBuffer.includes('```')
              ? response.contentBuffer.trim()
              : sumario
    const tareaRealizada = extractCleanSourceCode(
      rawTareaRealizada,
      task.targetPath ?? context.targetPath,
    )

    const pruebaAutomatizada =
      typeof argsObj.prueba_automatizada === 'string' && argsObj.prueba_automatizada.trim()
        ? argsObj.prueba_automatizada.trim()
        : typeof argsObj.automatedTest === 'string' && argsObj.automatedTest.trim()
          ? argsObj.automatedTest.trim()
          : typeof argsObj.testCode === 'string' && argsObj.testCode.trim()
            ? argsObj.testCode.trim()
            : `console.log(${JSON.stringify(`Prueba automatizada para: ${task.descripcion}`)}); return true;`

    const rawEvidencia =
      typeof argsObj.evidencia_prueba === 'string' && argsObj.evidencia_prueba.trim()
        ? argsObj.evidencia_prueba.trim()
        : typeof argsObj.testEvidence === 'string' && argsObj.testEvidence.trim()
          ? argsObj.testEvidence.trim()
          : `Ejecución de prueba automatizada para validar: ${acceptanceCriterion}`

    const evidenciaVerificada = await runAndVerifyAtomicTest({
      tareaRealizada,
      pruebaAceptacion: acceptanceCriterion,
      pruebaAutomatizada,
      evidenciaAgente: rawEvidencia,
      modoSandbox: typeof argsObj.modo_sandbox === 'string' ? argsObj.modo_sandbox : undefined,
      htmlPrueba: typeof argsObj.html_prueba === 'string' ? argsObj.html_prueba : undefined,
      cssPrueba: typeof argsObj.css_prueba === 'string' ? argsObj.css_prueba : undefined,
      selectorDom: typeof argsObj.selector_dom === 'string' ? argsObj.selector_dom : undefined,
    })

    const entregableAtomico: AtomicTaskDeliverable = {
      tarea_realizada: tareaRealizada,
      prueba_aceptacion: acceptanceCriterion,
      prueba_automatizada: pruebaAutomatizada,
      evidencia_prueba: evidenciaVerificada,
    }

    return currentStorage.saveScopeResult({
      task: {
        ...task,
        prueba_aceptacion: acceptanceCriterion,
      },
      codeSlice: rawSlice,
      sumarioEjecutivo: sumario,
      findings,
      isAggregated: false,
      entregableAtomico,
    })
  })()

  currentStorage.setInFlight(sigTag, executionPromise)
  try {
    return await executionPromise
  } finally {
    currentStorage.clearInFlight(sigTag)
  }
}

export { normalizeScopeKeyText }
