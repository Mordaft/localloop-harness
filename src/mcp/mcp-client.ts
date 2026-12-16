import { trace } from '../diagnostics'
import { McpTransportType } from '../enums'
import type { OpenAiToolSpec } from '../llm/llm-client'
import {
  addMcpServer,
  listMcpServers,
  updateMcpServer,
  type StoredMcpServer,
} from '../memory/app-db'

export interface McpToolDefinition {
  serverName: string
  serverUrl: string
  name: string
  qualifiedName: string
  description: string
  inputSchema: Record<string, unknown>
}

export type McpCapabilityCategory =
  | 'CLI_EXECUTION_AND_BUILD'
  | 'TESTING_AND_VALIDATION'
  | 'FILESYSTEM_AND_WORKSPACE'
  | 'ARCHITECTURE_AND_LANDSCAPE'
  | 'PLANNING_AND_BACKLOG'
  | 'OBSERVABILITY_AND_RCA'
  | 'DOCUMENTATION_AND_KNOWLEDGE'
  | 'GENERAL_PURPOSE'

export interface AnalyzedMcpToolCapability {
  tool: McpToolDefinition
  spec: OpenAiToolSpec
  categories: McpCapabilityCategory[]
  confidenceScore: number
  matchedSignals: string[]
  assignedRoles: string[]
  rationale: string
}

export interface RoleMcpAssignment {
  roleId: string
  roleDescription: string
  tools: AnalyzedMcpToolCapability[]
  specs: OpenAiToolSpec[]
  capabilitiesSummary: McpCapabilityCategory[]
  promptSupplement: string
}

export interface McpCapabilityAssignmentReport {
  analyzedAt: string
  serversQueried: string[]
  tools: AnalyzedMcpToolCapability[]
  registry: Map<string, McpToolDefinition>
  allSpecs: OpenAiToolSpec[]
  roleAssignments: Record<string, RoleMcpAssignment>
}

export interface McpAuthConnectContext {
  agentId?: string
  agentName?: string
  workspace?: string
  sessionId?: string
  /** Intérprete CLI preferido para ejecuciones Tether (ej. 'cmd.exe', 'pwsh', 'powershell.exe', 'git-bash', 'bash', 'zsh', 'sh'). */
  shell?: string
  waitForApproval?: boolean
  approvalTimeoutMs?: number
  pollIntervalMs?: number
  forceReconnect?: boolean
  onAuthStatus?: (message: string, status: 'pending_approval' | 'authorized' | 'failed') => void
}

export interface TetherShellInfo {
  name: string
  version?: string
  path?: string
  args?: string[]
  syntax_hint?: string
}

export interface TetherEnvironmentInfo {
  os?: string
  os_version?: string
  arch?: string
  default_shell?: string
  available_shells: string[]
  shells?: TetherShellInfo[]
  instructions?: string
}

export interface TetherSessionInfo {
  sessionId: string
  serverUrl: string
  originKey: string
  workspace?: string
  shell?: string
  state?: string
  lastUsedAt: number
}

export interface TetherListedSession {
  sessionId: string
  shell?: string
  state?: string
  workspace?: string
  relCwd?: string
}

interface ResolvedMcpEndpoint {
  mode: 'http-post' | 'classic-sse'
  postUrl: string
  sseUrl?: string
  sessionId?: string
}

const resolvedEndpointCache = new Map<string, ResolvedMcpEndpoint>()
const serverAuthTokenCache = new Map<string, string>()
const inFlightAuthPromises = new Map<string, Promise<string | null>>()
const tetherTokenWorkspaceCache = new Map<string, string>()
const tetherEnvironmentCache = new Map<string, TetherEnvironmentInfo>()
const tetherSessionsByOriginAndShell = new Map<string, string>()
const tetherSessionShellById = new Map<string, string>()
const trackedTetherSessions = new Map<string, TetherSessionInfo>()
const inFlightTetherSessionOpens = new Map<string, Promise<string>>()
const closingTetherSessionIds = new Set<string>()

export const MAX_TRACKED_TETHER_SESSIONS_PER_ORIGIN = 2

export function isTetherMaxSessionsError(text?: string): boolean {
  if (!text) return false
  return /\b(?:max(?:imum)?\s+(?:number\s+of\s+)?(?:open\s+|active\s+|concurrent\s+)?sessions?|too\s+many\s+(?:open\s+|active\s+)?sessions?|session\s+limit(?:\s+reached|\s+exceeded)?|max_sessions|limit\s+of\s+\d+\s+(?:open\s+)?sessions?)\b/i.test(
    text,
  )
}

export function isTetherSessionUnusableSignal(params: {
  exitCode?: number
  text?: string
  waitingForInput?: boolean
  state?: string
  threwError?: boolean
}): boolean {
  if (params.threwError) return true
  if (params.exitCode === -1) return true
  if (params.waitingForInput) return true
  const st = (params.state || '').trim()
  if (
    st &&
    /^(?:BUSY|RUNNING|WAITING|WAITING_FOR_INPUT|BLOCKED|EXITED|CLOSED|DEAD|ERROR|TERMINATED|CORRUPTED)$/i.test(
      st,
    )
  ) {
    return true
  }
  const text = params.text || ''
  if (!text) return false
  if (/__tether_ec|__:\$\{__tethe/i.test(text)) return true
  return /\b(?:session\s+is\s+(?:busy|closed|dead|exited|terminated|not\s+usable|unusable|locked)|already\s+running|pty\s+(?:closed|exited|eof|broken|timed?\s*out|hung)|command\s+timed?\s*out|execution\s+timed?\s*out|timed?\s*out\s+waiting|broken\s+pipe|eof\s+reading\s+pty|process\s+exited)\b/i.test(
    text,
  )
}

function isLikelyTetherPtySessionId(id?: string): boolean {
  if (!id || typeof id !== 'string') return false
  const trimmed = id.trim()
  if (!trimmed) return false
  // Evitar confundir IDs numéricos de sesión de LocalLoop (IndexedDB, ej. "42") con IDs PTY de Tether
  if (/^\d+$/.test(trimmed)) return false
  return true
}

let cachedCapabilityReport: McpCapabilityAssignmentReport | null = null
let cachedCapabilityTimestamp = 0
const CAPABILITY_CACHE_TTL_MS = 300_000 // 5 minutos de validez de caché de capacidades

/**
 * Determina si una ruta es una ruta absoluta válida del sistema operativo anfitrión.
 */
export function isAbsoluteOsPath(val: unknown): boolean {
  if (typeof val !== 'string') return false
  const trimmed = val.trim()
  if (
    !trimmed ||
    trimmed === 'localloop-workspace' ||
    trimmed === 'workspace' ||
    trimmed.includes('...') ||
    trimmed.includes('<') ||
    trimmed.includes('>') ||
    trimmed.includes('|') ||
    trimmed.includes('*') ||
    trimmed.includes('?')
  ) {
    return false
  }
  return /^([a-zA-Z]:[\\/]|\\\\|\/(?!workspace\b)[a-zA-Z0-9._-]+)/.test(trimmed)
}

/**
 * Sanitiza rutas para el entorno confinado de Tether:
 * - Una vez abierta la sesión, Tether asume rutas estrictamente relativas al workspace.
 * - Elimina letras de unidad, barras iniciales y traversals ('..').
 */
export function sanitizePathForTetherSandbox(pathOrDir: string): string {
  if (!pathOrDir) return '.'
  let clean = pathOrDir.replace(/^[a-zA-Z]:[\\/]/, '').replace(/^[\\/]+/, '')
  const segments = clean.split(/[\\/]+/).filter((seg) => seg && seg !== '..' && seg !== '.')
  return segments.length > 0 ? segments.join('/') : '.'
}

/**
 * Sanitiza comandos para el entorno restringido de Tether y su Command Guard:
 * - Elimina prefijos `cd <workspace> &&` o `cd /d <workspace> &&` ya que la PTY ya corre dentro del workspace_root.
 * - Sustituye referencias a la ruta absoluta del workspace por '.' para evitar violación de ABSOLUTE_PATH.
 * - Elimina cualquier cambio de directorio absoluto inicial hacia letras de unidad de Windows.
 */
export function sanitizeCommandForTether(command: string, workspaceRoot?: string): string {
  if (!command) return ''
  let clean = command

  if (workspaceRoot) {
    const wsNormalized = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')
    const wsEscaped = wsNormalized
      .split('/')
      .map((seg) => seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\\\/]+')
    // Eliminar cd /d "C:/..." && o cd "C:/..." &&
    const cdRegex = new RegExp(`^\\s*cd(?:\\s+\\/[dD])?\\s+["']?${wsEscaped}["']?\\s*(?:&&|;)?\\s*`, 'i')
    clean = clean.replace(cdRegex, '')
    // Reemplazar referencias a la ruta absoluta del workspace por '.'
    const wsRefRegex = new RegExp(`["']?${wsEscaped}[/\\\\]?["']?`, 'gi')
    clean = clean.replace(wsRefRegex, '.')
  }

  // Eliminar cualquier cd inicial a una ruta absoluta de unidad de disco (ej: cd /d C:\... &&)
  clean = clean.replace(/^\s*cd(?:\s+\/[dD])?\s+["']?[a-zA-Z]:[\\/][^"';&]+["']?\s*(?:&&|;)?\s*/i, '')

  return clean.trim()
}

const CAPABILITY_RULES: Array<{
  category: Exclude<McpCapabilityCategory, 'GENERAL_PURPOSE'>
  label: string
  keywords: RegExp
}> = [
    {
      category: 'CLI_EXECUTION_AND_BUILD',
      label: 'Ejecución CLI, Shell, Compilación y Construcción',
      keywords:
        /\b(exec|execute|run|command|cmd|shell|cli|terminal|bash|sh|powershell|pwsh|spawn|process|script|build|compile|bundle|npm|pnpm|yarn|npx|tsc|vite|cargo|go|python|node|install|setup|make|docker|tether)\b/i,
    },
    {
      category: 'TESTING_AND_VALIDATION',
      label: 'Pruebas Automatizadas, Validación, Linting y Auditoría',
      keywords:
        /\b(test|tests|testing|vitest|jest|mocha|pytest|assert|assertion|verify|validation|validate|check|lint|eslint|biome|typecheck|audit|e2e|browser|playwright|cypress|webdriver|qa|coverage|smoke|benchmark|security|vulnerability|scan)\b/i,
    },
    {
      category: 'FILESYSTEM_AND_WORKSPACE',
      label: 'Sistema de Archivos, Workspace y Control de Versiones',
      keywords:
        /\b(file|files|filesystem|fs|read|write|edit|patch|create|delete|remove|mkdir|dir|directory|folder|list|ls|tree|search|grep|rg|find|glob|workspace|path|git|commit|diff|branch|status|repo|repository)\b/i,
    },
    {
      category: 'ARCHITECTURE_AND_LANDSCAPE',
      label: 'Arquitectura Empresarial, Catálogo de Servicios, Contratos y Esquemas',
      keywords:
        /\b(arch|architecture|landscape|catalog|service|services|contract|contracts|schema|openapi|swagger|graphql|grpc|proto|c4|diagram|mermaid|debt|governance|dependency|dependencies|graph|design|blueprint|component|topology|database|sql|db|api)\b/i,
    },
    {
      category: 'PLANNING_AND_BACKLOG',
      label: 'Planificación, Backlog, Gobierno de Proyecto y Requisitos',
      keywords:
        /\b(plan|planning|backlog|issue|issues|ticket|task|tasks|milestone|sprint|roadmap|project|story|epic|requirement|requirements|jira|linear|kanban|estimate|kpi|outcome|alignment)\b/i,
    },
    {
      category: 'OBSERVABILITY_AND_RCA',
      label: 'Observabilidad, Diagnóstico, Logs y Análisis de Causa Raíz (RCA)',
      keywords:
        /\b(log|logs|trace|tracing|error|errors|exception|stack|diagnos|diagnostic|rca|root_cause|metric|metrics|telemetry|health|ping|monitor|debug|debugger|inspect|profile|crash|incident|alert|port|network)\b/i,
    },
    {
      category: 'DOCUMENTATION_AND_KNOWLEDGE',
      label: 'Documentación, Conocimiento, Memoria y Sincronización',
      keywords:
        /\b(doc|docs|documentation|guide|readme|manual|wiki|knowledge|memory|engram|report|markdown|adr|changelog|spec|specification|reference|fetch|web|url|query|summarize|sync|context7|ctx7|library|libraries|resolve-library-id|query-docs|resolve_library_id|query_docs)\b/i,
    },
  ]

/**
 * Patrones conocidos de error en salidas de terminal CLI (compiladores, bundlers, gestores de paquetes y runtimes).
 */
export const KNOWN_CLI_ERROR_PATTERNS: Array<{ pattern: RegExp; description: string }> = [
  { pattern: /\berror TS\d+:/i, description: 'Error de tipos o sintaxis de TypeScript' },
  { pattern: /\bTS\d+:\s*error\b/i, description: 'Error de TypeScript' },
  { pattern: /\bfailed to compile\b/i, description: 'Fallo de compilación' },
  { pattern: /\bcompilation failed\b/i, description: 'Fallo de compilación' },
  { pattern: /\bbuild failed\b/i, description: 'Fallo en proceso de build' },
  { pattern: /\bpre-transform error\b/i, description: 'Error de pre-transformación de Vite' },
  { pattern: /\brollup failed\b/i, description: 'Error de empaquetado de Rollup' },
  { pattern: /\bcould not resolve entry module\b/i, description: 'Módulo de entrada no encontrado' },
  { pattern: /\b(?:command not found|is not recognized as an internal or external command)\b/i, description: 'Comando o ejecutable no encontrado' },
  { pattern: /\bcannot find module\b/i, description: 'Módulo o archivo no encontrado' },
  { pattern: /\bfailed to resolve import\b/i, description: 'Importación no resuelta' },
  { pattern: /\bcannot find package\b/i, description: 'Paquete de dependencias no encontrado' },
  { pattern: /\bERR_MODULE_NOT_FOUND\b/i, description: 'Módulo no resuelto en Node.js' },
  { pattern: /\bmodule parse failed\b/i, description: 'Fallo al parsear módulo' },
  { pattern: /\b(?:npm|pnpm|yarn)\s+(?:err!|error|err\b)/i, description: 'Error de gestor de paquetes npm/pnpm/yarn' },
  { pattern: /\bmissing script:/i, description: 'Script no definido en package.json' },
  { pattern: /\b(?:syntaxerror|typeerror|referenceerror|rangeerror):/i, description: 'Excepción de sintaxis o tipo en tiempo de ejecución' },
  { pattern: /\b(?:unhandled rejection|unhandledpromiserejection)\b/i, description: 'Promesa rechazada no capturada' },
  { pattern: /\b(?:panic:|fatal error:)/i, description: 'Pánico o error fatal en runtime nativo' },
  { pattern: /\b(?:FAIL\s+|tests failed|\b[1-9]\d*\s+failed\b)\b/i, description: 'Fallo en batería de pruebas' },
  { pattern: /\b(?:enoent:|eacces:|eaddrinuse)\b/i, description: 'Error de sistema de archivos o red' },
  { pattern: /\bsh:\s*(?:line\s*\d+:)?\s*[\w\.\-]+:\s*not found\b/i, description: 'Binario shell no encontrado' },
  { pattern: /\b(vite|tsc|node|go|dotnet|cargo):\s*(?:command\s*)?not found\b/i, description: 'Herramienta de compilación no encontrada' },
  { pattern: /\b(?:session_id|sessionId|session\s*id)\s+(?:is\s+required|not\s+found|required|invalid)\b/i, description: 'Error de sesión en MCP/Tether (session_id ausente o inválido)' },
  { pattern: /"(?:isError|error)"\s*:\s*true\b/i, description: 'Error explícito en respuesta JSON MCP (isError: true)' },
  { pattern: /\b(?:missing\s+required\s+(?:argument|parameter)|required\s+parameter\s+missing)\b/i, description: 'Parámetro obligatorio faltante en llamada MCP' },
  { pattern: /\binvalid\s+shell\b|\bshell\s+mismatch:/i, description: 'Intérprete CLI (shell) inválido o incompatible con la sesión activa en Tether' },
  { pattern: /\bdoes\s+not\s+support\s+["']?(?:&&|\|\|)["']?\s+statement\s+chaining\b/i, description: 'Incompatibilidad sintáctica de operadores && / || en Windows PowerShell 5.x' },
]

/**
 * Evalúa estáticamente si una salida de texto contiene señales claras de error.
 */
export function detectStaticErrorSignals(output: string, exitCode?: number): {
  hasErrors: boolean
  detectedErrors: string[]
} {
  const detectedErrors: string[] = []

  if (exitCode !== undefined && exitCode !== 0) {
    detectedErrors.push(`El proceso finalizó con código de salida no nulo: ${exitCode}`)
  }

  for (const item of KNOWN_CLI_ERROR_PATTERNS) {
    if (item.pattern.test(output)) {
      detectedErrors.push(item.description)
    }
  }

  return {
    hasErrors: detectedErrors.length > 0,
    detectedErrors,
  }
}

interface RoleCapabilityProfile {
  roleId: string
  description: string
  acceptAll?: boolean
  primaryCategories: McpCapabilityCategory[]
  secondaryCategories: McpCapabilityCategory[]
  usageDirective: string
}

export const ROLE_CAPABILITY_MATRIX: RoleCapabilityProfile[] = [
  {
    roleId: 'ProjectRigor_Interviewer',
    description: 'Fase 0.1 - Descubrimiento de Negocio y Entrevista Rigurosa',
    primaryCategories: ['ARCHITECTURE_AND_LANDSCAPE', 'PLANNING_AND_BACKLOG', 'DOCUMENTATION_AND_KNOWLEDGE'],
    secondaryCategories: [],
    usageDirective:
      'Utiliza las herramientas MCP de arquitectura, planificación o conocimiento asignadas para inspeccionar el ecosistema antes de consolidar las necesidades de negocio y arquitectura.',
  },
  {
    roleId: 'EnterpriseArch_MCP_Connector',
    description: 'Fase 0.2 - Conector MCP de Paisaje Arquitectónico',
    acceptAll: true,
    primaryCategories: [
      'ARCHITECTURE_AND_LANDSCAPE',
      'CLI_EXECUTION_AND_BUILD',
      'FILESYSTEM_AND_WORKSPACE',
      'TESTING_AND_VALIDATION',
      'PLANNING_AND_BACKLOG',
      'OBSERVABILITY_AND_RCA',
      'DOCUMENTATION_AND_KNOWLEDGE',
      'GENERAL_PURPOSE',
    ],
    secondaryCategories: [],
    usageDirective:
      'Invoca proactivamente las herramientas MCP descubiertas para inventariar servicios, validar el entorno CLI/sistema y extraer contratos o estado real del paisaje tecnológico.',
  },
  {
    roleId: 'BusinessEnterpriseArch_Alignment',
    description: 'Fase 1.1 - Alineación de Negocio y Arquitectura Empresarial',
    primaryCategories: ['ARCHITECTURE_AND_LANDSCAPE', 'PLANNING_AND_BACKLOG', 'DOCUMENTATION_AND_KNOWLEDGE'],
    secondaryCategories: [],
    usageDirective:
      'Emplea las herramientas MCP de arquitectura y documentación para contrastar el modelo As-Is / To-Be con los activos reales del entorno.',
  },
  {
    roleId: 'GovernanceProject_Planner',
    description: 'Fase 1 - Planificador de Solución, Proyectos y DAG',
    primaryCategories: [
      'PLANNING_AND_BACKLOG',
      'ARCHITECTURE_AND_LANDSCAPE',
      'DOCUMENTATION_AND_KNOWLEDGE',
    ],
    secondaryCategories: [],
    usageDirective:
      'Usa las herramientas MCP de arquitectura, planificación y documentación (p. ej. Context7 si está validado) para contrastar servicios existentes y tecnologías vigentes durante la planificación de Fase 1. NO ejecutes comandos CLI ni crees carpetas en esta fase.',
  },
  {
    roleId: 'ComponentTechnical_Designer',
    description: 'Fase 2.1 / 2.3 - Diseñador Técnico de Componentes y Orquestador desde Especificación',
    primaryCategories: ['ARCHITECTURE_AND_LANDSCAPE', 'DOCUMENTATION_AND_KNOWLEDGE'],
    secondaryCategories: [],
    usageDirective:
      'Apóyate en las herramientas MCP de arquitectura y documentación (p. ej. Context7 si está validado) para contrastar contratos de librerías oficiales y esquemas antes de fijar el diseño técnico del componente.',
  },
  {
    roleId: 'Design_Coordinator',
    description: 'Fase 2.2 - Coordinador Global de Diseños Técnicos, Contratos y Requisitos de Plataforma',
    primaryCategories: ['ARCHITECTURE_AND_LANDSCAPE', 'DOCUMENTATION_AND_KNOWLEDGE'],
    secondaryCategories: [],
    usageDirective:
      'Contrasta todas las especificaciones técnicas generadas en Fase 2.1 frente a la arquitectura de solución y los requisitos de plataforma del scaffolding de Fase 1.5, actualizando selectivamente las especificaciones que requieran armonización en .localloop/[proyecto/]doc/fase-2-diseno-tecnico/.',
  },
  {
    roleId: 'EnterpriseArch_Gatekeeper',
    description: 'Fase 2.2 - Gatekeeper de Arquitectura Empresarial y Calidad (Dictamen Breve)',
    primaryCategories: [],
    secondaryCategories: [],
    usageDirective:
      'Emite tu dictamen breve exclusivamente con base en las especificaciones y contexto ya cargados en el turno, sin invocar herramientas MCP externas.',
  },
  {
    roleId: 'Project_Scaffolder',
    description: 'Fase 1.5 - Ingeniero de Scaffolding por Proyecto (Generadores Automáticos, Estructura WBS y Build Base)',
    primaryCategories: [
      'CLI_EXECUTION_AND_BUILD',
      'FILESYSTEM_AND_WORKSPACE',
      'DOCUMENTATION_AND_KNOWLEDGE',
    ],
    secondaryCategories: [],
    usageDirective:
      'Usa Tether CLI prioritariamente para inspeccionar los SDKs/herramientas instalados en el host, analizar y seleccionar el generador estándar oficial de cada tecnología (consultando Context7 si está disponible), ejecutar el generador en cada carpeta de proyecto para crear el artefacto vacío base y compilarlo en verde (exitCode=0) antes de habilitar la Fase 2.',
  },
  {
    roleId: 'Component_Implementer',
    description: 'Fase 3.1 - Codificación Integral de Componente (Código + Tests Unitarios en un Paso)',
    primaryCategories: ['DOCUMENTATION_AND_KNOWLEDGE'],
    secondaryCategories: [],
    usageDirective:
      'Implementa en un solo paso todo el código fuente y las pruebas unitarias del componente guardándolos con fs_write_file (sin ejecutar pruebas ni comandos CLI en este paso, ya que se validan en Fase 3.2), respetando el marco arquitectónico congelado en [S3] y las reglas de [S5]. Utiliza Context7 solo si necesitas verificar APIs vigentes de librerías.',
  },
  {
    roleId: 'QA_Tester_Builder',
    description: 'Fase 3 - QA Tester & Builder (Dependencias en manifiestos vía Tether, Build y Pruebas Unitarias)',
    primaryCategories: [
      'TESTING_AND_VALIDATION',
      'CLI_EXECUTION_AND_BUILD',
      'DOCUMENTATION_AND_KNOWLEDGE',
    ],
    secondaryCategories: ['OBSERVABILITY_AND_RCA'],
    usageDirective:
      'Utiliza Tether CLI para resolver/instalar dependencias estándar en archivos de compilación/manifiestos (ej. package.json, requirements.txt, pyproject.toml, go.mod), ejecutar un build limpio global y lanzar todas las pruebas unitarias. PROHIBIDO modificar ficheros fuente de la aplicación o pruebas unitarias.',
  },
  {
    roleId: 'UnitTest_Engineer',
    description: 'Fase 3 - QA Tester & Builder (Alias UnitTest_Engineer)',
    primaryCategories: [
      'TESTING_AND_VALIDATION',
      'CLI_EXECUTION_AND_BUILD',
      'DOCUMENTATION_AND_KNOWLEDGE',
    ],
    secondaryCategories: ['OBSERVABILITY_AND_RCA'],
    usageDirective:
      'Utiliza Tether CLI para resolver dependencias en archivos de compilación/manifiestos, ejecutar el build global y lanzar todas las pruebas unitarias sin modificar código fuente ni tests.',
  },
  {
    roleId: 'E2EAutomation_Runner',
    description: 'Fase 4.1 - Ejecutor de Pruebas E2E e Integración de Sistema',
    primaryCategories: ['TESTING_AND_VALIDATION', 'CLI_EXECUTION_AND_BUILD', 'OBSERVABILITY_AND_RCA'],
    secondaryCategories: [],
    usageDirective:
      'Utiliza las herramientas MCP para lanzar pruebas end-to-end, levantar o sondar servicios, ejecutar validaciones integrales por CLI y recolectar evidencias reales de ejecución.',
  },
  {
    roleId: 'BusinessOutcome_Auditor',
    description: 'Fase 4.2 - Auditor de Resultados de Negocio y KPIs (Síntesis HITL)',
    primaryCategories: [],
    secondaryCategories: [],
    usageDirective:
      'Sintetiza el informe ejecutivo para la aprobación formal de negocio a partir de las evidencias consolidadas del turno, sin invocar herramientas externas.',
  },
  {
    roleId: 'RootCause_Analyzer',
    description: 'Fase 5.1 - Analizador de Causa Raíz (RCA) y Diagnóstico (Solo Lectura)',
    primaryCategories: ['OBSERVABILITY_AND_RCA', 'DOCUMENTATION_AND_KNOWLEDGE'],
    secondaryCategories: ['ARCHITECTURE_AND_LANDSCAPE'],
    usageDirective:
      'Emplea las herramientas MCP de observabilidad, arquitectura y documentación (p. ej. Context7) en modo estrictamente solo lectura para contrastar logs, incompatibilidades de librerías y aislar la causa raíz exacta.',
  },
  {
    roleId: 'BusinessEnterpriseArch_ReSpec',
    description: 'Fase 5.2 - Re-Especificador de Arquitectura y Resiliencia',
    primaryCategories: ['ARCHITECTURE_AND_LANDSCAPE', 'PLANNING_AND_BACKLOG', 'DOCUMENTATION_AND_KNOWLEDGE'],
    secondaryCategories: [],
    usageDirective:
      'Consulta el estado del proyecto y la arquitectura mediante MCP para formular una re-especificación viable tras un bloqueo o fallo.',
  },
  {
    roleId: 'Backlog_Manager',
    description: 'Fase 5.3 - Gestor de Backlog Evolutivo',
    primaryCategories: ['PLANNING_AND_BACKLOG'],
    secondaryCategories: [],
    usageDirective:
      'Sincroniza o consulta ítems del backlog y tareas correctivas utilizando las herramientas MCP asignadas.',
  },
  {
    roleId: 'ProjectProgress_Projector',
    description: 'Fase 6.1 - Proyector de Progreso Ejecutivo del Proyecto (Síntesis Documental)',
    primaryCategories: [],
    secondaryCategories: [],
    usageDirective:
      'Consolida el informe ejecutivo de progreso a partir de las evidencias ya proyectadas.',
  },
  {
    roleId: 'SystemDocumentation_Synchronizer',
    description: 'Fase 6.2 - Sincronizador de Documentación Viva del Sistema (Síntesis Final)',
    primaryCategories: [],
    secondaryCategories: [],
    usageDirective:
      'Consolida el resumen final de cierre a partir de los documentos ya generados en doc/, LANDSCAPE.md y MANUAL_DE_PROCESOS.md.',
  },
  {
    roleId: 'skill_general',
    description: 'Asistente General de Ingeniería',
    acceptAll: true,
    primaryCategories: [
      'CLI_EXECUTION_AND_BUILD',
      'TESTING_AND_VALIDATION',
      'FILESYSTEM_AND_WORKSPACE',
      'ARCHITECTURE_AND_LANDSCAPE',
      'PLANNING_AND_BACKLOG',
      'OBSERVABILITY_AND_RCA',
      'DOCUMENTATION_AND_KNOWLEDGE',
      'GENERAL_PURPOSE',
    ],
    secondaryCategories: [],
    usageDirective:
      'Tienes acceso completo a las herramientas MCP activas para ejecutar comandos, inspeccionar archivos, validar pruebas y consultar arquitectura.',
  },
  {
    roleId: 'skill_architect',
    description: 'Arquitecto de Software y Sistemas',
    primaryCategories: ['ARCHITECTURE_AND_LANDSCAPE', 'PLANNING_AND_BACKLOG', 'DOCUMENTATION_AND_KNOWLEDGE', 'FILESYSTEM_AND_WORKSPACE'],
    secondaryCategories: ['CLI_EXECUTION_AND_BUILD', 'TESTING_AND_VALIDATION', 'GENERAL_PURPOSE'],
    usageDirective:
      'Usa las herramientas MCP para analizar la estructura del sistema, dependencias y contratos arquitectónicos.',
  },
  {
    roleId: 'skill_coder',
    description: 'Desarrollador Full-Stack y Constructor',
    primaryCategories: ['CLI_EXECUTION_AND_BUILD', 'FILESYSTEM_AND_WORKSPACE', 'TESTING_AND_VALIDATION'],
    secondaryCategories: ['DOCUMENTATION_AND_KNOWLEDGE', 'OBSERVABILITY_AND_RCA', 'GENERAL_PURPOSE'],
    usageDirective:
      'Ejecuta comandos de construcción, compilación y pruebas vía MCP para validar tus cambios de código.',
  },
  {
    roleId: 'skill_security',
    description: 'Auditor de Seguridad y Resiliencia',
    primaryCategories: ['TESTING_AND_VALIDATION', 'OBSERVABILITY_AND_RCA', 'CLI_EXECUTION_AND_BUILD', 'FILESYSTEM_AND_WORKSPACE'],
    secondaryCategories: ['ARCHITECTURE_AND_LANDSCAPE', 'GENERAL_PURPOSE'],
    usageDirective:
      'Usa las herramientas MCP para auditar dependencias, ejecutar escaneos y verificar la postura de seguridad del código.',
  },
  {
    roleId: 'subagent_leaf',
    description: 'Subagente Fractal de Ejecución Atómica',
    primaryCategories: ['CLI_EXECUTION_AND_BUILD', 'FILESYSTEM_AND_WORKSPACE', 'TESTING_AND_VALIDATION'],
    secondaryCategories: ['DOCUMENTATION_AND_KNOWLEDGE', 'OBSERVABILITY_AND_RCA', 'GENERAL_PURPOSE'],
    usageDirective:
      'Como subagente de ejecución atómica, puedes invocar estas herramientas MCP para ejecutar comandos CLI, construir artefactos o verificar pruebas antes de emitir ejecutar_tarea_atomica.',
  },
]

function getServerOriginKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim())
    const host = parsed.hostname === '127.0.0.1' ? 'localhost' : parsed.hostname
    const defaultPort = parsed.protocol === 'https:' ? '443' : '80'
    return `${parsed.protocol}//${host}:${parsed.port || defaultPort}`
  } catch {
    return rawUrl.trim()
  }
}

function normalizeTetherWorkspaceKey(workspace?: string): string {
  if (!workspace || typeof workspace !== 'string') return ''
  const norm = workspace.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-zA-Z]:\//.test(norm) ? norm.toLowerCase() : norm
}

function getAuthTokenCacheKey(serverUrl: string, workspace?: string): string {
  const originKey = getServerOriginKey(serverUrl)
  const wsKey = normalizeTetherWorkspaceKey(workspace)
  return wsKey ? `${originKey}::ws::${wsKey}` : originKey
}

function getStoredWorkspaceToken(server: StoredMcpServer, workspace?: string): string | undefined {
  if (!isTetherServer(server)) {
    return server.authToken
  }
  const wsKey = normalizeTetherWorkspaceKey(workspace)
  if (wsKey) {
    const mapped = server.authTokensByWorkspace?.[wsKey]?.token
    if (mapped) return mapped
    // Migración retrocompatible solo si el token legado pertenecía exactamente a este mismo workspace
    if (server.authToken && normalizeTetherWorkspaceKey(server.workspace) === wsKey) {
      return server.authToken
    }
    return undefined
  }
  return server.authToken
}

/**
 * Resuelve el workspace efectivo para Tether cuando un llamador omite `authContext.workspace`
 * (p. ej. sub-agentes fractales o herramientas invocadas sin contexto de sesión explícito),
 * evitando misses en `authTokensByWorkspace` / `serverAuthTokenCache` que derivarían en HTTP 401.
 */
function resolveEffectiveTetherWorkspace(
  server: StoredMcpServer,
  explicitWorkspace?: string,
): string | undefined {
  const trimmed = explicitWorkspace?.trim()
  if (trimmed) return trimmed
  if (!isTetherServer(server)) return undefined

  const originKey = getServerOriginKey(server.url)
  const cachedWs = tetherTokenWorkspaceCache.get(originKey)?.trim()
  if (cachedWs) return cachedWs

  const mapEntries = Object.entries(server.authTokensByWorkspace || {}).filter(
    ([wsKey, rec]) => Boolean(wsKey && rec?.token),
  )
  if (mapEntries.length > 0) {
    mapEntries.sort((a, b) =>
      String(b[1]?.authorizedAt || '').localeCompare(String(a[1]?.authorizedAt || '')),
    )
    return mapEntries[0][0]
  }

  return server.workspace?.trim() || undefined
}

export function getCachedServerAuthToken(
  serverUrl: string,
  fallbackToken?: string,
  workspace?: string,
): string | undefined {
  const cacheKey = getAuthTokenCacheKey(serverUrl, workspace)
  if (fallbackToken) {
    serverAuthTokenCache.set(cacheKey, fallbackToken)
    return fallbackToken
  }
  return serverAuthTokenCache.get(cacheKey)
}

export function setCachedServerAuthToken(serverUrl: string, token: string, workspace?: string): void {
  const cacheKey = getAuthTokenCacheKey(serverUrl, workspace)
  serverAuthTokenCache.set(cacheKey, token)
}

/**
 * Determina si un nombre de host corresponde a la máquina local (localhost, loopback IPv4/IPv6).
 */
export function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '0.0.0.0'
  )
}

/**
 * Identifica si un servidor MCP corresponde a la integración especializada de Tether (daemon local /auth/connect).
 */
export function isTetherServer(server: { name: string; url: string }): boolean {
  const n = (server.name || '').toLowerCase()
  const u = (server.url || '').toLowerCase()
  return (
    n.includes('tether') ||
    u.includes('tether') ||
    u.includes(':7432') ||
    u.includes(':7434')
  )
}

/**
 * Identifica si un servidor MCP corresponde a la integración especializada de Context7 (Upstash / documentación en tiempo real).
 */
export function isContext7Server(server: { name: string; url: string }): boolean {
  const n = (server.name || '').toLowerCase()
  const u = (server.url || '').toLowerCase()
  return (
    n.includes('context7') ||
    u.includes('context7') ||
    n === 'ctx7' ||
    u.includes('context7.com')
  )
}

/**
 * Ejecuta `fetch` hacia un servidor MCP.
 *
 * Si se ejecuta en el navegador servido desde localhost (entorno de desarrollo Vite p. ej. `http://localhost:5173`)
 * contra otro puerto local (p. ej. `http://localhost:7432`) o Context7, enruta automáticamente a través del middleware
 * de desarrollo local `/__mcp_proxy__` de Vite para evitar restricciones de CORS o resolución IPv6.
 *
 * En entornos estáticos o remotos (como GitHub Pages en `*.github.io` o producción HTTPS):
 * - NO se invoca `/__mcp_proxy__` sobre el host remoto, ya que los hosts estáticos rechazan peticiones POST con
 *   HTTP 405 Method Not Allowed y un servidor remoto en la nube no tiene acceso al `localhost` del cliente.
 * - Se realiza `fetch` directo desde el navegador hacia el servidor MCP local.
 * - Si por alguna razón el proxy responde con 404 (no existe), 403 o 405 (método no permitido), se realiza fallback a `fetch` directo.
 */
export async function mcpFetch(url: string, init?: RequestInit): Promise<Response> {
  const hasExternalSignal = Boolean(init?.signal)
  const timeoutController = !hasExternalSignal && typeof AbortController !== 'undefined' ? new AbortController() : null
  const timeoutId = timeoutController ? setTimeout(() => timeoutController.abort(), 12_000) : null
  const effectiveInit: RequestInit | undefined = timeoutController
    ? { ...(init || {}), signal: timeoutController.signal }
    : init

  try {
    const hasBrowserLocation =
      typeof location !== 'undefined' &&
      typeof location.origin === 'string' &&
      location.origin.startsWith('http')

    if (hasBrowserLocation) {
      try {
        const targetUrl = new URL(url)
        const isOriginLocal = isLocalHostname(location.hostname)
        const isLocalTarget = isLocalHostname(targetUrl.hostname)
        const isContext7Target = targetUrl.hostname.includes('context7.com')

        // El middleware local `/__mcp_proxy__` de Vite SOLO existe cuando la propia aplicación
        // se ejecuta desde un servidor local (Vite dev/preview en localhost/127.0.0.1).
        // En hosts estáticos (como GitHub Pages) no existe backend de proxy en dicho origen.
        if (isOriginLocal && (isLocalTarget || isContext7Target) && targetUrl.origin !== location.origin) {
          const proxyUrl = `${location.origin}/__mcp_proxy__?target=${encodeURIComponent(url)}`
          const proxyResp = await fetch(proxyUrl, effectiveInit)
          // Si el proxy no existe (404) o el host rechaza el método (405) o responde 403, fallback a fetch directo
          if (proxyResp.status !== 404 && proxyResp.status !== 405 && proxyResp.status !== 403) {
            return proxyResp
          }
        }
      } catch {
        // Si el proxy no está disponible o falla por red, hacer fallback a fetch directo
      }
    }

    return await fetch(url, effectiveInit)
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

/**
 * Extrae objetos JSON-RPC tanto de respuestas `application/json` como de streams `text/event-stream` (SSE).
 */
export function parseMcpResponseText(rawText: string, expectedId?: string): {
  result?: unknown
  error?: { code?: number; message?: string }
} | null {
  const trimmed = rawText.trim()
  if (!trimmed) return null

  // 1. Intento de JSON directo
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        const match =
          (expectedId ? parsed.find((item) => item && String(item.id) === expectedId) : undefined) ??
          parsed.find((item) => item && ('result' in item || 'error' in item)) ??
          parsed[0]
        return match ?? null
      }
      return parsed
    } catch {
      // Continuar a parseo línea por línea / SSE
    }
  }

  // 2. Parseo de frames SSE (`data: {...}`) o NDJSON
  const lines = trimmed.split(/\r?\n/)
  let lastValidObject: { result?: unknown; error?: { code?: number; message?: string }; id?: unknown } | null = null

  for (const line of lines) {
    const cleanLine = line.trim()
    const jsonCandidate = cleanLine.startsWith('data:') ? cleanLine.slice(5).trim() : cleanLine
    if (!jsonCandidate.startsWith('{')) continue
    try {
      const obj = JSON.parse(jsonCandidate) as {
        id?: unknown
        result?: unknown
        error?: { code?: number; message?: string }
      }
      if ('result' in obj || 'error' in obj) {
        if (expectedId && String(obj.id) === expectedId) {
          return obj
        }
        lastValidObject = obj
      }
    } catch {
      // Ignorar líneas que no sean JSON
    }
  }

  return lastValidObject
}

/**
 * Genera URLs candidatas para servidores MCP expuestos en raíz, `/mcp` o `/sse`.
 * Incluye también el puerto por defecto de tether (7432) si se configuró 7434 por error.
 */
export function buildCandidateMcpUrls(rawUrl: string, serverName = ''): string[] {
  const trimmed = rawUrl.trim()
  if (!trimmed) return []

  // Context7 es un endpoint HTTP JSON-RPC exacto (/mcp); no alternar a endpoints incompatibles /sse
  if (isContext7Server({ name: serverName, url: trimmed })) {
    return [trimmed]
  }

  const isTether =
    serverName.toLowerCase().includes('tether') ||
    trimmed.toLowerCase().includes('tether') ||
    trimmed.includes('7432') ||
    trimmed.includes('7434')

  const candidates: string[] = []

  const addVariants = (origin: string) => {
    if (isTether) {
      // Para Tether, priorizar /mcp (JSON-RPC directo) antes de /sse
      candidates.push(`${origin}/mcp`)
      candidates.push(`${origin}/sse`)
      candidates.push(origin)
    } else {
      candidates.push(trimmed)
      candidates.push(`${origin}/sse`)
      candidates.push(`${origin}/mcp`)
      candidates.push(origin)
    }
  }

  try {
    const parsed = new URL(trimmed)
    const isLocalhost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
    const origins = [parsed.origin]

    if (isLocalhost) {
      if (parsed.hostname === 'localhost') {
        origins.push(`${parsed.protocol}//127.0.0.1${parsed.port ? ':' + parsed.port : ''}`)
      } else if (parsed.hostname === '127.0.0.1') {
        origins.push(`${parsed.protocol}//localhost${parsed.port ? ':' + parsed.port : ''}`)
      }
    }

    if (isTether && parsed.port === '7434') {
      origins.push(`${parsed.protocol}//127.0.0.1:7432`)
      origins.push(`${parsed.protocol}//localhost:7432`)
    }

    for (const orig of origins) {
      addVariants(orig.replace(/\/+$/, ''))
    }
  } catch {
    candidates.push(trimmed)
  }

  return Array.from(new Set(candidates))
}

/**
 * Extrae el token Bearer de la respuesta JSON de `/auth/connect`.
 */
function extractAuthTokenFromResponse(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const directCandidates = [
    obj.token,
    obj.access_token,
    obj.accessToken,
    obj.api_key,
    obj.apiKey,
    obj.jwt,
    obj.secret,
  ]
  for (const c of directCandidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim()
    }
  }
  if (obj.data && typeof obj.data === 'object') {
    const nested = extractAuthTokenFromResponse(obj.data)
    if (nested) return nested
  }
  if (obj.result && typeof obj.result === 'object') {
    const nested = extractAuthTokenFromResponse(obj.result)
    if (nested) return nested
  }
  return null
}

/**
 * Realiza el flujo de autenticación en `/auth/connect` proporcionando:
 * `{ agent_id, agent_name, workspace }`
 * y espera/verifica la autorización del usuario antes de comenzar a trabajar.
 */
export async function authenticateMcpServer(
  server: StoredMcpServer,
  context?: McpAuthConnectContext,
): Promise<string | null> {
  // Context7 utiliza directamente su API Key / Bearer token y no utiliza el endpoint /auth/connect de Tether
  if (isContext7Server(server)) {
    const existingToken = getCachedServerAuthToken(server.url, server.authToken) ?? server.authToken ?? null
    if (existingToken) {
      server.authToken = existingToken
      server.authStatus = 'authorized'
      setCachedServerAuthToken(server.url, existingToken)
      if (server.id) {
        try {
          await updateMcpServer(server.id, { authToken: existingToken, authStatus: 'authorized' })
        } catch {
          // ignore
        }
      }
      context?.onAuthStatus?.(`✅ Context7 configurado con API Key.`, 'authorized')
      return existingToken
    }
    server.authStatus = 'none'
    context?.onAuthStatus?.(`ℹ️ Context7 configurado sin API Key (modo público).`, 'authorized')
    return null
  }

  const originKey = getServerOriginKey(server.url)
  const isTether = isTetherServer(server)
  const rawWs = (
    isTether
      ? resolveEffectiveTetherWorkspace(server, context?.workspace) || ''
      : context?.workspace || server.workspace || ''
  ).trim()
  const normalizedWs = rawWs ? rawWs.replace(/\\/g, '/').replace(/\/+$/, '') : ''
  const wsKey = normalizeTetherWorkspaceKey(normalizedWs)
  const authLockKey = isTether && wsKey ? `${originKey}::ws::${wsKey}` : originKey

  if (!context?.forceReconnect) {
    const storedTokenForWs = getStoredWorkspaceToken(server, normalizedWs)
    const existingToken = getCachedServerAuthToken(
      server.url,
      storedTokenForWs,
      isTether ? normalizedWs : undefined,
    )
    if (existingToken) {
      setCachedServerAuthToken(server.url, existingToken, isTether ? normalizedWs : undefined)
      if (isTether && normalizedWs) {
        tetherTokenWorkspaceCache.set(originKey, normalizedWs)
      }
      return existingToken
    }
    const inFlight = inFlightAuthPromises.get(authLockKey)
    if (inFlight) {
      return inFlight
    }
  } else if (isTether) {
    await closeAllTetherSessions({
      serverUrl: server.url,
      workspace: normalizedWs || undefined,
      includeRemoteList: false,
      authContext: { ...context, forceReconnect: false },
    }).catch(() => {})
    clearTetherSessionsForOrigin(originKey, normalizedWs || undefined)
    serverAuthTokenCache.delete(getAuthTokenCacheKey(server.url, normalizedWs || undefined))
  }

  const authPromise = (async (): Promise<string | null> => {
    const generatedGuid =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10)

    const agentId = (context?.agentId || server.agentId || `localloop-agent-${generatedGuid}`).trim()
    const agentName = (context?.agentName || server.agentName || 'LocalLoop SDLC Agent').trim()
    if (isTether && rawWs.includes('...')) {
      throw new Error(
        `[Tether Error Crítico] La ruta de workspace para Tether contiene puntos suspensivos ficticios ("${rawWs}"). Debes indicar la ruta absoluta real en el disco anfitrión.`,
      )
    }
    const workspace = rawWs

    const candidateUrls = buildCandidateMcpUrls(server.url, server.name)
    const candidateAuthUrls = Array.from(
      new Set(
        candidateUrls.map((u) => {
          try {
            return new URL('/auth/connect', u).toString()
          } catch {
            return `${u.replace(/\/+$/, '')}/auth/connect`
          }
        }),
      ),
    )

    const statusMsg = `🔐 Solicitando autenticación en ${server.name} (/auth/connect) con { agent_id: "${agentId}", agent_name: "${agentName}", workspace: "${workspace}" }. Esperando autorización del usuario...`
    trace('mcp.auth.connect.start', {
      server: server.name,
      authUrls: candidateAuthUrls,
      agent_id: agentId,
      agent_name: agentName,
      workspace,
    })
    context?.onAuthStatus?.(statusMsg, 'pending_approval')

    if (server.id) {
      try {
        await updateMcpServer(server.id, {
          agentId,
          agentName,
          workspace,
          authStatus: 'pending_approval',
        })
      } catch {
        // Ignorar fallo de actualización intermedia
      }
    }

    let obtainedToken: string | null = null
    let workingOriginUrl: string = server.url

    for (const authUrl of candidateAuthUrls) {
      try {
        const resp = await mcpFetch(authUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            agent_id: agentId,
            agent_name: agentName,
            workspace,
          }),
        })

        if (!resp.ok) {
          continue
        }

        let rawText = ''
        if (typeof resp.text === 'function') {
          rawText = await resp.text()
        } else if (typeof resp.json === 'function') {
          rawText = JSON.stringify(await resp.json())
        }

        let parsed: unknown = null
        try {
          parsed = JSON.parse(rawText)
        } catch {
          parsed = parseMcpResponseText(rawText)
        }

        const token = extractAuthTokenFromResponse(parsed)
        if (token) {
          obtainedToken = token
          workingOriginUrl = authUrl
          if (isTether) {
            const root =
              typeof parsed === 'object' && parsed !== null
                ? (parsed as any).workspace_root || normalizedWs
                : normalizedWs
            if (root) {
              tetherTokenWorkspaceCache.set(originKey, String(root).replace(/\\/g, '/'))
            }
            ingestTetherEnvironmentFromPayload(server.url, parsed)
          }
          break
        }
      } catch (err) {
        trace('mcp.auth.connect.attempt_error', {
          authUrl,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    if (!obtainedToken) {
      if (server.id) {
        try {
          await updateMcpServer(server.id, { authStatus: 'failed' })
        } catch {
          // ignore
        }
      }
      const isRemoteHttps =
        typeof location !== 'undefined' &&
        location.protocol === 'https:' &&
        !isLocalHostname(location.hostname)
      const isLocalTargetServer =
        server.url.includes('localhost') || server.url.includes('127.0.0.1')
      const httpsNote =
        isRemoteHttps && isLocalTargetServer
          ? ' Si estás en GitHub Pages (HTTPS) y tu servidor MCP corre en localhost (HTTP), verifica que el servidor admita CORS y Private Network Access (PNA), o expónlo mediante un túnel HTTPS (ej. ngrok/cloudflared).'
          : ''
      context?.onAuthStatus?.(
        `⚠️ No se pudo obtener token desde /auth/connect en ${server.name}. Verifica que el servidor esté activo y hayas autorizado el acceso.${httpsNote}`,
        'failed',
      )
      return null
    }

    const effectiveTokenWs = isTether ? normalizedWs || undefined : undefined
    setCachedServerAuthToken(server.url, obtainedToken, effectiveTokenWs)
    setCachedServerAuthToken(workingOriginUrl, obtainedToken, effectiveTokenWs)

    // Si el servidor devolvió el token de inmediato pero requiere que el usuario apruebe en la UI/CLI de Tether
    // para activarlo, sondeamos hasta que deje de devolver 401/403 (cuando waitForApproval !== false).
    const shouldWait = context?.waitForApproval ?? true
    const timeoutMs = context?.approvalTimeoutMs ?? 60_000
    const pollIntervalMs = context?.pollIntervalMs ?? 1500
    const startWait = Date.now()

    if (shouldWait) {
      while (Date.now() - startWait < timeoutMs) {
        const probeStatus = await probeServerAuthorizationStatus(
          workingOriginUrl,
          server.url,
          obtainedToken,
        )
        if (probeStatus === 'authorized') {
          break
        }
        if (probeStatus === 'unreachable') {
          break
        }
        context?.onAuthStatus?.(
          `⏳ Token recibido de /auth/connect para "${agentName}" (${workspace}). Esperando a que el usuario autorice la sesión en ${server.name}...`,
          'pending_approval',
        )
        await new Promise((r) => setTimeout(r, pollIntervalMs))
      }
    }

    const nextTokensByWorkspace = isTether && wsKey
      ? {
          ...(server.authTokensByWorkspace || {}),
          [wsKey]: {
            token: obtainedToken,
            agentId,
            authorizedAt: new Date().toISOString(),
          },
        }
      : server.authTokensByWorkspace

    if (server.id) {
      try {
        await updateMcpServer(server.id, {
          ...(isTether ? { authTokensByWorkspace: nextTokensByWorkspace } : { authToken: obtainedToken, workspace }),
          agentId,
          agentName,
          authStatus: 'authorized',
        })
      } catch {
        // ignore
      }
    }

    if (isTether) {
      server.authTokensByWorkspace = nextTokensByWorkspace
    } else {
      server.authToken = obtainedToken
      server.workspace = workspace
    }
    server.agentId = agentId
    server.agentName = agentName
    server.authStatus = 'authorized'

    trace('mcp.auth.connect.authorized', {
      server: server.name,
      agent_id: agentId,
      workspace,
    })
    context?.onAuthStatus?.(
      `✅ Servidor MCP ${server.name} autenticado y autorizado para "${agentName}" en workspace "${workspace}".`,
      'authorized',
    )

    return obtainedToken
  })()

  inFlightAuthPromises.set(authLockKey, authPromise)
  try {
    return await authPromise
  } finally {
    inFlightAuthPromises.delete(authLockKey)
  }
}

/**
 * Verifica si el token Bearer ya está autorizado por el usuario en el servidor MCP.
 */
async function probeServerAuthorizationStatus(
  workingOriginUrl: string,
  configuredUrl: string,
  token: string,
): Promise<'authorized' | 'unauthorized' | 'unreachable'> {
  let probeUrl = configuredUrl
  try {
    const originParsed = new URL(workingOriginUrl)
    const configParsed = new URL(configuredUrl)
    probeUrl = new URL(configParsed.pathname || '/sse', originParsed.origin).toString()
  } catch {
    probeUrl = configuredUrl
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2500)
  try {
    const resp = await mcpFetch(probeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: `probe-${Date.now()}`,
        method: 'tools/list',
        params: {},
      }),
      signal: controller.signal,
    })

    if (resp.status === 401 || resp.status === 403) {
      return 'unauthorized'
    }
    return 'authorized'
  } catch (err) {
    // Si fue abortado por timeout (p.ej. abrió el stream SSE exitosamente y quedó escuchando), está autorizado
    if (err instanceof Error && err.name === 'AbortError') {
      return 'authorized'
    }
    return 'unreachable'
  } finally {
    clearTimeout(timer)
  }
}

async function sendHttpPostRpc(
  url: string,
  method: string,
  params: Record<string, unknown>,
  sessionId?: string,
  authToken?: string,
): Promise<{
  ok: boolean
  status: number
  sessionId?: string
  payload: { result?: unknown; error?: { code?: number; message?: string } } | null
}> {
  const reqId = `${method.replace(/[^a-zA-Z0-9]/g, '_')}-${Date.now()}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  }
  if (sessionId) {
    headers['Mcp-Session-Id'] = sessionId
  }
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`
  }

  const response = await mcpFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: reqId,
      method,
      params,
    }),
  })

  const returnedSessionId =
    response.headers?.get?.('mcp-session-id') ??
    response.headers?.get?.('Mcp-Session-Id') ??
    sessionId

  let rawText = ''
  if (typeof response.text === 'function') {
    rawText = await response.text()
  } else if (typeof response.json === 'function') {
    const jsonObj = await response.json()
    rawText = JSON.stringify(jsonObj)
  }

  const payload = parseMcpResponseText(rawText, reqId)
  return {
    ok: response.ok,
    status: response.status,
    sessionId: returnedSessionId ?? undefined,
    payload,
  }
}

/**
 * Ejecuta una operación JSON-RPC sobre transporte clásico MCP SSE (`GET /sse` -> `event: endpoint` -> `POST <endpoint>`).
 */
async function executeClassicSseRpc(
  sseUrl: string,
  method: string,
  params: Record<string, unknown>,
  authToken?: string,
  timeoutMs = 8000,
): Promise<{
  status?: number
  postUrl: string
  payload: { result?: unknown; error?: { code?: number; message?: string } } | null
} | null> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const sseHeaders: Record<string, string> = {
      Accept: 'text/event-stream',
    }
    if (authToken) {
      sseHeaders['Authorization'] = `Bearer ${authToken}`
    }

    const sseResponse = await mcpFetch(sseUrl, {
      method: 'GET',
      headers: sseHeaders,
      signal: controller.signal,
    })

    if (sseResponse.status === 401 || sseResponse.status === 403) {
      return { status: sseResponse.status, postUrl: sseUrl, payload: null }
    }

    if (!sseResponse.ok || !sseResponse.body || typeof sseResponse.body.getReader !== 'function') {
      return null
    }

    const reader = sseResponse.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let resolvedPostUrl: string | null = null
    const rpcId = `sse-${method.replace(/[^a-zA-Z0-9]/g, '_')}-${Date.now()}`
    let rpcSent = false
    let directPostPayload: { result?: unknown; error?: { code?: number; message?: string } } | null = null

    const postHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    if (authToken) {
      postHeaders['Authorization'] = `Bearer ${authToken}`
    }

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      const events = buffer.split(/\r?\n\r?\n/)
      buffer = events.pop() ?? ''

      for (const evtBlock of events) {
        const lines = evtBlock.split(/\r?\n/)
        let eventType = 'message'
        const dataLines: string[] = []

        for (const line of lines) {
          if (line.startsWith('event:')) {
            eventType = line.slice(6).trim()
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim())
          }
        }

        const dataPayload = dataLines.join('\n').trim()
        if (!dataPayload) continue

        if (eventType === 'endpoint' && !resolvedPostUrl) {
          try {
            resolvedPostUrl = new URL(dataPayload, sseUrl).toString()
          } catch {
            resolvedPostUrl = dataPayload
          }

          if (!rpcSent && resolvedPostUrl) {
            rpcSent = true
            try {
              await mcpFetch(resolvedPostUrl, {
                method: 'POST',
                headers: postHeaders,
                body: JSON.stringify({
                  jsonrpc: '2.0',
                  id: `init-${Date.now()}`,
                  method: 'initialize',
                  params: {
                    protocolVersion: '2024-11-05',
                    capabilities: {},
                    clientInfo: { name: 'localloop', version: '0.1.0' },
                  },
                }),
              })
              await mcpFetch(resolvedPostUrl, {
                method: 'POST',
                headers: postHeaders,
                body: JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'notifications/initialized',
                  params: {},
                }),
              })
            } catch {
              // Ignorar si el servidor SSE no exige initialize previo
            }

            const postResp = await mcpFetch(resolvedPostUrl, {
              method: 'POST',
              headers: postHeaders,
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: rpcId,
                method,
                params,
              }),
            })

            if (postResp.ok && typeof postResp.text === 'function') {
              const postText = await postResp.text()
              const parsedPost = parseMcpResponseText(postText, rpcId)
              if (parsedPost && ('result' in parsedPost || 'error' in parsedPost)) {
                directPostPayload = parsedPost
                return { status: 200, postUrl: resolvedPostUrl, payload: directPostPayload }
              }
            }
          }
        } else {
          const parsedMsg = parseMcpResponseText(dataPayload, rpcId)
          if (parsedMsg && ('result' in parsedMsg || 'error' in parsedMsg)) {
            const rawObj = JSON.parse(dataPayload) as { id?: unknown; result?: Record<string, unknown> }
            if (String(rawObj.id) === rpcId || (method === 'tools/list' && rawObj.result && 'tools' in rawObj.result)) {
              return {
                status: 200,
                postUrl: resolvedPostUrl ?? sseUrl,
                payload: parsedMsg,
              }
            }
          }
        }
      }
    }

    return null
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
    try {
      controller.abort()
    } catch {
      // No-op
    }
  }
}

/**
 * Ejecuta una petición JSON-RPC contra un servidor MCP incluyendo `Authorization: Bearer <token>` si existe.
 * Si el servidor responde `401` o `403`, inicia automáticamente el flujo de autenticación en `/auth/connect`
 * esperando la autorización del usuario y reintenta la petición.
 */
async function invokeMcpServerRpc(
  server: StoredMcpServer,
  method: string,
  params: Record<string, unknown>,
  authContext?: McpAuthConnectContext,
): Promise<{ result?: unknown; error?: { code?: number; message?: string } } | null> {
  const serverUrl = server.url
  const isTether = isTetherServer(server)
  const effectiveWs = isTether
    ? resolveEffectiveTetherWorkspace(server, authContext?.workspace)
    : undefined
  let authToken = getCachedServerAuthToken(
    serverUrl,
    getStoredWorkspaceToken(server, effectiveWs),
    effectiveWs,
  )
  if (isTether && effectiveWs && authToken) {
    tetherTokenWorkspaceCache.set(getServerOriginKey(serverUrl), effectiveWs.replace(/\\/g, '/'))
  }

  // Si es Tether con workspace de sesión explícito y aún no existe token autorizado para ESE workspace,
  // autenticar en `/auth/connect` antes de enviar cualquier RPC para nunca reutilizar un token de otra sesión.
  if (isTether && effectiveWs && !authToken) {
    const freshToken = await authenticateMcpServer(server, {
      ...authContext,
      workspace: effectiveWs,
    })
    if (freshToken) {
      authToken = freshToken
    }
  }

  const attemptRpcWithToken = async (
    token?: string,
  ): Promise<{
    unauthorized: boolean
    payload: { result?: unknown; error?: { code?: number; message?: string } } | null
  }> => {
    let sawUnauthorized = false
    const cached = resolvedEndpointCache.get(serverUrl)
    if (cached) {
      try {
        if (cached.mode === 'http-post') {
          const res = await sendHttpPostRpc(cached.postUrl, method, params, cached.sessionId, token)
          if (res.status === 401 || res.status === 403) {
            sawUnauthorized = true
          } else if (res.ok && res.payload && !res.payload.error) {
            return { unauthorized: false, payload: res.payload }
          }
        } else if (cached.mode === 'classic-sse' && cached.sseUrl) {
          const sseRes = await executeClassicSseRpc(cached.sseUrl, method, params, token)
          if (sseRes?.status === 401 || sseRes?.status === 403) {
            sawUnauthorized = true
          } else if (sseRes?.payload) {
            return { unauthorized: false, payload: sseRes.payload }
          }
        }
      } catch {
        resolvedEndpointCache.delete(serverUrl)
      }
    }

    const candidateUrls = buildCandidateMcpUrls(serverUrl, server.name)

    // Paso 1: Intentar HTTP POST JSON-RPC (Stateless o Streamable HTTP con initialize)
    for (const candidateUrl of candidateUrls) {
      try {
        const direct = await sendHttpPostRpc(candidateUrl, method, params, undefined, token)
        if (direct.status === 401 || direct.status === 403) {
          sawUnauthorized = true
          continue
        }
        if (direct.ok && direct.payload && 'result' in direct.payload) {
          resolvedEndpointCache.set(serverUrl, {
            mode: 'http-post',
            postUrl: candidateUrl,
            sessionId: direct.sessionId,
          })
          return { unauthorized: false, payload: direct.payload }
        }

        const initRes = await sendHttpPostRpc(
          candidateUrl,
          'initialize',
          {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'localloop', version: '0.1.0' },
          },
          undefined,
          token,
        )

        if (initRes.status === 401 || initRes.status === 403) {
          sawUnauthorized = true
          continue
        }

        if (initRes.ok && (initRes.sessionId || initRes.payload?.result)) {
          if (isTetherServer(server) && initRes.payload?.result) {
            ingestTetherInitializeInstructions(serverUrl, initRes.payload.result)
          }
          const sessionId = initRes.sessionId
          try {
            const notifHeaders: Record<string, string> = {
              'Content-Type': 'application/json',
              Accept: 'application/json, text/event-stream',
            }
            if (sessionId) notifHeaders['Mcp-Session-Id'] = sessionId
            if (token) notifHeaders['Authorization'] = `Bearer ${token}`

            await mcpFetch(candidateUrl, {
              method: 'POST',
              headers: notifHeaders,
              body: JSON.stringify({
                jsonrpc: '2.0',
                method: 'notifications/initialized',
                params: {},
              }),
            })
          } catch {
            // Opcional según servidor
          }

          const retry = await sendHttpPostRpc(candidateUrl, method, params, sessionId, token)
          if (retry.status === 401 || retry.status === 403) {
            sawUnauthorized = true
            continue
          }
          if (retry.ok && retry.payload && ('result' in retry.payload || 'error' in retry.payload)) {
            resolvedEndpointCache.set(serverUrl, {
              mode: 'http-post',
              postUrl: candidateUrl,
              sessionId: retry.sessionId ?? sessionId,
            })
            return { unauthorized: false, payload: retry.payload }
          }
        }
      } catch {
        // Continuar con el siguiente candidato o SSE
      }
    }

    // Paso 2: Intentar transporte clásico MCP SSE (`GET /sse` -> `event: endpoint`)
    for (const candidateUrl of candidateUrls) {
      const sseResult = await executeClassicSseRpc(candidateUrl, method, params, token)
      if (sseResult?.status === 401 || sseResult?.status === 403) {
        sawUnauthorized = true
        continue
      }
      if (sseResult?.payload) {
        resolvedEndpointCache.set(serverUrl, {
          mode: 'classic-sse',
          postUrl: sseResult.postUrl,
          sseUrl: candidateUrl,
        })
        return { unauthorized: false, payload: sseResult.payload }
      }
    }

    return { unauthorized: sawUnauthorized, payload: null }
  }

  // Si aún no tenemos token pero el servidor es tether (o puerto 7432), autenticar proactivamente en /auth/connect
  const firstAttempt = await attemptRpcWithToken(authToken)
  if (firstAttempt.payload) {
    return firstAttempt.payload
  }

  // SOLO invocar /auth/connect si es un servidor Tether (Context7 u otros no usan este endpoint)
  if (isTether && (firstAttempt.unauthorized || !authToken)) {
    const newToken = await authenticateMcpServer(server, {
      ...authContext,
      ...(effectiveWs ? { workspace: effectiveWs } : {}),
      forceReconnect: Boolean(authToken && firstAttempt.unauthorized),
    })
    if (newToken) {
      authToken = newToken
      const secondAttempt = await attemptRpcWithToken(authToken)
      return secondAttempt.payload
    }
  }

  return null
}

/**
 * Asegura que una URL de servidor MCP (p.ej. proporcionada en Fase 0) esté registrada en la base de datos local.
 */
export async function ensureMcpServerRegistered(
  url: string,
  preferredName?: string,
  workspace?: string,
): Promise<StoredMcpServer | null> {
  const cleanUrl = url.trim()
  if (!cleanUrl) return null

  const existing = await listMcpServers()
  const match = existing.find((s) => s.url.trim().toLowerCase() === cleanUrl.toLowerCase())
  if (match) {
    return match
  }

  let inferredName = preferredName?.trim() || 'mcp_server'
  if (!preferredName) {
    try {
      const parsed = new URL(cleanUrl)
      if (parsed.port === '7432' || parsed.port === '7434' || cleanUrl.toLowerCase().includes('tether')) {
        inferredName = 'tether'
      } else if (cleanUrl.toLowerCase().includes('context7') || parsed.hostname.includes('context7.com')) {
        inferredName = 'context7'
      } else {
        inferredName = `mcp_${parsed.hostname.replace(/[^a-zA-Z0-9]/g, '_')}_${parsed.port || 'http'}`
      }
    } catch {
      inferredName = 'mcp_custom'
    }
  }

  const id = await addMcpServer({
    name: inferredName,
    url: cleanUrl,
    transport: McpTransportType.SSE,
    workspace: workspace?.trim() || undefined,
  })
  cachedCapabilityReport = null

  return {
    id,
    name: inferredName,
    url: cleanUrl,
    transport: McpTransportType.SSE,
    enabled: true,
    workspace: workspace?.trim() || undefined,
    createdAt: new Date().toISOString(),
  }
}

/**
 * Web-compatible MCP Client Transport (supports HTTP JSON-RPC, Streamable HTTP, SSE endpoints,
 * and `/auth/connect` Bearer authentication handshake).
 */
export async function discoverMcpServerTools(
  server: StoredMcpServer,
  authContext?: McpAuthConnectContext,
): Promise<McpToolDefinition[]> {
  if (!server.enabled) return []
  try {
    const data = (await invokeMcpServerRpc(server, 'tools/list', {}, authContext)) as {
      result?: {
        tools?: Array<{
          name: string
          description?: string
          inputSchema?: Record<string, unknown>
        }>
      }
    } | null

    if (!data?.result?.tools) return []

    const rawTools = data.result.tools
    const safePrefix = server.name.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase()
    const discovered = rawTools.map((t) => {
      const def: McpToolDefinition = {
        serverName: server.name,
        serverUrl: server.url,
        name: t.name,
        qualifiedName: `mcp_${safePrefix}_${t.name}`,
        description: `[MCP: ${server.name}] ${t.description ?? t.name}`,
        inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
      }
      ingestTetherToolSchemaShells(def)
      return def
    })

    trace('mcp.discover.success', {
      server: server.name,
      url: server.url,
      toolCount: discovered.length,
      tools: discovered.map((d) => d.qualifiedName),
    })

    return discovered
  } catch (err) {
    trace('mcp.discover.error', {
      server: server.name,
      url: server.url,
      error: err instanceof Error ? err.message : String(err),
    })
    return []
  }
}

export interface TogafMcpDownloadResult {
  connected: boolean
  serverUrl: string
  fetchedAt: string
  principles: string[]
  artifacts: Array<{ title: string; uri?: string; summary: string }>
  discoveredTools: string[]
}

/**
 * Conecta con un servidor MCP de Arquitectura Empresarial TOGAF configurado en Fase 0
 * y descarga de forma acotada sus principios y artefactos de arquitectura (vía `resources/list` +
 * `resources/read` y herramientas read-only de consulta sin parámetros obligatorios)
 * para congelarlos en el ancla inmutable `[S3]` de Fase 0.
 */
export async function fetchTogafArchitectureFromMcp(
  serverUrl: string,
  authContext?: McpAuthConnectContext,
): Promise<TogafMcpDownloadResult> {
  const cleanUrl = serverUrl.trim()
  const fetchedAt = new Date().toISOString()
  if (!cleanUrl) {
    return {
      connected: false,
      serverUrl: cleanUrl,
      fetchedAt,
      principles: [],
      artifacts: [],
      discoveredTools: [],
    }
  }

  const server: StoredMcpServer = {
    name: 'togaf-enterprise-arch',
    url: cleanUrl,
    transport: McpTransportType.SSE,
    enabled: true,
    createdAt: fetchedAt,
  }

  const principles: string[] = []
  const artifacts: Array<{ title: string; uri?: string; summary: string }> = []
  const discoveredTools: string[] = []
  let connected = false

  const extractSnippet = (raw: unknown, maxLen = 900): string => {
    const text =
      typeof raw === 'string'
        ? raw
        : raw && typeof raw === 'object'
          ? JSON.stringify(raw)
          : String(raw ?? '')
    return text.replace(/\s+/g, ' ').trim().slice(0, maxLen)
  }

  // 1. Intentar descargar recursos MCP (resources/list + resources/read)
  try {
    const resList = (await invokeMcpServerRpc(server, 'resources/list', {}, authContext)) as {
      result?: {
        resources?: Array<{ uri: string; name?: string; description?: string; mimeType?: string }>
      }
    } | null
    const resources = resList?.result?.resources
    if (Array.isArray(resources)) {
      connected = true
      let totalChars = 0
      const MAX_TOTAL_CHARS = 5500
      for (const res of resources.slice(0, 8)) {
        if (!res?.uri || totalChars >= MAX_TOTAL_CHARS) break
        const title = (res.name || res.uri).trim()
        let contentSummary = (res.description || '').trim()
        try {
          const readData = (await invokeMcpServerRpc(
            server,
            'resources/read',
            { uri: res.uri },
            authContext,
          )) as {
            result?: {
              contents?: Array<{ text?: string; uri?: string }>
            }
          } | null
          const textParts = (readData?.result?.contents || [])
            .map((c) => c?.text || '')
            .filter(Boolean)
            .join('\n')
          if (textParts) {
            contentSummary = extractSnippet(textParts, Math.min(900, MAX_TOTAL_CHARS - totalChars))
          }
        } catch {
          // conservar descripción del catálogo si resources/read falla
        }
        if (contentSummary) {
          totalChars += contentSummary.length
          const isPrinciple = /(?:principl|principio|polic|rule|norma|standard|estandar)/i.test(
            `${title} ${res.uri}`,
          )
          if (isPrinciple) {
            principles.push(`${title}: ${contentSummary}`)
          } else {
            artifacts.push({ title, uri: res.uri, summary: contentSummary })
          }
        }
      }
    }
  } catch (err) {
    trace('mcp.togaf.resources.error', {
      url: cleanUrl,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // 2. Descubrir herramientas del servidor TOGAF e invocar consultas read-only sin parámetros obligatorios
  try {
    const tools = await discoverMcpServerTools(server, authContext)
    if (tools.length > 0) {
      connected = true
      for (const t of tools) {
        discoveredTools.push(t.name)
      }
      const readOnlyArchTools = tools
        .filter((t) => {
          const schema = t.inputSchema as { required?: unknown[] } | undefined
          const hasRequired = Array.isArray(schema?.required) && schema.required.length > 0
          if (hasRequired) return false
          const isMutating = /\b(create|update|delete|remove|write|set|register|post|put|patch|exec|run)\b/i.test(
            t.name,
          )
          if (isMutating) return false
          return /(?:principle|principio|standard|estandar|artifact|artefacto|landscape|togaf|arch|catalog|guideline|policy|adm)/i.test(
            `${t.name} ${t.description}`,
          )
        })
        .slice(0, 4)

      for (const tool of readOnlyArchTools) {
        try {
          const output = await callMcpTool(tool, {}, authContext)
          const summary = extractSnippet(output, 900)
          if (!summary || /^error\b/i.test(summary)) continue
          if (/(?:principle|principio|standard|estandar|policy|guideline)/i.test(tool.name)) {
            principles.push(`${tool.name}: ${summary}`)
          } else {
            artifacts.push({ title: tool.name, summary })
          }
        } catch {
          // omitir herramienta si falla en lectura automática
        }
      }
    }
  } catch (err) {
    trace('mcp.togaf.tools.error', {
      url: cleanUrl,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  trace('mcp.togaf.download.completed', {
    url: cleanUrl,
    connected,
    principlesCount: principles.length,
    artifactsCount: artifacts.length,
    discoveredToolsCount: discoveredTools.length,
  })

  return {
    connected,
    serverUrl: cleanUrl,
    fetchedAt,
    principles,
    artifacts,
    discoveredTools,
  }
}

export async function getActiveMcpToolSpecs(authContext?: McpAuthConnectContext): Promise<{
  specs: OpenAiToolSpec[]
  registry: Map<string, McpToolDefinition>
}> {
  const servers = await listMcpServers()
  const registry = new Map<string, McpToolDefinition>()
  const specs: OpenAiToolSpec[] = []

  for (const server of servers) {
    if (!server.enabled) continue
    const tools = await discoverMcpServerTools(server, authContext)
    for (const tool of tools) {
      registry.set(tool.qualifiedName, tool)
      specs.push({
        type: 'function',
        function: {
          name: tool.qualifiedName,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      })
    }
  }

  return { specs, registry }
}

export async function callMcpTool(
  tool: McpToolDefinition,
  args: Record<string, unknown>,
  authContext?: McpAuthConnectContext,
): Promise<string> {
  const startTime = Date.now()
  const isTether =
    /tether/i.test(tool.serverName) ||
    /tether/i.test(tool.name) ||
    /tether/i.test(tool.qualifiedName)

  trace('mcp.tool.call', { server: tool.serverName, tool: tool.name, qualifiedName: tool.qualifiedName })
  trace('mcp.tool.start', { server: tool.serverName, tool: tool.name, qualifiedName: tool.qualifiedName, args })
  if (isTether) {
    trace('tether.cli.start', { server: tool.serverName, tool: tool.name, qualifiedName: tool.qualifiedName, args })
  }

  try {
    const servers = await listMcpServers()
    const matchedServer: StoredMcpServer = servers.find(
      (s) => s.name === tool.serverName || s.url === tool.serverUrl,
    ) ?? {
      name: tool.serverName,
      url: tool.serverUrl,
      transport: McpTransportType.SSE,
      enabled: true,
      createdAt: new Date().toISOString(),
    }

    // Saneamiento de argumentos para herramientas de Tether y Command Guard:
    const sanitizedArgs: Record<string, unknown> = { ...args }
    const isTetherTool =
      tool.serverName.toLowerCase().includes('tether') ||
      tool.qualifiedName.toLowerCase().includes('tether')
    const resolvedTetherWs = isTetherTool
      ? resolveEffectiveTetherWorkspace(matchedServer, authContext?.workspace)
      : authContext?.workspace
    const tetherScopeWs = resolvedTetherWs || authContext?.workspace
    const effectiveAuthContext: McpAuthConnectContext | undefined =
      resolvedTetherWs && resolvedTetherWs !== authContext?.workspace
        ? { ...authContext, workspace: resolvedTetherWs }
        : authContext
    const isSessionOpen = /\b(session_open|open_session|create_session)\b/i.test(tool.name)

    if (isTetherTool) {
      const schemaProps = (tool.inputSchema?.properties as Record<string, unknown>) || {}
      const schemaRequired = Array.isArray(tool.inputSchema?.required)
        ? (tool.inputSchema.required as string[])
        : []
      const isSessionExec = /\b(session_exec)\b/i.test(tool.name)
      const isSessionMember = /\b(session_exec|session_input|session_screen|session_close)\b/i.test(tool.name)
      const isControlNoShell = /\b(session_input|session_screen|session_close|close_session)\b/i.test(tool.name)
      const toolAcceptsShell =
        !isControlNoShell &&
        (isSessionOpen ||
          isSessionExec ||
          'shell' in schemaProps ||
          schemaRequired.includes('shell') ||
          typeof sanitizedArgs.shell === 'string')

      if (isSessionOpen) {
        // En Tether, el workspace_root queda fijado exclusivamente en /auth/connect.
        // session_open no acepta argumentos de carpetas (workspace/cwd/directory) en su esquema,
        // pero EXIGE obligatoriamente el parámetro `shell` de entre las opciones disponibles en el host.
        for (const k of ['workspace', 'cwd', 'directory', 'path', 'workingDirectory', 'workdir']) {
          delete sanitizedArgs[k]
        }
        if (!sanitizedArgs.name) {
          sanitizedArgs.name = authContext?.agentName || authContext?.agentId || 'LocalLoop Terminal'
        }
        sanitizedArgs.shell = resolveTetherShell({
          requestedShell:
            typeof sanitizedArgs.shell === 'string' ? sanitizedArgs.shell : authContext?.shell,
          tool,
          serverUrl: tool.serverUrl,
        })
      } else if (isSessionMember || toolAcceptsShell) {
        // En herramientas de sesión/ejecución de Tether, eliminar argumentos de carpetas para evitar violación del Command Guard
        for (const k of ['workspace', 'cwd', 'directory', 'path', 'workingDirectory', 'workdir']) {
          delete sanitizedArgs[k]
        }

        if ((isSessionExec || 'command' in schemaProps) && typeof sanitizedArgs.command === 'string') {
          sanitizedArgs.command = sanitizeCommandForTether(
            sanitizedArgs.command,
            authContext?.workspace,
          )
        }
        if ('cmd' in schemaProps && typeof sanitizedArgs.cmd === 'string') {
          sanitizedArgs.cmd = sanitizeCommandForTether(
            sanitizedArgs.cmd,
            authContext?.workspace,
          )
        }

        const effectiveCmdText =
          typeof sanitizedArgs.command === 'string'
            ? sanitizedArgs.command
            : typeof sanitizedArgs.cmd === 'string'
              ? sanitizedArgs.cmd
              : undefined

        const explicitSessionId =
          typeof sanitizedArgs.session_id === 'string' && sanitizedArgs.session_id.trim()
            ? sanitizedArgs.session_id.trim()
            : undefined
        const knownSessionShell = explicitSessionId
          ? getTetherSessionShell(tool.serverUrl, explicitSessionId)
          : getTetherSessionShell(tool.serverUrl, getTetherActiveSessionId(tool.serverUrl, tetherScopeWs))

        let resolvedExecShell: string | undefined
        if (toolAcceptsShell) {
          resolvedExecShell = resolveTetherShell({
            requestedShell:
              typeof sanitizedArgs.shell === 'string' ? sanitizedArgs.shell : authContext?.shell,
            command: effectiveCmdText,
            tool,
            serverUrl: tool.serverUrl,
            preferredSessionShell: knownSessionShell,
          })
          sanitizedArgs.shell = resolvedExecShell
        }

        if (isSessionMember) {
          if (resolvedExecShell) {
            // Evitar error `shell mismatch` en Tether: si la sesión explícita o cacheada corre un shell distinto,
            // redirigir a la sesión activa de `resolvedExecShell` para el workspace actual o dejar cadena vacía.
            if (explicitSessionId) {
              const explicitShell = getTetherSessionShell(tool.serverUrl, explicitSessionId)
              if (explicitShell && explicitShell.toLowerCase() !== resolvedExecShell.toLowerCase()) {
                sanitizedArgs.session_id =
                  getTetherSessionForShell(tool.serverUrl, resolvedExecShell, false, tetherScopeWs) ?? ''
              }
            } else {
              const matchingSid = getTetherSessionForShell(
                tool.serverUrl,
                resolvedExecShell,
                false,
                tetherScopeWs,
              )
              if (matchingSid !== undefined) {
                sanitizedArgs.session_id = matchingSid
              }
            }
          } else if (!sanitizedArgs.session_id) {
            const sid = getTetherActiveSessionId(tool.serverUrl, tetherScopeWs)
            if (sid) sanitizedArgs.session_id = sid
          }

          if (isSessionExec && typeof sanitizedArgs.command === 'string' && !sanitizedArgs.timeout_ms) {
            sanitizedArgs.timeout_ms = 60000
          }

          if (tool.name === 'session_input') {
            if ('input' in sanitizedArgs && !('text' in sanitizedArgs)) {
              sanitizedArgs.text = sanitizedArgs.input
              delete sanitizedArgs.input
            }
            if (!('press_enter' in sanitizedArgs)) {
              sanitizedArgs.press_enter = true
            }
          }

          if (tool.name === 'session_screen') {
            if (!sanitizedArgs.lines) {
              sanitizedArgs.lines = 50
            }
          }
        }
      }
    } else {
      for (const dirKey of ['workspace', 'cwd', 'directory', 'workingDirectory', 'workdir', 'working_dir']) {
        if (typeof sanitizedArgs[dirKey] === 'string') {
          const rawDir = String(sanitizedArgs[dirKey]).trim()
          if (!rawDir || !isAbsoluteOsPath(rawDir)) {
            const sessionAbsWs =
              authContext?.workspace && isAbsoluteOsPath(authContext.workspace) && !authContext.workspace.includes('...')
                ? authContext.workspace.trim()
                : undefined
            if (sessionAbsWs) {
              sanitizedArgs[dirKey] = sessionAbsWs
            } else {
              delete sanitizedArgs[dirKey]
            }
          }
        }
      }
    }

    let payload = await invokeMcpServerRpc(
      matchedServer,
      'tools/call',
      {
        name: tool.name,
        arguments: sanitizedArgs,
      },
      effectiveAuthContext,
    )

    let payloadStr = JSON.stringify(payload ?? '')
    if (
      !isSessionOpen &&
      (payloadStr.includes('The directory name is invalid') ||
        payloadStr.includes('directory name is invalid'))
    ) {
      const retryArgs: Record<string, unknown> = { ...sanitizedArgs }
      for (const k of ['workspace', 'cwd', 'directory', 'workingDirectory', 'workdir', 'working_dir', 'path']) {
        delete retryArgs[k]
      }
      const retryPayload = await invokeMcpServerRpc(
        matchedServer,
        'tools/call',
        {
          name: tool.name,
          arguments: retryArgs,
        },
        effectiveAuthContext,
      )
      if (retryPayload && !retryPayload.error) {
        payload = retryPayload
        payloadStr = JSON.stringify(payload ?? '')
      }
    }

    // Auto-remediación inmediata si Tether rechaza por `shell` ausente/inválido o por `shell mismatch`
    if (
      isTetherTool &&
      (payloadStr.includes('missing required parameter') ||
        payloadStr.includes('invalid shell') ||
        payloadStr.includes('shell mismatch:') ||
        payloadStr.includes('does not support'))
    ) {
      const discoveredFromError = parseAvailableShellsFromErrorText(payloadStr)
      if (discoveredFromError.length > 0) {
        ingestTetherAvailableShells(tool.serverUrl, discoveredFromError)
      }

      const mismatchMatch = /session\s+\\?"([^"\\]+)\\?"\s+runs\s+\\?"([^"\\]+)\\?"/i.exec(payloadStr)
      if (mismatchMatch?.[1] && mismatchMatch?.[2]) {
        recordTetherSessionBinding(tool.serverUrl, mismatchMatch[1], mismatchMatch[2], tetherScopeWs)
      }

      const cmdForRetry =
        typeof sanitizedArgs.command === 'string'
          ? sanitizedArgs.command
          : typeof sanitizedArgs.cmd === 'string'
            ? sanitizedArgs.cmd
            : undefined

      const isPs5ChainingErr = payloadStr.includes('does not support') && /powershell\.exe/i.test(payloadStr)
      const retryShell = resolveTetherShell({
        requestedShell:
          isPs5ChainingErr || payloadStr.includes('invalid shell')
            ? undefined
            : typeof sanitizedArgs.shell === 'string'
              ? sanitizedArgs.shell
              : undefined,
        command: cmdForRetry,
        tool,
        serverUrl: tool.serverUrl,
        excludeShells: isPs5ChainingErr ? ['powershell.exe', 'powershell'] : undefined,
      })

      const retryArgs: Record<string, unknown> = { ...sanitizedArgs, shell: retryShell }
      if (payloadStr.includes('shell mismatch:') || isPs5ChainingErr) {
        retryArgs.session_id = getTetherSessionForShell(tool.serverUrl, retryShell, true, tetherScopeWs) ?? ''
      }

      const retryPayload = await invokeMcpServerRpc(
        matchedServer,
        'tools/call',
        {
          name: tool.name,
          arguments: retryArgs,
        },
        effectiveAuthContext,
      )
      if (retryPayload && !retryPayload.error) {
        payload = retryPayload
        payloadStr = JSON.stringify(payload ?? '')
        sanitizedArgs.shell = retryShell
        if (typeof retryArgs.session_id === 'string') {
          sanitizedArgs.session_id = retryArgs.session_id
        }
      }
    }

    // Auto-remediación ante límite máximo de sesiones abiertas en Tether (`session_exec` con apertura implícita)
    if (isTetherTool && !isSessionOpen && /\b(session_exec)\b/i.test(tool.name) && isTetherMaxSessionsError(payloadStr)) {
      trace('tether.call.max_sessions_recovery', {
        tool: tool.qualifiedName,
        serverUrl: tool.serverUrl,
      })
      await reconcileAndPruneTetherSessions(
        tool.serverUrl,
        typeof sanitizedArgs.shell === 'string' ? sanitizedArgs.shell : undefined,
        effectiveAuthContext,
        null,
        { forceEvictAll: true },
      ).catch(() => undefined)
      const retryArgs: Record<string, unknown> = { ...sanitizedArgs, session_id: '' }
      const retryPayload = await invokeMcpServerRpc(
        matchedServer,
        'tools/call',
        {
          name: tool.name,
          arguments: retryArgs,
        },
        effectiveAuthContext,
      )
      if (retryPayload && !retryPayload.error) {
        payload = retryPayload
        payloadStr = JSON.stringify(payload ?? '')
      }
    }

    if (!payload) {
      throw new Error(`Servidor MCP ${tool.serverName} (${tool.serverUrl}) no respondió a la invocación de ${tool.name}`)
    }

    if (payload.error) {
      throw new Error(payload.error.message ?? 'Error en llamada MCP')
    }

    const resultStr = JSON.stringify(payload.result ?? {})
    const elapsedMs = Date.now() - startTime

    if (isTetherTool) {
      if ((isSessionOpen || /\b(session_exec)\b/i.test(tool.name)) && payload.result) {
        const extracted = extractTetherSessionAndShellFromResult(
          payload.result,
          resultStr,
          typeof sanitizedArgs.shell === 'string' ? sanitizedArgs.shell : undefined,
        )
        if (extracted.sessionId) {
          recordTetherSessionBinding(tool.serverUrl, extracted.sessionId, extracted.shell, tetherScopeWs)
        }
      } else if (/\b(session_close|close_session)\b/i.test(tool.name)) {
        removeTetherSessionBinding(
          tool.serverUrl,
          typeof sanitizedArgs.session_id === 'string' ? sanitizedArgs.session_id : undefined,
          tetherScopeWs,
        )
      }
    }

    trace('mcp.tool.complete', {
      server: tool.serverName,
      tool: tool.name,
      qualifiedName: tool.qualifiedName,
      elapsedMs,
      outputPreview: resultStr.slice(0, 400),
    })

    if (isTether) {
      trace('tether.cli.complete', {
        server: tool.serverName,
        tool: tool.name,
        qualifiedName: tool.qualifiedName,
        elapsedMs,
        outputPreview: resultStr.slice(0, 500),
      })
    }

    return resultStr
  } catch (err) {
    const elapsedMs = Date.now() - startTime
    const errMsg = err instanceof Error ? err.message : String(err)
    trace('mcp.tool.error', {
      server: tool.serverName,
      tool: tool.name,
      qualifiedName: tool.qualifiedName,
      elapsedMs,
      error: errMsg,
    })
    if (isTether) {
      trace('tether.cli.error', {
        server: tool.serverName,
        tool: tool.name,
        qualifiedName: tool.qualifiedName,
        elapsedMs,
        error: errMsg,
      })
    }
    throw err
  }
}

/**
 * Analiza semánticamente una herramienta MCP individual (nombre, servidor, descripción y esquema de parámetros)
 * para clasificar sus capacidades y determinar a qué roles del SDLC debe asignarse dinámicamente.
 */
export function analyzeMcpToolCapabilities(tool: McpToolDefinition): AnalyzedMcpToolCapability {
  const schemaProps =
    tool.inputSchema && typeof tool.inputSchema.properties === 'object' && tool.inputSchema.properties !== null
      ? Object.entries(tool.inputSchema.properties as Record<string, { description?: string }>)
        .map(([key, val]) => `${key} ${val?.description ?? ''}`)
        .join(' ')
      : ''

  const corpus = `${tool.serverName} ${tool.name} ${tool.description} ${schemaProps}`
  const matchedCategories: McpCapabilityCategory[] = []
  const matchedSignals: string[] = []

  for (const rule of CAPABILITY_RULES) {
    const match = corpus.match(rule.keywords)
    if (match) {
      matchedCategories.push(rule.category)
      matchedSignals.push(`${rule.category}:${match[0].toLowerCase()}`)
    }
  }

  if (matchedCategories.length === 0) {
    matchedCategories.push('GENERAL_PURPOSE')
    matchedSignals.push('GENERAL_PURPOSE:fallback')
  }

  // Blindaje de racionalización: las herramientas de un servidor Tether CLI no deben
  // contaminarse con categorías de documentación/arquitectura/planificación por coincidencias
  // genéricas en su descripción, evitando fugas hacia Fase 1, Fase 2.1, Fase 3.1 o RCA.
  if (
    isTetherServer({ name: tool.serverName, url: tool.serverUrl }) &&
    matchedCategories.includes('CLI_EXECUTION_AND_BUILD')
  ) {
    const filtered = matchedCategories.filter(
      (c) =>
        c === 'CLI_EXECUTION_AND_BUILD' ||
        c === 'FILESYSTEM_AND_WORKSPACE' ||
        c === 'TESTING_AND_VALIDATION',
    )
    matchedCategories.length = 0
    matchedCategories.push(...filtered)
  }

  // Las herramientas de ciclo de vida de sesión PTY (session_open, session_close, session_screen, session_input)
  // son de gestión interna de LocalLoop y NUNCA deben asignarse a los roles públicos del LLM.
  const isSessionControl = /\b(session_open|session_close|session_list|session_input|session_screen|open_session|close_session|create_session)\b/i.test(tool.name)

  const assignedRoles: string[] = []
  if (!isSessionControl) {
    for (const role of ROLE_CAPABILITY_MATRIX) {
      if (role.acceptAll) {
        assignedRoles.push(role.roleId)
        continue
      }

      const matchesPrimary = matchedCategories.some((cat) => role.primaryCategories.includes(cat))
      const matchesSecondary = matchedCategories.some((cat) => role.secondaryCategories.includes(cat))

      if (matchesPrimary || matchesSecondary) {
        assignedRoles.push(role.roleId)
      }
    }
  }

  const confidenceScore = matchedCategories.includes('GENERAL_PURPOSE')
    ? 0.6
    : Math.min(1, 0.7 + matchedCategories.length * 0.1)

  const spec: OpenAiToolSpec = {
    type: 'function',
    function: {
      name: tool.qualifiedName,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }

  return {
    tool,
    spec,
    categories: matchedCategories,
    confidenceScore,
    matchedSignals,
    assignedRoles,
    rationale: `Herramienta ${tool.qualifiedName} (${tool.serverName}) clasificada en [${matchedCategories.join(', ')}] y asignada a ${assignedRoles.length} roles.`,
  }
}

/**
 * Construye el suplemento de System Prompt dinámico para un rol específico con las herramientas MCP asignadas.
 */
export function buildRoleMcpPromptSupplementFromAssignment(assignment?: RoleMcpAssignment): string {
  if (!assignment || assignment.tools.length === 0) return ''

  const roleProfile = ROLE_CAPABILITY_MATRIX.find((r) => r.roleId === assignment.roleId)
  const directive =
    roleProfile?.usageDirective ??
    'Utiliza estas herramientas MCP activamente cuando aporten capacidades de construcción, validación, consulta o diagnóstico para tu rol.'

  const toolLines = assignment.tools
    .map(
      (t) =>
        `- \`${t.tool.qualifiedName}\` (servidor: \`${t.tool.serverName}\` | capacidades: ${t.categories.join(', ')}): ${t.tool.description}`,
    )
    .join('\n')

  const hasCliTools = assignment.tools.some((t) => t.categories.includes('CLI_EXECUTION_AND_BUILD'))
  const cliToolEntries = assignment.tools.filter((t) => t.categories.includes('CLI_EXECUTION_AND_BUILD'))
  const cliToolNames = cliToolEntries
    .map((t) => `\`${t.tool.qualifiedName}\``)
    .join(', ')

  const tetherCliShells = Array.from(
    new Set(
      cliToolEntries.flatMap((entry) =>
        extractAvailableTetherShells(entry.tool, entry.tool.serverUrl),
      ),
    ),
  )
  const tetherEnvDetails = cliToolEntries
    .map((entry) => getTetherEnvironment(entry.tool.serverUrl))
    .find((env) => env && ((env.shells && env.shells.length > 0) || env.available_shells.length > 0))
  const shellGuidanceLine =
    tetherCliShells.length > 0
      ? `2. PARÁMETRO OBLIGATORIO \`shell\` EN CADA EJECUCIÓN: Tether exige indicar explícitamente el parámetro \`shell\` en cada llamada (\`session_exec\` / \`session_open\`) eligiendo exactamente uno de los intérpretes detectados en el host: [${tetherCliShells.map((s) => `\`${s}\``).join(', ')}]${
          tetherEnvDetails?.shells && tetherEnvDetails.shells.length > 0
            ? ` (${tetherEnvDetails.shells
                .map((sh) => `${sh.name}${sh.version ? `: ${sh.version}` : ''}${sh.syntax_hint ? ` — ${sh.syntax_hint}` : ''}`)
                .join(' | ')})`
            : ''
        }. Adapta siempre la sintaxis del comando al \`shell\` seleccionado (p.ej. NO uses \`&&\` ni \`||\` en \`powershell.exe\` 5.x; usa rutas estrictamente relativas al \`workspace_root\` sin \`..\` ni rutas absolutas).`
      : '2. PARÁMETRO OBLIGATORIO `shell` EN CADA EJECUCIÓN: En cada invocación a herramientas de Tether (`session_exec` / `session_open`) DEBES especificar obligatoriamente el parámetro `shell` seleccionando uno de los intérpretes CLI publicados en el `enum` de la herramienta (ej: `cmd.exe`, `pwsh`, `powershell.exe`, `git-bash`, `bash`, `zsh`, `sh`) y escribir el comando con sintaxis compatible con dicho intérprete (no uses `&&` ni `||` si seleccionas `powershell.exe` 5.x; usa siempre rutas relativas al `workspace_root`).'

  const cliMandate = hasCliTools
    ? [
      '\n🚨 [INSTRUCCIÓN PRIORITARIA: USO DE TETHER PARA EJECUCIÓN CLI, COMPILACIÓN Y RESOLUCIÓN DE ERRORES]:',
      `Tienes disponible la integración de Tether mediante las herramientas: ${cliToolNames}.`,
      'DEBES utilizar estas herramientas activamente mediante llamadas a tool_calls para:',
      '1. Ejecutar comandos reales en la terminal shell del host (ej: `npm run build`, `npm run dev`, `npx tsc --noEmit`, `npm test`, `npm install`).',
      shellGuidanceLine,
      '3. Verificar la compilación real del proyecto y de los componentes construidos antes de emitir informes o dar por finalizada la fase.',
      '4. Si un comando devuelve errores de compilación o transpilación (TypeScript/Vite/SyntaxError), lee el log de error devuelto, identifica el fichero y la línea afectada, modifica el código usando las herramientas de edición/escritura de archivos para corregirlo, y vuelve a ejecutar la compilación con Tether hasta que pase limpiamente.',
      '5. NUNCA asumas que el código compila sin haberlo ejecutado a través de Tether cuando estas herramientas estén disponibles.',
    ].join('\n')
    : ''

  const hasContext7Tools = assignment.tools.some(
    (t) =>
      isContext7Server({ name: t.tool.serverName, url: t.tool.serverUrl }) ||
      t.tool.qualifiedName.toLowerCase().includes('context7') ||
      /\b(?:query-docs|resolve-library-id|query_docs|resolve_library_id)\b/i.test(t.tool.name),
  )
  const context7ToolNames = assignment.tools
    .filter(
      (t) =>
        isContext7Server({ name: t.tool.serverName, url: t.tool.serverUrl }) ||
        t.tool.qualifiedName.toLowerCase().includes('context7') ||
        /\b(?:query-docs|resolve-library-id|query_docs|resolve_library_id)\b/i.test(t.tool.name),
    )
    .map((t) => `\`${t.tool.qualifiedName}\``)
    .join(', ')

  const context7Mandate = hasContext7Tools
    ? [
      '\n📚 [INSTRUCCIÓN OBLIGATORIA: USO DE CONTEXT7 PARA DOCUMENTACIÓN OFICIAL VIVA Y DEPENDENCIAS ACTUALIZADAS]:',
      `Tienes disponible la integración especializada de Context7 mediante las herramientas: ${context7ToolNames}.`,
      'DEBES utilizar Context7 activamente para reducir drásticamente problemas de dependencias antiguas, APIs obsoletas o discrepancias por actualizaciones en frameworks (Vite, TypeScript, Tailwind, testing, etc.):',
      '1. Antes de definir dependencias, configurar manifiestos (package.json, tsconfig, vite.config) o escribir código que utilice librerías externas, consulta la documentación oficial y ejemplos de código actualizados en vivo usando Context7 (ej. resolviendo el libraryId y consultando docs).',
      '2. NUNCA adivines ni recurras a versiones o firmas de memoria para paquetes o frameworks modernos cuando Context7 esté disponible.',
      '3. Si se produce un error de compilación, importación o configuración durante la construcción o auto-reparación, consulta inmediatamente Context7 para verificar la signatura oficial de la API y las mejores prácticas vigentes de la librería.',
    ].join('\n')
    : ''

  return [
    '\n\n[CAPACIDADES MCP ASIGNADAS DINÁMICAMENTE A TU ROL]',
    `Rol activo: ${assignment.roleId} (${assignment.roleDescription})`,
    `Directiva de uso MCP: ${directive}`,
    cliMandate,
    context7Mandate,
    'Herramientas MCP disponibles en tu contexto actual:',
    toolLines,
    'IMPORTANTE: Cuando necesites ejecutar acciones de CLI, construcción, pruebas, lectura/escritura o consulta externa cubiertas por estas herramientas MCP, invócalas directamente mediante tool_calls antes de emitir tu veredicto final.',
  ].filter(Boolean).join('\n')
}

/**
 * Descubre todas las herramientas de los servidores MCP configurados (y URLs adicionales),
 * ejecutando el handshake `/auth/connect` si es requerido, analiza sus capacidades técnicas/semánticas
 * y las asigna dinámicamente a los roles del SDLC.
 */
export async function analyzeAndAssignMcpCapabilities(options?: {
  servers?: StoredMcpServer[]
  extraServerUrls?: string[]
  preDiscoveredTools?: McpToolDefinition[]
  forceRefresh?: boolean
  authContext?: McpAuthConnectContext
}): Promise<McpCapabilityAssignmentReport> {
  const now = Date.now()
  if (
    !options?.forceRefresh &&
    !options?.preDiscoveredTools &&
    !options?.servers &&
    (!options?.extraServerUrls || options.extraServerUrls.length === 0) &&
    cachedCapabilityReport &&
    now - cachedCapabilityTimestamp < CAPABILITY_CACHE_TTL_MS
  ) {
    return cachedCapabilityReport
  }

  if (options?.extraServerUrls) {
    for (const url of options.extraServerUrls) {
      if (url?.trim()) {
        await ensureMcpServerRegistered(url, undefined, options.authContext?.workspace)
      }
    }
  }

  let discoveredTools: McpToolDefinition[] = []
  const serversQueried: string[] = []

  if (options?.preDiscoveredTools) {
    discoveredTools = [...options.preDiscoveredTools]
    for (const t of discoveredTools) {
      ingestTetherToolSchemaShells(t)
      if (!serversQueried.includes(t.serverName)) {
        serversQueried.push(t.serverName)
      }
    }
  } else {
    const servers = options?.servers ?? (await listMcpServers())
    for (const server of servers) {
      if (!server.enabled) continue
      serversQueried.push(`${server.name} (${server.url})`)
      const serverTools = await discoverMcpServerTools(server, options?.authContext)
      discoveredTools.push(...serverTools)
    }
  }

  // Deduplicar por qualifiedName
  const uniqueToolsMap = new Map<string, McpToolDefinition>()
  for (const tool of discoveredTools) {
    uniqueToolsMap.set(tool.qualifiedName, tool)
  }

  const analyzedTools: AnalyzedMcpToolCapability[] = []
  const registry = new Map<string, McpToolDefinition>()
  const allSpecs: OpenAiToolSpec[] = []

  for (const tool of uniqueToolsMap.values()) {
    const analyzed = analyzeMcpToolCapabilities(tool)
    analyzedTools.push(analyzed)
    registry.set(tool.qualifiedName, tool)
    allSpecs.push(analyzed.spec)
  }

  const roleAssignments: Record<string, RoleMcpAssignment> = {}
  for (const roleProfile of ROLE_CAPABILITY_MATRIX) {
    const toolsForRole = analyzedTools.filter((t) => t.assignedRoles.includes(roleProfile.roleId))
    const capabilitiesSet = new Set<McpCapabilityCategory>()
    for (const t of toolsForRole) {
      for (const cat of t.categories) {
        capabilitiesSet.add(cat)
      }
    }

    const assignment: RoleMcpAssignment = {
      roleId: roleProfile.roleId,
      roleDescription: roleProfile.description,
      tools: toolsForRole,
      specs: toolsForRole.map((t) => t.spec),
      capabilitiesSummary: Array.from(capabilitiesSet),
      promptSupplement: '',
    }
    assignment.promptSupplement = buildRoleMcpPromptSupplementFromAssignment(assignment)
    roleAssignments[roleProfile.roleId] = assignment
  }

  const report: McpCapabilityAssignmentReport = {
    analyzedAt: new Date().toISOString(),
    serversQueried,
    tools: analyzedTools,
    registry,
    allSpecs,
    roleAssignments,
  }

  cachedCapabilityReport = report
  cachedCapabilityTimestamp = now

  trace('mcp.capabilities.assigned', {
    serversQueried,
    totalTools: analyzedTools.length,
    rolesWithTools: Object.values(roleAssignments)
      .filter((r) => r.tools.length > 0)
      .map((r) => ({
        roleId: r.roleId,
        toolCount: r.tools.length,
        tools: r.tools.map((t) => t.tool.qualifiedName),
      })),
  })

  return report
}

export function getCachedMcpCapabilityReport(): McpCapabilityAssignmentReport | null {
  return cachedCapabilityReport
}

export function clearMcpCapabilityCache(clearTokens = false, preserveTetherSessions = false): void {
  cachedCapabilityReport = null
  cachedCapabilityTimestamp = 0
  resolvedEndpointCache.clear()
  if (!preserveTetherSessions) {
    clearTetherActiveSessions()
  }
  tetherEnvironmentCache.clear()
  if (clearTokens) {
    serverAuthTokenCache.clear()
  }
}

export function getMcpToolsForRole(roleId: string): {
  specs: OpenAiToolSpec[]
  tools: AnalyzedMcpToolCapability[]
  promptSupplement: string
} {
  if (!cachedCapabilityReport) {
    return { specs: [], tools: [], promptSupplement: '' }
  }

  const assignment =
    cachedCapabilityReport.roleAssignments[roleId] ??
    cachedCapabilityReport.roleAssignments['skill_general']

  if (!assignment) {
    return { specs: [], tools: [], promptSupplement: '' }
  }

  return {
    specs: assignment.specs,
    tools: assignment.tools,
    promptSupplement: assignment.promptSupplement,
  }
}

/**
 * Prueba la conexión con el servidor Context7 MCP y descubre sus herramientas en tiempo real,
 * utilizando la API Key configurada (Authorization: Bearer <key>) sin invocar /auth/connect.
 */
export async function testContext7Connection(server: StoredMcpServer): Promise<{
  ok: boolean
  toolsCount: number
  tools: string[]
  error?: string
}> {
  try {
    const tools = await discoverMcpServerTools(server)
    if (tools.length > 0) {
      if (server.id) {
        try {
          await updateMcpServer(server.id, { authStatus: 'authorized' })
        } catch {
          // ignore
        }
      }
      server.authStatus = 'authorized'
      clearMcpCapabilityCache(false, true)
      return {
        ok: true,
        toolsCount: tools.length,
        tools: tools.map((t) => t.name),
      }
    }
    return {
      ok: false,
      toolsCount: 0,
      tools: [],
      error: 'El endpoint de Context7 no devolvió ninguna herramienta disponible.',
    }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    if (server.id) {
      try {
        await updateMcpServer(server.id, { authStatus: 'failed' })
      } catch {
        // ignore
      }
    }
    server.authStatus = 'failed'
    return {
      ok: false,
      toolsCount: 0,
      tools: [],
      error: errorMsg,
    }
  }
}

const tetherActiveSessionCache = new Map<string, string>()

function getTetherScopeKey(serverUrl: string, workspace?: string): string {
  const originKey = getServerOriginKey(serverUrl)
  const wsKey = normalizeTetherWorkspaceKey(workspace)
  return wsKey ? `${originKey}::ws::${wsKey}` : originKey
}

function clearTetherSessionsForOrigin(originKey: string, workspace?: string): void {
  const wsKey = normalizeTetherWorkspaceKey(workspace)
  const scopePrefix = wsKey ? `${originKey}::ws::${wsKey}` : originKey
  for (const k of Array.from(tetherActiveSessionCache.keys())) {
    if (k === scopePrefix || k.startsWith(`${scopePrefix}::`)) {
      tetherActiveSessionCache.delete(k)
    }
  }
  const prefix = `${scopePrefix}::`
  for (const k of Array.from(tetherSessionsByOriginAndShell.keys())) {
    if (k.startsWith(prefix)) tetherSessionsByOriginAndShell.delete(k)
  }
  for (const [k, info] of Array.from(trackedTetherSessions.entries())) {
    if (info.originKey !== originKey) continue
    if (!wsKey || normalizeTetherWorkspaceKey(info.workspace) === wsKey) {
      trackedTetherSessions.delete(k)
    }
  }
  if (!wsKey) {
    for (const k of Array.from(tetherSessionShellById.keys())) {
      if (k.startsWith(`${originKey}::`)) tetherSessionShellById.delete(k)
    }
  }
}

export function getTrackedTetherSessions(serverUrl?: string, workspace?: string): TetherSessionInfo[] {
  const originKey = serverUrl ? getServerOriginKey(serverUrl) : undefined
  const wsKey = workspace ? normalizeTetherWorkspaceKey(workspace) : ''
  const result: TetherSessionInfo[] = []
  for (const info of trackedTetherSessions.values()) {
    if (originKey && info.originKey !== originKey) continue
    if (wsKey && info.workspace && normalizeTetherWorkspaceKey(info.workspace) !== wsKey) continue
    result.push({ ...info })
  }
  return result.sort((a, b) => a.lastUsedAt - b.lastUsedAt)
}

export function recordTetherSessionBinding(
  serverUrl: string | undefined,
  sessionId: string,
  shell?: string,
  workspace?: string,
): void {
  if (!serverUrl || !sessionId) return
  const originKey = getServerOriginKey(serverUrl)
  const scopeKey = getTetherScopeKey(serverUrl, workspace)
  tetherActiveSessionCache.set(scopeKey, sessionId)
  const cleanShell = shell?.trim()
  if (cleanShell) {
    tetherSessionsByOriginAndShell.set(`${scopeKey}::${cleanShell.toLowerCase()}`, sessionId)
    tetherSessionShellById.set(`${originKey}::${sessionId}`, cleanShell)
  }
  const trackKey = `${originKey}::${sessionId}`
  const existing = trackedTetherSessions.get(trackKey)
  trackedTetherSessions.set(trackKey, {
    sessionId,
    serverUrl,
    originKey,
    workspace: workspace || existing?.workspace,
    shell: cleanShell || existing?.shell,
    state: 'IDLE',
    lastUsedAt: Date.now(),
  })
}

function removeTetherSessionBinding(
  serverUrl: string | undefined,
  sessionId?: string,
  workspace?: string,
): void {
  if (!serverUrl) return
  const originKey = getServerOriginKey(serverUrl)
  const scopeKey = getTetherScopeKey(serverUrl, workspace)
  if (!sessionId) {
    clearTetherSessionsForOrigin(originKey, workspace)
    return
  }
  for (const [k, v] of Array.from(tetherActiveSessionCache.entries())) {
    if ((k === scopeKey || k === originKey || k.startsWith(`${originKey}::ws::`)) && v === sessionId) {
      tetherActiveSessionCache.delete(k)
    }
  }
  tetherSessionShellById.delete(`${originKey}::${sessionId}`)
  trackedTetherSessions.delete(`${originKey}::${sessionId}`)
  for (const [k, v] of Array.from(tetherSessionsByOriginAndShell.entries())) {
    if ((k.startsWith(`${scopeKey}::`) || k.startsWith(`${originKey}::`)) && v === sessionId) {
      tetherSessionsByOriginAndShell.delete(k)
    }
  }
}

export function getTetherSessionShell(
  serverUrl: string | undefined,
  sessionId: string | undefined,
): string | undefined {
  if (!serverUrl || !sessionId) return undefined
  const originKey = getServerOriginKey(serverUrl)
  return tetherSessionShellById.get(`${originKey}::${sessionId}`)
}

export function getTetherSessionForShell(
  serverUrl: string | undefined,
  shell: string | undefined,
  strictMatchOnly = false,
  workspace?: string,
): string | undefined {
  if (!serverUrl) return tetherActiveSessionCache.values().next().value
  const originKey = getServerOriginKey(serverUrl)
  const scopeKey = getTetherScopeKey(serverUrl, workspace)
  const cleanShell = shell?.trim().toLowerCase()
  if (cleanShell) {
    const exact = tetherSessionsByOriginAndShell.get(`${scopeKey}::${cleanShell}`)
    if (exact) return exact
  }
  if (strictMatchOnly) return undefined

  const activeSid = tetherActiveSessionCache.get(scopeKey)
  if (!activeSid) return undefined

  const activeShell = tetherSessionShellById.get(`${originKey}::${activeSid}`)
  if (!activeShell || !cleanShell || activeShell.toLowerCase() === cleanShell) {
    return activeSid
  }
  // Existe una sesión activa pero pertenece a otro intérprete CLI distinto -> devolver '' para evitar `shell mismatch`
  return ''
}

export function getTetherEnvironment(serverUrl?: string): TetherEnvironmentInfo | undefined {
  if (serverUrl) {
    return tetherEnvironmentCache.get(getServerOriginKey(serverUrl))
  }
  return tetherEnvironmentCache.values().next().value
}

export function setTetherEnvironment(serverUrl: string, envInfo: TetherEnvironmentInfo): void {
  const originKey = getServerOriginKey(serverUrl)
  tetherEnvironmentCache.set(originKey, {
    ...envInfo,
    available_shells: Array.from(new Set(envInfo.available_shells.map((s) => s.trim()).filter(Boolean))),
  })
}

function ingestTetherAvailableShells(
  serverUrl: string | undefined,
  shells: string[],
  extra?: Partial<TetherEnvironmentInfo>,
): void {
  if (!serverUrl) return
  const clean = Array.from(new Set(shells.map((s) => String(s).trim()).filter(Boolean)))
  if (clean.length === 0 && !extra?.instructions) return
  const originKey = getServerOriginKey(serverUrl)
  const prev = tetherEnvironmentCache.get(originKey)
  const mergedShells = clean.length > 0 ? clean : prev?.available_shells ?? []
  tetherEnvironmentCache.set(originKey, {
    ...prev,
    ...extra,
    available_shells: mergedShells,
  })
}

function ingestTetherEnvironmentFromPayload(serverUrl: string, parsed: unknown): void {
  if (!parsed || typeof parsed !== 'object') return
  const envRaw = (parsed as any).environment ?? (parsed as any).env
  if (!envRaw || typeof envRaw !== 'object') return

  const rawAvail = Array.isArray(envRaw.available_shells)
    ? envRaw.available_shells.filter((s: unknown): s is string => typeof s === 'string')
    : []
  const rawShellObjs: TetherShellInfo[] = Array.isArray(envRaw.shells)
    ? envRaw.shells
        .filter((s: any) => s && typeof s === 'object' && typeof s.name === 'string')
        .map((s: any) => ({
          name: String(s.name).trim(),
          version: typeof s.version === 'string' ? s.version : undefined,
          path: typeof s.path === 'string' ? s.path : undefined,
          args: Array.isArray(s.args) ? s.args.map(String) : undefined,
          syntax_hint: typeof s.syntax_hint === 'string' ? s.syntax_hint : undefined,
        }))
    : []

  const shellNames =
    rawAvail.length > 0 ? rawAvail : rawShellObjs.map((s) => s.name)
  if (shellNames.length === 0) return

  ingestTetherAvailableShells(serverUrl, shellNames, {
    os: typeof envRaw.os === 'string' ? envRaw.os : undefined,
    os_version: typeof envRaw.os_version === 'string' ? envRaw.os_version : undefined,
    arch: typeof envRaw.arch === 'string' ? envRaw.arch : undefined,
    default_shell: typeof envRaw.default_shell === 'string' ? envRaw.default_shell : undefined,
    shells: rawShellObjs.length > 0 ? rawShellObjs : undefined,
  })
}

function ingestTetherInitializeInstructions(serverUrl: string, initResult: unknown): void {
  if (!initResult || typeof initResult !== 'object') return
  const instructions =
    typeof (initResult as any).instructions === 'string'
      ? String((initResult as any).instructions)
      : ''
  if (!instructions) return

  const bulletShells: TetherShellInfo[] = []
  const lineRegex = /^-\s*"([^"]+)"\s*:\s*([^—\n]+)(?:—\s*(.+))?$/gm
  let m: RegExpExecArray | null
  while ((m = lineRegex.exec(instructions)) !== null) {
    if (m[1]?.trim()) {
      bulletShells.push({
        name: m[1].trim(),
        version: m[2]?.trim(),
        syntax_hint: m[3]?.trim(),
      })
    }
  }
  const osMatch = /OS=([^,\n]+),\s*Arch=([^\s.\n]+)/i.exec(instructions)
  ingestTetherAvailableShells(
    serverUrl,
    bulletShells.map((s) => s.name),
    {
      instructions,
      ...(osMatch?.[1] ? { os: osMatch[1].trim() } : {}),
      ...(osMatch?.[2] ? { arch: osMatch[2].trim() } : {}),
      ...(bulletShells.length > 0 ? { shells: bulletShells } : {}),
    },
  )
}

function ingestTetherToolSchemaShells(tool: McpToolDefinition): void {
  const isTether =
    tool.serverName.toLowerCase().includes('tether') ||
    tool.qualifiedName.toLowerCase().includes('tether')
  if (!isTether) return

  const shellProp = (tool.inputSchema?.properties as any)?.shell
  if (!shellProp || typeof shellProp !== 'object') return

  const enumVals = Array.isArray(shellProp.enum)
    ? shellProp.enum.filter((s: unknown): s is string => typeof s === 'string' && Boolean(s.trim()))
    : []
  if (enumVals.length > 0) {
    ingestTetherAvailableShells(tool.serverUrl, enumVals)
  } else if (typeof shellProp.description === 'string') {
    const parsedFromDesc = parseAvailableShellsFromErrorText(shellProp.description)
    if (parsedFromDesc.length > 0) {
      ingestTetherAvailableShells(tool.serverUrl, parsedFromDesc)
    }
  }
}

function parseAvailableShellsFromErrorText(text: string): string[] {
  const bracketMatch = /(?:available\s+CLI\s+options|host\s+CLI\s+options|must\s+be\s+one\s+of)\s*\[([^\]]+)\]/i.exec(
    text,
  )
  if (!bracketMatch?.[1]) return []
  return bracketMatch[1]
    .split(',')
    .map((s) => s.replace(/\\?"/g, '').trim())
    .filter(Boolean)
}

function extractTetherSessionAndShellFromResult(
  rawResult: unknown,
  resultStr: string,
  fallbackShell?: string,
): { sessionId?: string; shell?: string } {
  let sessionId: string | undefined
  let shell: string | undefined = fallbackShell

  const inspectObj = (obj: any) => {
    if (!obj || typeof obj !== 'object') return
    if (!sessionId && typeof obj.session_id === 'string' && obj.session_id.trim()) {
      sessionId = obj.session_id.trim()
    }
    if (!sessionId && typeof obj.sessionId === 'string' && obj.sessionId.trim()) {
      sessionId = obj.sessionId.trim()
    }
    if (typeof obj.shell === 'string' && obj.shell.trim()) {
      shell = obj.shell.trim()
    }
  }

  inspectObj(rawResult)
  if (rawResult && typeof rawResult === 'object' && Array.isArray((rawResult as any).content)) {
    for (const item of (rawResult as any).content) {
      if (typeof item?.text === 'string') {
        try {
          const inner = JSON.parse(item.text)
          inspectObj(inner)
        } catch {
          // texto plano
        }
      }
    }
  }

  if (!sessionId) {
    const match = /(?:session_id|sessionId|session)[\\"\s:=]+([a-zA-Z0-9_-]+)/i.exec(resultStr)
    if (match?.[1] && !/^(is|not|required)$/i.test(match[1])) {
      sessionId = match[1]
    }
  }

  return { sessionId, shell }
}

/**
 * Extrae la lista canónica de intérpretes CLI (`shell`) anunciados por Tether para un servidor/herramienta.
 */
export function extractAvailableTetherShells(
  tool?: McpToolDefinition | null,
  serverUrl?: string,
): string[] {
  const candidates: string[] = []
  const shellProp = (tool?.inputSchema?.properties as any)?.shell
  if (shellProp && Array.isArray(shellProp.enum)) {
    for (const item of shellProp.enum) {
      if (typeof item === 'string' && item.trim()) {
        candidates.push(item.trim())
      }
    }
  }

  const effectiveUrl = serverUrl || tool?.serverUrl
  if (candidates.length === 0 && cachedCapabilityReport) {
    const targetOrigin = effectiveUrl ? getServerOriginKey(effectiveUrl) : ''
    for (const entry of cachedCapabilityReport.tools) {
      const isTether =
        entry.tool.serverName.toLowerCase().includes('tether') ||
        entry.tool.qualifiedName.toLowerCase().includes('tether')
      if (!isTether) continue
      if (targetOrigin && getServerOriginKey(entry.tool.serverUrl) !== targetOrigin) continue
      const p = (entry.tool.inputSchema?.properties as any)?.shell
      if (p && Array.isArray(p.enum)) {
        for (const item of p.enum) {
          if (typeof item === 'string' && item.trim()) {
            candidates.push(item.trim())
          }
        }
      }
    }
  }

  if (candidates.length === 0) {
    const envInfo = getTetherEnvironment(effectiveUrl)
    if (envInfo?.available_shells?.length) {
      candidates.push(...envInfo.available_shells)
    }
  }

  return Array.from(new Set(candidates))
}

/**
 * Selecciona y normaliza de forma determinista el parámetro obligatorio `shell` exigido por Tether MCP:
 * - Respeta estrictamente el `enum` dinámico del host (`available_shells`) publicado por Tether (`ResolveStrictShell`).
 * - Normaliza alias habituales (`cmd` -> `cmd.exe`, `powershell` -> `powershell.exe`, `bash` -> `git-bash`/`bash`).
 * - Detecta la sintaxis del comando (CMD/Batch, PowerShell, POSIX/Bash o multiplataforma) y evita `powershell.exe` (5.x)
 *   cuando el comando utiliza encadenamiento `&&` o `||` (bloqueado por el Command Guard de Tether).
 */
export function resolveTetherShell(params?: {
  requestedShell?: string
  command?: string
  tool?: McpToolDefinition | null
  serverUrl?: string
  preferredSessionShell?: string
  excludeShells?: string[]
}): string {
  const rawAvail = extractAvailableTetherShells(params?.tool, params?.serverUrl)
  const excludedSet = new Set((params?.excludeShells ?? []).map((s) => s.toLowerCase()))
  const available = rawAvail.filter((s) => !excludedSet.has(s.toLowerCase()))
  const effectivePool = available.length > 0 ? available : rawAvail

  const findInPool = (candidates: string[]): string | undefined => {
    for (const cand of candidates) {
      const lower = cand.toLowerCase()
      const hit = effectivePool.find((a) => a.toLowerCase() === lower)
      if (hit) return hit
    }
    return undefined
  }

  const cmd = (params?.command ?? '').trim()
  const hasAndOrChaining = /&&|\|\|/.test(cmd)

  const req = (params?.requestedShell ?? '').trim()
  if (req) {
    const reqLower = req.toLowerCase()
    if (effectivePool.length > 0) {
      const exactHit = findInPool([req])
      if (exactHit) return exactHit

      // Normalización de alias contra la lista estricta publicada por el host
      if (reqLower === 'cmd' || reqLower === 'cmd.exe') {
        const hit = findInPool(['cmd.exe', 'cmd'])
        if (hit) return hit
      } else if (reqLower === 'powershell' || reqLower === 'powershell.exe') {
        const hit = hasAndOrChaining
          ? findInPool(['pwsh', 'powershell.exe', 'powershell'])
          : findInPool(['powershell.exe', 'powershell', 'pwsh'])
        if (hit) return hit
      } else if (reqLower === 'pwsh' || reqLower === 'pwsh.exe') {
        const hit = findInPool(['pwsh', 'pwsh.exe', 'powershell.exe'])
        if (hit) return hit
      } else if (
        reqLower === 'bash' ||
        reqLower === 'bash.exe' ||
        reqLower === 'git-bash' ||
        reqLower === 'sh' ||
        reqLower === 'zsh'
      ) {
        const hit = findInPool([reqLower, 'git-bash', 'bash', 'zsh', 'sh'])
        if (hit) return hit
      }
      // Si el shell solicitado no existe en este SO (p.ej. `cmd.exe` pedido contra un host Linux con `[bash, sh]`),
      // continúa hacia la selección inteligente basada en `effectivePool`.
    } else {
      if (reqLower === 'cmd') return 'cmd.exe'
      if (reqLower === 'powershell') return 'powershell.exe'
      if (reqLower === 'pwsh.exe') return 'pwsh'
      if (reqLower === 'bash.exe') return 'bash'
      return req
    }
  }

  const isBatchSyntax =
    /@echo\s+off\b/i.test(cmd) ||
    /\bcall\s+\S+/i.test(cmd) ||
    /%[A-Za-z_][A-Za-z0-9_]*%/.test(cmd) ||
    /\b(?:xcopy|robocopy)\b/i.test(cmd) ||
    /(?:^|\s)[\w./\\-]+\.(?:cmd|bat)\b/i.test(cmd)

  const isPowerShellSyntax =
    /\b(?:Get-ChildItem|Get-Content|Get-Location|Get-Item|Select-String|Select-Object|Where-Object|Measure-Object|Test-Path|Resolve-Path|Write-Output|Write-Host|Get-Command|Invoke-RestMethod|Invoke-WebRequest|Out-Null)\b/i.test(
      cmd,
    ) ||
    /\$env:[A-Za-z_]/i.test(cmd) ||
    /\$PSVersionTable\b/i.test(cmd)

  const isPosixSyntax =
    /^#!.*\b(?:bash|sh|zsh)\b/m.test(cmd) ||
    /\b(?:chmod|chown|uname|export\s+[A-Za-z_][A-Za-z0-9_]*=|mkdir\s+-p\b|rm\s+-rf\b)\b/.test(cmd) ||
    /(?:^|\s)(?:\.\/|sh\s+|bash\s+)[\w./-]+\.sh\b/.test(cmd)

  if (effectivePool.length > 0) {
    if (isBatchSyntax) {
      const hit = findInPool(['cmd.exe', 'pwsh', 'git-bash', 'bash', 'sh', 'powershell.exe'])
      if (hit) return hit
    }
    if (isPowerShellSyntax) {
      const hit = hasAndOrChaining
        ? findInPool(['pwsh', 'cmd.exe', 'powershell.exe'])
        : findInPool(['pwsh', 'powershell.exe', 'cmd.exe'])
      if (hit) return hit
    }
    if (isPosixSyntax) {
      const hit = findInPool(['git-bash', 'bash', 'zsh', 'sh', 'pwsh', 'cmd.exe'])
      if (hit) return hit
    }

    // Reutilizar el shell de la sesión activa si es válido en el host y compatible con el comando
    if (params?.preferredSessionShell) {
      const prefHit = findInPool([params.preferredSessionShell])
      if (prefHit && !(hasAndOrChaining && prefHit.toLowerCase() === 'powershell.exe')) {
        return prefHit
      }
    }

    // Selección determinista para comandos multiplataforma (npm, pnpm, npx, node, dotnet, go, cargo, pytest...)
    const crossPlatformOrder = hasAndOrChaining
      ? ['cmd.exe', 'bash', 'zsh', 'sh', 'git-bash', 'pwsh', 'powershell.exe']
      : ['cmd.exe', 'bash', 'zsh', 'sh', 'git-bash', 'pwsh', 'powershell.exe']
    const defaultHit = findInPool(crossPlatformOrder)
    if (defaultHit) return defaultHit

    return effectivePool[0]
  }

  // Fallback cuando la herramienta es un mock sin `enum` ni `/auth/connect` previo
  if (isPowerShellSyntax) return hasAndOrChaining ? 'pwsh' : 'powershell.exe'
  if (isPosixSyntax) return 'bash'
  if (params?.preferredSessionShell) return params.preferredSessionShell
  return 'cmd.exe'
}

export function getTetherActiveSessionId(serverUrl?: string, workspace?: string): string | undefined {
  if (serverUrl) {
    const scopeKey = getTetherScopeKey(serverUrl, workspace)
    return tetherActiveSessionCache.get(scopeKey)
  }
  return tetherActiveSessionCache.values().next().value
}

export function setTetherActiveSessionId(
  serverUrl: string,
  sessionId: string,
  shell?: string,
  workspace?: string,
): void {
  recordTetherSessionBinding(serverUrl, sessionId, shell, workspace)
}

export function clearTetherActiveSessions(): void {
  tetherActiveSessionCache.clear()
  tetherSessionsByOriginAndShell.clear()
  tetherSessionShellById.clear()
  trackedTetherSessions.clear()
  inFlightTetherSessionOpens.clear()
  closingTetherSessionIds.clear()
  tetherTokenWorkspaceCache.clear()
}

function findTetherControlTool(
  nameRegex: RegExp,
  report?: McpCapabilityAssignmentReport | null,
): McpToolDefinition | undefined {
  const rep = report ?? getCachedMcpCapabilityReport()
  const tools = rep?.tools?.map((t) => t.tool) || []
  return tools.find(
    (t) =>
      (t.serverName.toLowerCase().includes('tether') || t.qualifiedName.toLowerCase().includes('tether')) &&
      nameRegex.test(t.name),
  )
}

function resolveAnyCachedTetherSessionId(serverUrl?: string, workspace?: string): string | undefined {
  const scoped = getTetherActiveSessionId(serverUrl, workspace)
  if (scoped) return scoped
  if (serverUrl) {
    const originKey = getServerOriginKey(serverUrl)
    const directOrigin = tetherActiveSessionCache.get(originKey)
    if (directOrigin) return directOrigin
    const tracked = getTrackedTetherSessions(serverUrl, workspace)
    if (tracked.length > 0) return tracked[tracked.length - 1].sessionId
    const anyForOrigin = getTrackedTetherSessions(serverUrl)
    if (anyForOrigin.length > 0) return anyForOrigin[anyForOrigin.length - 1].sessionId
  }
  return tetherActiveSessionCache.values().next().value
}

/**
 * Cierra la sesión activa de Tether en el servidor indicado liberando los recursos y terminando los procesos hijos.
 * Garantiza siempre la limpieza del registro local aunque la llamada remota falle o la sesión ya hubiera expirado.
 */
export async function closeTetherSession(
  serverUrl?: string,
  sessionId?: string,
  authContext?: McpAuthConnectContext,
): Promise<boolean> {
  const sid = sessionId || resolveAnyCachedTetherSessionId(serverUrl, authContext?.workspace)
  if (!sid) return true

  const originKey = serverUrl ? getServerOriginKey(serverUrl) : ''
  const closeGuardKey = `${originKey}::${sid}`
  if (closingTetherSessionIds.has(closeGuardKey)) return true
  closingTetherSessionIds.add(closeGuardKey)

  const trackedInfo = originKey ? trackedTetherSessions.get(`${originKey}::${sid}`) : undefined
  const effectiveUrl = serverUrl || trackedInfo?.serverUrl
  const effectiveWorkspace = authContext?.workspace || trackedInfo?.workspace
  const effectiveAuth =
    effectiveWorkspace && effectiveWorkspace !== authContext?.workspace
      ? { ...authContext, workspace: effectiveWorkspace }
      : authContext

  let closedRemotely = false
  try {
    const closeTool = findTetherControlTool(/\b(session_close|close_session)\b/i)
    if (closeTool) {
      try {
        await callMcpTool(closeTool, { session_id: sid }, effectiveAuth)
        closedRemotely = true
      } catch (err) {
        trace('tether.session_close.warning', {
          sessionId: sid,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    trace('tether.session_close.complete', {
      sessionId: sid,
      serverUrl: effectiveUrl,
      closedRemotely,
    })
  } finally {
    closingTetherSessionIds.delete(closeGuardKey)
    if (effectiveUrl) {
      removeTetherSessionBinding(effectiveUrl, sid, effectiveWorkspace)
    } else {
      for (const [k, info] of Array.from(trackedTetherSessions.entries())) {
        if (info.sessionId === sid) {
          removeTetherSessionBinding(info.serverUrl, sid, info.workspace)
          trackedTetherSessions.delete(k)
        }
      }
    }
  }
  return true
}

/**
 * Consulta las sesiones abiertas actualmente en el servidor Tether mediante `session_list`.
 */
export async function listTetherSessions(
  serverUrl?: string,
  authContext?: McpAuthConnectContext,
  report?: McpCapabilityAssignmentReport | null,
): Promise<TetherListedSession[]> {
  const listTool = findTetherControlTool(/\b(session_list|list_sessions)\b/i, report)
  if (!listTool) return []

  const extractList = (obj: unknown): TetherListedSession[] => {
    const rawArr = Array.isArray(obj)
      ? obj
      : obj && typeof obj === 'object' && Array.isArray((obj as any).sessions)
        ? ((obj as any).sessions as unknown[])
        : []
    const parsed: TetherListedSession[] = []
    for (const item of rawArr) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const sid = String(rec.session_id ?? rec.sessionId ?? rec.id ?? '').trim()
      if (!sid) continue
      parsed.push({
        sessionId: sid,
        shell: typeof rec.shell === 'string' && rec.shell.trim() ? rec.shell.trim() : undefined,
        state: typeof rec.state === 'string'
          ? rec.state.trim()
          : typeof rec.status === 'string'
            ? rec.status.trim()
            : undefined,
        workspace: typeof rec.workspace === 'string'
          ? rec.workspace.trim()
          : typeof rec.workspace_root === 'string'
            ? rec.workspace_root.trim()
            : undefined,
        relCwd: typeof rec.rel_cwd === 'string' ? rec.rel_cwd.trim() : undefined,
      })
    }
    return parsed
  }

  try {
    const raw = await callMcpTool(listTool, {}, authContext)
    const parsed = JSON.parse(raw)
    const direct = extractList(parsed)
    if (direct.length > 0) return direct

    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.content)) {
      for (const item of parsed.content) {
        if (typeof item?.text !== 'string') continue
        try {
          const inner = JSON.parse(item.text)
          const fromInner = extractList(inner)
          if (fromInner.length > 0) return fromInner
        } catch {
          // ignore non-JSON text
        }
      }
    }
  } catch (err) {
    trace('tether.session_list.warning', {
      serverUrl: serverUrl || listTool.serverUrl,
      error: err instanceof Error ? err.message : String(err),
    })
  }
  return []
}

/**
 * Cierra explícitamente todas las sesiones Tether conocidas (locales y, opcionalmente, las listadas en el daemon vía `session_list`).
 * Garantiza que no queden PTYs huérfanos tras pausas HITL, abortos, fin de turno o errores de límite de sesiones.
 */
export async function closeAllTetherSessions(options?: {
  serverUrl?: string
  workspace?: string
  includeRemoteList?: boolean
  authContext?: McpAuthConnectContext
  report?: McpCapabilityAssignmentReport | null
}): Promise<{ closedIds: string[]; failedIds: string[] }> {
  const targets = new Map<string, { serverUrl?: string; workspace?: string }>()

  for (const info of getTrackedTetherSessions(options?.serverUrl, options?.workspace)) {
    targets.set(info.sessionId, { serverUrl: info.serverUrl, workspace: info.workspace })
  }

  if (options?.includeRemoteList) {
    const remoteSessions = await listTetherSessions(options.serverUrl, options.authContext, options.report)
    const targetWsKey = options.workspace ? normalizeTetherWorkspaceKey(options.workspace) : ''
    for (const rs of remoteSessions) {
      if (targetWsKey && rs.workspace && normalizeTetherWorkspaceKey(rs.workspace) !== targetWsKey) {
        continue
      }
      if (!targets.has(rs.sessionId)) {
        targets.set(rs.sessionId, {
          serverUrl: options.serverUrl || findTetherControlTool(/\b(session_close|close_session)\b/i, options.report)?.serverUrl,
          workspace: rs.workspace || options.workspace,
        })
      }
    }
  }

  const closedIds: string[] = []
  const failedIds: string[] = []
  for (const [sid, meta] of targets.entries()) {
    try {
      await closeTetherSession(meta.serverUrl, sid, {
        ...options?.authContext,
        workspace: options?.authContext?.workspace || meta.workspace,
      })
      closedIds.push(sid)
    } catch {
      failedIds.push(sid)
    }
  }

  if (closedIds.length > 0) {
    trace('tether.sessions.bulk_closed', {
      count: closedIds.length,
      closedIds,
      includeRemoteList: Boolean(options?.includeRemoteList),
    })
  }
  return { closedIds, failedIds }
}

/**
 * Evicta (cierra en Tether) las sesiones locales menos usadas recientemente si superan el tope permitido por origen.
 */
async function evictExcessTetherSessions(
  serverUrl: string,
  keepMax: number,
  authContext?: McpAuthConnectContext,
  excludeSessionIds: Set<string> = new Set(),
): Promise<void> {
  const tracked = getTrackedTetherSessions(serverUrl).filter((s) => !excludeSessionIds.has(s.sessionId))
  const excess = tracked.length - Math.max(0, keepMax)
  if (excess <= 0) return

  const toClose = tracked.slice(0, excess)
  for (const s of toClose) {
    await closeTetherSession(s.serverUrl, s.sessionId, {
      ...authContext,
      workspace: authContext?.workspace || s.workspace,
    }).catch(() => {})
  }
}

/**
 * Reconcilia las sesiones abiertas en el daemon Tether vía `session_list`:
 * - Cierra inmediatamente cualquier sesión en estado no usable (`BUSY`, `RUNNING`, `EXITED`, `ERROR`, etc.).
 * - Si `forceEvictAll` es true (p. ej. recuperación ante límite máximo de sesiones), cierra todas las sesiones para liberar hueco.
 * - Si existe una sesión remota `IDLE` compatible con `targetShell`, la registra en caché y devuelve su `sessionId` para reutilizarla.
 * - Si el total de sesiones vivas supera el umbral local, cierra las más antiguas antes de abrir una nueva.
 */
export async function reconcileAndPruneTetherSessions(
  serverUrl: string | undefined,
  targetShell: string | undefined,
  authContext?: McpAuthConnectContext,
  report?: McpCapabilityAssignmentReport | null,
  options?: { forceEvictAll?: boolean },
): Promise<string | undefined> {
  const remoteSessions = await listTetherSessions(serverUrl, authContext, report)

  if (remoteSessions.length === 0) {
    if (options?.forceEvictAll) {
      await closeAllTetherSessions({
        serverUrl,
        includeRemoteList: false,
        authContext,
        report,
      }).catch(() => {})
    }
    return undefined
  }

  const targetWsKey = normalizeTetherWorkspaceKey(authContext?.workspace)
  const targetShellLower = (targetShell || '').trim().toLowerCase()
  const reusableIdle: TetherListedSession[] = []
  const otherIdle: TetherListedSession[] = []

  for (const rs of remoteSessions) {
    const unusable = isTetherSessionUnusableSignal({ state: rs.state })
    if (unusable || options?.forceEvictAll) {
      await closeTetherSession(serverUrl, rs.sessionId, {
        ...authContext,
        workspace: authContext?.workspace || rs.workspace,
      }).catch(() => {})
      continue
    }

    const wsMatches = !targetWsKey || !rs.workspace || normalizeTetherWorkspaceKey(rs.workspace) === targetWsKey
    const shellMatches = !targetShellLower || !rs.shell || rs.shell.toLowerCase() === targetShellLower
    if (wsMatches && shellMatches) {
      reusableIdle.push(rs)
    } else {
      otherIdle.push(rs)
    }
  }

  if (options?.forceEvictAll) {
    await closeAllTetherSessions({
      serverUrl,
      includeRemoteList: false,
      authContext,
      report,
    }).catch(() => {})
    return undefined
  }

  // Reutilizar la primera sesión IDLE compatible y cerrar duplicadas sobrantes si exceden el límite
  if (reusableIdle.length > 0) {
    const chosen = reusableIdle[0]
    for (let i = 1; i < reusableIdle.length; i++) {
      await closeTetherSession(serverUrl, reusableIdle[i].sessionId, {
        ...authContext,
        workspace: authContext?.workspace || reusableIdle[i].workspace,
      }).catch(() => {})
    }
    if (serverUrl) {
      recordTetherSessionBinding(
        serverUrl,
        chosen.sessionId,
        chosen.shell || targetShell,
        authContext?.workspace || chosen.workspace,
      )
    }
    return chosen.sessionId
  }

  // No hay sesión IDLE compatible: asegurar que queda hueco antes de `session_open`
  const excessCount = otherIdle.length - (MAX_TRACKED_TETHER_SESSIONS_PER_ORIGIN - 1)
  if (excessCount > 0) {
    for (let i = 0; i < excessCount; i++) {
      await closeTetherSession(serverUrl, otherIdle[i].sessionId, {
        ...authContext,
        workspace: authContext?.workspace || otherIdle[i].workspace,
      }).catch(() => {})
    }
  }
  return undefined
}

/**
 * Captura y devuelve el contenido del búfer/pantalla de la terminal de Tether.
 */
export async function readTetherSessionScreen(
  serverUrl?: string,
  sessionId?: string,
  lines = 50,
  authContext?: McpAuthConnectContext,
): Promise<string | null> {
  const sid = sessionId || resolveAnyCachedTetherSessionId(serverUrl, authContext?.workspace)
  if (!sid) return null

  const screenTool = findTetherControlTool(/\b(session_screen)\b/i)
  if (!screenTool) return null

  try {
    const raw = await callMcpTool(screenTool, { session_id: sid, lines }, authContext)
    const parsed = JSON.parse(raw)
    if (parsed && Array.isArray(parsed.content)) {
      for (const item of parsed.content) {
        if (typeof item?.text === 'string') {
          try {
            const inner = JSON.parse(item.text)
            if (typeof inner.screen === 'string') return inner.screen
            if (Array.isArray(inner.lines)) return inner.lines.join('\n')
          } catch {
            return item.text
          }
        }
      }
    }
    return typeof raw === 'string' ? raw : JSON.stringify(raw)
  } catch {
    return null
  }
}

/**
 * Envía texto o señales de entrada interactiva a la sesión de terminal de Tether.
 */
export async function sendTetherSessionInput(
  serverUrl: string | undefined,
  text: string,
  pressEnter = true,
  sessionId?: string,
  authContext?: McpAuthConnectContext,
): Promise<string | null> {
  const sid = sessionId || resolveAnyCachedTetherSessionId(serverUrl, authContext?.workspace)
  if (!sid) return null

  const inputTool = findTetherControlTool(/\b(session_input)\b/i)
  if (!inputTool) return null

  try {
    const raw = await callMcpTool(
      inputTool,
      { session_id: sid, text, press_enter: pressEnter },
      authContext,
    )
    return typeof raw === 'string' ? raw : JSON.stringify(raw)
  } catch {
    return null
  }
}

/**
 * Asegura o inicializa una sesión válida de Tether para ejecución de comandos CLI.
 * Aplica control estricto de ciclo de vida:
 * - Deduplicación de aperturas concurrentes por `(origin, workspace, shell)`.
 * - Reconciliación con `session_list` y purga de sesiones zombis/excedentes.
 * - Cierre explícito previo cuando se solicita `forceNew`.
 * - Recuperación automática ante límite máximo de sesiones abiertas (`session_list` + `session_close` + reintento).
 */
export async function ensureTetherSession(
  serverUrl?: string,
  authContext?: McpAuthConnectContext,
  report?: McpCapabilityAssignmentReport | null,
  options?: { forceNew?: boolean; shell?: string; command?: string },
): Promise<string> {
  const rep = report ?? getCachedMcpCapabilityReport()
  const sessionOpenTool = findTetherControlTool(
    /\b(session_open|open_session|create_session|start_session)\b/i,
    rep,
  )
  const effectiveUrl = serverUrl || sessionOpenTool?.serverUrl

  const targetShell = resolveTetherShell({
    requestedShell: options?.shell ?? authContext?.shell,
    command: options?.command,
    tool: sessionOpenTool,
    serverUrl: effectiveUrl,
  })

  if (!options?.forceNew && effectiveUrl) {
    const cachedSid = getTetherSessionForShell(effectiveUrl, targetShell, false, authContext?.workspace)
    if (cachedSid) {
      return cachedSid
    }
  }

  const lockKey = effectiveUrl
    ? `${getTetherScopeKey(effectiveUrl, authContext?.workspace)}::${targetShell.toLowerCase()}`
    : ''
  if (!options?.forceNew && lockKey) {
    const inFlight = inFlightTetherSessionOpens.get(lockKey)
    if (inFlight) return inFlight
  }

  const openPromise = (async (): Promise<string> => {
    if (sessionOpenTool) {
      const ws = authContext?.workspace?.trim()
      if (!ws || ws.includes('...')) {
        throw new Error(
          `[Tether Error Crítico] No se puede abrir sesión en Tether: la ruta física del workspace en el anfitrión es obligatoria y no puede contener puntos suspensivos ("..."). Ruta recibida: "${ws || 'undefined'}".`,
        )
      }

      // Si se exige sesión nueva (`forceNew`), cerrar primero cualquier sesión previa cacheada para ese shell
      if (options?.forceNew && effectiveUrl) {
        const previousSid = getTetherSessionForShell(effectiveUrl, targetShell, true, authContext?.workspace)
        if (previousSid) {
          await closeTetherSession(effectiveUrl, previousSid, authContext).catch(() => {})
        }
      }

      // Si no hay sesión local cacheada y no es `forceNew`, reconciliar vía `session_list` (reutiliza IDLE y cierra zombis)
      if (!options?.forceNew && effectiveUrl) {
        const reconciledSid = await reconcileAndPruneTetherSessions(
          effectiveUrl,
          targetShell,
          authContext,
          rep,
        ).catch(() => undefined)
        if (reconciledSid) {
          return reconciledSid
        }
      }

      // Asegurar que no superamos el máximo local de sesiones abiertas cerrando LRU antes de abrir
      if (effectiveUrl) {
        await evictExcessTetherSessions(
          effectiveUrl,
          MAX_TRACKED_TETHER_SESSIONS_PER_ORIGIN - 1,
          authContext,
        ).catch(() => {})
      }

      const openArgs: Record<string, unknown> = {
        shell: targetShell,
      }
      const props = (sessionOpenTool.inputSchema?.properties as Record<string, unknown>) || {}
      if ('name' in props || !('properties' in (sessionOpenTool.inputSchema || {}))) {
        openArgs.name = authContext?.agentName || authContext?.agentId || 'LocalLoop Terminal'
      }

      const attemptSessionOpen = async (): Promise<string> => {
        const rawRes = await callMcpTool(sessionOpenTool, openArgs, authContext)
        let extractedSessionId: string | undefined
        let extractedShell = targetShell

        try {
          const parsed = JSON.parse(rawRes)
          if (typeof parsed === 'object' && parsed !== null) {
            if (parsed.isError === true) {
              const errDetail = Array.isArray(parsed.content)
                ? parsed.content.map((c: any) => c.text || '').join(' ')
                : parsed.error || JSON.stringify(parsed)
              throw new Error(`Tether session_open falló en "${ws}": ${errDetail}`)
            }
            if (typeof parsed.session_id === 'string') extractedSessionId = parsed.session_id
            if (typeof parsed.sessionId === 'string') extractedSessionId = parsed.sessionId
            if (typeof parsed.id === 'string') extractedSessionId = parsed.id
            if (typeof parsed.shell === 'string' && parsed.shell.trim()) extractedShell = parsed.shell.trim()
            if (!extractedSessionId && Array.isArray(parsed.content)) {
              for (const item of parsed.content) {
                const txt = typeof item === 'object' && item !== null && typeof item.text === 'string' ? item.text : ''
                try {
                  const inner = JSON.parse(txt)
                  if (inner && typeof inner.shell === 'string' && inner.shell.trim()) {
                    extractedShell = inner.shell.trim()
                  }
                  if (inner && typeof inner.session_id === 'string') {
                    extractedSessionId = inner.session_id
                    break
                  }
                  if (inner && typeof inner.sessionId === 'string') {
                    extractedSessionId = inner.sessionId
                    break
                  }
                } catch {}
                if (
                  /\b(?:failed to open|The directory name is invalid|error)\b/i.test(txt) ||
                  isTetherMaxSessionsError(txt)
                ) {
                  throw new Error(`Tether session_open falló: ${txt}`)
                }
                const match = /(?:session_id|sessionId|session)[:=]\s*["']?([a-zA-Z0-9_-]+)/i.exec(txt)
                if (match) {
                  extractedSessionId = match[1]
                  break
                }
              }
            }
          }
        } catch (e) {
          if (e instanceof Error && e.message.includes('Tether session_open falló')) throw e
          const match = /(?:session_id|sessionId|session)[:=]\s*["']?([a-zA-Z0-9_-]+)/i.exec(rawRes)
          if (match) extractedSessionId = match[1]
        }

        if (extractedSessionId) {
          recordTetherSessionBinding(
            effectiveUrl,
            extractedSessionId,
            extractedShell,
            authContext?.workspace,
          )
          return extractedSessionId
        }

        throw new Error(`Tether session_open no devolvió un session_id válido. Respuesta recibida: ${rawRes}`)
      }

      try {
        return await attemptSessionOpen()
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        if (isTetherMaxSessionsError(errMsg) && effectiveUrl) {
          trace('tether.session_open.max_sessions_recovery', {
            serverUrl: effectiveUrl,
            error: errMsg,
          })
          await reconcileAndPruneTetherSessions(effectiveUrl, targetShell, authContext, rep, {
            forceEvictAll: true,
          }).catch(() => undefined)
          return await attemptSessionOpen()
        }
        trace('tether.session_open.failed', { error: errMsg })
        throw err
      }
    }

    if (isLikelyTetherPtySessionId(authContext?.sessionId)) {
      if (effectiveUrl) {
        recordTetherSessionBinding(effectiveUrl, authContext!.sessionId!, authContext?.shell, authContext?.workspace)
      }
      return authContext!.sessionId!
    }

    throw new Error('[Tether Error Crítico] No se encontró herramienta session_open y no hay sessionId activo.')
  })()

  if (!options?.forceNew && lockKey) {
    inFlightTetherSessionOpens.set(lockKey, openPromise)
  }
  try {
    return await openPromise
  } finally {
    if (!options?.forceNew && lockKey && inFlightTetherSessionOpens.get(lockKey) === openPromise) {
      inFlightTetherSessionOpens.delete(lockKey)
    }
  }
}

/**
 * Localiza la mejor herramienta MCP disponible para ejecución CLI en terminal host (priorizando Tether).
 * Excluye herramientas de ciclo de vida de sesiones (session_open, session_close, session_input, session_screen).
 */
export function findCliExecutionTool(report?: McpCapabilityAssignmentReport | null): McpToolDefinition | null {
  const rep = report ?? getCachedMcpCapabilityReport()
  if (!rep || rep.tools.length === 0) return null

  const isSessionControlTool = (name: string) =>
    /\b(session_open|session_close|session_list|session_input|session_screen|open_session|close_session|create_session)\b/i.test(name)

  const isExplicitExecTool = (name: string, props?: Record<string, unknown>) => {
    if (isSessionControlTool(name)) return false
    if (/\b(exec|execute|run|cmd|command|terminal|bash|shell|script)\b/i.test(name)) return true
    if (props && ('command' in props || 'cmd' in props || 'script' in props)) return true
    return false
  }

  // 1. Priorizar herramienta explícita de ejecución de comandos del servidor Tether
  const tetherExecTool = rep.tools.find((t) => {
    const isTether =
      t.tool.serverName.toLowerCase().includes('tether') ||
      t.tool.qualifiedName.toLowerCase().includes('tether')
    if (!isTether) return false
    const props = (t.tool.inputSchema?.properties as Record<string, unknown>) || {}
    return (
      t.categories.includes('CLI_EXECUTION_AND_BUILD') &&
      isExplicitExecTool(t.tool.name, props)
    )
  })
  if (tetherExecTool) return tetherExecTool.tool

  // 2. Cualquier herramienta de Tether que no sea de control de sesión
  const anyTetherTool = rep.tools.find((t) => {
    const isTether =
      t.tool.serverName.toLowerCase().includes('tether') ||
      t.tool.qualifiedName.toLowerCase().includes('tether')
    return isTether && !isSessionControlTool(t.tool.name)
  })
  if (anyTetherTool) return anyTetherTool.tool

  // 3. Cualquier herramienta con capacidad CLI_EXECUTION_AND_BUILD que no sea de control de sesión
  const anyCliTool = rep.tools.find(
    (t) =>
      t.categories.includes('CLI_EXECUTION_AND_BUILD') &&
      !isSessionControlTool(t.tool.name),
  )
  if (anyCliTool) return anyCliTool.tool

  return null
}

/**
 * Indica si hay herramientas MCP de Tether o ejecución CLI disponibles en el registro.
 */
export function isTetherAvailable(report?: McpCapabilityAssignmentReport | null): boolean {
  return Boolean(findCliExecutionTool(report))
}

/**
 * Localiza las herramientas disponibles de Context7 (documentación oficial y librerías en tiempo real).
 */
export function findContext7Tools(report?: McpCapabilityAssignmentReport | null): McpToolDefinition[] {
  const rep = report ?? getCachedMcpCapabilityReport()
  if (!rep || rep.tools.length === 0) return []

  return rep.tools
    .filter(
      (t) =>
        isContext7Server({ name: t.tool.serverName, url: t.tool.serverUrl }) ||
        t.tool.qualifiedName.toLowerCase().includes('context7') ||
        /\b(?:query-docs|resolve-library-id|query_docs|resolve_library_id)\b/i.test(t.tool.name),
    )
    .map((t) => t.tool)
}

/**
 * Indica si la integración especializada Context7 está disponible y conectada en memoria.
 */
export function isContext7Available(report?: McpCapabilityAssignmentReport | null): boolean {
  return findContext7Tools(report).length > 0
}

/**
 * Comprueba si Context7 está configurado en la base de datos o en la lista de servidores suministrada.
 */
export async function isContext7Configured(servers?: StoredMcpServer[]): Promise<boolean> {
  const list = servers ?? (await listMcpServers())
  return list.some((s) => isContext7Server(s) && s.enabled !== false)
}

/**
 * Ejecuta un comando en la máquina anfitriona a través de Tether MCP o la herramienta CLI disponible.
 * Adapta los argumentos al esquema esperado por la herramienta (cmd, command, script, session_id, workspace, etc.).
 * Interpreta respuestas estándar de MCP (isError, content blocks, stdout/stderr) y auto-remedia errores de sesión.
 */
export async function executeCliViaMcp(
  command: string,
  authContext?: McpAuthConnectContext,
  tool?: McpToolDefinition | null,
): Promise<{ ok: boolean; output: string; exitCode: number }> {
  const cliTool = tool ?? findCliExecutionTool()
  if (!cliTool) {
    trace('tether.execute.unavailable', { command })
    return {
      ok: false,
      output: 'No hay ninguna herramienta CLI o de Tether disponible en el registro de capacidades MCP.',
      exitCode: 1,
    }
  }

  const startTime = Date.now()
  trace('tether.execute.start', {
    command,
    tool: cliTool.qualifiedName,
    server: cliTool.serverName,
  })

  const isTether =
    cliTool.serverName.toLowerCase().includes('tether') ||
    cliTool.qualifiedName.toLowerCase().includes('tether')

  // Normalizar y confinar comandos para Tether
  let effectiveCommand = isTether
    ? sanitizeCommandForTether(command, authContext?.workspace)
    : command

  const args: Record<string, unknown> = {}
  const props = (cliTool.inputSchema?.properties as Record<string, unknown>) || {}
  const requiredFields = Array.isArray(cliTool.inputSchema?.required)
    ? (cliTool.inputSchema.required as string[])
    : []

  // 1. Asignar comando según propiedades del esquema
  if ('command' in props) {
    args.command = effectiveCommand
  }
  if ('cmd' in props) {
    args.cmd = effectiveCommand
  }
  if ('script' in props) {
    args.script = effectiveCommand
  }
  if ('input' in props && !('command' in props) && !('cmd' in props)) {
    args.input = effectiveCommand
  }
  if (Object.keys(args).length === 0) {
    args.cmd = effectiveCommand
    args.command = effectiveCommand
  }
  if (isTether && 'timeout_ms' in props && !('timeout_ms' in args)) {
    args.timeout_ms = 60000
  }

  // 1b. Resolver y asignar el intérprete obligatorio `shell` para Tether MCP
  const activeSidBeforeExec = getTetherActiveSessionId(cliTool.serverUrl, authContext?.workspace)
  const knownSessionShell = getTetherSessionShell(cliTool.serverUrl, activeSidBeforeExec)
  const needsShellParam =
    isTether &&
    (/\b(session_exec)\b/i.test(cliTool.name) ||
      'shell' in props ||
      requiredFields.includes('shell') ||
      Boolean(authContext?.shell))

  const selectedShell = needsShellParam
    ? resolveTetherShell({
        requestedShell: authContext?.shell,
        command: effectiveCommand,
        tool: cliTool,
        serverUrl: cliTool.serverUrl,
        preferredSessionShell: knownSessionShell,
      })
    : undefined

  if (selectedShell) {
    args.shell = selectedShell
  }

  // 2. Asignar session_id / sessionId si la herramienta o Tether lo requiere
  const isSessionBasedCli =
    'session_id' in props ||
    'sessionId' in props ||
    'session' in props ||
    /\b(session_exec|session_input|session_screen)\b/i.test(cliTool.name)

  if (isSessionBasedCli) {
    let sid = isTether
      ? getTetherSessionForShell(cliTool.serverUrl, selectedShell, false, authContext?.workspace)
      : (authContext?.sessionId || getTetherActiveSessionId(cliTool.serverUrl, authContext?.workspace))

    if (!sid && isTether) {
      sid = await ensureTetherSession(cliTool.serverUrl, authContext, null, {
        shell: selectedShell,
        command: effectiveCommand,
      }).catch(() => '')
    }
    if (!sid && isLikelyTetherPtySessionId(authContext?.sessionId)) {
      sid = authContext!.sessionId!
    }
    if (sid) {
      if ('session_id' in props || isTether) {
        args.session_id = sid
      }
      if ('sessionId' in props) {
        args.sessionId = sid
      }
      if ('session' in props) {
        args.session = sid
      }
    }
  }

  // 3. Asignar agent_id / agentId si el esquema lo define
  if ('agent_id' in props) {
    args.agent_id = authContext?.agentId || 'localloop-agent'
  }
  if ('agentId' in props) {
    args.agentId = authContext?.agentId || 'localloop-agent'
  }

  // 4. Confinamiento de Tether:
  // Para Tether, una vez establecida la sesión en session_open, Tether se ancla en esa carpeta física.
  // A partir de ese momento, NUNCA inyectar 'workspace' ni 'cwd' con rutas absolutas.
  // Cualquier subcarpeta debe ser estrictamente relativa al workspace y sin '..'.
  if (!isTether) {
    const ws = authContext?.workspace
    if (ws) {
      if ('workspace' in props) args.workspace = ws
      if ('cwd' in props && !('cwd' in args)) args.cwd = ws
      if ('workdir' in props) args.workdir = ws
      if ('directory' in props) args.directory = ws
    }
  } else {
    for (const dirKey of ['cwd', 'directory', 'workdir', 'workingDirectory', 'path']) {
      if (typeof args[dirKey] === 'string') {
        args[dirKey] = sanitizePathForTetherSandbox(String(args[dirKey]))
      }
    }
  }

  const parseExecutionResult = (rawOutput: unknown): {
    exitCode: number
    text: string
    isMcpError: boolean
    waitingForInput: boolean
    state?: string
    relCwd?: string
  } => {
    let exitCode = 0
    let text = typeof rawOutput === 'string' ? rawOutput : JSON.stringify(rawOutput)
    let isMcpError = false
    let waitingForInput = false
    let state: string | undefined
    let relCwd: string | undefined

    try {
      const parsed = JSON.parse(text)
      if (typeof parsed === 'object' && parsed !== null) {
        if (typeof parsed.exitCode === 'number') exitCode = parsed.exitCode
        if (typeof parsed.exit_code === 'number') exitCode = parsed.exit_code
        if (typeof parsed.code === 'number') exitCode = parsed.code
        if (typeof parsed.state === 'string') state = parsed.state
        if (typeof parsed.rel_cwd === 'string') relCwd = parsed.rel_cwd

        if (
          parsed.isError === true ||
          parsed.error ||
          parsed.status === 'error' ||
          parsed.success === false
        ) {
          isMcpError = true
          if (exitCode === 0) exitCode = 1
        }

        // Extraer texto de bloques de contenido estándar MCP (content: [{ type: 'text', text: '...' }])
        if (Array.isArray(parsed.content)) {
          const contentText = parsed.content
            .map((item: any) =>
              typeof item === 'object' && item !== null && typeof item.text === 'string'
                ? item.text
                : '',
            )
            .filter(Boolean)
            .join('\n')
          if (contentText) {
            text = contentText
            // Tether empaqueta la salida estructurada dentro del text de content como JSON:
            // { session_id, output, exit_code, state, rel_cwd, waiting_for_input } o { error, reason, violation }
            try {
              const inner = JSON.parse(contentText)
              if (typeof inner === 'object' && inner !== null) {
                if (typeof inner.exit_code === 'number') exitCode = inner.exit_code
                if (typeof inner.exitCode === 'number') exitCode = inner.exitCode
                if (typeof inner.code === 'number') exitCode = inner.code
                if (typeof inner.state === 'string') state = inner.state
                if (typeof inner.rel_cwd === 'string') relCwd = inner.rel_cwd
                if (inner.waiting_for_input === true) waitingForInput = true
                if (inner.error || inner.violation || inner.isError === true) {
                  isMcpError = true
                  if (exitCode === 0) exitCode = 1
                }
                if (typeof inner.output === 'string') {
                  text = inner.output.replace(/\n>>\s*$/, '').trim()
                } else if (typeof inner.reason === 'string') {
                  text = `[Tether Command Guard]: ${inner.reason}`
                } else if (typeof inner.error === 'string') {
                  text = inner.error
                }
              }
            } catch {
              // contentText es texto plano estándar
            }
          }
        } else if (typeof parsed.stdout === 'string' || typeof parsed.stderr === 'string') {
          const stdOut = typeof parsed.stdout === 'string' ? parsed.stdout : ''
          const stdErr = typeof parsed.stderr === 'string' ? parsed.stderr : ''
          if (stdOut || stdErr) {
            text = `${stdOut}\n${stdErr}`.trim()
          }
        } else if (typeof parsed.output === 'string') {
          text = parsed.output
        } else if (typeof parsed.message === 'string') {
          text = parsed.message
        }
      }
    } catch {
      // texto plano
    }

    return { exitCode, text, isMcpError, waitingForInput, state, relCwd }
  }

  const getCurrentArgsSessionId = (): string | undefined => {
    const candidate =
      (typeof args.session_id === 'string' && args.session_id.trim()) ||
      (typeof args.sessionId === 'string' && args.sessionId.trim()) ||
      (typeof args.session === 'string' && args.session.trim()) ||
      ''
    return candidate || undefined
  }

  try {
    let rawOutput = await callMcpTool(cliTool, args, authContext)
    let { exitCode, text, isMcpError, waitingForInput, state } = parseExecutionResult(rawOutput)
    let staticCheck = detectStaticErrorSignals(text, exitCode)
    let hasErrorSignals = exitCode !== 0 || isMcpError || staticCheck.hasErrors

    // Auto-remediación estricta de sesiones Tether:
    // - Límite máximo de sesiones abiertas (`max sessions` / `session limit`): purgar todas vía `session_list` + `session_close` y reabrir.
    // - Sesión ausente/inválida o degradada/no usable (`exitCode === -1`, `waitingForInput`, `BUSY`/`EXITED`, timeout, `__tether_ec`, `broken pipe`):
    //   cerrar SIEMPRE explícitamente (`session_close`) antes de abrir una sesión limpia para evitar fugas de PTYs.
    const isSessionMissingError =
      /\b(?:session_id|sessionId|session|terminal session)\s+(?:is\s+required|not\s+found|required|expired|invalid)\b/i.test(text)
    const isMaxSessionsErr = isTetherMaxSessionsError(text)
    const isUnusableTetherPty = isTetherSessionUnusableSignal({
      exitCode,
      text,
      waitingForInput,
      state,
    })

    if (
      isTether &&
      (isMaxSessionsErr || (hasErrorSignals && (isSessionMissingError || isUnusableTetherPty)))
    ) {
      const degradedSid = getCurrentArgsSessionId()
      trace('tether.execute.retry_session', {
        tool: cliTool.qualifiedName,
        degradedSid,
        reason: isMaxSessionsErr
          ? `Límite máximo de sesiones alcanzado en Tether; purgando sesiones abiertas y reabriendo sesión limpia.`
          : isUnusableTetherPty
            ? `PTY de Tether no usable/desincronizado (exitCode=${exitCode}, state=${state || 'unknown'}, waitingForInput=${waitingForInput}); cerrando sesión y abriendo una limpia.`
            : text,
      })

      try {
        if (isMaxSessionsErr) {
          await reconcileAndPruneTetherSessions(cliTool.serverUrl, selectedShell, authContext, null, {
            forceEvictAll: true,
          }).catch(() => undefined)
        } else if (degradedSid) {
          await closeTetherSession(cliTool.serverUrl, degradedSid, authContext).catch(() => {})
        }

        const freshSid = await ensureTetherSession(cliTool.serverUrl, authContext, null, {
          forceNew: true,
          shell: selectedShell,
          command: effectiveCommand,
        })

        if ('session_id' in props || isTether) args.session_id = freshSid
        if ('sessionId' in props) args.sessionId = freshSid
        if ('session' in props) args.session = freshSid

        rawOutput = await callMcpTool(cliTool, args, authContext)
        const retried = parseExecutionResult(rawOutput)
        exitCode = retried.exitCode
        text = retried.text
        isMcpError = retried.isMcpError
        waitingForInput = retried.waitingForInput
        state = retried.state
        staticCheck = detectStaticErrorSignals(text, exitCode)
        hasErrorSignals = exitCode !== 0 || isMcpError || staticCheck.hasErrors

        // Si el propio comando reintentado volvió a dejar la sesión nueva degradada/bloqueada,
        // cerrarla inmediatamente para que el siguiente paso no herede un PTY colgado.
        if (isTetherSessionUnusableSignal({ exitCode, text, waitingForInput, state })) {
          await closeTetherSession(cliTool.serverUrl, freshSid, authContext).catch(() => {})
        }
      } catch (retryErr) {
        const currentSidOnRetryErr = getCurrentArgsSessionId()
        if (currentSidOnRetryErr) {
          await closeTetherSession(cliTool.serverUrl, currentSidOnRetryErr, authContext).catch(() => {})
        }
        trace('tether.execute.retry_session_failed', {
          error: retryErr instanceof Error ? retryErr.message : String(retryErr),
        })
      }
    }

    const elapsedMs = Date.now() - startTime
    trace('tether.execute.complete', {
      command,
      tool: cliTool.qualifiedName,
      ok: !hasErrorSignals,
      exitCode,
      elapsedMs,
      outputPreview: text.slice(0, 500),
    })

    return {
      ok: !hasErrorSignals,
      output: text,
      exitCode,
    }
  } catch (err) {
    // Ante cualquier excepción en ejecución (timeout de red, AbortError, fallo de transporte),
    // el PTY puede haber quedado ocupado/colgado en Tether: cerrarlo explícitamente para no abandonarlo.
    if (isTether) {
      const stuckSid = getCurrentArgsSessionId() || resolveAnyCachedTetherSessionId(cliTool.serverUrl, authContext?.workspace)
      if (stuckSid) {
        await closeTetherSession(cliTool.serverUrl, stuckSid, authContext).catch(() => {})
      }
    }
    const elapsedMs = Date.now() - startTime
    const errorMsg = err instanceof Error ? err.message : String(err)
    trace('tether.execute.error', {
      command,
      tool: cliTool.qualifiedName,
      elapsedMs,
      error: errorMsg,
    })
    return {
      ok: false,
      output: errorMsg,
      exitCode: 1,
    }
  }
}

function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  const chunkSize = 8192
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

/**
 * Localiza una herramienta MCP directa de escritura de archivos (priorizando Tether).
 */
export function findFileWriteTool(report?: McpCapabilityAssignmentReport | null): McpToolDefinition | null {
  const rep = report ?? getCachedMcpCapabilityReport()
  if (!rep || rep.tools.length === 0) return null

  const isWriteTool = (t: AnalyzedMcpToolCapability) => {
    const name = t.tool.name.toLowerCase()
    if (!/(?:^|_)(?:write|create|save)_?file\b|file_?write\b/i.test(name)) return false
    const props = (t.tool.inputSchema?.properties as Record<string, unknown>) || {}
    const hasPath = 'path' in props || 'file_path' in props || 'filePath' in props
    const hasContent = 'content' in props || 'text' in props || 'data' in props
    return hasPath && hasContent
  }

  const tetherWrite = rep.tools.find(
    (t) =>
      (t.tool.serverName.toLowerCase().includes('tether') ||
        t.tool.qualifiedName.toLowerCase().includes('tether')) &&
      isWriteTool(t),
  )
  if (tetherWrite) return tetherWrite.tool

  const anyWrite = rep.tools.find(isWriteTool)
  return anyWrite ? anyWrite.tool : null
}

export interface TetherDiskWriteResult {
  ok: boolean
  method?: 'mcp_write_tool' | 'tether_cli'
  error?: string
}

/**
 * Escribe un archivo en disco dentro de `workspacePath` utilizando Tether MCP
 * como respaldo cuando el navegador ha perdido el permiso del `FileSystemDirectoryHandle`
 * (p. ej. tras recargar o reanudar una sesión en un Web Worker).
 */
export async function writeFileViaTetherMcp(
  relativePath: string,
  content: string,
  workspacePath: string,
): Promise<TetherDiskWriteResult> {
  const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const cleanWs = workspacePath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!cleanRel || !cleanWs) {
    return { ok: false, error: 'Ruta relativa o workspacePath vacíos.' }
  }

  const report = getCachedMcpCapabilityReport()
  if (!report || report.tools.length === 0) {
    return { ok: false, error: 'Sin reporte MCP en caché para escritura de respaldo.' }
  }

  const authContext: McpAuthConnectContext = {
    agentId: 'localloop-fs-fallback',
    agentName: 'LocalLoop (FS Disk Fallback)',
    workspace: cleanWs,
  }

  // 1. Intentar herramienta directa de escritura de archivos si el servidor MCP la expone
  const writeTool = findFileWriteTool(report)
  if (writeTool) {
    try {
      const props = (writeTool.inputSchema?.properties as Record<string, unknown>) || {}
      const pathKey = 'file_path' in props ? 'file_path' : 'filePath' in props ? 'filePath' : 'path'
      const contentKey = 'text' in props && !('content' in props) ? 'text' : 'content'
      const args: Record<string, unknown> = {
        [pathKey]: cleanRel,
        [contentKey]: content,
      }
      if ('workspace' in props) args.workspace = cleanWs
      const res = await callMcpTool(writeTool, args, authContext)
      const isErr = !res || /(?:"isError"\s*:\s*true|^\s*error\b)/i.test(res)
      if (!isErr) {
        trace('fs.file.written_to_disk_via_tether', {
          path: cleanRel,
          bytes: content.length,
          method: 'mcp_write_tool',
          tool: writeTool.qualifiedName,
        })
        return { ok: true, method: 'mcp_write_tool' }
      }
    } catch (err) {
      trace('fs.file.tether_write_tool_failed', {
        path: cleanRel,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // 2. Fallback vía Tether CLI con codificación UTF-8 Base64 (troceada para soportar ficheros grandes en Windows)
  const cliTool = findCliExecutionTool(report)
  if (!cliTool) {
    return { ok: false, error: 'No hay herramienta CLI de Tether disponible para respaldo en disco.' }
  }

  const isWindows = /^[a-zA-Z]:\//.test(cleanWs)
  const b64 = encodeUtf8ToBase64(content)
  const CHUNK_SIZE = 2800

  try {
    if (isWindows) {
      const escapedRel = cleanRel.replace(/'/g, "''")
      if (b64.length <= CHUNK_SIZE) {
        const cmd =
          `$p=Join-Path (Get-Location) '${escapedRel}'; ` +
          `$d=[System.IO.Path]::GetDirectoryName($p); ` +
          `if($d){[System.IO.Directory]::CreateDirectory($d)|Out-Null}; ` +
          `[System.IO.File]::WriteAllBytes($p,[System.Convert]::FromBase64String('${b64}'))`
        const execRes = await executeCliViaMcp(cmd, { ...authContext, shell: 'powershell' }, cliTool)
        if (!execRes.ok || execRes.exitCode !== 0) {
          return { ok: false, error: execRes.output || `exitCode=${execRes.exitCode}` }
        }
      } else {
        const tmpRel = `.localloop/.tmp_write_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}.b64`
        const escapedTmp = tmpRel.replace(/'/g, "''")
        const initCmd =
          `$t=Join-Path (Get-Location) '${escapedTmp}'; ` +
          `$td=[System.IO.Path]::GetDirectoryName($t); ` +
          `if($td){[System.IO.Directory]::CreateDirectory($td)|Out-Null}; ` +
          `Set-Content -LiteralPath $t -Value '${b64.slice(0, CHUNK_SIZE)}' -NoNewline -Encoding Ascii`
        const initRes = await executeCliViaMcp(initCmd, { ...authContext, shell: 'powershell' }, cliTool)
        if (!initRes.ok || initRes.exitCode !== 0) {
          return { ok: false, error: initRes.output || `init exitCode=${initRes.exitCode}` }
        }
        for (let offset = CHUNK_SIZE; offset < b64.length; offset += CHUNK_SIZE) {
          const chunk = b64.slice(offset, offset + CHUNK_SIZE)
          const appendCmd = `Add-Content -LiteralPath (Join-Path (Get-Location) '${escapedTmp}') -Value '${chunk}' -NoNewline -Encoding Ascii`
          const appRes = await executeCliViaMcp(appendCmd, { ...authContext, shell: 'powershell' }, cliTool)
          if (!appRes.ok || appRes.exitCode !== 0) {
            return { ok: false, error: appRes.output || `append exitCode=${appRes.exitCode}` }
          }
        }
        const finalizeCmd =
          `$p=Join-Path (Get-Location) '${escapedRel}'; ` +
          `$t=Join-Path (Get-Location) '${escapedTmp}'; ` +
          `$d=[System.IO.Path]::GetDirectoryName($p); ` +
          `if($d){[System.IO.Directory]::CreateDirectory($d)|Out-Null}; ` +
          `[System.IO.File]::WriteAllBytes($p,[System.Convert]::FromBase64String((Get-Content -LiteralPath $t -Raw))); ` +
          `Remove-Item -LiteralPath $t -Force -ErrorAction SilentlyContinue`
        const finRes = await executeCliViaMcp(finalizeCmd, { ...authContext, shell: 'powershell' }, cliTool)
        if (!finRes.ok || finRes.exitCode !== 0) {
          return { ok: false, error: finRes.output || `finalize exitCode=${finRes.exitCode}` }
        }
      }
    } else {
      const escapedRel = cleanRel.replace(/'/g, "'\\''")
      if (b64.length <= CHUNK_SIZE) {
        const cmd = `mkdir -p "$(dirname '${escapedRel}')" && printf '%s' '${b64}' | base64 -d > '${escapedRel}'`
        const execRes = await executeCliViaMcp(cmd, { ...authContext, shell: 'bash' }, cliTool)
        if (!execRes.ok || execRes.exitCode !== 0) {
          return { ok: false, error: execRes.output || `exitCode=${execRes.exitCode}` }
        }
      } else {
        const tmpRel = `.localloop/.tmp_write_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}.b64`
        const escapedTmp = tmpRel.replace(/'/g, "'\\''")
        const initCmd = `mkdir -p "$(dirname '${escapedTmp}')" && printf '%s' '${b64.slice(0, CHUNK_SIZE)}' > '${escapedTmp}'`
        const initRes = await executeCliViaMcp(initCmd, { ...authContext, shell: 'bash' }, cliTool)
        if (!initRes.ok || initRes.exitCode !== 0) {
          return { ok: false, error: initRes.output || `init exitCode=${initRes.exitCode}` }
        }
        for (let offset = CHUNK_SIZE; offset < b64.length; offset += CHUNK_SIZE) {
          const chunk = b64.slice(offset, offset + CHUNK_SIZE)
          const appRes = await executeCliViaMcp(
            `printf '%s' '${chunk}' >> '${escapedTmp}'`,
            { ...authContext, shell: 'bash' },
            cliTool,
          )
          if (!appRes.ok || appRes.exitCode !== 0) {
            return { ok: false, error: appRes.output || `append exitCode=${appRes.exitCode}` }
          }
        }
        const finCmd = `mkdir -p "$(dirname '${escapedRel}')" && base64 -d '${escapedTmp}' > '${escapedRel}' && rm -f '${escapedTmp}'`
        const finRes = await executeCliViaMcp(finCmd, { ...authContext, shell: 'bash' }, cliTool)
        if (!finRes.ok || finRes.exitCode !== 0) {
          return { ok: false, error: finRes.output || `finalize exitCode=${finRes.exitCode}` }
        }
      }
    }

    trace('fs.file.written_to_disk_via_tether', {
      path: cleanRel,
      bytes: content.length,
      method: 'tether_cli',
    })
    return { ok: true, method: 'tether_cli' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
