import { trace } from '../../../diagnostics'
import {
  getActiveWorkspacePath,
  readWorkspaceFile,
  sanitizeWorkspacePath,
  writeWorkspaceFileDirect,
} from '../../../fs/workspace-fs'
import { executeFileSystemTool, getFileSystemToolSpecs } from '../../../fs/fs-tools'
import {
  executeBrowserSandbox,
  executeSandboxedJs,
  extractCleanSourceCode,
  getSandboxToolSpec,
  isValidSourceCodeForPath,
} from '../../../sandbox/code-runner'
import {
  AgentScopeStorage,
  getPersistentEngram,
  retrieveEngramMemoryContext,
  saveEpisodicTurnMemory,
  type AgentSkillName,
  type ScopeTaskDefinition,
} from '../../../memory/engram-memory'
import { executeWebGuidanceTool, getWebGuidanceToolSpecs } from '../../../memory/web-guidance-manager'
import {
  getConcurrencyGateForProfile,
  procesarNodoScope,
  streamChatCompletion,
  type ChatMessage,
  type MessageContent,
  type OpenAiToolSpec,
  type ParsedToolCall,
} from '../../../llm/llm-client'
import {
  getLlmConfig,
  isCodingOperation,
  resolveEffectiveLlmConfig,
  type LlmModelProfile,
} from '../../../llm/llm-config'
import { getSessionCallbacks } from '../../agent-graph'
import { appendSessionMessage, getSavedWorkspaceHandle, getSessionById } from '../../../memory/app-db'
import {
  callMcpTool,
  findCliExecutionTool,
  getMcpToolsForRole,
  isAbsoluteOsPath,
  isContext7Available,
  isTetherAvailable,
  ROLE_CAPABILITY_MATRIX,
} from '../../../mcp/mcp-client'
import { FsWriteMode } from '../../../enums'
import { getAllMasterToolSpecs, RuntimeSkillLoader } from '../../skills/runtime-loader'
import type { AssembledPhaseContext, GeneratedComponentFile, SdlcPhase } from '../../sdlc-state'
import { getRoleGuardrailPolicy, validateLlmOutputForRole } from '../guardrails'
import {
  ComponentSubagentPool,
  SUB_AGENT_TOOL_NAME,
  SUB_AGENT_WORKING_TOOL_NAME,
  type SubagentEnrichmentContext,
  type SubagentFileTaskInput,
} from './subagent-file-worker'
import {
  FINALIZE_COMPONENT_SPEC_TOOL_NAME,
  FINALIZE_FIX_SPEC_TOOL_NAME,
  PATCH_COMPONENT_SPEC_TOOL_NAME,
  SUBMIT_COMPONENT_SPEC_TOOL_NAME,
  SUBMIT_FIX_SPEC_TOOL_NAME,
  UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME,
  UPSERT_FIX_FILE_PATCH_TOOL_NAME,
  parseComponentFixSpec,
  parseComponentTechnicalSpec,
} from '../contracts/technical-spec-schema'
import {
  SUBMIT_PHASE1_PLAN_TOOL_NAME,
  parsePhase1SolutionPlan,
  validatePhase1SolutionPlan,
} from '../contracts/phase1-plan-schema'

export const ITERATIVE_QUERY_TOOLS = new Set([
  'search_web_guidance',
  'read_web_guidance_doc',
  'engram_search',
  'memory_search',
  'memory_get',
  'fs_read_file',
  'fs_list_dir',
  'fs_list_files',
  'fs_search',
  'plan_and_delegate_tasks',
  'delegate_subagent_scope',
  PATCH_COMPONENT_SPEC_TOOL_NAME,
  UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME,
  UPSERT_FIX_FILE_PATCH_TOOL_NAME,
  SUB_AGENT_TOOL_NAME,
  SUB_AGENT_WORKING_TOOL_NAME,
])

/**
 * Herramientas terminales de dictamen o entrega de contrato JSON estructurado cuya invocación
 * válida ya entrega el artefacto completo y NO debe disparar una segunda llamada
 * de síntesis extensa (`_final_synth`).
 */
export const TERMINAL_DECISION_TOOLS = new Set([
  'approve_design',
  'reject_with_redesign',
  SUBMIT_PHASE1_PLAN_TOOL_NAME,
  SUBMIT_COMPONENT_SPEC_TOOL_NAME,
  FINALIZE_COMPONENT_SPEC_TOOL_NAME,
  SUBMIT_FIX_SPEC_TOOL_NAME,
  FINALIZE_FIX_SPEC_TOOL_NAME,
])

let globalRequireLiveLlm = false

export function setRequireLiveLlm(enabled: boolean): void {
  globalRequireLiveLlm = enabled
}

export function getRequireLiveLlm(): boolean {
  return globalRequireLiveLlm
}

export interface SubagentComponentDeliverable {
  taskId: string
  targetPath: string
  code: string
  testCode: string
  summary: string
}

export const PHASE_DEFAULT_ROLE_MAP: Partial<Record<SdlcPhase, string>> = {
  '0_DISCOVERY_RIGOR': 'ProjectRigor_Interviewer',
  '1_STRATEGY_AND_PLAN': 'GovernanceProject_Planner',
  '2_TECHNICAL_DESIGN_GATE': 'ComponentTechnical_Designer',
  '1_5_PROJECT_SCAFFOLDING': 'Project_Scaffolder',
  '3_COMPONENT_CONSTRUCTION': 'QA_Tester_Builder',
  '4_E2E_BUSINESS_AUDIT': 'E2EAutomation_Runner',
  '5_STRATEGIC_RESILIENCE': 'RootCause_Analyzer',
  '6_DOCUMENTATION_PROJECTION': 'ProjectProgress_Projector',
}

export function inferRoleIdForPhase(phaseName: string, sdlcPhase?: SdlcPhase, explicitRoleId?: string): string {
  if (explicitRoleId) return explicitRoleId
  for (const profile of ROLE_CAPABILITY_MATRIX) {
    if (phaseName.includes(profile.roleId)) {
      return profile.roleId
    }
  }
  const skillBracket = phaseName.match(/\[Skill:\s*([^\]]+)\]/i)
  if (skillBracket?.[1]) {
    const matched = ROLE_CAPABILITY_MATRIX.find(
      (r) =>
        r.roleId.toLowerCase() === skillBracket[1].trim().toLowerCase() ||
        r.description.toLowerCase().includes(skillBracket[1].trim().toLowerCase()),
    )
    if (matched) return matched.roleId
  }
  if (sdlcPhase && PHASE_DEFAULT_ROLE_MAP[sdlcPhase]) {
    return PHASE_DEFAULT_ROLE_MAP[sdlcPhase]!
  }
  return 'skill_general'
}

const TOOL_OUTPUT_COMPACTION_THRESHOLD = 1600

function isTetherToolName(name: string): boolean {
  return name.toLowerCase().includes('tether')
}

function isContext7ToolName(name: string): boolean {
  const lower = name.toLowerCase()
  return (
    lower.includes('context7') ||
    lower === 'resolve-library-id' ||
    lower === 'query-docs' ||
    lower === 'resolve_library_id' ||
    lower === 'query_docs'
  )
}

const PURE_READ_QUERY_TOOLS = new Set([
  'fs_read_file',
  'fs_list_dir',
  'fs_list_files',
  'engram_search',
  'memory_search',
  'search_web_guidance',
  'read_web_guidance_doc',
])

function isDeduplicableReadQueryTool(name: string): boolean {
  return PURE_READ_QUERY_TOOLS.has(name) || isContext7ToolName(name)
}

function canonicalizeForFingerprint(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeForFingerprint)
  }
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    sorted[key] = canonicalizeForFingerprint((value as Record<string, unknown>)[key])
  }
  return sorted
}

/**
 * Calcula una huella canónica y determinista (100 % agnóstica de tecnología) para una
 * invocación de herramienta, usada por el corta-bucles para bloquear repeticiones idénticas.
 */
export function computeToolCallFingerprint(
  toolName: string,
  args: Record<string, unknown> | undefined,
  rawArgs?: string,
): string {
  try {
    const canonical = canonicalizeForFingerprint(args ?? {})
    const serialized = JSON.stringify(canonical)
    if (serialized && serialized !== '{}') {
      return `${toolName}::${serialized}`
    }
  } catch {
    // Fallback a rawArgs si existiese algún valor no serializable
  }
  const trimmedRaw = (rawArgs || '').trim()
  return `${toolName}::${trimmedRaw || '{}'}`
}

function stripRoleMcpPromptSupplement(prompt: string): string {
  if (!prompt.includes('[CAPACIDADES MCP ASIGNADAS DINÁMICAMENTE A TU ROL]')) {
    return prompt
  }
  return prompt
    .replace(
      /\n*\[CAPACIDADES MCP ASIGNADAS DINÁMICAMENTE A TU ROL\][\s\S]*?(?=\n\n---\n\n|\n\n\[HERRAMIENTAS AUTORIZADAS|$)/g,
      '',
    )
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Ordena determinísticamente las herramientas por nombre y garantiza que las integraciones
 * basadas en configuración (Tether y Context7) solo se incluyan si están configuradas y validadas.
 */
export function buildDeterministicValidatedTools(params: {
  baseTools: OpenAiToolSpec[]
  roleMcpSpecs: OpenAiToolSpec[]
  allValidatedMcpSpecs: OpenAiToolSpec[]
  tetherValidated: boolean
  context7Validated: boolean
  stableToolCatalog: boolean
}): {
  publishedTools: OpenAiToolSpec[]
  allowedRoleToolNames: Set<string>
} {
  const filterByValidation = (spec: OpenAiToolSpec): boolean => {
    const name = spec.function.name
    if (isTetherToolName(name) && !params.tetherValidated) return false
    if (isContext7ToolName(name) && !params.context7Validated) return false
    return true
  }

  const roleMap = new Map<string, OpenAiToolSpec>()
  for (const spec of [...params.baseTools, ...params.roleMcpSpecs]) {
    if (!filterByValidation(spec)) continue
    if (!roleMap.has(spec.function.name)) {
      roleMap.set(spec.function.name, spec)
    }
  }
  const allowedRoleToolNames = new Set(roleMap.keys())

  if (!params.stableToolCatalog) {
    const sorted = Array.from(roleMap.values()).sort((a, b) =>
      a.function.name.localeCompare(b.function.name),
    )
    return { publishedTools: sorted, allowedRoleToolNames }
  }

  // Modo catálogo estable: incluye catálogo maestro nativo + todas las herramientas MCP validadas,
  // ordenadas determinísticamente; la restricción de rol se aplica en el Prólogo y en runtime.
  const catalogMap = new Map<string, OpenAiToolSpec>()
  for (const spec of getAllMasterToolSpecs().values()) {
    if (!filterByValidation(spec)) continue
    if (!catalogMap.has(spec.function.name)) {
      catalogMap.set(spec.function.name, spec)
    }
  }
  for (const spec of [...params.baseTools, ...params.allValidatedMcpSpecs]) {
    if (!filterByValidation(spec)) continue
    if (!catalogMap.has(spec.function.name)) {
      catalogMap.set(spec.function.name, spec)
    }
  }

  const sortedCatalog = Array.from(catalogMap.values()).sort((a, b) =>
    a.function.name.localeCompare(b.function.name),
  )
  return { publishedTools: sortedCatalog, allowedRoleToolNames }
}

/**
 * Compacta resultados de herramientas masivos de iteraciones antiguas (<= currentIteration - 2)
 * dentro del mismo turno para evitar saturación de ventana manteniendo intactas las 2 más recientes.
 */
export function compactStaleToolOutputsInConversation(
  conversationMessages: ChatMessage[],
  toolMsgIterations: Map<number, number>,
  currentIteration: number,
  thresholdChars = TOOL_OUTPUT_COMPACTION_THRESHOLD,
): number {
  if (currentIteration < 2) return 0
  let compactedCount = 0
  for (let i = 0; i < conversationMessages.length; i++) {
    const msg = conversationMessages[i]
    const msgIter = toolMsgIterations.get(i)
    if (msgIter === undefined || msgIter > currentIteration - 2) continue

    // Compactar también argumentos masivos de tool_calls antiguos del asistente (ej. envíos JSON
    // rechazados de iteraciones pasadas) para evitar desbordar el límite de contexto.
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      let modifiedAssistant = false
      const nextCalls = msg.tool_calls.map((tc) => {
        const argStr = tc.function?.arguments || ''
        if (argStr.length > 4000 && !argStr.includes('"_compacted_prev_turn"')) {
          modifiedAssistant = true
          compactedCount++
          return {
            ...tc,
            function: {
              ...tc.function,
              arguments: JSON.stringify({
                _compacted_prev_turn: true,
                tool: tc.function.name,
                originalChars: argStr.length,
                note: 'Argumentos extensos de iteración anterior compactados para preservar ventana de contexto.',
              }),
            },
          }
        }
        return tc
      })
      if (modifiedAssistant) {
        conversationMessages[i] = { ...msg, tool_calls: nextCalls }
      }
      continue
    }

    if (msg.role !== 'tool' || typeof msg.content !== 'string') continue
    if (msg.content.length <= thresholdChars) continue
    if (msg.content.startsWith('[Salida compactada de ')) continue

    const preview = msg.content.slice(0, 280).replace(/\s+/g, ' ').trim()
    conversationMessages[i] = {
      ...msg,
      content: `[Salida compactada de "${msg.name || 'tool'}" (iteración ${msgIter + 1}, ${msg.content.length} chars): "${preview}..." — Si necesitas volver a inspeccionar el contenido completo, invoca nuevamente "${msg.name || 'tool'}".]`,
    }
    compactedCount++
  }
  return compactedCount
}

export async function streamLlmPhase(params: {
  sessionId: number | undefined
  phaseName: string
  sdlcPhase?: SdlcPhase
  roleId?: string
  workspacePath?: string
  projectRootDir?: string
  projectId?: string
  systemPrompt: string
  userPrompt: string
  /** Contexto estructurado cache-first (MESSAGE 0 inmutable + MESSAGE 1 efímero). Cuando se pasa, prevalece y bloquea mutaciones al systemPrompt. */
  assembledContext?: AssembledPhaseContext
  /** Activa modo catálogo estable de herramientas (nativas + MCP validadas) con guardrail de rol en runtime. */
  stableToolCatalog?: boolean
  /** Perfil de modelo explícito (`primary` o `coding`). Si se omite, se infiere automáticamente del rol/fase. */
  modelProfile?: LlmModelProfile
  images?: Array<{ dataUrl: string; mimeType?: string; detail?: string }>
  tools?: OpenAiToolSpec[]
  /**
   * Controla si deben inyectarse las herramientas y suplemento MCP del rol activo.
   * Por defecto es `false` cuando el llamante pasa explícitamente `tools: []`, y `true` en caso contrario.
   */
  includeRoleMcp?: boolean
  toolChoice?: 'auto' | 'required' | 'none'
  maxToolIterations?: number
  /**
   * Tope duro de iteraciones adicionales concedidas in-loop cuando el modelo demuestra progreso
   * verificable (reducción estricta de errores de validación o guardado incremental de ficheros/parches).
   * Por defecto es `4`.
   */
  maxProgressBonusIterations?: number
  /**
   * Límite de rondas consecutivas con errores de validación distintos (sin guardar ficheros)
   * antes de cortar el intento. Por defecto es `6` con entrega incremental (`customToolHandler`)
   * y `3` en el resto de fases; las repeticiones idénticas bloqueadas siguen cortándose rápido.
   */
  maxConsecutiveValidationErrors?: number
  /** Permite iteraciones sin límite artificial para rondas con progreso de `sub_agent` / `sub_agent_working` (Fase 2 y Fase 5). */
  unlimitedSubagentIterations?: boolean
  /** Exige que se ejecute al menos un `sub_agent` antes de cerrar el turno; inyecta recordatorio automático si el modelo agota lecturas o cierra solo con prosa. */
  requireSubagentExecution?: boolean
  /**
   * Herramienta terminal obligatoria de contrato JSON (ej. `submit_component_spec` o `submit_fix_spec`).
   * Permite usar herramientas de consulta/investigación durante `maxToolIterations` (Context7, web_guidance,
   * engram_search, fs_read_file) y, si se agotan sin invocar esta herramienta, ejecuta automáticamente
   * 1 ronda final acotada exclusivamente a dicha herramienta en lugar de caer a `_final_synth` en Markdown.
   */
  requiredTerminalToolName?: string
  /**
   * Conjunto equivalente de herramientas terminales que satisfacen el cierre del contrato JSON
   * (ej. `submit_component_spec` O `finalize_component_spec` en entrega incremental).
   */
  acceptedTerminalToolNames?: string[]
  /**
   * Límite opcional de rondas puras de exploración (sin invocar aún herramientas de staging/entrega
   * de contrato) antes de forzar la transición de entrega, manteniendo `maxToolIterations` amplio
   * para permitir entregas incrementales de múltiples ficheros.
   */
  maxExplorationIterations?: number
  /**
   * Manejador personalizado opcional para herramientas con estado del turno (ej. staging incremental
   * `upsert_component_file_spec` y cierre `finalize_component_spec`).
   */
  customToolHandler?: (
    toolName: string,
    args: Record<string, unknown>,
  ) =>
    | Promise<{
        output: string
        isIterative?: boolean
        acceptedTerminal?: boolean
        validationErrorCount?: number
        compactAssistantArgsSummary?: Record<string, unknown>
      } | null>
    | {
        output: string
        isIterative?: boolean
        acceptedTerminal?: boolean
        validationErrorCount?: number
        compactAssistantArgsSummary?: Record<string, unknown>
      }
    | null
  /**
   * Hook opcional invocado in-loop cuando se agotan las rondas puras de exploración (`maxExplorationIterations`).
   * Si devuelve `{ tools, prompt }`, el bucle NO se corta: restringe las herramientas activas a las devueltas
   * (ej. `upsert_component_file_spec` + `finalize_component_spec`), inyecta el recordatorio y continúa iterando
   * para permitir la entrega incremental completa en lotes pequeños.
   */
  onExplorationBudgetReached?: (
    publishedTools: OpenAiToolSpec[],
  ) => { tools: OpenAiToolSpec[]; prompt: string } | null
  /**
   * Hook opcional para personalizar las herramientas y el prompt de la ronda final de transición
   * de contrato cuando ya existen ficheros parcialmente registrados en borrador.
   */
  resolveFinalContractTransitionTools?: (
    publishedTools: OpenAiToolSpec[],
  ) => { tools: OpenAiToolSpec[]; prompt: string } | null
  /**
   * Validador unificado opcional para herramientas terminales de contrato JSON (ej. Zod + Auto-completado + Nivel 1).
   * Cuando se suministra, se ejecuta directamente dentro del bucle de herramientas para evitar la asimetría
   * de devolver `"accepted"` en Zod y rechazar después en Nivel 1 descartando el turno completo.
   */
  validateTerminalToolArgs?: (
    toolName: string,
    args: Record<string, unknown>,
  ) => { ok: true; summary?: Record<string, unknown> } | { ok: false; errors: string[] }
  /** Contexto de enriquecimiento automático que la tool `sub_agent` inyecta (reglas [S5], lecciones aprendidas, projectRootDir, timeout). */
  subagentEnrichment?: SubagentEnrichmentContext
  requireLiveLlm?: boolean
  defaultFallback: () => { content: string; thought?: string }
}): Promise<{
  content: string
  thought?: string
  toolCalls: ParsedToolCall[]
  subagentDeliverables: SubagentComponentDeliverable[]
  subagentFiles?: GeneratedComponentFile[]
  subagentTaskSpecsByPath?: Record<string, SubagentFileTaskInput>
  subagentSummaryLines?: string[]
  subagentPartialSpecPaths?: string[]
  subagentExecutionLogPaths?: string[]
  usedFallback?: boolean
  tokenUsage: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }
}> {
  const { sessionId, phaseName, sdlcPhase, assembledContext, defaultFallback } = params
  const systemPrompt = assembledContext ? assembledContext.systemPrompt : params.systemPrompt
  let userPrompt = assembledContext ? assembledContext.userPrompt : params.userPrompt
  const callbacks = sessionId ? getSessionCallbacks(sessionId) : undefined
  const config = getLlmConfig()
  const maxIterationsHardCap = params.customToolHandler ? 32 : 24
  const maxToolIterations = Math.min(maxIterationsHardCap, Math.max(1, params.maxToolIterations ?? 4))
  const mustUseLiveLlm = Boolean(
    params.requireLiveLlm ?? callbacks?.requireLiveLlm ?? globalRequireLiveLlm,
  )
  const useStableToolCatalog = Boolean(params.stableToolCatalog ?? config.stableToolCatalog)

  let effectiveWs = (params.workspacePath || '').trim()
  if ((!effectiveWs || !isAbsoluteOsPath(effectiveWs)) && sessionId) {
    const session = await getSessionById(sessionId).catch(() => null)
    if (session?.workspacePath && isAbsoluteOsPath(session.workspacePath)) {
      effectiveWs = session.workspacePath.trim()
    }
  }
  if (!effectiveWs || !isAbsoluteOsPath(effectiveWs)) {
    const activeWs = (getActiveWorkspacePath() || '').trim()
    if (activeWs && isAbsoluteOsPath(activeWs)) {
      effectiveWs = activeWs
    }
  }
  if (!effectiveWs || !isAbsoluteOsPath(effectiveWs)) {
    const saved = await getSavedWorkspaceHandle().catch(() => null)
    if (saved?.path && isAbsoluteOsPath(saved.path)) {
      effectiveWs = saved.path.trim()
    }
  }

  const effectiveRoleId = inferRoleIdForPhase(phaseName, sdlcPhase, params.roleId)
  const requestedModelProfile: LlmModelProfile =
    params.modelProfile ??
    (isCodingOperation({ roleId: effectiveRoleId, sdlcPhase }) ? 'coding' : 'primary')
  const effectiveLlm = resolveEffectiveLlmConfig(requestedModelProfile, config)
  const mcpAuthContext = {
    agentId: sessionId ? `localloop-session-${sessionId}` : 'localloop-sdlc-agent',
    agentName: `LocalLoop (${effectiveRoleId})`,
    workspace: effectiveWs,
    sessionId: sessionId ? String(sessionId) : undefined,
    onAuthStatus: (msg: string) => {
      if (callbacks && sessionId) {
        callbacks.onThinking?.({
          sessionId,
          thought: msg,
          phase: 'thinking',
          sdlcPhase,
        })
      }
    },
  }
  const mcpReport = await RuntimeSkillLoader.syncMcpCapabilities({
    authContext: mcpAuthContext,
  })
  const includeRoleMcp =
    params.includeRoleMcp ?? !(params.tools !== undefined && params.tools.length === 0)
  const roleMcp = includeRoleMcp
    ? getMcpToolsForRole(effectiveRoleId)
    : { specs: [], tools: [], promptSupplement: '' }
  const tetherValidated = isTetherAvailable(mcpReport)
  const context7Validated = isContext7Available(mcpReport)

  const defaultTools: OpenAiToolSpec[] = [
    ...getFileSystemToolSpecs().filter((s) => s.function.name !== 'fs_search'),
    getSandboxToolSpec(),
    ...getWebGuidanceToolSpecs(),
    ...(getAllMasterToolSpecs().has('engram_search') ? [getAllMasterToolSpecs().get('engram_search')!] : []),
  ]
  const rawBaseTools = params.tools ? [...params.tools] : [...defaultTools]
  const baseTools = includeRoleMcp
    ? rawBaseTools
    : rawBaseTools.filter(
        (spec) =>
          !spec.function.name.startsWith('mcp_') &&
          !mcpReport.registry.has(spec.function.name) &&
          !isContext7ToolName(spec.function.name) &&
          !isTetherToolName(spec.function.name),
      )

  const { publishedTools, allowedRoleToolNames } = buildDeterministicValidatedTools({
    baseTools,
    roleMcpSpecs: roleMcp.specs,
    allValidatedMcpSpecs: mcpReport.allSpecs,
    tetherValidated,
    context7Validated,
    stableToolCatalog: useStableToolCatalog,
  })

  if (assembledContext?.allowedToolNames) {
    for (const mcpSpec of roleMcp.specs) {
      allowedRoleToolNames.add(mcpSpec.function.name)
    }
  }

  let enrichedSystemPrompt = systemPrompt
  if (!includeRoleMcp) {
    userPrompt = stripRoleMcpPromptSupplement(userPrompt)
    if (!assembledContext) {
      enrichedSystemPrompt = stripRoleMcpPromptSupplement(enrichedSystemPrompt)
    }
  }
  if (assembledContext) {
    // MODO CACHE-FIRST: MESSAGE 0 (`enrichedSystemPrompt`) permanece 100% INMUTABLE.
    // Si tras syncMcpCapabilities aparecen capacidades MCP validadas no presentes aún en [U1],
    // se inyectan exclusivamente en el bloque efímero [U1] de MESSAGE 1 (userPrompt).
    if (
      roleMcp.promptSupplement &&
      !userPrompt.includes('[CAPACIDADES MCP ASIGNADAS DINÁMICAMENTE A TU ROL]')
    ) {
      const dividerIdx = userPrompt.indexOf('\n\n---\n\n')
      if (dividerIdx !== -1) {
        userPrompt =
          `${userPrompt.slice(0, dividerIdx)}\n${roleMcp.promptSupplement.trim()}${userPrompt.slice(dividerIdx)}`
      } else {
        userPrompt = `${roleMcp.promptSupplement.trim()}\n\n${userPrompt}`
      }
    }
    if (
      useStableToolCatalog &&
      !userPrompt.includes('[HERRAMIENTAS AUTORIZADAS PARA TU ROL EN ESTA FASE]') &&
      allowedRoleToolNames.size > 0
    ) {
      const allowedNotice = `[HERRAMIENTAS AUTORIZADAS PARA TU ROL EN ESTA FASE]: ${Array.from(allowedRoleToolNames).sort().join(', ')}. No invoques herramientas fuera de esta lista.`
      const dividerIdx = userPrompt.indexOf('\n\n---\n\n')
      if (dividerIdx !== -1) {
        userPrompt = `${userPrompt.slice(0, dividerIdx)}\n\n${allowedNotice}${userPrompt.slice(dividerIdx)}`
      } else {
        userPrompt = `${allowedNotice}\n\n${userPrompt}`
      }
    }
  } else {
    // Modo retrocompatible para invocaciones directas heredadas sin AssembledPhaseContext
    if (
      roleMcp.promptSupplement &&
      !enrichedSystemPrompt.includes('[CAPACIDADES MCP ASIGNADAS DINÁMICAMENTE A TU ROL]')
    ) {
      enrichedSystemPrompt += roleMcp.promptSupplement
    }
    if (sessionId) {
      try {
        const memoryContext = await retrieveEngramMemoryContext({
          query: `${phaseName} ${userPrompt}`.slice(0, 100),
          project: `session-${sessionId}`,
          limit: 3,
        })
        if (memoryContext) {
          enrichedSystemPrompt += memoryContext
        }
      } catch {
        // Ignorar fallo de búsqueda en memoria
      }
    }
  }

  trace(
    `[SDLCGraph] Invocando LLM (${effectiveLlm.model}${effectiveLlm.usesDedicatedCodingModel ? ' [coding]' : ''}) en ${effectiveLlm.baseUrl} para: ${phaseName} con ${publishedTools.length} herramientas publicadas: ${publishedTools.map((t) => t.function.name).join(', ')}`,
  )

  if (callbacks && sessionId) {
    callbacks.onThinking?.({
      sessionId,
      thought: `Consultando modelo LLM ${effectiveLlm.model} (${effectiveLlm.baseUrl}) con herramientas [${publishedTools.map((t) => t.function.name).join(', ')}] para ${phaseName}...`,
      phase: 'thinking',
      sdlcPhase,
    })
  }

  let accumulatedContent = ''
  const completedIterationContents: string[] = []
  let accumulatedThought = ''
  let totalPhasePromptTokens = 0
  let totalPhaseCompletionTokens = 0
  const allExecutedToolCalls: ParsedToolCall[] = []
  const acceptedTerminalTools = new Set<string>()
  const subagentDeliverables: SubagentComponentDeliverable[] = []
  const collectedSubagentSummaryLines: string[] = []
  let subagentPool: ComponentSubagentPool | null = null
  const getActiveSubagentPool = (): ComponentSubagentPool | null => subagentPool

  const ensureSubagentPool = (): ComponentSubagentPool => {
    if (!subagentPool) {
      subagentPool = new ComponentSubagentPool({
        ...(params.subagentEnrichment || {}),
        sessionId: params.subagentEnrichment?.sessionId ?? sessionId,
        projectRootDir: params.subagentEnrichment?.projectRootDir ?? params.projectRootDir,
        projectId: params.subagentEnrichment?.projectId ?? params.projectId,
        signal: params.subagentEnrichment?.signal ?? callbacks?.signal,
        onStatusLine: (line, job) => {
          collectedSubagentSummaryLines.push(line)
          params.subagentEnrichment?.onStatusLine?.(line, job)
          if (callbacks && sessionId) {
            callbacks.onThinking?.({
              sessionId,
              thought: line,
              phase: 'executing_tools',
              activeTool: SUB_AGENT_TOOL_NAME,
              sdlcPhase,
            })
          }
        },
      })
    }
    return subagentPool
  }

  const appendAccumulatedThought = (rawThought: string): void => {
    const trimmed = rawThought.trim()
    if (!trimmed) return
    accumulatedThought = accumulatedThought
      ? (accumulatedThought.includes(trimmed)
          ? accumulatedThought
          : `${accumulatedThought}\n\n${trimmed}`)
      : trimmed
  }

  try {
    const allowImagesForTurn =
      !effectiveLlm.usesDedicatedCodingModel &&
      Boolean(params.images && params.images.length > 0)
    const userContent: MessageContent =
      allowImagesForTurn && params.images
        ? [
          { type: 'text', text: userPrompt },
          ...params.images.map((img) => ({
            type: 'image_url' as const,
            image_url: { url: img.dataUrl, detail: img.detail ?? 'auto' },
          })),
        ]
        : userPrompt

    const conversationMessages: ChatMessage[] = [
      { role: 'system', content: enrichedSystemPrompt },
      { role: 'user', content: userContent },
    ]
    const promptCacheKey = assembledContext?.breakdown.systemPrefixFingerprint
    const phaseRequestTimeoutMs = effectiveLlm.maxConcurrency > 1 ? 90_000 : 60_000
    const toolMsgIterations = new Map<number, number>()
    const writtenFileSignatures = new Set<string>()
    let finishedWithToolCalls = false
    const allowUnlimitedSubagents = Boolean(params.unlimitedSubagentIterations)
    const enforceSubagentExecution =
      Boolean(params.requireSubagentExecution) &&
      publishedTools.some((t) => t.function.name === SUB_AGENT_TOOL_NAME)
    const ABSOLUTE_SUBAGENT_LOOP_CAP = 28
    let nonSubagentIterations = 0
    let postCompletionReadIterations = 0
    let postCompletionCloseNudged = false
    let stallSubagentRounds = 0
    let subagentDispatchNudges = 0
    let subagentFailureRetryNudges = 0
    let explorationBudgetReached = false
    let pureExplorationIterations = 0
    let effectiveMaxToolIterations = maxToolIterations
    const MAX_PROGRESS_BONUS_ITERATIONS = Math.max(
      0,
      params.maxProgressBonusIterations ?? 4,
    )
    let progressBonusIterationsGranted = 0
    let prevRoundValidationErrorCount: number | null = null
    let consecutiveValidationErrors = 0
    let consecutiveBlockedToolRounds = 0
    let consecutiveDuplicateFailedRounds = 0
    const MAX_CONSECUTIVE_VALIDATION_ERRORS = Math.max(
      1,
      params.maxConsecutiveValidationErrors ?? (params.customToolHandler ? 6 : 3),
    )
    const MAX_CONSECUTIVE_BLOCKED_TOOL_ROUNDS = 3
    const MAX_CONSECUTIVE_DUPLICATE_FAILED_ROUNDS = 2
    const maxExplorationIterations = params.maxExplorationIterations
    const acceptedTerminalTargets = new Set<string>(
      [
        ...(params.requiredTerminalToolName ? [params.requiredTerminalToolName] : []),
        ...(params.acceptedTerminalToolNames || []),
      ].filter(Boolean),
    )
    const hasSatisfiedRequiredTerminal = (): boolean => {
      if (acceptedTerminalTargets.size === 0) return false
      for (const name of acceptedTerminalTargets) {
        if (acceptedTerminalTools.has(name)) return true
      }
      return false
    }
    let forceToolChoiceNext: 'auto' | 'required' | undefined
    let lastSubagentProgressSig = ''
    let activeIterationTools: OpenAiToolSpec[] = publishedTools
    let activeAllowedToolNames = new Set<string>(allowedRoleToolNames)
    const executedReadQueryFingerprints = new Map<string, number>()
    const failedContractFingerprints = new Map<string, number>()

    for (
      let iteration = 0;
      allowUnlimitedSubagents
        ? iteration < ABSOLUTE_SUBAGENT_LOOP_CAP && stallSubagentRounds < 6
        : iteration < effectiveMaxToolIterations;
      iteration++
    ) {
      // Compactación deslizante de tool outputs masivos de iteraciones antiguas (>= 2 atrás)
      compactStaleToolOutputsInConversation(conversationMessages, toolMsgIterations, iteration)

      const effectiveToolChoice =
        forceToolChoiceNext ?? (iteration === 0 ? (params.toolChoice ?? 'auto') : 'auto')
      forceToolChoiceNext = undefined

      const response = await streamChatCompletion({
        scopeId: `sdlc_${sessionId || 'test'}_${phaseName.replace(/[^a-zA-Z0-9]/g, '_')}_iter_${iteration + 1}`,
        modelProfile: requestedModelProfile,
        promptCacheKey,
        messages: conversationMessages,
        tools: activeIterationTools,
        toolChoice: effectiveToolChoice,
        signal: callbacks?.signal,
        requestTimeoutMs: phaseRequestTimeoutMs,
      })

      totalPhasePromptTokens += (response.promptTokens || 0)
      totalPhaseCompletionTokens += (response.completionTokens || 0)

      const iterTrimmed = response.contentBuffer.trim()
      if (iterTrimmed.length > 0) {
        const lastSaved = completedIterationContents[completedIterationContents.length - 1]
        if (!lastSaved || (iterTrimmed !== lastSaved && !lastSaved.includes(iterTrimmed))) {
          completedIterationContents.push(iterTrimmed)
        }
        accumulatedContent = completedIterationContents.join('\n\n')
      }
      appendAccumulatedThought(response.thoughtBuffer)

      if (!response.toolCalls || response.toolCalls.length === 0) {
        const currentPool = getActiveSubagentPool()
        const totalDispatched = currentPool ? currentPool.getTotalJobCount() : 0
        if (enforceSubagentExecution && totalDispatched === 0 && subagentDispatchNudges < 2) {
          subagentDispatchNudges++
          if (iterTrimmed.length > 0) {
            conversationMessages.push({ role: 'assistant', content: response.contentBuffer })
          }
          conversationMessages.push({
            role: 'user',
            content: `Has redactado la especificación pero todavía NO has invocado "${SUB_AGENT_TOOL_NAME}" para materializar los ficheros en disco. Invoca AHORA la herramienta "${SUB_AGENT_TOOL_NAME}" por CADA fichero del inventario del diseño (puedes lanzar varias llamadas en paralelo en este mismo turno) y a continuación sincroniza con "${SUB_AGENT_WORKING_TOOL_NAME}" hasta que pending === 0.`,
          })
          forceToolChoiceNext = subagentDispatchNudges >= 2 ? 'required' : 'auto'
          trace('subagent.orchestrator.nudge_missing_dispatch', {
            phaseName,
            iteration: iteration + 1,
            nudge: subagentDispatchNudges,
          })
          continue
        }
        // Si hubo sub-agentes fallidos y todavía no hemos dado una ronda de subsanación al planificador,
        // drenar pendientes y ofrecer 1 oportunidad de re-despacho quirúrgico.
        if (enforceSubagentExecution && currentPool && subagentFailureRetryNudges < 1) {
          const drainedCheck = await currentPool.drainAndCollectFiles()
          if (drainedCheck.failedJobs.length > 0) {
            subagentFailureRetryNudges++
            if (iterTrimmed.length > 0) {
              conversationMessages.push({ role: 'assistant', content: response.contentBuffer })
            }
            const failList = drainedCheck.failedJobs
              .map(
                (fj) =>
                  `- ${[fj.sourcePath, fj.testPath].filter(Boolean).join(' / ') || fj.jobId}: ${fj.error}`,
              )
              .join('\n')
            conversationMessages.push({
              role: 'user',
              content: `Antes de cerrar la tarea, los siguientes sub-agentes finalizaron con error o sin persistir todos sus ficheros:\n${failList}\n\nVuelve a invocar "${SUB_AGENT_TOOL_NAME}" únicamente para subsanar esos ficheros fallidos/faltantes y sincroniza con "${SUB_AGENT_WORKING_TOOL_NAME}" hasta que pending === 0.`,
            })
            trace('subagent.orchestrator.nudge_failed_jobs', {
              phaseName,
              failedCount: drainedCheck.failedJobs.length,
            })
            continue
          }
        }
        finishedWithToolCalls = false
        break
      }

      finishedWithToolCalls = true
      allExecutedToolCalls.push(...response.toolCalls)

      const truncatedToolCallIds = new Set<string>()
      const historyToolCalls = response.toolCalls.map((tc) => {
        const raw = (tc.argumentsRaw || '').trim()
        let safeArguments = JSON.stringify(tc.args || {})
        if (raw) {
          try {
            JSON.parse(raw)
            safeArguments = raw
          } catch {
            truncatedToolCallIds.add(tc.id)
          }
        }
        return {
          id: tc.id,
          type: 'function' as const,
          function: {
            name: tc.name,
            arguments: safeArguments,
          },
        }
      })

      if (truncatedToolCallIds.size > 0) {
        trace('llm.tool_calls.sanitized_truncated_json', {
          phaseName,
          iteration: iteration + 1,
          truncatedCount: truncatedToolCallIds.size,
          finishReason: response.finishReason,
        })
      }

      const assistantMsgIdx =
        conversationMessages.push({
          role: 'assistant',
          content: response.contentBuffer || '',
          tool_calls: historyToolCalls,
        }) - 1
      toolMsgIterations.set(assistantMsgIdx, iteration)

      let hasIterativeQueryTool = false
      let hasNewConstructionWrite = false
      let roundUsedSubagentTools = false
      let roundEnqueuedSubagent = false
      let roundWaitingTimedOut = false
      let roundHadContractTool = false
      let roundHadValidationError = false
      let roundValidationErrorCount = 0
      let roundHadAcceptedStagedFile = false
      let roundHadAnyUnblockedTool = false
      let roundHadBlockedTool = false
      let roundHadDuplicateFailedCall = false

      for (const tc of response.toolCalls) {
        if (
          ITERATIVE_QUERY_TOOLS.has(tc.name) ||
          tc.name.startsWith('mcp_') ||
          mcpReport.registry.has(tc.name)
        ) {
          hasIterativeQueryTool = true
        }
        trace(
          `[SDLCGraph] Ejecutando herramienta invocada por el LLM (iteración ${iteration + 1}/${effectiveMaxToolIterations}): ${tc.name}`,
          tc.args,
        )
        const toolStartTime = Date.now()
        trace('tool.execute.start', {
          toolName: tc.name,
          args: tc.args,
          sdlcPhase,
          iteration: iteration + 1,
        })
        if (callbacks && sessionId) {
          callbacks.onThinking?.({
            sessionId,
            thought: `Ejecutando herramienta ${tc.name} (paso ${iteration + 1}/${effectiveMaxToolIterations})...`,
            phase: 'executing_tools',
            activeTool: tc.name,
            sdlcPhase,
          })
        }

        const tcFingerprint = computeToolCallFingerprint(tc.name, tc.args, tc.argumentsRaw)
        let toolResultOutput = ''
        try {
          if (truncatedToolCallIds.has(tc.id)) {
            hasIterativeQueryTool = true
            roundHadValidationError = true
            const singleFileHint =
              tc.name === UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME
                ? ' Envía únicamente 1 fichero por llamada a upsert_component_file_spec hasta estabilizar.'
                : tc.name === UPSERT_FIX_FILE_PATCH_TOOL_NAME
                  ? ' Envía únicamente 1 fichero por llamada a upsert_fix_file_patch hasta estabilizar.'
                  : ''
            toolResultOutput = JSON.stringify({
              status: 'truncated_arguments',
              tool: tc.name,
              message: `Error: los argumentos JSON de esta llamada a "${tc.name}" quedaron truncados por límite de salida (finish_reason="${response.finishReason || 'length'}"). Las demás llamadas válidas del turno ya se ejecutaron correctamente; vuelve a invocar únicamente esta llamada pendiente con una descripción más concisa.${singleFileHint}`,
            })
          } else if (!activeAllowedToolNames.has(tc.name)) {
            hasIterativeQueryTool = true
            roundHadBlockedTool = true
            trace('tool.execute.not_allowed_blocked', {
              toolName: tc.name,
              phaseName,
              iteration: iteration + 1,
              explorationBudgetReached,
              allowedTools: Array.from(activeAllowedToolNames).sort(),
            })
            toolResultOutput = JSON.stringify({
              status: 'tool_not_allowed',
              error: explorationBudgetReached
                ? `La fase de exploración ya ha finalizado: la herramienta "${tc.name}" está deshabilitada en lo que resta del turno. Invoca únicamente las herramientas permitidas.`
                : `La herramienta "${tc.name}" no está autorizada para el rol activo (${effectiveRoleId}) en este intento.`,
              allowedTools: Array.from(activeAllowedToolNames).sort(),
            })
          } else if (
            isDeduplicableReadQueryTool(tc.name) &&
            (executedReadQueryFingerprints.get(tcFingerprint) || 0) >= 1
          ) {
            const repeatCount = (executedReadQueryFingerprints.get(tcFingerprint) || 1) + 1
            executedReadQueryFingerprints.set(tcFingerprint, repeatCount)
            hasIterativeQueryTool = true
            roundHadBlockedTool = true
            trace('tool.execute.duplicate_read_blocked', {
              toolName: tc.name,
              phaseName,
              iteration: iteration + 1,
              repeatCount,
            })
            toolResultOutput = JSON.stringify({
              status: 'duplicate_call_blocked',
              tool: tc.name,
              repeatCount,
              message: `Ya ejecutaste exactamente esta misma consulta ("${tc.name}") en este turno y su resultado ya está en el historial. NO repitas lecturas ni búsquedas idénticas; avanza directamente con la entrega del contrato o la siguiente acción.`,
            })
          } else if (
            params.customToolHandler &&
            (failedContractFingerprints.get(tcFingerprint) || 0) >= 1
          ) {
            const repeatCount = (failedContractFingerprints.get(tcFingerprint) || 1) + 1
            failedContractFingerprints.set(tcFingerprint, repeatCount)
            roundHadContractTool = true
            roundHadValidationError = true
            roundHadBlockedTool = true
            roundHadDuplicateFailedCall = true
            hasIterativeQueryTool = true
            trace('tool.execute.duplicate_failed_contract_blocked', {
              toolName: tc.name,
              phaseName,
              iteration: iteration + 1,
              repeatCount,
            })
            toolResultOutput = JSON.stringify({
              status: 'duplicate_failed_call_blocked',
              tool: tc.name,
              repeatCount,
              message: `Has enviado exactamente la misma llamada fallida a "${tc.name}" (${repeatCount} veces) sin corregir los errores. Detén la repetición idéntica: corrige el formato JSON o los campos señalados en el error anterior antes de volver a invocarla.`,
            })
          } else {
            roundHadAnyUnblockedTool = true
            if (isDeduplicableReadQueryTool(tc.name)) {
              executedReadQueryFingerprints.set(
                tcFingerprint,
                (executedReadQueryFingerprints.get(tcFingerprint) || 0) + 1,
              )
            } else if (
              tc.name === 'fs_write_file' ||
              tc.name === SUB_AGENT_TOOL_NAME ||
              tc.name === SUB_AGENT_WORKING_TOOL_NAME ||
              (mcpReport.registry.has(tc.name) && !isContext7ToolName(tc.name))
            ) {
              // Una herramienta mutadora puede cambiar ficheros en disco: invalidar caché de lecturas previas.
              executedReadQueryFingerprints.clear()
            }
            const customRes = params.customToolHandler
              ? await params.customToolHandler(tc.name, tc.args)
              : null
            if (customRes !== null) {
              roundHadContractTool = true
              toolResultOutput = customRes.output
              const isHardValidationError =
                toolResultOutput.includes('"validation_error"') ||
                toolResultOutput.includes('"file_validation_error"')
              const isPartialValidationError = toolResultOutput.includes('"partial_validation_error"')
              const hasNonEmptySavedPaths = /"savedPaths"\s*:\s*\[[^\]]+\]/.test(toolResultOutput)
              if (isHardValidationError || (isPartialValidationError && !hasNonEmptySavedPaths)) {
                roundHadValidationError = true
                if (typeof customRes.validationErrorCount === 'number' && customRes.validationErrorCount > 0) {
                  roundValidationErrorCount += customRes.validationErrorCount
                } else {
                  try {
                    const parsedOut = JSON.parse(toolResultOutput) as { errors?: unknown[]; rejectedFiles?: unknown[]; rejectedPatches?: unknown[] }
                    if (Array.isArray(parsedOut.errors) && parsedOut.errors.length > 0) {
                      roundValidationErrorCount += parsedOut.errors.length
                    } else if (Array.isArray(parsedOut.rejectedFiles) && parsedOut.rejectedFiles.length > 0) {
                      roundValidationErrorCount += parsedOut.rejectedFiles.length
                    } else if (Array.isArray(parsedOut.rejectedPatches) && parsedOut.rejectedPatches.length > 0) {
                      roundValidationErrorCount += parsedOut.rejectedPatches.length
                    }
                  } catch {
                    // Best-effort count only
                  }
                }
                failedContractFingerprints.set(
                  tcFingerprint,
                  (failedContractFingerprints.get(tcFingerprint) || 0) + 1,
                )
              } else {
                roundHadAcceptedStagedFile = true
                // El borrador en memoria avanzó/cambió: limpiar huellas fallidas previas para
                // permitir re-invocar `finalize_component_spec` con los mismos argumentos tras parchear.
                failedContractFingerprints.clear()
              }
              if (customRes.isIterative) {
                hasIterativeQueryTool = true
              }
              if (customRes.acceptedTerminal) {
                acceptedTerminalTools.add(tc.name)
              }
              if (customRes.compactAssistantArgsSummary) {
                const targetCall = historyToolCalls.find((h) => h.id === tc.id)
                if (targetCall) {
                  targetCall.function.arguments = JSON.stringify(customRes.compactAssistantArgsSummary)
                }
              }
            } else if (tc.name === 'search_web_guidance' || tc.name === 'read_web_guidance_doc') {
            toolResultOutput = await executeWebGuidanceTool(tc.name, tc.args)
          } else if (tc.name === 'engram_search' || tc.name === 'memory_search') {
            const engram = getPersistentEngram()
            const q = String(tc.args.query ?? '')
            const results = await engram.search({ query: q, limit: 8 })
            toolResultOutput = JSON.stringify({
              count: results.length,
              results: results.map((r) => ({
                id: r.header.id,
                title: r.header.title,
                type: r.header.type,
                tags: r.header.tags,
                score: r.score,
              })),
            })
          } else if (tc.name.startsWith('fs_')) {
            const targetToolName = tc.name === 'fs_list_files' ? 'fs_list_dir' : tc.name
            const fsRes = await executeFileSystemTool(targetToolName, tc.args, {
              sessionId: sessionId || 0,
              fsWriteMode: FsWriteMode.AUTO,
              onProposalCreated: callbacks?.onProposalCreated,
              guardrailContext: {
                roleId: effectiveRoleId,
                sdlcPhase,
                projectRootDir: params.projectRootDir,
                projectId: params.projectId,
              },
            })
            toolResultOutput = fsRes.output
            const blockedByGuardrail = toolResultOutput.includes('"blocked_by_guardrail"')
            if (blockedByGuardrail) {
              hasIterativeQueryTool = true
            }
            if (
              !blockedByGuardrail &&
              targetToolName === 'fs_write_file' &&
              (sdlcPhase === '3_COMPONENT_CONSTRUCTION' || sdlcPhase === '2_TECHNICAL_DESIGN_GATE')
            ) {
              const rawP = tc.args.path ?? tc.args.filePath ?? tc.args.file
              const cleanP = sanitizeWorkspacePath(rawP)
              const rawC = typeof tc.args.content === 'string' ? tc.args.content : JSON.stringify(tc.args.content ?? '')
              const sig = `${cleanP}::${rawC.length}::${rawC.slice(0, 64)}`
              if (cleanP && !writtenFileSignatures.has(sig)) {
                writtenFileSignatures.add(sig)
                hasNewConstructionWrite = true
              }
            }
          } else if (tc.name === 'run_sandboxed_js') {
            const code = String(tc.args.code ?? '')
            const jsRes = await executeSandboxedJs(code)
            toolResultOutput = JSON.stringify(jsRes)
          } else if (tc.name === 'run_browser_sandbox') {
            const browserRes = await executeBrowserSandbox({
              html: typeof tc.args.html === 'string' ? tc.args.html : undefined,
              css: typeof tc.args.css === 'string' ? tc.args.css : undefined,
              code: typeof tc.args.code === 'string' ? tc.args.code : undefined,
              domSelector: typeof tc.args.domSelector === 'string' ? tc.args.domSelector : undefined,
            })
            toolResultOutput = JSON.stringify(browserRes)
          } else if (tc.name === SUB_AGENT_TOOL_NAME) {
            roundUsedSubagentTools = true
            const pool = ensureSubagentPool()
            const enqueueRes = pool.enqueue(tc.args as unknown as SubagentFileTaskInput)
            if (enqueueRes.status === 'queued') {
              roundEnqueuedSubagent = true
            }
            toolResultOutput = JSON.stringify(enqueueRes)
          } else if (tc.name === SUB_AGENT_WORKING_TOOL_NAME) {
            roundUsedSubagentTools = true
            const pool = ensureSubagentPool()
            const targetCompId = String(tc.args.id_componente ?? tc.args.componentId ?? '__all__')
            const snapshot = await pool.waitForWorking(targetCompId)
            if (snapshot.timedOut && snapshot.pending > 0) {
              roundWaitingTimedOut = true
            }
            toolResultOutput = JSON.stringify({
              id_componente: snapshot.componentId,
              pending: snapshot.pending,
              timedOut: snapshot.timedOut,
              completedCount: snapshot.completedCount,
              failedCount: snapshot.failedCount,
              completedFiles: snapshot.completedFiles,
              failedJobs: snapshot.failedJobs,
              results: snapshot.summaryLines,
              message: snapshot.message,
            })
          } else if (tc.name === SUBMIT_PHASE1_PLAN_TOOL_NAME) {
            roundHadContractTool = true
            const parsed = parsePhase1SolutionPlan(tc.args)
            if (!parsed.ok) {
              hasIterativeQueryTool = true
              toolResultOutput = JSON.stringify({
                status: 'validation_error',
                tool: tc.name,
                errors: parsed.errors,
                instruction:
                  'El contrato JSON de Fase 1 incumple el esquema Zod. Corrige todos los campos indicados y vuelve a invocar submit_phase1_plan.',
              })
            } else {
              const planErrors = validatePhase1SolutionPlan(parsed.data)
                .filter((i) => i.severity === 'ERROR')
                .map((i) => `[${i.code}]${i.componentId ? ` (${i.componentId})` : ''} ${i.message}`)
              if (planErrors.length === 0) {
                acceptedTerminalTools.add(tc.name)
                toolResultOutput = JSON.stringify({
                  status: 'accepted',
                  tool: tc.name,
                  projectsCount: parsed.data.projects.length,
                  componentsCount: parsed.data.components.length,
                  featuresCount: parsed.data.components.reduce(
                    (acc, c) => acc + c.functionalities.length,
                    0,
                  ),
                })
              } else {
                hasIterativeQueryTool = true
                toolResultOutput = JSON.stringify({
                  status: 'validation_error',
                  tool: tc.name,
                  errors: planErrors,
                  instruction:
                    'El contrato JSON de Fase 1 tiene errores de completitud o DAG. Corrige todos los puntos indicados y vuelve a invocar submit_phase1_plan.',
                })
              }
            }
          } else if (tc.name === SUBMIT_COMPONENT_SPEC_TOOL_NAME) {
            roundHadContractTool = true
            if (params.validateTerminalToolArgs) {
              const unified = params.validateTerminalToolArgs(tc.name, tc.args)
              if (unified.ok) {
                acceptedTerminalTools.add(tc.name)
                toolResultOutput = JSON.stringify({
                  status: 'accepted',
                  tool: tc.name,
                  ...(unified.summary || {}),
                })
              } else {
                hasIterativeQueryTool = true
                roundHadValidationError = true
                roundValidationErrorCount += unified.errors.length
                toolResultOutput = JSON.stringify({
                  status: 'validation_error',
                  tool: tc.name,
                  errors: unified.errors,
                  instruction:
                    'El contrato JSON tiene errores de esquema o validación Nivel 1. Corrige ÚNICAMENTE los puntos indicados conservando el resto del diseño y vuelve a invocar submit_component_spec.',
                })
              }
            } else {
              const parsed = parseComponentTechnicalSpec(tc.args)
              if (parsed.ok) {
                acceptedTerminalTools.add(tc.name)
                toolResultOutput = JSON.stringify({
                  status: 'accepted',
                  tool: tc.name,
                  componentId: parsed.data.componentId,
                  filesCount: parsed.data.files.length,
                })
              } else {
                hasIterativeQueryTool = true
                roundHadValidationError = true
                roundValidationErrorCount += parsed.errors.length
                toolResultOutput = JSON.stringify({
                  status: 'validation_error',
                  tool: tc.name,
                  errors: parsed.errors,
                  instruction:
                    'El contrato JSON incumple el esquema Zod. Corrige todos los campos indicados y vuelve a invocar submit_component_spec.',
                })
              }
            }
          } else if (tc.name === SUBMIT_FIX_SPEC_TOOL_NAME) {
            roundHadContractTool = true
            if (params.validateTerminalToolArgs) {
              const unified = params.validateTerminalToolArgs(tc.name, tc.args)
              if (unified.ok) {
                acceptedTerminalTools.add(tc.name)
                toolResultOutput = JSON.stringify({
                  status: 'accepted',
                  tool: tc.name,
                  ...(unified.summary || {}),
                })
              } else {
                hasIterativeQueryTool = true
                roundHadValidationError = true
                roundValidationErrorCount += unified.errors.length
                toolResultOutput = JSON.stringify({
                  status: 'validation_error',
                  tool: tc.name,
                  errors: unified.errors,
                  instruction:
                    'El contrato JSON de remediación tiene errores de validación. Corrige los errores indicados y vuelve a invocar submit_fix_spec (o usa upsert_fix_file_patch + finalize_fix_spec para entregar los parches en lotes pequeños).',
                })
              }
            } else {
              const parsed = parseComponentFixSpec(tc.args)
              if (parsed.ok) {
                acceptedTerminalTools.add(tc.name)
                toolResultOutput = JSON.stringify({
                  status: 'accepted',
                  tool: tc.name,
                  componentId: parsed.data.componentId,
                  targetFilesCount: parsed.data.targetFiles.length,
                })
              } else {
                hasIterativeQueryTool = true
                roundHadValidationError = true
                roundValidationErrorCount += parsed.errors.length
                toolResultOutput = JSON.stringify({
                  status: 'validation_error',
                  tool: tc.name,
                  errors: parsed.errors,
                  instruction:
                    'El contrato JSON de remediación incumple el esquema Zod. Corrige los errores y vuelve a invocar submit_fix_spec.',
                })
              }
            }
          } else if (tc.name === PATCH_COMPONENT_SPEC_TOOL_NAME) {
            const targetCompId = String(tc.args.componentId || '').trim()
            const parsed = parseComponentTechnicalSpec(tc.args.spec ?? tc.args, {
              componentId: targetCompId || undefined,
            })
            toolResultOutput = parsed.ok
              ? JSON.stringify({
                  status: 'accepted',
                  tool: tc.name,
                  componentId: parsed.data.componentId,
                  rationale: String(tc.args.rationale || ''),
                  filesCount: parsed.data.files.length,
                })
              : JSON.stringify({
                  status: 'validation_error',
                  tool: tc.name,
                  componentId: targetCompId,
                  errors: parsed.errors,
                  instruction:
                    'El parche de contrato JSON incumple el esquema Zod. Corrige los errores y vuelve a invocar patch_component_spec.',
                })
          } else if (tc.name === 'request_assisted_execution') {
            toolResultOutput = JSON.stringify({
              status: 'assisted_execution_queued',
              command: String(tc.args.command ?? ''),
              reason: String(tc.args.reason ?? ''),
              componentId: tc.args.componentId ? String(tc.args.componentId) : undefined,
              message:
                'Solicitud de ejecución asistida HITL / conexión Tether registrada para pausa controlada en el grafo.',
            })
          } else if (tc.name === 'plan_and_delegate_tasks' || tc.name === 'delegate_subagent_scope') {
            const engram = getPersistentEngram()
            const rawTasks = Array.isArray(tc.args.tasks)
              ? tc.args.tasks
              : Array.isArray(tc.args.subtareas)
                ? tc.args.subtareas
                : [
                  {
                    id: 'subtask_1',
                    description: String(tc.args.taskDescription ?? tc.args.workGoal ?? 'Subtarea de componente'),
                    acceptanceTest: String(tc.args.acceptanceTest ?? 'Verificar contrato del componente'),
                    targetPath: String(tc.args.targetPath ?? 'src/components/module.ts'),
                    skill: (tc.args.skill as AgentSkillName) ?? 'skill_coder',
                  },
                ]

            const normalizedTasks: ScopeTaskDefinition[] = rawTasks.flatMap(
              (item, idx): ScopeTaskDefinition[] => {
                if (!item || typeof item !== 'object') return []
                const raw = item as Record<string, unknown>
                return [
                  {
                    id_subtarea: String(raw.id ?? raw.id_subtarea ?? `subtask_${idx + 1}`),
                    descripcion: String(raw.description ?? raw.descripcion ?? `Subtarea #${idx + 1}`),
                    prueba_aceptacion: String(
                      raw.acceptanceTest ?? raw.prueba_aceptacion ?? 'Verificar funcionamiento en sandbox',
                    ),
                    targetPath: String(raw.targetPath ?? 'src/components/module.ts'),
                    skill_requerida:
                      (raw.skill as AgentSkillName) ??
                      (raw.skill_requerida as AgentSkillName) ??
                      'skill_coder',
                    requiere_sub_planificacion: false,
                  },
                ]
              },
            )

            const rootScopeId = `sdlc_subplan_${sessionId || 0}_${Date.now()}`
            const rootStorage = new AgentScopeStorage({
              engram,
              project: `session-${sessionId || 0}`,
              filePath: normalizedTasks[0]?.targetPath ?? 'workspace',
              scopeId: rootScopeId,
            })
            await rootStorage.saveSubPlan(
              normalizedTasks,
              String(tc.args.workGoal ?? tc.args.taskDescription ?? phaseName),
            )
            const gate = getConcurrencyGateForProfile(requestedModelProfile)

            // Ordenar subtareas por capa arquitectónica (tipos -> servicios/adaptadores -> componentes UI -> HTML/CSS -> tests)
            // para que cada sub-agente conozca los contratos, clases y rutas reales generados por las capas previas.
            const taskLayerPriority = (p = ''): number => {
              const lower = p.toLowerCase()
              if (lower.startsWith('tests/') || /\.(test|spec)\./.test(lower)) return 4
              if (/\.(html|css|webmanifest)$/.test(lower)) return 3
              if (lower.includes('/components/') || lower.includes('view')) return 2
              if (lower.includes('/services/') || lower.includes('adapter') || lower.includes('engine')) return 1
              if (lower.includes('/types/') || lower.includes('model') || lower.includes('interface')) return 0
              return 2
            }

            const orderedTasks = [...normalizedTasks].sort(
              (a, b) => taskLayerPriority(a.targetPath) - taskLayerPriority(b.targetPath),
            )

            const completedSiblings: Array<{ path: string; code: string }> = []
            const subResults = []

            for (const subTask of orderedTasks) {
              const targetPath = sanitizeWorkspacePath(subTask.targetPath) || 'src/components/module.ts'
              let codeContent = ''
              try {
                const readRes = await readWorkspaceFile(targetPath)
                codeContent = readRes.content
              } catch {
                codeContent = ''
              }

              if (!codeContent.trim() && completedSiblings.length > 0) {
                codeContent = completedSiblings
                  .map(
                    (sib) =>
                      `// === Archivo hermano ya generado en "${sib.path}" (usa estos nombres e imports exactos) ===\n${sib.code.slice(0, 3500)}`,
                  )
                  .join('\n\n')
              }

              const res = await procesarNodoScope(
                subTask,
                rootStorage,
                {
                  targetPath,
                  codeContent,
                  baseInstructions: enrichedSystemPrompt,
                  subagentDirective: `REGLA DE CÓDIGO LIMPIO EN SUB-AGENTE: En "ejecutar_tarea_atomica", el campo "tarea_realizada" debe contener EXCLUSIVAMENTE el código fuente válido del archivo "${targetPath}", sin bloques Markdown (\`\`\`), sin introducciones en prosa y sin mensajes de error.`,
                  promptCacheKey,
                  mcpAuthContext,
                  maxDepth: config.maxDepth,
                  maxConcurrency: effectiveLlm.maxConcurrency,
                  concurrencyGate: gate,
                  modelProfile: requestedModelProfile,
                  onThinking: (t) => {
                    if (sessionId) {
                      callbacks?.onThinking?.({
                        sessionId,
                        thought: t,
                        phase: 'thinking',
                        activeTool: tc.name,
                        sdlcPhase,
                      })
                    }
                  },
                  signal: callbacks?.signal,
                },
                false,
              )

              const recordDeliverableIfValid = async (rawCode: string, rawTest: string, summaryText: string) => {
                const cleanedCode = extractCleanSourceCode(rawCode, targetPath)
                if (isValidSourceCodeForPath(targetPath, cleanedCode)) {
                  subagentDeliverables.push({
                    taskId: subTask.id_subtarea,
                    targetPath,
                    code: cleanedCode,
                    testCode: extractCleanSourceCode(rawTest, 'test.ts'),
                    summary: summaryText,
                  })
                  completedSiblings.push({ path: targetPath, code: cleanedCode })
                  try {
                    await writeWorkspaceFileDirect(targetPath, cleanedCode)
                  } catch (writeErr) {
                    trace('subagent.deliverable.write_warning', {
                      targetPath,
                      error: writeErr instanceof Error ? writeErr.message : String(writeErr),
                    })
                  }
                }
              }

              if (res.entregable_atomico?.tarea_realizada) {
                await recordDeliverableIfValid(
                  res.entregable_atomico.tarea_realizada,
                  res.entregable_atomico.prueba_automatizada,
                  res.sumario_ejecutivo,
                )
              } else if (res.entregables_subagentes && res.entregables_subagentes.length > 0) {
                for (const childDeliv of res.entregables_subagentes) {
                  if (childDeliv.entregable_atomico?.tarea_realizada) {
                    await recordDeliverableIfValid(
                      childDeliv.entregable_atomico.tarea_realizada,
                      childDeliv.entregable_atomico.prueba_automatizada,
                      childDeliv.descripcion || res.sumario_ejecutivo,
                    )
                  }
                }
              }

              subResults.push(res)
            }

            toolResultOutput = JSON.stringify({
              status: 'subtasks_completed',
              count: subResults.length,
              deliverables: subResults.map((r, i) => ({
                taskId: orderedTasks[i]?.id_subtarea,
                targetPath: orderedTasks[i]?.targetPath,
                summary: r.sumario_ejecutivo,
                atomicDeliverable: r.entregable_atomico,
              })),
            })
          } else if (mcpReport.registry.has(tc.name)) {
            const mcpTool = mcpReport.registry.get(tc.name)!
            toolResultOutput = await callMcpTool(mcpTool, tc.args, mcpAuthContext)
            } else {
              if (tc.name === 'approve_design' || tc.name === 'reject_with_redesign') {
                acceptedTerminalTools.add(tc.name)
              }
              toolResultOutput = JSON.stringify({ status: 'ok', tool: tc.name, args: tc.args })
            }
          }

          const elapsedMs = Date.now() - toolStartTime
          trace('tool.execute.complete', {
            toolName: tc.name,
            elapsedMs,
            sdlcPhase,
            outputPreview: toolResultOutput.slice(0, 400),
          })

          if (callbacks && sessionId) {
            callbacks.onThinking?.({
              sessionId,
              thought: `Herramienta ${tc.name} completada en ${elapsedMs}ms`,
              phase: 'thinking',
              activeTool: tc.name,
              sdlcPhase,
            })
          }
        } catch (toolErr) {
          const elapsedMs = Date.now() - toolStartTime
          trace(`[SDLCGraph] Error al ejecutar herramienta ${tc.name}: ${toolErr}`)
          trace('tool.execute.error', {
            toolName: tc.name,
            elapsedMs,
            sdlcPhase,
            error: toolErr instanceof Error ? toolErr.message : String(toolErr),
          })
          toolResultOutput = JSON.stringify({
            error: toolErr instanceof Error ? toolErr.message : String(toolErr),
          })
        }

        const sanitizedOutput = toolResultOutput.replace(
          /"data:image\/[^";]+;base64,[A-Za-z0-9+/=]{120,}"/g,
          '"data:image/png;base64,[captura_disponible_en_inspector_ui]"',
        )

        const pushedIndex = conversationMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: tc.name,
          content: sanitizedOutput,
        }) - 1
        toolMsgIterations.set(pushedIndex, iteration)

        if (sessionId) {
          let persistedToolContent = sanitizedOutput.slice(0, 2000)
          if (tc.name === SUB_AGENT_TOOL_NAME) {
            try {
              const parsed = JSON.parse(sanitizedOutput) as { message?: string }
              persistedToolContent = parsed.message || 'Sub-agent tool encolado.'
            } catch {
              persistedToolContent = 'Sub-agent tool encolado.'
            }
          } else if (tc.name === SUB_AGENT_WORKING_TOOL_NAME) {
            try {
              const parsed = JSON.parse(sanitizedOutput) as {
                results?: string[]
                message?: string
              }
              const lines = Array.isArray(parsed.results) && parsed.results.length > 0
                ? parsed.results
                : [parsed.message || 'Sub-agent tool completado.']
              persistedToolContent = lines.join('\n')
            } catch {
              persistedToolContent = sanitizedOutput.slice(0, 400)
            }
          }
          await appendSessionMessage({
            sessionId,
            role: 'tool',
            toolName: tc.name,
            toolCallId: tc.id,
            content: persistedToolContent,
          }).catch(() => { })
          callbacks?.onStepUpdate?.(sessionId)
        }
      }

      if (allowUnlimitedSubagents) {
        if (roundUsedSubagentTools) {
          const pool = ensureSubagentPool()
          const currentSig = `${pool.getTotalJobCount()}::${pool.getPendingCount()}::${collectedSubagentSummaryLines.length}`
          if (roundEnqueuedSubagent || roundWaitingTimedOut || currentSig !== lastSubagentProgressSig) {
            stallSubagentRounds = 0
          } else {
            stallSubagentRounds++
          }
          lastSubagentProgressSig = currentSig
        } else {
          nonSubagentIterations++
          const currentPool = getActiveSubagentPool()
          const totalDispatched = currentPool ? currentPool.getTotalJobCount() : 0
          const pendingNow = currentPool ? currentPool.getPendingCount() : 0
          const failedNow = currentPool ? currentPool.getFailedCount() : 0

          // Evitar bucles largos de auditoría manual con fs_read_file cuando los sub-agentes ya completaron sin fallos
          if (
            enforceSubagentExecution &&
            totalDispatched > 0 &&
            pendingNow === 0 &&
            failedNow === 0
          ) {
            postCompletionReadIterations++
            if (postCompletionReadIterations >= 2 && !postCompletionCloseNudged) {
              postCompletionCloseNudged = true
              conversationMessages.push({
                role: 'user',
                content:
                  'Todos los sub-agentes ya completaron sus ficheros sin fallos (`pending === 0`, `failed === 0`). NO leas más ficheros con `fs_read_file` ni relances auditorías manuales aquí: la compilación real (`tsc`) y las pruebas (`vitest`) se ejecutan automáticamente en la Fase 3 siguiente. Emite AHORA un breve resumen de ejecución en Markdown para cerrar la construcción de este componente (sin alterar los ficheros `.spec.md`).',
              })
              trace('subagent.orchestrator.nudge_close_after_completion', {
                phaseName,
                totalDispatched,
                postCompletionReadIterations,
              })
              continue
            }
            if (postCompletionReadIterations >= 4) {
              break
            }
          }

          if (nonSubagentIterations >= maxToolIterations) {
            if (enforceSubagentExecution && totalDispatched === 0 && !explorationBudgetReached) {
              explorationBudgetReached = true
              conversationMessages.push({
                role: 'user',
                content: `Has agotado las rondas de exploración/lectura previa (${nonSubagentIterations}). NO realices más consultas de lectura ni búsquedas. Invoca AHORA la herramienta "${SUB_AGENT_TOOL_NAME}" por CADA fichero necesario del diseño (puedes emitir múltiples llamadas en paralelo en este mismo turno) y luego llama a "${SUB_AGENT_WORKING_TOOL_NAME}" hasta obtener pending === 0.`,
              })
              trace('subagent.orchestrator.transition_to_dispatch', {
                phaseName,
                nonSubagentIterations,
              })
              continue
            }
            if (nonSubagentIterations >= maxToolIterations + 2) {
              break
            }
            if (!enforceSubagentExecution) {
              break
            }
          }
        }
      }

      if (
        !roundHadContractTool &&
        !explorationBudgetReached &&
        typeof maxExplorationIterations === 'number' &&
        maxExplorationIterations > 0
      ) {
        pureExplorationIterations++
        if (pureExplorationIterations >= maxExplorationIterations) {
          explorationBudgetReached = true
          const transitionInLoop = params.onExplorationBudgetReached?.(publishedTools) ?? null
          if (transitionInLoop && transitionInLoop.tools.length > 0 && iteration < effectiveMaxToolIterations - 1) {
            activeAllowedToolNames = new Set(transitionInLoop.tools.map((t) => t.function.name))
            activeIterationTools = useStableToolCatalog ? publishedTools : transitionInLoop.tools
            conversationMessages.push({
              role: 'user',
              content: transitionInLoop.prompt,
            })
            trace('llm.phase.exploration_transition_in_loop', {
              phaseName,
              pureExplorationIterations,
              remainingIterations: effectiveMaxToolIterations - iteration - 1,
              nextTools: transitionInLoop.tools.map((t) => t.function.name),
            })
            continue
          }
          trace('llm.phase.exploration_budget_reached', {
            phaseName,
            pureExplorationIterations,
            maxExplorationIterations,
          })
          break
        }
      }

      if (hasSatisfiedRequiredTerminal()) {
        break
      }

      if (roundHadDuplicateFailedCall && !roundHadAnyUnblockedTool) {
        consecutiveDuplicateFailedRounds++
        if (consecutiveDuplicateFailedRounds >= MAX_CONSECUTIVE_DUPLICATE_FAILED_ROUNDS) {
          trace('llm.phase.duplicate_failed_loop_cap_reached', {
            phaseName,
            consecutiveDuplicateFailedRounds,
          })
          break
        }
      } else if (roundHadAnyUnblockedTool) {
        consecutiveDuplicateFailedRounds = 0
      }

      if (roundHadBlockedTool && !roundHadAnyUnblockedTool) {
        consecutiveBlockedToolRounds++
        if (consecutiveBlockedToolRounds >= MAX_CONSECUTIVE_BLOCKED_TOOL_ROUNDS) {
          trace('llm.phase.blocked_tool_loop_cap_reached', {
            phaseName,
            consecutiveBlockedToolRounds,
          })
          break
        }
      } else if (roundHadAnyUnblockedTool) {
        consecutiveBlockedToolRounds = 0
      }

      if (roundHadValidationError && !roundHadAcceptedStagedFile) {
        const reducedValidationErrors =
          prevRoundValidationErrorCount !== null &&
          roundValidationErrorCount > 0 &&
          roundValidationErrorCount < prevRoundValidationErrorCount
        if (reducedValidationErrors) {
          // Progreso verificable: se solucionaron errores respecto a la ronda anterior.
          consecutiveValidationErrors = 0
          if (
            !allowUnlimitedSubagents &&
            iteration >= effectiveMaxToolIterations - 1 &&
            progressBonusIterationsGranted < MAX_PROGRESS_BONUS_ITERATIONS
          ) {
            effectiveMaxToolIterations++
            progressBonusIterationsGranted++
            trace('llm.phase.validation_progress_bonus_granted', {
              phaseName,
              iteration: iteration + 1,
              prevErrors: prevRoundValidationErrorCount,
              currentErrors: roundValidationErrorCount,
              effectiveMaxToolIterations,
              progressBonusIterationsGranted,
            })
          }
        } else {
          consecutiveValidationErrors++
          if (consecutiveValidationErrors >= MAX_CONSECUTIVE_VALIDATION_ERRORS) {
            trace('llm.phase.validation_error_cap_reached', {
              phaseName,
              consecutiveValidationErrors,
            })
            break
          }
        }
        if (roundValidationErrorCount > 0) {
          prevRoundValidationErrorCount = roundValidationErrorCount
        }
      } else if (roundHadAcceptedStagedFile) {
        consecutiveValidationErrors = 0
        prevRoundValidationErrorCount = null
        if (
          !allowUnlimitedSubagents &&
          iteration >= effectiveMaxToolIterations - 1 &&
          progressBonusIterationsGranted < MAX_PROGRESS_BONUS_ITERATIONS
        ) {
          effectiveMaxToolIterations++
          progressBonusIterationsGranted++
          trace('llm.phase.staged_progress_bonus_granted', {
            phaseName,
            iteration: iteration + 1,
            effectiveMaxToolIterations,
            progressBonusIterationsGranted,
          })
        }
      }

      // Si no se invocaron herramientas de lectura/consulta:
      // En Fase 3 (construcción), si se escribió al menos un archivo nuevo con fs_write_file,
      // permitimos continuar iterando para que el LLD escriba el resto de ficheros del componente
      // (el bucle terminará naturalmente cuando el modelo responda sin tool_calls o no escriba ficheros nuevos).
      // En Paso 3.1 (Component_Implementer) NO inyectamos un turno extra de Tether CLI tras fs_write_file:
      // toda la ejecución y validación de pruebas pertenece exclusivamente al Paso 3.2 (phase3_unit_tests).
      if (!hasIterativeQueryTool) {
        if (hasNewConstructionWrite && iteration < effectiveMaxToolIterations - 1) {
          continue
        }
        const currentPool = getActiveSubagentPool()
        const totalDispatched = currentPool ? currentPool.getTotalJobCount() : 0
        if (enforceSubagentExecution && totalDispatched === 0 && subagentDispatchNudges < 2) {
          subagentDispatchNudges++
          conversationMessages.push({
            role: 'user',
            content: `Has registrado el diseño inicial pero todavía NO has invocado "${SUB_AGENT_TOOL_NAME}" para implementar los ficheros en disco. Invoca AHORA "${SUB_AGENT_TOOL_NAME}" por CADA fichero del diseño (puedes emitir varias llamadas en paralelo) y sincroniza después con "${SUB_AGENT_WORKING_TOOL_NAME}" hasta obtener pending === 0.`,
          })
          continue
        }
        const isPhase3CodeStep =
          sdlcPhase === '3_COMPONENT_CONSTRUCTION' && effectiveRoleId === 'Component_Implementer'
        const isPhase2Step = sdlcPhase === '2_TECHNICAL_DESIGN_GATE'
        const cliTool = findCliExecutionTool(mcpReport)
        if (
          !isPhase3CodeStep &&
          !isPhase2Step &&
          cliTool &&
          iteration === 0 &&
          allExecutedToolCalls.some((tc) => tc.name === 'fs_write_file')
        ) {
          hasIterativeQueryTool = true
          const shellEnum = Array.isArray((cliTool.inputSchema?.properties as any)?.shell?.enum)
            ? ((cliTool.inputSchema?.properties as any).shell.enum as string[])
            : []
          const shellNotice =
            shellEnum.length > 0
              ? ` Recuerda indicar obligatoriamente el parámetro \`shell\` con una de las opciones detectadas en el host (${shellEnum.map((s) => `\`${s}\``).join(', ')}) adaptando la sintaxis del comando al intérprete elegido.`
              : ` Si la herramienta requiere el parámetro \`shell\`, indícalo explícitamente según el esquema publicado.`
          conversationMessages.push({
            role: 'user',
            content: `Se han guardado los archivos. Tienes disponible la herramienta de Tether "${cliTool.qualifiedName}". Puedes invocarla mediante tool_calls para ejecutar la compilación o validación real (ej: \`npx tsc --noEmit\` o \`npm run build\`) y verificar que no existen errores antes de finalizar.${shellNotice}`,
          })
          continue
        }
        break
      }
    }

    // Si hubo sub-agentes lanzados en este turno, asegurar drenaje completo y recolectar ficheros escritos
    let subagentFiles: GeneratedComponentFile[] = []
    let subagentPartialSpecPaths: string[] = []
    let subagentExecutionLogPaths: string[] = []
    const activePool = subagentPool as ComponentSubagentPool | null
    if (activePool) {
      const drained = await activePool.drainAndCollectFiles()
      subagentFiles = drained.files
      subagentPartialSpecPaths = drained.partialSpecPaths
      subagentExecutionLogPaths = drained.executionLogPaths
      for (const sf of drained.files) {
        subagentDeliverables.push({
          taskId: `subagent_${sf.path}`,
          targetPath: sf.path,
          code: sf.content,
          testCode: '',
          summary: sf.description || sf.path,
        })
      }
      for (const line of drained.summaryLines) {
        if (!collectedSubagentSummaryLines.includes(line)) {
          collectedSubagentSummaryLines.push(line)
        }
      }
    }

    // Transición determinista de exploración -> entrega de contrato JSON obligatorio:
    // Si el llamante exigió una herramienta terminal de contrato (ej. `submit_component_spec` / `submit_fix_spec`)
    // y el modelo consumió las rondas de apoyo (Context7, web_guidance, engram_search, fs_read_file)
    // sin llegar a invocarla, lanzamos 1 ronda final dedicada exclusivamente a esa herramienta
    // (en lugar de caer a `_final_synth` en Markdown con toolChoice: 'none').
    const requiredTerminalToolName = params.requiredTerminalToolName
    if (
      requiredTerminalToolName &&
      !hasSatisfiedRequiredTerminal()
    ) {
      const customTransition = params.resolveFinalContractTransitionTools?.(publishedTools) ?? null
      const requiredToolSpec = publishedTools.find(
        (t) => t.function.name === requiredTerminalToolName,
      )
      const transitionTools =
        customTransition && customTransition.tools.length > 0
          ? customTransition.tools
          : requiredToolSpec
            ? [requiredToolSpec]
            : []
      if (transitionTools.length > 0) {
        const transitionToolNames = new Set(transitionTools.map((t) => t.function.name))
        trace('llm.phase.transition_to_required_contract_tool', {
          phaseName,
          requiredTerminalToolName,
          transitionTools: Array.from(transitionToolNames),
          priorToolCallsCount: allExecutedToolCalls.length,
        })
        conversationMessages.push({
          role: 'user',
          content:
            customTransition?.prompt ||
            `Has completado las rondas de consulta previa (lectura de ficheros / documentación / memoria). NO realices más búsquedas ni lecturas. Con la información ya recopilada y el contrato pre-cargado en \`[U3]\`, invoca AHORA obligatoriamente \`${requiredTerminalToolName}\` entregando el contrato JSON completo y válido.`,
        })
        const contractToolsForFinalTurn = useStableToolCatalog
          ? publishedTools
          : transitionTools
        const contractResp = await streamChatCompletion({
          scopeId: `sdlc_${sessionId || 'test'}_${phaseName.replace(/[^a-zA-Z0-9]/g, '_')}_contract_submit`,
          modelProfile: requestedModelProfile,
          promptCacheKey,
          messages: conversationMessages,
          tools: contractToolsForFinalTurn,
          toolChoice: 'auto',
          signal: callbacks?.signal,
          requestTimeoutMs: phaseRequestTimeoutMs,
        })
        totalPhasePromptTokens += contractResp.promptTokens || 0
        totalPhaseCompletionTokens += contractResp.completionTokens || 0
        appendAccumulatedThought(contractResp.thoughtBuffer)
        if (contractResp.contentBuffer.trim()) {
          accumulatedContent = contractResp.contentBuffer.trim()
        }
        for (const tc of contractResp.toolCalls) {
          if (transitionToolNames.has(tc.name) || acceptedTerminalTargets.has(tc.name)) {
            allExecutedToolCalls.push(tc)
            if (params.customToolHandler) {
              const finalCustom = await params.customToolHandler(tc.name, tc.args)
              if (finalCustom?.acceptedTerminal) {
                acceptedTerminalTools.add(tc.name)
              }
            } else {
              acceptedTerminalTools.add(tc.name)
            }
          }
        }
      }
    }

    // Si el LLM agotó las iteraciones llamando a herramientas (ej. Tether, Context7, search_web_guidance,
    // create_components_dag) sin emitir todavía su respuesta final sin tools (solo textos breves de transición
    // tipo "Iniciaré la Fase 1 verificando..."), forzamos una llamada final de síntesis con tools=[] para que
    // redacte el documento completo y exhaustivo.
    // Excepción: herramientas terminales de dictamen (approve_design / reject_with_redesign) ya concluyen
    // la validación breve de Fase 2.2 y NO deben disparar una segunda invocación al LLM.
    const rolePolicy = getRoleGuardrailPolicy(effectiveRoleId, sdlcPhase)
    const hasWrittenFile =
      allExecutedToolCalls.some((tc) => tc.name === 'fs_write_file') ||
      subagentDeliverables.length > 0 ||
      subagentFiles.length > 0
    const hasTerminalDecisionTool = acceptedTerminalTools.size > 0
    const isSingleTerminalContractTurn =
      Boolean(requiredTerminalToolName) ||
      (publishedTools.length === 1 && TERMINAL_DECISION_TOOLS.has(publishedTools[0].function.name))
    const isBriefValidatorRole = effectiveRoleId === 'EnterpriseArch_Gatekeeper'
    const hasStructuredDocument = isBriefValidatorRole
      ? accumulatedContent.trim().length >= 30
      : /^#{1,4}\s+/m.test(accumulatedContent) && accumulatedContent.trim().length >= 500
    const exhaustedOnToolsWithoutReport =
      finishedWithToolCalls &&
      !rolePolicy.allowSourceCodeInLlmOutput &&
      !hasStructuredDocument
    if (
      (accumulatedContent.trim().length === 0 || exhaustedOnToolsWithoutReport) &&
      allExecutedToolCalls.length > 0 &&
      (!hasWrittenFile || effectiveRoleId === 'Design_Coordinator') &&
      !hasTerminalDecisionTool &&
      !isSingleTerminalContractTurn
    ) {
      conversationMessages.push({
        role: 'user',
        content: rolePolicy.allowSourceCodeInLlmOutput
          ? 'Con la información recopilada de las herramientas anteriores, emite ahora la respuesta completa en Markdown (y los bloques de código completos con sus rutas path="...") sin realizar más búsquedas.'
          : isBriefValidatorRole
            ? 'Has completado las consultas con herramientas. Emite AHORA únicamente tu dictamen BREVE de validación de Fase 2.2 (Veredicto, Alineación Funcional y Arquitectura de Solución, Integración con Dependencias y Acción para Fase 2.1 si aplica; máximo ~12 líneas, SIN rediseñar, SIN código, SIN interfaces y SIN diagramas).'
            : sdlcPhase === '1_STRATEGY_AND_PLAN'
              ? 'Has completado las consultas y formalización con herramientas. Redacta AHORA el documento de planificación de Fase 1 en Markdown con el alcance estricto solicitado: (1) proyectos de la solución (añadiendo su tecnología específica si aplica, sin definir ni crear carpetas), (2) módulos y componentes justificando para qué se define cada elemento, (3) relaciones y orden lógico de implementación con diagrama Mermaid `graph TD`, y (4) solicitud exclusiva de aprobación formal de coherencia y completitud. SIN contratos, SIN estructuras de datos, SIN carpetas, SIN código fuente y SIN realizar más llamadas a herramientas.'
              : 'Has completado las consultas y verificaciones con herramientas. Redacta AHORA el documento COMPLETO, EXHAUSTIVO Y DETALLADO en Markdown con todas las secciones solicitadas (especificación técnica, diagramas Mermaid e interfaces cuando correspondan; SIN código fuente y SIN realizar más llamadas a herramientas).',
      })
      const priorAccumulated = accumulatedContent
      const synthResponse = await streamChatCompletion({
        scopeId: `sdlc_${sessionId || 'test'}_${phaseName.replace(/[^a-zA-Z0-9]/g, '_')}_final_synth`,
        modelProfile: requestedModelProfile,
        promptCacheKey,
        messages: conversationMessages,
        tools: useStableToolCatalog ? publishedTools : [],
        toolChoice: 'none',
        signal: callbacks?.signal,
        requestTimeoutMs: phaseRequestTimeoutMs,
      })
      totalPhasePromptTokens += synthResponse.promptTokens || 0
      totalPhaseCompletionTokens += synthResponse.completionTokens || 0
      appendAccumulatedThought(synthResponse.thoughtBuffer)
      if (synthResponse.contentBuffer.trim().length > priorAccumulated.trim().length) {
        accumulatedContent = synthResponse.contentBuffer.trim()
      } else {
        accumulatedContent = priorAccumulated
      }
    }

    // Guardrail determinista de salida: rechazar bloques de código fuente en fases no autorizadas (Fase 1, Fase 2, Fase 4, Fase 5)
    let content = accumulatedContent.trim()
    if (content.length > 0 && !rolePolicy.allowSourceCodeInLlmOutput) {
      const outputCheck = validateLlmOutputForRole({
        roleId: effectiveRoleId,
        sdlcPhase,
        content,
      })
      if (!outputCheck.ok && outputCheck.correctivePrompt) {
        trace('guardrail.output.violation', {
          roleId: effectiveRoleId,
          sdlcPhase,
          violations: outputCheck.violations,
        })
        conversationMessages.push({ role: 'assistant', content })
        conversationMessages.push({ role: 'user', content: outputCheck.correctivePrompt })
        try {
          const correctedResp = await streamChatCompletion({
            scopeId: `sdlc_${sessionId || 'test'}_${phaseName.replace(/[^a-zA-Z0-9]/g, '_')}_guardrail_fix`,
            modelProfile: requestedModelProfile,
            promptCacheKey,
            messages: conversationMessages,
            tools: useStableToolCatalog ? publishedTools : [],
            toolChoice: 'none',
            signal: callbacks?.signal,
            requestTimeoutMs: phaseRequestTimeoutMs,
          })
          appendAccumulatedThought(correctedResp.thoughtBuffer)
          const correctedTrimmed = correctedResp.contentBuffer.trim()
          const minAcceptableLen = Math.min(200, Math.floor(content.length * 0.35))
          if (correctedTrimmed.length >= minAcceptableLen) {
            content = correctedTrimmed
            totalPhasePromptTokens += correctedResp.promptTokens || 0
            totalPhaseCompletionTokens += correctedResp.completionTokens || 0
          } else {
            // Si la reescritura del modelo colapsó a un texto demasiado corto, sanitizar quirúrgicamente
            // solo los bloques de código prohibidos preservando íntegro el resto del documento.
            content = content.replace(
              /```(?:ts|typescript|tsx|js|javascript|jsx|py|python|go|rs|rust|cs|csharp|java|kt|rb|php|cpp|c|html|css|scss|vue|svelte)\b[^\n]*\n[\s\S]*?```/gi,
              '> *[Bloque de código fuente omitido por Guardrail SDLC — ver especificación en prosa, Mermaid y YAML/JSON]*',
            )
          }
        } catch (fixErr) {
          trace('guardrail.output.correction_error', {
            roleId: effectiveRoleId,
            error: fixErr instanceof Error ? fixErr.message : String(fixErr),
          })
        }
      }
    }
    const thought = accumulatedThought.trim()
    if (content.length > 0 || allExecutedToolCalls.length > 0) {
      trace(
        `[SDLCGraph] Respuesta viva recibida del LLM (${content.length} caracteres, ${allExecutedToolCalls.length} tool calls).`,
      )
      const finalMsg = {
        content: content || (
          collectedSubagentSummaryLines.length > 0
            ? collectedSubagentSummaryLines.join('\n')
            : `Herramientas ejecutadas: ${allExecutedToolCalls.map((t) => t.name).join(', ')}.`
        ),
        thought: thought || undefined,
        toolCalls: allExecutedToolCalls,
        subagentDeliverables,
        subagentFiles,
        subagentTaskSpecsByPath: getActiveSubagentPool()?.getTaskSpecsByPath() || {},
        subagentSummaryLines: collectedSubagentSummaryLines,
        subagentPartialSpecPaths,
        subagentExecutionLogPaths,
        usedFallback: false,
        tokenUsage: {
          promptTokens: totalPhasePromptTokens,
          completionTokens: totalPhaseCompletionTokens,
          totalTokens: totalPhasePromptTokens + totalPhaseCompletionTokens,
        },
      }
      if (sessionId) {
        try {
          await saveEpisodicTurnMemory({
            sessionId,
            userPrompt,
            assistantReply: finalMsg.content,
            thought: finalMsg.thought,
            phase: phaseName,
            tags: ['sdlc', 'llm_live'],
          })
        } catch (memErr) {
          trace(`[SDLCGraph] Aviso al persistir memoria episódica viva: ${memErr}`)
        }
      }
      return finalMsg
    }

    if (mustUseLiveLlm) {
      throw new Error(
        `El servidor LLM local (${effectiveLlm.baseUrl} — modelo "${effectiveLlm.model}") devolvió una respuesta vacía durante "${phaseName}".`,
      )
    }
  } catch (err) {
    if (mustUseLiveLlm) {
      const errMsg = err instanceof Error ? err.message : String(err)
      trace(`[SDLCGraph] Error crítico conectando con LLM local en sesión activa: ${errMsg}`)
      throw new Error(
        `No se pudo conectar con el servidor LLM local en ${effectiveLlm.baseUrl} (modelo "${effectiveLlm.model}") durante "${phaseName}". Inicia o conecta tu motor LLM local (Ollama / LM Studio) y vuelve a intentarlo. Detalle: ${errMsg}`,
      )
    }
    trace(`[SDLCGraph] Endpoint LLM no disponible (${err}). Usando motor arquitectónico con streaming interactivo.`)
  }

  // Generador fallback (solo para pruebas deterministas offline cuando requireLiveLlm es false)
  const fallback = defaultFallback()
  const fallbackPromptTokens = Math.max(1, Math.ceil((enrichedSystemPrompt.length + userPrompt.length) / 4))
  const fallbackCompletionTokens = Math.max(1, Math.ceil((fallback.content.length + (fallback.thought?.length || 0)) / 4))
  const fallbackTotalTokens = fallbackPromptTokens + fallbackCompletionTokens

  if (sessionId) {
    try {
      await saveEpisodicTurnMemory({
        sessionId,
        userPrompt,
        assistantReply: fallback.content,
        thought: fallback.thought,
        phase: phaseName,
        tags: ['sdlc', 'deterministic_engine'],
      })
    } catch (memErr) {
      trace(`[SDLCGraph] Aviso al persistir memoria episódica fallback: ${memErr}`)
    }
  }

  return {
    content: fallback.content,
    thought: fallback.thought,
    toolCalls: [],
    subagentDeliverables: [],
    subagentFiles: [],
    subagentTaskSpecsByPath: {},
    subagentSummaryLines: [],
    subagentPartialSpecPaths: [],
    subagentExecutionLogPaths: [],
    usedFallback: true,
    tokenUsage: {
      promptTokens: fallbackPromptTokens,
      completionTokens: fallbackCompletionTokens,
      totalTokens: fallbackTotalTokens,
    },
  }
}
