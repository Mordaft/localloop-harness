import { FsWriteMode, type FsWriteMode as FsWriteModeType } from '../enums'

export type LlmModelProfile = 'primary' | 'coding'

export const DEFAULT_THINKING_TEMPERATURE = 0.6
export const DEFAULT_INSTRUCT_TEMPERATURE = 0.2
export const DEFAULT_CODING_MAX_TOKENS = 8192
export const MAX_CODING_MAX_TOKENS = 131072

function normalizeCodingMaxTokens(raw: unknown, fallback = DEFAULT_CODING_MAX_TOKENS): number {
  if (raw === undefined || raw === null) return fallback
  if (typeof raw === 'string' && raw.trim() === '') return fallback
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (!Number.isFinite(num) || num < 512) return fallback
  return Math.min(MAX_CODING_MAX_TOKENS, Math.floor(num))
}

export function getRecommendedTemperatureForThinking(enableThinking: boolean): number {
  return enableThinking ? DEFAULT_THINKING_TEMPERATURE : DEFAULT_INSTRUCT_TEMPERATURE
}

function normalizeOptionalTemperature(raw: unknown, fallback: number): number | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'string' && raw.trim() === '') return undefined
  const num = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(num)) return fallback
  return Math.round(Math.max(0, Math.min(2, num)) * 100) / 100
}

/**
 * Configuración opcional de modelo local SLM/LLM dedicado exclusivamente
 * a operaciones de programación (implementación/reparación de código) y pruebas unitarias.
 * Si no está habilitado o configurado, el sistema utiliza el modelo principal.
 */
export interface CodingLlmConfig {
  enabled: boolean
  baseUrl: string
  model: string
  maxConcurrency: number
  /**
   * Límite máximo de tokens de ENTRADA (prompt/contexto) por llamada del modelo de codificación/sub-agentes.
   * No limita los tokens de salida para evitar truncar ficheros completos.
   */
  maxTokens?: number
  /**
   * Temperatura independiente para el modelo de programación.
   * Por defecto `0.2` cuando `enableThinking` es `false` (instruct/precisión) o `0.6` si es `true`.
   * Si es `undefined`, se omite `temperature` en la petición para delegar al preset del runtime local.
   */
  temperature?: number
  /** Por defecto `false` para modelos rápidos/instruct de programación y pruebas unitarias. */
  enableThinking?: boolean
  supportsVision?: boolean
}

export interface LlmConfig {
  baseUrl: string
  model: string
  /** Habilita autenticación opcional mediante API Key para el modelo principal (retenida solo en memoria). */
  useApiKey?: boolean
  /**
   * API Key confidencial (Bearer token) del modelo principal.
   * NUNCA se persiste en localStorage, sessionStorage ni IndexedDB; solo se retiene en memoria durante la sesión.
   */
  apiKey?: string
  /**
   * Temperatura del modelo principal.
   * Por defecto `0.6` cuando `enableThinking` es `true` o `0.2` cuando es `false`.
   * Si es `undefined`, se omite `temperature` en la petición para delegar al preset del runtime local.
   */
  temperature?: number
  /** Límite máximo de tokens de ENTRADA (contexto/prompt) por llamada. La salida no se limita. */
  maxTokens: number
  maxTurns: number
  maxTokenBudget: number
  maxDepth: number
  maxConcurrency: number
  fsWriteMode: FsWriteModeType
  systemPrompt: string
  /** Por defecto `true` para el modelo principal orientado a diseño/razonamiento. */
  enableThinking?: boolean
  renderThinking: boolean
  supportsVision?: boolean
  /**
   * Mantiene un catálogo de herramientas estable (nativas + MCP validadas) entre fases
   * para maximizar el Prefix Caching en motores donde `<tools>` precede al mensaje `system`
   * (ej. Qwen3.8-Flash-Next), aplicando el aislamiento de rol en runtime.
   */
  stableToolCatalog?: boolean
  /**
   * Configuración opcional de modelo local SLM/LLM exclusivo para programación y pruebas unitarias.
   * Su parámetro `maxConcurrency` es independiente del modelo principal.
   */
  codingModel?: CodingLlmConfig
}

export interface ResolvedLlmEndpointConfig {
  profile: LlmModelProfile
  usesDedicatedCodingModel: boolean
  baseUrl: string
  model: string
  useApiKey: boolean
  /** Solo se adjunta cuando se usa el modelo principal (nunca hacia un codingModel dedicado). */
  apiKey?: string
  /** Indica si el endpoint apunta a una API cloud pública sobre HTTPS. */
  isCloudApi: boolean
  /** `undefined` indica delegar el muestreo al preset del runtime local. */
  temperature?: number
  /** Límite máximo de tokens de ENTRADA (contexto/prompt) por llamada. La salida no se limita. */
  maxTokens: number
  maxConcurrency: number
  enableThinking: boolean
  renderThinking: boolean
  supportsVision?: boolean
}

const STORAGE_KEY = 'localloop-llm-config'

/**
 * Determina si un hostname pertenece a la máquina local o a una red privada (LAN / loopback / .local).
 * Las direcciones de internet públicas (cloud) requieren obligatoriamente protocolo HTTPS.
 */
export function isLocalOrPrivateHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').trim().toLowerCase()
  if (!normalized) return false
  if (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '0.0.0.0' ||
    !normalized.includes('.')
  ) {
    return true
  }
  if (
    normalized.endsWith('.local') ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.internal') ||
    normalized.endsWith('.lan') ||
    normalized.endsWith('.home') ||
    normalized.endsWith('.home.arpa')
  ) {
    return true
  }
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true
  if (/^f[cd][0-9a-f]{2}:/i.test(normalized) || /^fe[89ab][0-9a-f]:/i.test(normalized)) return true
  return false
}

/**
 * Indica si la URL corresponde a una API cloud / dirección pública de internet sobre HTTPS.
 */
export function isCloudLlmUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl.trim())
    return url.protocol === 'https:' && !isLocalOrPrivateHostname(url.hostname)
  } catch {
    return false
  }
}

/**
 * Valida y normaliza la URL base del runtime LLM.
 * - Entornos locales / LAN: permite `http:` o `https:`.
 * - Direcciones públicas de internet (APIs cloud): exige obligatoriamente `https:`.
 */
export function validateLlmBaseUrl(rawUrl: string): string {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!trimmed) {
    throw new Error('Debes indicar la URL del runtime LLM.')
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('La URL del runtime LLM no es válida. Usa http:// para entornos locales o https:// para APIs cloud.')
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('La URL del runtime LLM debe usar HTTP o HTTPS.')
  }
  if (!isLocalOrPrivateHostname(url.hostname) && url.protocol !== 'https:') {
    throw new Error('Las APIs cloud / direcciones de internet deben utilizar protocolo HTTPS (https://...).')
  }
  return url.toString().replace(/\/$/, '')
}

export const defaultSystemPrompt = `Eres LocalLoop, un agente autónomo que se ejecuta localmente en un Web Worker sobre LangGraph.js con memoria episódica engram-ts y acceso al sistema de archivos del usuario.
Reglas operativas:
1. Antes de modificar código, explora el árbol de archivos (fs_list_dir) y lee los ficheros relevantes (fs_read_file) o busca en la memoria episódica (memory_search).
2. Descomposición inicial obligatoria por pruebas (TDD Agéntico): Al iniciar un trabajo es obligatorio crear una única vez una lista de tareas invocando plan_and_delegate_tasks (o delegate_subagent_scope). Una tarea es única y exclusivamente aquello para lo que podemos definir una prueba de aceptación (acceptanceTest / prueba_aceptacion). Al definir la lista de tareas y su prueba de aceptación para cada elemento, cada elemento se pasa a un sub-agente. Una vez recibidos los entregables de los sub-agentes, NO vuelvas a descomponer: consolida el resultado final o aplica los cambios en archivos.
3. Entrega de tarea atómica: Cuando un sub-agente realiza una tarea que no se puede descomponer en otras, tiene que entregar obligatoriamente: 1) la tarea realizada (tarea_realizada), 2) la prueba automatizada implementada (prueba_automatizada), y 3) una evidencia verificable de haber ejecutado la prueba (evidencia_prueba).
4. Pruebas en Navegador (Iframe Sandbox) y JS: Usa run_browser_sandbox para probar en el navegador mediante un sandbox en iframe (consultando el DOM resultante, los logs de consola/errores y obteniendo una captura del área renderizada) o run_sandboxed_js para lógica JS aislada.
5. Cuando necesites crear o modificar un archivo, invoca fs_write_file indicando el path y el contenido completo actualizado.`

export const defaultCodingLlmConfig: CodingLlmConfig = {
  enabled: false,
  baseUrl: 'http://localhost:11434/v1',
  model: '',
  maxConcurrency: 2,
  maxTokens: DEFAULT_CODING_MAX_TOKENS,
  temperature: DEFAULT_INSTRUCT_TEMPERATURE,
  enableThinking: false,
  supportsVision: undefined,
}

export const defaultLlmConfig: LlmConfig = {
  baseUrl: 'http://localhost:11434/v1',
  model: 'llama3.2',
  useApiKey: false,
  apiKey: undefined,
  temperature: DEFAULT_THINKING_TEMPERATURE,
  maxTokens: 32768,
  maxTurns: 12,
  maxTokenBudget: 65536,
  maxDepth: 3,
  maxConcurrency: 2,
  fsWriteMode: FsWriteMode.CONFIRM,
  systemPrompt: defaultSystemPrompt,
  enableThinking: true,
  renderThinking: false,
  supportsVision: false,
  stableToolCatalog: false,
  codingModel: undefined,
}

const CODING_ROLE_IDS = new Set([
  'Component_Implementer',
  'skill_coder',
])

export function isCodingOperation(params: {
  roleId?: string
  sdlcPhase?: string
  skill?: string
}): boolean {
  if (params.roleId === 'QA_Tester_Builder' || params.roleId === 'UnitTest_Engineer') return false
  if (params.skill === 'QA_Tester_Builder' || params.skill === 'UnitTest_Engineer') return false
  if (params.roleId && CODING_ROLE_IDS.has(params.roleId)) return true
  if (params.skill && CODING_ROLE_IDS.has(params.skill)) return true
  return false
}

export function isCodingModelConfigured(config?: LlmConfig): boolean {
  const cfg = config ?? getLlmConfig()
  const coding = cfg.codingModel
  if (!coding || !coding.enabled) return false
  return Boolean(coding.baseUrl?.trim() && coding.model?.trim())
}

/**
 * Indica si el modelo dedicado de programación apunta a un endpoint independiente del modelo principal,
 * habilitando el solapamiento seguro de Fase 2 (`primary`) y Fase 3 (`coding`) con cachés K/V aisladas.
 */
export function isIndependentCodingRuntimeConfigured(config?: LlmConfig): boolean {
  const cfg = config ?? getLlmConfig()
  if (!isCodingModelConfigured(cfg) || !cfg.codingModel) return false
  const primaryUrl = cfg.baseUrl.trim().replace(/\/$/, '').toLowerCase()
  const codingUrl = cfg.codingModel.baseUrl.trim().replace(/\/$/, '').toLowerCase()
  return Boolean(primaryUrl && codingUrl && primaryUrl !== codingUrl)
}

export function resolveEffectiveLlmConfig(
  profile: LlmModelProfile = 'primary',
  config?: LlmConfig,
): ResolvedLlmEndpointConfig {
  const cfg = config ?? getLlmConfig()
  if (profile === 'coding' && isCodingModelConfigured(cfg) && cfg.codingModel) {
    const codingEnableThinking = Boolean(cfg.codingModel.enableThinking)
    const codingTempFallback = getRecommendedTemperatureForThinking(codingEnableThinking)
    const codingTemperature =
      'temperature' in cfg.codingModel
        ? normalizeOptionalTemperature(cfg.codingModel.temperature, codingTempFallback)
        : codingTempFallback
    const codingMaxTokens = normalizeCodingMaxTokens(
      cfg.codingModel.maxTokens,
      Math.min(cfg.maxTokens, DEFAULT_CODING_MAX_TOKENS),
    )
    return {
      profile: 'coding',
      usesDedicatedCodingModel: true,
      baseUrl: cfg.codingModel.baseUrl,
      model: cfg.codingModel.model,
      useApiKey: false,
      apiKey: undefined,
      isCloudApi: isCloudLlmUrl(cfg.codingModel.baseUrl),
      temperature: codingTemperature,
      maxTokens: codingMaxTokens,
      maxConcurrency: cfg.codingModel.maxConcurrency,
      enableThinking: codingEnableThinking,
      renderThinking: cfg.renderThinking,
      supportsVision: cfg.codingModel.supportsVision,
    }
  }
  const primaryEnableThinking = cfg.enableThinking !== false
  const primaryTempFallback = getRecommendedTemperatureForThinking(primaryEnableThinking)
  const primaryTemperature =
    'temperature' in cfg
      ? normalizeOptionalTemperature(cfg.temperature, primaryTempFallback)
      : primaryTempFallback
  const primaryUseApiKey = Boolean(cfg.useApiKey)
  const primaryApiKey =
    primaryUseApiKey && typeof cfg.apiKey === 'string' && cfg.apiKey.trim()
      ? cfg.apiKey.trim()
      : undefined
  return {
    profile: 'primary',
    usesDedicatedCodingModel: false,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    useApiKey: primaryUseApiKey,
    apiKey: primaryApiKey,
    isCloudApi: isCloudLlmUrl(cfg.baseUrl),
    temperature: primaryTemperature,
    maxTokens: cfg.maxTokens,
    maxConcurrency: cfg.maxConcurrency,
    enableThinking: primaryEnableThinking,
    renderThinking: cfg.renderThinking,
    supportsVision: cfg.supportsVision,
  }
}

export const VISION_MODEL_PATTERN =
  /(?:vision|[-_]vl\b|vl[-_]|llava|pixtral|minicpm-v|moondream|bakllava|gpt-4o|gpt-4-turbo|gpt-4-vision|gemini|claude-3|omni|qwen2\.5-vl)/i

export function isModelVisionCapable(modelName: string): boolean {
  if (!modelName || typeof modelName !== 'string') return false
  return VISION_MODEL_PATTERN.test(modelName.trim())
}

export function isVisionSupported(config?: LlmConfig): boolean {
  const cfg = config ?? getLlmConfig()
  if (typeof cfg.supportsVision === 'boolean') {
    return cfg.supportsVision
  }
  return isModelVisionCapable(cfg.model)
}

export async function checkModelVisionSupport(config?: LlmConfig): Promise<boolean> {
  const cfg = config ?? getLlmConfig()
  if (typeof cfg.supportsVision === 'boolean') {
    return cfg.supportsVision
  }
  if (isModelVisionCapable(cfg.model)) {
    return true
  }
  if (isCloudLlmUrl(cfg.baseUrl)) {
    return false
  }
  try {
    const url = new URL(cfg.baseUrl)
    const showEndpoint = `${url.origin}/api/show`
    const res = await fetch(showEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cfg.model }),
    })
    if (res.ok) {
      const data = (await res.json()) as {
        details?: { families?: string[] }
        capabilities?: string[]
        model_info?: Record<string, unknown>
      }
      if (data.capabilities?.includes('vision')) return true
      if (data.details?.families?.some((f) => /clip|mllama/i.test(f))) return true
      if (data.model_info && Object.keys(data.model_info).some((k) => /clip|projector|vision/i.test(k))) return true
    }
  } catch {
    // Ignore network probe failures
  }
  return false
}

function cloneLlmConfig(config: LlmConfig): LlmConfig {
  return {
    ...config,
    codingModel: config.codingModel ? { ...config.codingModel } : undefined,
  }
}

function normalizeCodingModelForRead(raw: unknown): CodingLlmConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const candidate = raw as Partial<CodingLlmConfig>
  const enabled = Boolean(candidate.enabled)
  const rawBaseUrl = typeof candidate.baseUrl === 'string' ? candidate.baseUrl.trim() : ''
  let normalizedBaseUrl = rawBaseUrl
  if (rawBaseUrl) {
    try {
      const parsedUrl = new URL(rawBaseUrl)
      if (['http:', 'https:'].includes(parsedUrl.protocol)) {
        normalizedBaseUrl = parsedUrl.toString().replace(/\/$/, '')
      } else {
        normalizedBaseUrl = ''
      }
    } catch {
      normalizedBaseUrl = ''
    }
  }
  const model = typeof candidate.model === 'string' ? candidate.model.trim() : ''
  const maxConcurrency =
    Number.isInteger(candidate.maxConcurrency) &&
      (candidate.maxConcurrency as number) >= 1 &&
      (candidate.maxConcurrency as number) <= 6
      ? (candidate.maxConcurrency as number)
      : defaultCodingLlmConfig.maxConcurrency
  const maxTokens = normalizeCodingMaxTokens(candidate.maxTokens, DEFAULT_CODING_MAX_TOKENS)
  const enableThinking =
    typeof candidate.enableThinking === 'boolean' ? candidate.enableThinking : false
  const recommendedTemp = getRecommendedTemperatureForThinking(enableThinking)
  const temperature =
    'temperature' in candidate
      ? normalizeOptionalTemperature(candidate.temperature, recommendedTemp)
      : recommendedTemp
  const supportsVision =
    typeof candidate.supportsVision === 'boolean' ? candidate.supportsVision : undefined

  return {
    enabled: enabled && Boolean(normalizedBaseUrl && model),
    baseUrl: normalizedBaseUrl || defaultCodingLlmConfig.baseUrl,
    model,
    maxConcurrency,
    maxTokens,
    temperature,
    enableThinking,
    supportsVision,
  }
}

function normalizeCodingModelForSave(raw: CodingLlmConfig | undefined): CodingLlmConfig | undefined {
  if (!raw) return undefined
  const enabled = Boolean(raw.enabled)
  const rawBaseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  const maxConcurrency = Number.isInteger(raw.maxConcurrency)
    ? Math.min(6, Math.max(1, raw.maxConcurrency))
    : defaultCodingLlmConfig.maxConcurrency
  const maxTokens = normalizeCodingMaxTokens(raw.maxTokens, DEFAULT_CODING_MAX_TOKENS)
  const enableThinking = Boolean(raw.enableThinking)
  const recommendedTemp = getRecommendedTemperatureForThinking(enableThinking)
  const temperature =
    'temperature' in raw
      ? normalizeOptionalTemperature(raw.temperature, recommendedTemp)
      : recommendedTemp
  const supportsVision = typeof raw.supportsVision === 'boolean' ? raw.supportsVision : undefined

  if (enabled) {
    if (!rawBaseUrl) {
      throw new Error('Debes indicar la URL del runtime para el modelo de programación y pruebas unitarias.')
    }
    const url = new URL(rawBaseUrl)
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new Error('La URL del runtime del modelo de programación debe usar HTTP o HTTPS.')
    }
    if (!model) {
      throw new Error('Debes indicar el nombre del modelo LLM/SLM para programación y pruebas unitarias.')
    }
    return {
      enabled: true,
      baseUrl: url.toString().replace(/\/$/, ''),
      model,
      maxConcurrency,
      maxTokens,
      temperature,
      enableThinking,
      supportsVision,
    }
  }

  let normalizedBaseUrl = defaultCodingLlmConfig.baseUrl
  if (rawBaseUrl) {
    try {
      const url = new URL(rawBaseUrl)
      if (['http:', 'https:'].includes(url.protocol)) {
        normalizedBaseUrl = url.toString().replace(/\/$/, '')
      }
    } catch {
      normalizedBaseUrl = defaultCodingLlmConfig.baseUrl
    }
  }

  return {
    enabled: false,
    baseUrl: normalizedBaseUrl,
    model,
    maxConcurrency,
    maxTokens,
    temperature,
    enableThinking,
    supportsVision,
  }
}

let workerConfigOverride: LlmConfig | undefined
/**
 * Retiene en memoria RAM únicamente la API Key del modelo principal durante la sesión activa.
 * Nunca se persiste en localStorage, sessionStorage ni IndexedDB.
 */
let sessionPrimaryApiKey: string | undefined

export function hasSessionPrimaryApiKey(): boolean {
  return Boolean(sessionPrimaryApiKey)
}

export function getSessionPrimaryApiKey(): string | undefined {
  return sessionPrimaryApiKey
}

export function setSessionPrimaryApiKey(apiKey?: string): void {
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : ''
  sessionPrimaryApiKey = trimmed || undefined
  if (workerConfigOverride) {
    workerConfigOverride = {
      ...workerConfigOverride,
      apiKey: workerConfigOverride.useApiKey ? sessionPrimaryApiKey : undefined,
    }
  }
}

export function clearSessionPrimaryApiKey(): void {
  sessionPrimaryApiKey = undefined
  if (workerConfigOverride) {
    workerConfigOverride = {
      ...workerConfigOverride,
      apiKey: undefined,
    }
  }
}

/**
 * Restablece únicamente el estado en memoria de sesión (útil para pruebas de recarga limpia).
 */
export function resetInMemoryLlmSessionState(): void {
  workerConfigOverride = undefined
  sessionPrimaryApiKey = undefined
}

export function setWorkerLlmConfig(config: LlmConfig): void {
  const useApiKey = Boolean(config.useApiKey)
  const trimmedApiKey =
    useApiKey && typeof config.apiKey === 'string' && config.apiKey.trim()
      ? config.apiKey.trim()
      : undefined
  sessionPrimaryApiKey = trimmedApiKey
  workerConfigOverride = cloneLlmConfig({
    ...config,
    useApiKey,
    apiKey: trimmedApiKey,
  })
}

export function getLlmConfig(): LlmConfig {
  if (workerConfigOverride) {
    const useApiKey = Boolean(workerConfigOverride.useApiKey)
    return cloneLlmConfig({
      ...workerConfigOverride,
      useApiKey,
      apiKey: useApiKey ? sessionPrimaryApiKey : undefined,
    })
  }
  if (typeof localStorage === 'undefined') return cloneLlmConfig(defaultLlmConfig)
  const saved = localStorage.getItem(STORAGE_KEY)
  if (!saved) return cloneLlmConfig(defaultLlmConfig)
  try {
    const rawParsed = JSON.parse(saved) as Partial<LlmConfig>
    const parsed = { ...defaultLlmConfig, ...rawParsed }
    try {
      parsed.baseUrl = validateLlmBaseUrl(parsed.baseUrl)
    } catch {
      parsed.baseUrl = defaultLlmConfig.baseUrl
    }
    const useApiKey = Boolean(rawParsed.useApiKey)
    parsed.useApiKey = useApiKey
    // Nunca leer apiKey desde almacenamiento persistente; únicamente desde memoria de sesión.
    parsed.apiKey = useApiKey ? sessionPrimaryApiKey : undefined
    parsed.enableThinking = typeof rawParsed.enableThinking === 'boolean' ? rawParsed.enableThinking : true
    const primaryTempFallback = getRecommendedTemperatureForThinking(parsed.enableThinking)
    parsed.temperature =
      'temperature' in rawParsed
        ? normalizeOptionalTemperature(rawParsed.temperature, primaryTempFallback)
        : primaryTempFallback
    if (!parsed.maxTokens || parsed.maxTokens < 256) parsed.maxTokens = defaultLlmConfig.maxTokens
    if (!Number.isInteger(parsed.maxTurns) || parsed.maxTurns < 1 || parsed.maxTurns > 50) {
      parsed.maxTurns = defaultLlmConfig.maxTurns
    }
    if (!Number.isInteger(parsed.maxTokenBudget) || parsed.maxTokenBudget < 1024) {
      parsed.maxTokenBudget = defaultLlmConfig.maxTokenBudget
    }
    if (!Number.isInteger(parsed.maxDepth) || parsed.maxDepth < 1 || parsed.maxDepth > 5) {
      parsed.maxDepth = defaultLlmConfig.maxDepth
    }
    if (!Number.isInteger(parsed.maxConcurrency) || parsed.maxConcurrency < 1 || parsed.maxConcurrency > 6) {
      parsed.maxConcurrency = defaultLlmConfig.maxConcurrency
    }
    if (parsed.fsWriteMode !== FsWriteMode.AUTO && parsed.fsWriteMode !== FsWriteMode.CONFIRM) {
      parsed.fsWriteMode = FsWriteMode.CONFIRM
    }
    if (typeof parsed.systemPrompt !== 'string' || !parsed.systemPrompt.trim()) {
      parsed.systemPrompt = defaultSystemPrompt
    }
    parsed.renderThinking = typeof parsed.renderThinking === 'boolean' ? parsed.renderThinking : false
    parsed.supportsVision = typeof parsed.supportsVision === 'boolean' ? parsed.supportsVision : undefined
    parsed.stableToolCatalog = typeof parsed.stableToolCatalog === 'boolean' ? parsed.stableToolCatalog : false
    parsed.codingModel = normalizeCodingModelForRead(parsed.codingModel)
    return parsed
  } catch {
    return cloneLlmConfig(defaultLlmConfig)
  }
}

export function saveLlmConfig(config: LlmConfig): LlmConfig {
  const normalizedBaseUrl = validateLlmBaseUrl(config.baseUrl)
  if (!config.model.trim()) {
    throw new Error('Debes indicar el nombre del modelo LLM/SLM.')
  }
  const useApiKey = Boolean(config.useApiKey)
  const trimmedApiKey =
    useApiKey && typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
  if (useApiKey && !trimmedApiKey) {
    throw new Error('Debes introducir una API Key para esta sesión o desactivar la opción de API Key.')
  }
  const enableThinking = typeof config.enableThinking === 'boolean' ? config.enableThinking : true
  const primaryTempFallback = getRecommendedTemperatureForThinking(enableThinking)
  const temperature =
    'temperature' in config
      ? normalizeOptionalTemperature(config.temperature, primaryTempFallback)
      : primaryTempFallback
  const normalizedCodingModel = normalizeCodingModelForSave(config.codingModel)
  sessionPrimaryApiKey = useApiKey ? trimmedApiKey : undefined
  const normalized: LlmConfig = {
    baseUrl: normalizedBaseUrl,
    model: config.model.trim(),
    useApiKey,
    apiKey: sessionPrimaryApiKey,
    temperature,
    maxTokens: Number.isInteger(config.maxTokens) ? Math.max(256, config.maxTokens) : 32768,
    maxTurns: Number.isInteger(config.maxTurns) ? Math.min(50, Math.max(1, config.maxTurns)) : 12,
    maxTokenBudget: Number.isInteger(config.maxTokenBudget)
      ? Math.max(1024, config.maxTokenBudget)
      : 64000,
    maxDepth: Number.isInteger(config.maxDepth) ? Math.min(5, Math.max(1, config.maxDepth)) : 3,
    maxConcurrency: Number.isInteger(config.maxConcurrency)
      ? Math.min(6, Math.max(1, config.maxConcurrency))
      : 2,
    fsWriteMode: config.fsWriteMode === FsWriteMode.AUTO ? FsWriteMode.AUTO : FsWriteMode.CONFIRM,
    systemPrompt: config.systemPrompt?.trim() ? config.systemPrompt.trim() : defaultSystemPrompt,
    enableThinking,
    renderThinking: Boolean(config.renderThinking),
    supportsVision: typeof config.supportsVision === 'boolean' ? config.supportsVision : undefined,
    stableToolCatalog: Boolean(config.stableToolCatalog),
    codingModel: normalizedCodingModel,
  }
  workerConfigOverride = cloneLlmConfig(normalized)
  if (typeof localStorage !== 'undefined') {
    const { apiKey: _discardedApiKey, ...persistedConfig } = normalized
    const serializedForStorage = {
      ...persistedConfig,
      temperature: normalized.temperature ?? null,
      codingModel: normalized.codingModel
        ? {
            ...normalized.codingModel,
            temperature: normalized.codingModel.temperature ?? null,
          }
        : undefined,
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(serializedForStorage))
  }
  return cloneLlmConfig(normalized)
}

export async function testLlmConnection(
  config: Pick<LlmConfig, 'baseUrl'> & Partial<Pick<LlmConfig, 'useApiKey' | 'apiKey'>>,
): Promise<{
  data?: Array<{ id: string }>
}> {
  const normalizedBaseUrl = validateLlmBaseUrl(config.baseUrl)
  const useApiKey = config.useApiKey
  const trimmedApiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
  if (useApiKey === true && !trimmedApiKey) {
    throw new Error('Debes introducir una API Key para probar la conexión con este endpoint.')
  }
  const shouldSendBearer =
    useApiKey === false ? false : Boolean(trimmedApiKey)
  const requestInit: RequestInit | undefined = shouldSendBearer
    ? { headers: { Authorization: `Bearer ${trimmedApiKey}` } }
    : undefined
  const response = await fetch(`${normalizedBaseUrl}/models`, requestInit)
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `El runtime LLM respondió ${response.status} (acceso no autorizado: verifica tu API Key).`,
      )
    }
    throw new Error(`El runtime LLM respondió ${response.status}.`)
  }
  return response.json() as Promise<{ data?: Array<{ id: string }> }>
}
