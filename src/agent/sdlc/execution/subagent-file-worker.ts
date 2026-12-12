import { trace } from '../../../diagnostics'
import { FsWriteMode } from '../../../enums'
import { executeFileSystemTool } from '../../../fs/fs-tools'
import {
  readWorkspaceFile,
  sanitizeWorkspacePath,
  writeWorkspaceFileDirect,
} from '../../../fs/workspace-fs'
import {
  getConcurrencyGateForProfile,
  streamChatCompletion,
  type ChatMessage,
  type OpenAiToolSpec,
} from '../../../llm/llm-client'
import { DEFAULT_CODING_MAX_TOKENS, resolveEffectiveLlmConfig } from '../../../llm/llm-config'
import { getSessionCallbacks } from '../../agent-graph'
import { extractComponentInterfaceDigest } from '../../context/interface-digest-extractor'
import type { LearnedGuardrail, ProjectCodingRulesProfile } from '../../context/types'
import type { GeneratedComponentFile } from '../../sdlc-state'
import {
  extractCleanSourceCode,
  isValidSourceCodeForPath,
} from '../../../sandbox/code-runner'
import { evaluateFileWritePolicy } from '../guardrails/role-policy'
import {
  hasExplicitFileExtension,
  normalizePosixDir,
  scopePathToProjectRoot,
  toProjectRelativePath,
} from '../project-paths'

export const SUB_AGENT_TOOL_NAME = 'sub_agent'
export const SUB_AGENT_WORKING_TOOL_NAME = 'sub_agent_working'

/** Timeout por defecto (30s) para la espera bloqueante de `sub_agent_working`. */
export const DEFAULT_SUB_AGENT_WORKING_TIMEOUT_MS = 30_000

export type SubagentWorkMode = 'create' | 'fix'

export interface SubagentImportSpec {
  from: string
  symbols: string[]
  type_only?: boolean
}

export interface SubagentFileTaskInput {
  id_componente: string
  mode?: SubagentWorkMode
  ruta_codigo?: string
  ruta_test?: string
  depends_on_files?: string[]
  importaciones?: string | SubagentImportSpec[]
  interfaces_exportadas?: string | string[]
  metodos_publicos?: string | string[]
  responsabilidad_e_invariantes?: string
  casos_prueba_clave?: string[]
  errores_a_corregir?: string
  instrucciones_reparacion?: string
  limitaciones_lenguaje?: string
  lecciones_aprendidas?: string
  restricciones_especificas?: string
}

export interface SubagentEnrichmentContext {
  sessionId?: number
  projectRootDir?: string
  /** Directorio base de código fuente del componente/proyecto (ej. "personal-workboard/src"). */
  sourceDir?: string
  /** Directorio base de pruebas unitarias del componente/proyecto (ej. "personal-workboard/tests"). */
  testDir?: string
  /** Raíces conocidas de otros proyectos en soluciones multi-proyecto para no duplicar prefijos. */
  knownProjectRoots?: string[]
  projectId?: string
  codingRules?: ProjectCodingRulesProfile
  learnedGuardrails?: LearnedGuardrail[]
  defaultMode?: SubagentWorkMode
  /** Timeout parametrizable para `sub_agent_working` (por defecto 30_000 ms). */
  workingTimeoutMs?: number
  signal?: AbortSignal
  /** Callback breve con una única línea de estado para trazas/UI sin volcar código. */
  onStatusLine?: (line: string, job: SubagentJobRecord) => void
}

export interface SubagentJobRecord {
  jobId: string
  componentId: string
  mode: SubagentWorkMode
  sourcePath?: string
  testPath?: string
  dependsOnFiles: string[]
  status: 'queued' | 'running' | 'completed' | 'failed'
  writtenFiles: GeneratedComponentFile[]
  exportedSymbols: string[]
  summaryLine: string
  error?: string
  startedAt: number
  finishedAt?: number
  promise: Promise<void>
}

export interface SubagentWorkingSnapshot {
  componentId: string
  pending: number
  running: number
  queued: number
  completedCount: number
  failedCount: number
  timedOut: boolean
  completedFiles: Array<{
    path: string
    kind: 'source' | 'test'
    exportedSymbols?: string[]
  }>
  failedJobs: Array<{
    jobId: string
    sourcePath?: string
    testPath?: string
    error: string
  }>
  summaryLines: string[]
  message: string
}

export type SubagentCustomLlmRunner = (params: {
  jobId: string
  task: SubagentFileTaskInput
  systemPrompt: string
  userPrompt: string
  enrichment: SubagentEnrichmentContext
}) => Promise<{
  content?: string
  sourceCode?: string
  testCode?: string
  promptTokens?: number
  completionTokens?: number
}>

let customSubagentRunner: SubagentCustomLlmRunner | null = null
let globalWorkingTimeoutMsOverride: number | null = null

export function setSubagentRunnerOverride(runner: SubagentCustomLlmRunner | null): void {
  customSubagentRunner = runner
}

export function setSubagentWorkingTimeoutOverride(timeoutMs: number | null): void {
  globalWorkingTimeoutMsOverride =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.floor(timeoutMs)
      : null
}

export function getEffectiveSubagentWorkingTimeoutMs(explicitMs?: number): number {
  if (typeof explicitMs === 'number' && Number.isFinite(explicitMs) && explicitMs > 0) {
    return Math.floor(explicitMs)
  }
  if (globalWorkingTimeoutMsOverride !== null) {
    return globalWorkingTimeoutMsOverride
  }
  return DEFAULT_SUB_AGENT_WORKING_TIMEOUT_MS
}

/**
 * Especificaciones OpenAI-compatible de las herramientas `sub_agent` y `sub_agent_working`.
 */
export function getSubAgentToolSpecs(): OpenAiToolSpec[] {
  return [
    {
      type: 'function',
      function: {
        name: SUB_AGENT_TOOL_NAME,
        description:
          'Despacha de forma ASÍNCRONA un sub-agente ligero de codificación para construir (Fase 2) o corregir (Fase 5) un fichero de código y/o su fichero de prueba unitaria. Debes invocarla obligatoriamente por cada fichero necesario (puedes lanzar varias llamadas en paralelo en el mismo turno). El harness inyecta automáticamente las reglas de lenguaje/compilador del scaffolding ([S5]), lecciones aprendidas y, en modo reparación, el contenido actual del fichero.',
        parameters: {
          type: 'object',
          properties: {
            id_componente: {
              type: 'string',
              description: 'Identificador exacto del componente (ej. "PersonalWorkboard.DomainCore").',
            },
            mode: {
              type: 'string',
              enum: ['create', 'fix'],
              description:
                'Modo de trabajo: "create" para construir desde diseño (Fase 2) o "fix" para corregir errores concretos sobre ficheros existentes (Fase 5).',
            },
            ruta_codigo: {
              type: 'string',
              description:
                'Ruta relativa del fichero de código fuente con extensión explícita (ej. "personal-workboard/src/domain-core/shared/ids.ts"). Opcional solo si se crea/corrige únicamente un fichero de test.',
            },
            ruta_test: {
              type: 'string',
              description:
                'Ruta relativa del fichero de pruebas unitarias con extensión explícita (ej. "personal-workboard/tests/domain-core/shared/ids.test.ts"). Opcional para ficheros barrel o de tipos puros.',
            },
            depends_on_files: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Lista opcional de rutas relativas de otros ficheros del mismo componente que deben terminar antes para inyectar sus firmas exportadas reales.',
            },
            importaciones: {
              description:
                'Interfaces, tipos o módulos a importar (texto estructurado o lista de { from, symbols, type_only }).',
              oneOf: [
                { type: 'string' },
                {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      from: { type: 'string' },
                      symbols: { type: 'array', items: { type: 'string' } },
                      type_only: { type: 'boolean' },
                    },
                    required: ['from', 'symbols'],
                  },
                },
              ],
            },
            interfaces_exportadas: {
              description: 'Interfaces, tipos y constantes que debe exportar este fichero (firmas exactas).',
              oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
            },
            metodos_publicos: {
              description: 'Funciones, clases o métodos públicos que debe implementar (con firmas exactas).',
              oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
            },
            responsabilidad_e_invariantes: {
              type: 'string',
              description:
                'Lógica de negocio, invariantes, validaciones, manejo de errores y comportamiento esperado del fichero.',
            },
            casos_prueba_clave: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Escenarios clave y casos borde obligatorios que debe cubrir la prueba unitaria (cobertura >85%).',
            },
            errores_a_corregir: {
              type: 'string',
              description:
                'Solo en modo "fix" (Fase 5): errores exactos de compilación o pruebas unitarias reportados por Fase 3 para este fichero.',
            },
            instrucciones_reparacion: {
              type: 'string',
              description:
                'Solo en modo "fix" (Fase 5): instrucciones quirúrgicas exactas de qué cambiar en el fichero para resolver los errores.',
            },
            limitaciones_lenguaje: {
              type: 'string',
              description:
                'Opcional. Restricciones adicionales de lenguaje/compilador específicas de este fichero (el harness ya añade automáticamente las de Fase 1.5).',
            },
            lecciones_aprendidas: {
              type: 'string',
              description:
                'Opcional. Lecciones adicionales específicas para este fichero (el harness ya añade automáticamente las guardrails aprendidas).',
            },
            restricciones_especificas: {
              type: 'string',
              description: 'Opcional. Reglas particulares del fichero (ej. pureza estricta sin imports de DOM/red).',
            },
          },
          required: ['id_componente'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: SUB_AGENT_WORKING_TOOL_NAME,
        description:
          'Sincroniza y consulta cuántos sub-agentes siguen trabajando para un componente. Espera de forma bloqueante hasta que terminen (pending === 0) o hasta cumplir el timeout (30s), devolviendo cuántos quedan pendientes y el inventario de ficheros generados o fallidos para verificar completitud frente al diseño.',
        parameters: {
          type: 'object',
          properties: {
            id_componente: {
              type: 'string',
              description: 'Identificador del componente (o "__all__" / "phase5_rca" en Fase 5).',
            },
          },
          required: ['id_componente'],
        },
      },
    },
  ]
}

export function formatSubagentCompletionLine(params: {
  mode: SubagentWorkMode
  writtenPaths: string[]
  error?: string
  requestedPaths?: string[]
}): string {
  const verb = params.mode === 'fix' ? 'ha corregido' : 'ha generado'
  if (params.error) {
    const targetLabel =
      params.requestedPaths && params.requestedPaths.length > 0
        ? params.requestedPaths.join(' y ')
        : 'los ficheros solicitados'
    return `Sub-agent tool encontró un error en ${targetLabel}: ${params.error}`
  }
  const paths = params.writtenPaths.filter(Boolean)
  if (paths.length === 0) {
    return 'Sub-agent tool finalizó sin ficheros escritos.'
  }
  if (paths.length === 1) {
    return `Sub-agent tool ${verb} el fichero ${paths[0]}`
  }
  const last = paths[paths.length - 1]
  const rest = paths.slice(0, -1).join(', ')
  return `Sub-agent tool ${verb} los ficheros ${rest} y ${last}`
}

const ROOT_LEVEL_SOURCE_PREFIXES = [
  'src/',
  'app/',
  'lib/',
  'pkg/',
  'cmd/',
  'internal/',
  'public/',
  'assets/',
  'pages/',
  'components/',
  'server/',
  'client/',
  'api/',
  'web/',
  'tests/',
  'test/',
  '__tests__/',
  '.localloop/',
]

const ROOT_LEVEL_CONFIG_FILE_RE =
  /^(?:index\.html|package\.json|tsconfig(?:\.[a-z0-9_-]+)?\.json|vite\.config\.[a-z]+|vitest\.config\.[a-z]+|jest\.config\.[a-z]+|pyproject\.toml|requirements\.txt|go\.mod|cargo\.toml|dockerfile|makefile|\.env(?:\.[a-z0-9_-]+)?)$/i

/**
 * Resuelve de forma determinista y sin duplicar prefijos la ruta de un fichero recibido
 * por `sub_agent`, aceptando los tres formatos que puede emitir un LLM:
 * 1) Ruta completa desde la raíz del workspace (`personal-workboard/src/domain/ids.ts`),
 * 2) Ruta relativa a la raíz del proyecto (`src/domain/ids.ts`),
 * 3) Ruta relativa al directorio de código o tests (`domain/ids.ts` o `domain/ids.test.ts`).
 */
export function resolveSubagentTargetPath(
  rawPath: unknown,
  kind: 'source' | 'test',
  enrichment: Pick<SubagentEnrichmentContext, 'projectRootDir' | 'sourceDir' | 'testDir' | 'knownProjectRoots'>,
): string | undefined {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return undefined
  const clean = sanitizeWorkspacePath(rawPath)
  if (!clean) return undefined

  const lower = clean.toLowerCase()
  const normRoot = normalizePosixDir(enrichment.projectRootDir)
  const normSourceDir = normalizePosixDir(enrichment.sourceDir)
  const normTestDir = normalizePosixDir(enrichment.testDir)

  // Si la ruta ya pertenece a una raíz conocida de otro proyecto (solución multi-proyecto), respetarla intacta
  if (enrichment.knownProjectRoots && enrichment.knownProjectRoots.length > 0) {
    for (const kr of enrichment.knownProjectRoots) {
      const cleanKr = normalizePosixDir(kr)
      if (cleanKr && (lower === cleanKr.toLowerCase() || lower.startsWith(`${cleanKr.toLowerCase()}/`))) {
        return clean
      }
    }
  }

  // Si ya empieza por sourceDir o testDir exactos, respetar
  if (normSourceDir && (lower === normSourceDir.toLowerCase() || lower.startsWith(`${normSourceDir.toLowerCase()}/`))) {
    return clean
  }
  if (normTestDir && (lower === normTestDir.toLowerCase() || lower.startsWith(`${normTestDir.toLowerCase()}/`))) {
    return clean
  }

  // Si ya empieza por projectRootDir, comprobar si ya incluye estructura o es fichero de proyecto
  if (normRoot && (lower === normRoot.toLowerCase() || lower.startsWith(`${normRoot.toLowerCase()}/`))) {
    return clean
  }

  const baseDir = kind === 'test' ? normTestDir : normSourceDir
  if (baseDir) {
    const relBase = normalizePosixDir(toProjectRelativePath(baseDir, normRoot))
    if (relBase && (lower === relBase.toLowerCase() || lower.startsWith(`${relBase.toLowerCase()}/`))) {
      return scopePathToProjectRoot(clean, normRoot)
    }

    if (kind === 'source') {
      const hasKnownRootPrefix = ROOT_LEVEL_SOURCE_PREFIXES.some((p) => lower.startsWith(p))
      const isRootConfigFile = !clean.includes('/') && ROOT_LEVEL_CONFIG_FILE_RE.test(clean)
      if (hasKnownRootPrefix || isRootConfigFile) {
        return scopePathToProjectRoot(clean, normRoot)
      }
      return scopePathToProjectRoot(clean, baseDir)
    }

    // kind === 'test'
    const hasTestOrSourceRootPrefix =
      lower.startsWith('tests/') ||
      lower.startsWith('test/') ||
      lower.startsWith('__tests__/') ||
      lower.startsWith('src/')
    if (hasTestOrSourceRootPrefix) {
      return scopePathToProjectRoot(clean, normRoot)
    }
    return scopePathToProjectRoot(clean, baseDir)
  }

  return scopePathToProjectRoot(clean, normRoot)
}

function formatStringOrList(val: string | string[] | undefined): string {
  if (!val) return ''
  if (typeof val === 'string') return val.trim()
  if (Array.isArray(val)) {
    return val
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .map((item) => `- ${item}`)
      .join('\n')
  }
  return ''
}

function formatImportsField(val: string | SubagentImportSpec[] | undefined): string {
  if (!val) return ''
  if (typeof val === 'string') return val.trim()
  if (Array.isArray(val)) {
    return val
      .map((imp) => {
        if (!imp || typeof imp !== 'object') return ''
        const from = String(imp.from || '').trim()
        const syms = Array.isArray(imp.symbols) ? imp.symbols.map((s) => String(s).trim()).filter(Boolean) : []
        if (!from && syms.length === 0) return ''
        const typeTag = imp.type_only ? 'import type' : 'import'
        return `- ${typeTag} { ${syms.join(', ')} } from '${from}'`
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

function buildCompactCodingRulesBlock(codingRules?: ProjectCodingRulesProfile): string {
  if (!codingRules || !codingRules.applicable) return ''
  const lines: string[] = []
  if (codingRules.compilerAndLanguageRules.length > 0) {
    lines.push(...codingRules.compilerAndLanguageRules.map((r) => `- ${r}`))
  }
  if (codingRules.forbiddenPatterns?.length > 0) {
    lines.push(...codingRules.forbiddenPatterns.slice(0, 6).map((r) => `- PROHIBIDO: ${r}`))
  }
  if (codingRules.moduleAndImportConventions?.length > 0) {
    lines.push(...codingRules.moduleAndImportConventions.slice(0, 6).map((r) => `- ${r}`))
  }
  if (codingRules.lintAndQualityRules?.length > 0) {
    lines.push(...codingRules.lintAndQualityRules.slice(0, 6).map((r) => `- ${r}`))
  }
  if (codingRules.testingRules.length > 0) {
    lines.push(...codingRules.testingRules.slice(0, 6).map((r) => `- ${r}`))
  }
  if (lines.length === 0) return ''
  return `[LIMITACIONES DE LENGUAJE, COMPILADOR Y PRUEBAS DEL PROYECTO (FASE 1.5)]\n${lines.join('\n')}`
}

function buildCompactLearnedGuardrailsBlock(guardrails?: LearnedGuardrail[]): string {
  if (!guardrails || guardrails.length === 0) return ''
  const top = guardrails
    .slice(-10)
    .map((g) => `- ${g.rule}`)
    .filter((r) => r.length > 3)
  if (top.length === 0) return ''
  return `[LECCIONES APRENDIDAS DEL PROYECTO]\n${top.join('\n')}`
}

function truncateForSubagentBudget(text: string, maxChars: number): string {
  const clean = text.trim()
  if (clean.length <= maxChars) return clean
  const headLen = Math.floor(maxChars * 0.7)
  const tailLen = Math.max(0, maxChars - headLen - 64)
  return `${clean.slice(0, headLen)}\n... [recortado ${clean.length - maxChars} chars para respetar presupuesto de contexto] ...\n${clean.slice(clean.length - tailLen)}`
}

function isContextExceededError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase()
  return (
    msg.includes('context size') ||
    msg.includes('context length') ||
    msg.includes('exceeds the available context') ||
    msg.includes('context_length_exceeded') ||
    msg.includes('n_ctx')
  )
}

function buildSubagentPrompts(params: {
  task: SubagentFileTaskInput
  mode: SubagentWorkMode
  sourcePath?: string
  testPath?: string
  enrichment: SubagentEnrichmentContext
  existingSourceContent?: string
  existingTestContent?: string
  resolvedDependencyExports?: Array<{ path: string; exports: string[] }>
  compactMode?: boolean
}): { systemPrompt: string; userPrompt: string } {
  const {
    task,
    mode,
    sourcePath,
    testPath,
    enrichment,
    existingSourceContent,
    existingTestContent,
    resolvedDependencyExports,
    compactMode,
  } = params

  const maxFieldChars = compactMode ? 2400 : 6000
  const maxExistingFileChars = compactMode ? 9000 : 22000

  const rulesBlock = compactMode ? '' : buildCompactCodingRulesBlock(enrichment.codingRules)
  const lessonsBlock = compactMode ? '' : buildCompactLearnedGuardrailsBlock(enrichment.learnedGuardrails)

  const expectedSections: string[] = []
  if (sourcePath) {
    expectedSections.push(
      `<<<FILE:${sourcePath}>>>\n(código fuente completo y compilable sin placeholders)\n<<<END_FILE>>>`,
    )
  }
  if (testPath) {
    expectedSections.push(
      `<<<FILE:${testPath}>>>\n(suite completa de pruebas unitarias con cobertura >85%)\n<<<END_FILE>>>`,
    )
  }

  const systemParts = [
    `Eres un sub-agente especializado de codificación pura. Tu única tarea es ${
      mode === 'fix' ? 'corregir quirúrgicamente' : 'construir'
    } exactamente el/los fichero(s) solicitados con código completo, compilable y sin placeholders ni explicaciones.`,
    `FORMATO DE SALIDA OBLIGATORIO: Devuelve EXCLUSIVAMENTE los bloques delimitados exactos:\n${expectedSections.join('\n\n')}`,
    `No añadas introducciones, resúmenes ni texto fuera de los delimitadores <<<FILE:...>>> ... <<<END_FILE>>>.`,
    rulesBlock,
    lessonsBlock,
  ].filter(Boolean)

  const userParts: string[] = [
    `Componente: ${task.id_componente}`,
    `Modo: ${mode === 'fix' ? 'REPARACIÓN DE ERRORES (Fase 5)' : 'CONSTRUCCIÓN (Fase 2)'}`,
    ...(sourcePath ? [`Fichero de código objetivo: ${sourcePath}`] : []),
    ...(testPath ? [`Fichero de pruebas unitarias objetivo: ${testPath}`] : []),
  ]

  const importsText = formatImportsField(task.importaciones)
  if (importsText) {
    userParts.push(`\n[IMPORTACIONES REQUERIDAS]\n${importsText}`)
  }

  const exportsText = formatStringOrList(task.interfaces_exportadas)
  if (exportsText) {
    userParts.push(`\n[INTERFACES Y TIPOS A EXPORTAR]\n${exportsText}`)
  }

  const methodsText = formatStringOrList(task.metodos_publicos)
  if (methodsText) {
    userParts.push(`\n[MÉTODOS / FUNCIONES PÚBLICAS A IMPLEMENTAR]\n${methodsText}`)
  }

  if (task.responsabilidad_e_invariantes?.trim()) {
    userParts.push(
      `\n[RESPONSABILIDAD E INVARIANTES]\n${truncateForSubagentBudget(task.responsabilidad_e_invariantes, maxFieldChars)}`,
    )
  }

  if (task.casos_prueba_clave && task.casos_prueba_clave.length > 0) {
    userParts.push(
      `\n[CASOS DE PRUEBA UNITARIA OBLIGATORIOS]\n${task.casos_prueba_clave.slice(0, compactMode ? 6 : 14).map((c) => `- ${c}`).join('\n')}`,
    )
  }

  if (!compactMode && task.limitaciones_lenguaje?.trim()) {
    userParts.push(
      `\n[LIMITACIONES ADICIONALES DE LENGUAJE]\n${truncateForSubagentBudget(task.limitaciones_lenguaje, 2400)}`,
    )
  }

  if (!compactMode && task.lecciones_aprendidas?.trim()) {
    userParts.push(
      `\n[LECCIONES ADICIONALES]\n${truncateForSubagentBudget(task.lecciones_aprendidas, 2400)}`,
    )
  }

  if (task.restricciones_especificas?.trim()) {
    userParts.push(
      `\n[RESTRICCIONES ESPECÍFICAS DEL FICHERO]\n${truncateForSubagentBudget(task.restricciones_especificas, 2000)}`,
    )
  }

  if (resolvedDependencyExports && resolvedDependencyExports.length > 0) {
    const depLines = resolvedDependencyExports
      .filter((d) => d.exports.length > 0)
      .map((d) => `- ${d.path}: ${d.exports.join(' ; ')}`)
    if (depLines.length > 0) {
      userParts.push(
        `\n[FIRMAS REALES EXPORTADAS POR FICHEROS DEPENDIENTES YA GENERADOS]\n${depLines.join('\n')}`,
      )
    }
  }

  if (mode === 'fix') {
    if (task.errores_a_corregir?.trim()) {
      userParts.push(
        `\n[ERRORES REPORTADOS A RESOLVER]\n${truncateForSubagentBudget(task.errores_a_corregir, maxFieldChars)}`,
      )
    }
    if (task.instrucciones_reparacion?.trim()) {
      userParts.push(
        `\n[INSTRUCCIONES DE REPARACIÓN]\n${truncateForSubagentBudget(task.instrucciones_reparacion, maxFieldChars)}`,
      )
    }
    if (sourcePath && existingSourceContent?.trim()) {
      userParts.push(
        `\n[CONTENIDO ACTUAL DE ${sourcePath}]\n${truncateForSubagentBudget(existingSourceContent, maxExistingFileChars)}`,
      )
    }
    if (testPath && existingTestContent?.trim()) {
      userParts.push(
        `\n[CONTENIDO ACTUAL DE ${testPath}]\n${truncateForSubagentBudget(existingTestContent, maxExistingFileChars)}`,
      )
    }
  }

  return {
    systemPrompt: systemParts.join('\n\n'),
    userPrompt: userParts.join('\n'),
  }
}

/**
 * Extrae el código generado para `sourcePath` y/o `testPath` soportando:
 * 1) Delimitadores explícitos `<<<FILE:ruta>>> ... <<<END_FILE>>>`
 * 2) JSON estructurado `{ sourceCode, testCode }`
 * 3) Bloques Markdown cercados con o sin ruta anotada.
 */
export function parseSubagentOutputFiles(params: {
  rawContent: string
  sourcePath?: string
  testPath?: string
}): Array<{ path: string; content: string; kind: 'source' | 'test' }> {
  const results = new Map<string, { path: string; content: string; kind: 'source' | 'test' }>()
  const text = (params.rawContent || '').replace(/\r\n/g, '\n').trim()
  if (!text) return []

  const normalizeTarget = (p: string) => sanitizeWorkspacePath(p)?.toLowerCase() || ''
  const expectedSourceNorm = params.sourcePath ? normalizeTarget(params.sourcePath) : ''
  const expectedTestNorm = params.testPath ? normalizeTarget(params.testPath) : ''
  const expectedSourceBase = expectedSourceNorm ? expectedSourceNorm.split('/').pop() || '' : ''
  const expectedTestBase = expectedTestNorm ? expectedTestNorm.split('/').pop() || '' : ''

  const matchesExpected = (norm: string, expectedNorm: string, expectedBase: string): boolean => {
    if (!norm || !expectedNorm) return false
    if (norm === expectedNorm) return true
    if (expectedNorm.endsWith(`/${norm}`)) return true
    if (expectedBase && (norm === expectedBase || norm.endsWith(`/${expectedBase}`))) return true
    return false
  }

  const assignMatched = (rawPath: string, rawCode: string) => {
    const cleanCode = extractCleanSourceCode(rawCode, rawPath || params.sourcePath || params.testPath || 'file.ts')
    if (!cleanCode.trim()) return
    const norm = normalizeTarget(rawPath)
    if (params.sourcePath && matchesExpected(norm, expectedSourceNorm, expectedSourceBase)) {
      results.set(params.sourcePath, { path: params.sourcePath, content: cleanCode, kind: 'source' })
      return
    }
    if (params.testPath && matchesExpected(norm, expectedTestNorm, expectedTestBase)) {
      results.set(params.testPath, { path: params.testPath, content: cleanCode, kind: 'test' })
      return
    }
    // Si solo se pidió un fichero, asignar directamente
    if (params.sourcePath && !params.testPath) {
      results.set(params.sourcePath, { path: params.sourcePath, content: cleanCode, kind: 'source' })
    } else if (params.testPath && !params.sourcePath) {
      results.set(params.testPath, { path: params.testPath, content: cleanCode, kind: 'test' })
    }
  }

  // 1) Delimitadores <<<FILE:path>>> ... <<<END_FILE>>>
  const markerRe = /<<<FILE:([^>\n]+)>>>\s*\n([\s\S]*?)<<<END_FILE>>>/g
  let m: RegExpExecArray | null
  while ((m = markerRe.exec(text)) !== null) {
    assignMatched(m[1].trim(), m[2])
  }
  if (results.size > 0) {
    return Array.from(results.values())
  }

  // 2) JSON estructurado { sourceCode, testCode }
  const jsonCandidate = text.startsWith('{')
    ? text
    : text.match(/```(?:json)?\s*\n([\s\S]*?)```/i)?.[1]?.trim() || ''
  if (jsonCandidate.startsWith('{')) {
    try {
      const parsed = JSON.parse(jsonCandidate) as Record<string, unknown>
      if (params.sourcePath && typeof parsed.sourceCode === 'string' && parsed.sourceCode.trim()) {
        results.set(params.sourcePath, {
          path: params.sourcePath,
          content: extractCleanSourceCode(parsed.sourceCode, params.sourcePath),
          kind: 'source',
        })
      }
      if (params.testPath && typeof parsed.testCode === 'string' && parsed.testCode.trim()) {
        results.set(params.testPath, {
          path: params.testPath,
          content: extractCleanSourceCode(parsed.testCode, params.testPath),
          kind: 'test',
        })
      }
      if (results.size > 0) {
        return Array.from(results.values())
      }
    } catch {
      // Continuar a fallback de bloques cercados
    }
  }

  // 3) Bloques Markdown cercados ```lang ... ```
  const fenceRe = /```([^\n]*)\n([\s\S]*?)```/g
  const blocks: Array<{ header: string; body: string }> = []
  while ((m = fenceRe.exec(text)) !== null) {
    const body = (m[2] || '').trim()
    if (body) blocks.push({ header: (m[1] || '').trim(), body })
  }

  if (blocks.length > 0) {
    for (const blk of blocks) {
      const pathAttr = blk.header.match(/(?:path|file)=["']?([^"'\s>]+)["']?/i)?.[1]
      if (pathAttr) {
        assignMatched(pathAttr, blk.body)
      }
    }
    if (results.size === 0) {
      if (params.sourcePath && blocks[0]) {
        results.set(params.sourcePath, {
          path: params.sourcePath,
          content: extractCleanSourceCode(blocks[0].body, params.sourcePath),
          kind: 'source',
        })
      }
      if (params.testPath) {
        const testBlk = params.sourcePath ? blocks[1] : blocks[0]
        if (testBlk) {
          results.set(params.testPath, {
            path: params.testPath,
            content: extractCleanSourceCode(testBlk.body, params.testPath),
            kind: 'test',
          })
        }
      }
    }
    if (results.size > 0) {
      return Array.from(results.values())
    }
  }

  // 4) Fallback plano si solo había un fichero objetivo y la salida es código limpio
  if (params.sourcePath && !params.testPath) {
    const cleaned = extractCleanSourceCode(text, params.sourcePath)
    if (cleaned.trim()) {
      results.set(params.sourcePath, { path: params.sourcePath, content: cleaned, kind: 'source' })
    }
  } else if (params.testPath && !params.sourcePath) {
    const cleaned = extractCleanSourceCode(text, params.testPath)
    if (cleaned.trim()) {
      results.set(params.testPath, { path: params.testPath, content: cleaned, kind: 'test' })
    }
  }

  return Array.from(results.values())
}

/**
 * Pool asíncrono de sub-agentes por componente/turno.
 * Permite despachar N ficheros sin bloquear el modelo `primary`, resolver dependencias
 * internas (`depends_on_files`), esperar con timeout configurable (`sub_agent_working`, 30s)
 * y recolectar todos los archivos escritos al cierre del turno.
 */
export class ComponentSubagentPool {
  private readonly jobsById = new Map<string, SubagentJobRecord>()
  private readonly jobIdsByFilePath = new Map<string, string>()
  private readonly enrichment: SubagentEnrichmentContext
  private seq = 0

  constructor(enrichment: SubagentEnrichmentContext = {}) {
    this.enrichment = enrichment
  }

  /**
   * Encola y arranca en segundo plano un sub-agente ligero para construir o corregir
   * un fichero de código y/o su fichero de prueba unitaria. Devuelve ACK inmediato.
   */
  enqueue(rawInput: SubagentFileTaskInput): {
    jobId: string
    status: 'queued' | 'rejected'
    componentId: string
    sourcePath?: string
    testPath?: string
    message: string
  } {
    const rawRecord = (rawInput || {}) as unknown as Record<string, unknown>
    const componentId =
      String(rawInput.id_componente ?? rawRecord.componentId ?? rawRecord.component_id ?? '').trim() ||
      'unknown_component'
    const mode: SubagentWorkMode =
      rawInput.mode === 'fix' || rawInput.mode === 'create'
        ? rawInput.mode
        : this.enrichment.defaultMode ?? 'create'

    const rawSourcePath =
      rawInput.ruta_codigo ??
      rawRecord.source_path ??
      rawRecord.sourcePath ??
      rawRecord.code_path ??
      rawRecord.codePath ??
      rawRecord.file_path ??
      rawRecord.filePath ??
      rawRecord.ruta_fichero ??
      rawRecord.path
    const rawTestPath =
      rawInput.ruta_test ??
      rawRecord.test_path ??
      rawRecord.testPath ??
      rawRecord.ruta_pruebas ??
      rawRecord.ruta_prueba

    const sourcePath = resolveSubagentTargetPath(rawSourcePath, 'source', this.enrichment)
    const testPath = resolveSubagentTargetPath(rawTestPath, 'test', this.enrichment)

    if (!sourcePath && !testPath) {
      return {
        jobId: '',
        status: 'rejected',
        componentId,
        message: `Error: debes indicar al menos "ruta_codigo" o "ruta_test" con extensión explícita (argumentos recibidos: ${Object.keys(rawRecord).join(', ') || 'ninguno'}).`,
      }
    }

    // Validar guardrails de ruta y extensión antes de arrancar
    for (const target of [sourcePath, testPath].filter((p): p is string => Boolean(p))) {
      if (!hasExplicitFileExtension(target)) {
        return {
          jobId: '',
          status: 'rejected',
          componentId,
          sourcePath,
          testPath,
          message: `Error: la ruta "${target}" carece de extensión explícita de fichero.`,
        }
      }
      const policy = evaluateFileWritePolicy({
        roleId: 'Component_Implementer',
        sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
        path: target,
        projectRootDir: this.enrichment.projectRootDir,
        projectId: this.enrichment.projectId,
      })
      if (!policy.allowed) {
        return {
          jobId: '',
          status: 'rejected',
          componentId,
          sourcePath,
          testPath,
          message: policy.reason || `Ruta bloqueada por guardrail: "${target}".`,
        }
      }
    }

    const jobId = `sub_${componentId.replace(/[^a-zA-Z0-9_-]+/g, '_')}_${++this.seq}`
    const dependsOnFiles = Array.isArray(rawInput.depends_on_files)
      ? rawInput.depends_on_files
          .map((p) => resolveSubagentTargetPath(p, 'source', this.enrichment))
          .filter((p): p is string => Boolean(p) && p !== sourcePath && p !== testPath)
      : []

    trace('subagent.file_worker.enqueued', {
      jobId,
      componentId,
      mode,
      rawSourcePath: typeof rawSourcePath === 'string' ? rawSourcePath : undefined,
      rawTestPath: typeof rawTestPath === 'string' ? rawTestPath : undefined,
      resolvedSourcePath: sourcePath,
      resolvedTestPath: testPath,
      projectRootDir: this.enrichment.projectRootDir,
      sourceDir: this.enrichment.sourceDir,
      testDir: this.enrichment.testDir,
    })

    const record: SubagentJobRecord = {
      jobId,
      componentId,
      mode,
      sourcePath,
      testPath,
      dependsOnFiles,
      status: 'queued',
      writtenFiles: [],
      exportedSymbols: [],
      summaryLine: '',
      startedAt: Date.now(),
      promise: Promise.resolve(),
    }

    this.jobsById.set(jobId, record)
    if (sourcePath) this.jobIdsByFilePath.set(sourcePath.toLowerCase(), jobId)
    if (testPath) this.jobIdsByFilePath.set(testPath.toLowerCase(), jobId)

    record.promise = this.executeJob(record, {
      ...rawInput,
      id_componente: componentId,
      mode,
      ruta_codigo: sourcePath,
      ruta_test: testPath,
      depends_on_files: dependsOnFiles,
    })

    const targets = [sourcePath, testPath].filter((p): p is string => Boolean(p))
    return {
      jobId,
      status: 'queued',
      componentId,
      sourcePath,
      testPath,
      message: `Sub-agent encolado (${jobId}) para ${targets.join(' y ')}.`,
    }
  }

  private async executeJob(record: SubagentJobRecord, task: SubagentFileTaskInput): Promise<void> {
    const requestedPaths = [record.sourcePath, record.testPath].filter((p): p is string => Boolean(p))
    try {
      // 1. Esperar dependencias internas si fueron declaradas y existen en este pool
      const resolvedDependencyExports: Array<{ path: string; exports: string[] }> = []
      if (record.dependsOnFiles.length > 0) {
        const depJobs: SubagentJobRecord[] = []
        for (const depPath of record.dependsOnFiles) {
          const depJobId = this.jobIdsByFilePath.get(depPath.toLowerCase())
          if (depJobId && depJobId !== record.jobId) {
            const depJob = this.jobsById.get(depJobId)
            if (depJob) depJobs.push(depJob)
          }
        }
        if (depJobs.length > 0) {
          await Promise.allSettled(depJobs.map((dj) => dj.promise))
          for (const dj of depJobs) {
            if (dj.sourcePath && dj.exportedSymbols.length > 0) {
              resolvedDependencyExports.push({
                path: dj.sourcePath,
                exports: dj.exportedSymbols,
              })
            }
          }
        }
      }

      record.status = 'running'

      // 2. En modo 'fix' (Fase 5), leer automáticamente el contenido actual del fichero en disco
      let existingSourceContent: string | undefined
      let existingTestContent: string | undefined
      if (record.mode === 'fix') {
        if (record.sourcePath) {
          const readRes = await readWorkspaceFile(record.sourcePath).catch(() => null)
          if (readRes?.content) existingSourceContent = readRes.content
        }
        if (record.testPath) {
          const readRes = await readWorkspaceFile(record.testPath).catch(() => null)
          if (readRes?.content) existingTestContent = readRes.content
        }
      }

      // 3. Construir prompt minimalista (1-shot, sin contexto SDLC global) enriquecido por el harness
      const { systemPrompt, userPrompt } = buildSubagentPrompts({
        task,
        mode: record.mode,
        sourcePath: record.sourcePath,
        testPath: record.testPath,
        enrichment: this.enrichment,
        existingSourceContent,
        existingTestContent,
        resolvedDependencyExports,
      })

      let parsedFiles: Array<{ path: string; content: string; kind: 'source' | 'test' }> = []

      if (customSubagentRunner) {
        const customRes = await customSubagentRunner({
          jobId: record.jobId,
          task,
          systemPrompt,
          userPrompt,
          enrichment: this.enrichment,
        })
        if (customRes.sourceCode && record.sourcePath) {
          parsedFiles.push({
            path: record.sourcePath,
            content: extractCleanSourceCode(customRes.sourceCode, record.sourcePath),
            kind: 'source',
          })
        }
        if (customRes.testCode && record.testPath) {
          parsedFiles.push({
            path: record.testPath,
            content: extractCleanSourceCode(customRes.testCode, record.testPath),
            kind: 'test',
          })
        }
        if (parsedFiles.length === 0 && customRes.content) {
          parsedFiles = parseSubagentOutputFiles({
            rawContent: customRes.content,
            sourcePath: record.sourcePath,
            testPath: record.testPath,
          })
        }
      } else {
        const gate = getConcurrencyGateForProfile('coding')
        const codingResolved = resolveEffectiveLlmConfig('coding')
        // Techo seguro por sub-agente 1-shot para no desbordar ventanas KV compartidas (ej. 64K / N slots en LM Studio)
        const baseSubagentMaxTokens = Math.min(
          codingResolved.maxTokens || DEFAULT_CODING_MAX_TOKENS,
          12288,
        )
        const messages: ChatMessage[] = [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ]
        trace('subagent.file_worker.prompt_stats', {
          jobId: record.jobId,
          componentId: record.componentId,
          promptChars: systemPrompt.length + userPrompt.length,
          estimatedPromptTokens: Math.ceil((systemPrompt.length + userPrompt.length) / 4),
          maxTokens: baseSubagentMaxTokens,
          concurrencyLimit: gate.getLimit(),
        })
        let streamRes
        try {
          streamRes = await streamChatCompletion({
            scopeId: `subagent_${record.jobId}`,
            modelProfile: 'coding',
            messages,
            maxTokens: baseSubagentMaxTokens,
            concurrencyGate: gate,
            signal: this.enrichment.signal,
          })
        } catch (streamErr) {
          if (!isContextExceededError(streamErr)) {
            throw streamErr
          }
          // Reintento automático compacto reduciendo max_tokens y recortando contexto auxiliar
          const retryMaxTokens = Math.max(1024, Math.min(4096, Math.floor(baseSubagentMaxTokens / 2)))
          const compactPrompts = buildSubagentPrompts({
            task,
            mode: record.mode,
            sourcePath: record.sourcePath,
            testPath: record.testPath,
            enrichment: this.enrichment,
            existingSourceContent,
            existingTestContent,
            resolvedDependencyExports,
            compactMode: true,
          })
          trace('subagent.file_worker.context_retry', {
            jobId: record.jobId,
            previousMaxTokens: baseSubagentMaxTokens,
            retryMaxTokens,
            compactPromptChars: compactPrompts.systemPrompt.length + compactPrompts.userPrompt.length,
            originalError: streamErr instanceof Error ? streamErr.message : String(streamErr),
          })
          streamRes = await streamChatCompletion({
            scopeId: `subagent_${record.jobId}_compact_retry`,
            modelProfile: 'coding',
            messages: [
              { role: 'system', content: compactPrompts.systemPrompt },
              { role: 'user', content: compactPrompts.userPrompt },
            ],
            maxTokens: retryMaxTokens,
            concurrencyGate: gate,
            signal: this.enrichment.signal,
          })
        }
        parsedFiles = parseSubagentOutputFiles({
          rawContent: streamRes.contentBuffer || '',
          sourcePath: record.sourcePath,
          testPath: record.testPath,
        })
      }

      // 4. Validar y escribir cada fichero a disco
      const written: GeneratedComponentFile[] = []
      const callbacks = this.enrichment.sessionId ? getSessionCallbacks(this.enrichment.sessionId) : undefined

      const writeErrors: string[] = []
      for (const pf of parsedFiles) {
        if (!pf.content.trim() || !isValidSourceCodeForPath(pf.path, pf.content)) {
          continue
        }
        let persisted = false
        try {
          const fsRes = await executeFileSystemTool(
            'fs_write_file',
            {
              path: pf.path,
              content: pf.content,
              reason:
                record.mode === 'fix'
                  ? `Sub-agent fix (${record.componentId}): ${pf.path}`
                  : `Sub-agent create (${record.componentId}): ${pf.path}`,
            },
            {
              sessionId: this.enrichment.sessionId || 0,
              fsWriteMode: FsWriteMode.AUTO,
              onProposalCreated: callbacks?.onProposalCreated,
              guardrailContext: {
                roleId: 'Component_Implementer',
                sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
                projectRootDir: this.enrichment.projectRootDir,
                projectId: this.enrichment.projectId,
              },
            },
          )
          if (fsRes.output.includes('"blocked_by_guardrail"')) {
            trace('subagent.file_worker.write_blocked', {
              jobId: record.jobId,
              path: pf.path,
              output: fsRes.output,
            })
            writeErrors.push(`Escritura bloqueada en "${pf.path}": ${fsRes.output}`)
          } else {
            persisted = true
          }
        } catch (fsErr) {
          trace('subagent.file_worker.write_fallback', {
            jobId: record.jobId,
            path: pf.path,
            error: fsErr instanceof Error ? fsErr.message : String(fsErr),
          })
          await writeWorkspaceFileDirect(pf.path, pf.content)
          persisted = true
        }
        if (persisted) {
          written.push({
            path: pf.path,
            content: pf.content,
            description:
              pf.kind === 'test'
                ? `Pruebas unitarias de ${record.componentId} (${pf.path})`
                : `Implementación de ${record.componentId} (${pf.path})`,
          })
        }
      }

      if (written.length === 0) {
        throw new Error(
          writeErrors.length > 0
            ? writeErrors.join(' | ')
            : 'La salida del sub-agente no contuvo código fuente válido para escribir.',
        )
      }

      // 5. Extraer firmas reales exportadas (para dependientes intra-componente y resumen)
      const sourceWritten = written.find((f) => f.path === record.sourcePath)
      if (sourceWritten) {
        const miniDigest = extractComponentInterfaceDigest({
          component: {
            id: record.componentId,
            name: record.componentId,
            description: '',
            dependsOn: [],
            status: 'IN_BUILD',
            files: [sourceWritten],
          },
        })
        record.exportedSymbols = miniDigest.files.flatMap((df) => df.exports || []).slice(0, 24)
      }

      record.writtenFiles = written
      record.status = 'completed'
      record.finishedAt = Date.now()
      record.summaryLine = formatSubagentCompletionLine({
        mode: record.mode,
        writtenPaths: written.map((w) => w.path),
      })

      trace('subagent.file_worker.completed', {
        jobId: record.jobId,
        componentId: record.componentId,
        mode: record.mode,
        files: written.map((w) => w.path),
        durationMs: record.finishedAt - record.startedAt,
      })
      this.enrichment.onStatusLine?.(record.summaryLine, record)
    } catch (err) {
      record.status = 'failed'
      record.finishedAt = Date.now()
      record.error = err instanceof Error ? err.message : String(err)
      record.summaryLine = formatSubagentCompletionLine({
        mode: record.mode,
        writtenPaths: [],
        error: record.error,
        requestedPaths,
      })
      trace('subagent.file_worker.failed', {
        jobId: record.jobId,
        componentId: record.componentId,
        mode: record.mode,
        error: record.error,
      })
      this.enrichment.onStatusLine?.(record.summaryLine, record)
    }
  }

  private getJobsForComponent(componentId?: string): SubagentJobRecord[] {
    const all = Array.from(this.jobsById.values())
    const clean = (componentId || '').trim()
    if (!clean || clean === '__all__' || clean === '*') return all
    const filtered = all.filter((j) => j.componentId.toLowerCase() === clean.toLowerCase())
    return filtered.length > 0 ? filtered : all
  }

  /**
   * Espera bloqueante hasta que `pending === 0` o venza el timeout (por defecto 30s).
   * Nunca lanza error por timeout: devuelve cuántos sub-agentes siguen trabajando.
   */
  async waitForWorking(componentId: string, timeoutMs?: number): Promise<SubagentWorkingSnapshot> {
    const effectiveTimeout = getEffectiveSubagentWorkingTimeoutMs(
      timeoutMs ?? this.enrichment.workingTimeoutMs,
    )
    const jobs = this.getJobsForComponent(componentId)
    const pendingJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'running')

    let timedOut = false
    if (pendingJobs.length > 0) {
      let timerId: ReturnType<typeof setTimeout> | undefined
      const timeoutPromise = new Promise<'timeout'>((resolve) => {
        timerId = setTimeout(() => resolve('timeout'), effectiveTimeout)
      })
      const donePromise = Promise.allSettled(pendingJobs.map((j) => j.promise)).then(() => 'done' as const)
      const winner = await Promise.race([donePromise, timeoutPromise])
      if (timerId !== undefined) clearTimeout(timerId)
      timedOut = winner === 'timeout'
    }

    const refreshed = this.getJobsForComponent(componentId)
    const queued = refreshed.filter((j) => j.status === 'queued').length
    const running = refreshed.filter((j) => j.status === 'running').length
    const pending = queued + running
    const completed = refreshed.filter((j) => j.status === 'completed')
    const failed = refreshed.filter((j) => j.status === 'failed')

    const completedFiles: SubagentWorkingSnapshot['completedFiles'] = []
    for (const job of completed) {
      for (const wf of job.writtenFiles) {
        completedFiles.push({
          path: wf.path,
          kind: wf.path === job.testPath ? 'test' : 'source',
          ...(wf.path === job.sourcePath && job.exportedSymbols.length > 0
            ? { exportedSymbols: job.exportedSymbols }
            : {}),
        })
      }
    }

    const failedJobs = failed.map((j) => ({
      jobId: j.jobId,
      sourcePath: j.sourcePath,
      testPath: j.testPath,
      error: j.error || 'Error desconocido en sub-agente.',
    }))

    const summaryLines = [...completed, ...failed].map((j) => j.summaryLine).filter(Boolean)

    let message: string
    if (pending > 0) {
      message = `Quedan ${pending} sub-agentes trabajando (completados hasta ahora: ${completed.length}${
        failed.length > 0 ? `, fallidos: ${failed.length}` : ''
      }). Vuelve a invocar "${SUB_AGENT_WORKING_TOOL_NAME}" para seguir esperando.`
    } else if (refreshed.length === 0) {
      message = `No hay sub-agentes registrados todavía para "${componentId}". Debes invocar "${SUB_AGENT_TOOL_NAME}" por cada fichero del diseño.`
    } else if (failed.length > 0) {
      message = `Quedan 0 sub-agentes trabajando. Completados: ${completed.length}, fallidos: ${failed.length}. Revisa los ficheros fallidos o faltantes y vuelve a invocar "${SUB_AGENT_TOOL_NAME}" para subsanarlos.`
    } else {
      message = `Quedan 0 sub-agentes trabajando. Todos los sub-agentes finalizaron (${completedFiles.length} fichero(s) escritos). Verifica que todos los ficheros del diseño están implementados.`
    }

    return {
      componentId,
      pending,
      running,
      queued,
      completedCount: completed.length,
      failedCount: failed.length,
      timedOut: timedOut && pending > 0,
      completedFiles,
      failedJobs,
      summaryLines,
      message,
    }
  }

  /**
   * Espera a que todos los sub-agentes en curso finalicen (usado al cerrar el turno de Fase 2 / Fase 5)
   * y devuelve todos los archivos generados/corregidos deduplicados por ruta (última escritura gana).
   */
  async drainAndCollectFiles(componentId?: string): Promise<{
    files: GeneratedComponentFile[]
    summaryLines: string[]
    failedJobs: Array<{ jobId: string; sourcePath?: string; testPath?: string; error: string }>
    totalJobs: number
  }> {
    const jobs = this.getJobsForComponent(componentId)
    if (jobs.length > 0) {
      await Promise.allSettled(jobs.map((j) => j.promise))
    }
    const byPath = new Map<string, GeneratedComponentFile>()
    const summaryLines: string[] = []
    const failedJobs: Array<{ jobId: string; sourcePath?: string; testPath?: string; error: string }> = []
    for (const job of jobs) {
      if (job.summaryLine) summaryLines.push(job.summaryLine)
      if (job.status === 'failed') {
        failedJobs.push({
          jobId: job.jobId,
          sourcePath: job.sourcePath,
          testPath: job.testPath,
          error: job.error || 'Error desconocido',
        })
      }
      for (const wf of job.writtenFiles) {
        byPath.set(wf.path, wf)
      }
    }
    return {
      files: Array.from(byPath.values()),
      summaryLines,
      failedJobs,
      totalJobs: jobs.length,
    }
  }

  getTotalJobCount(): number {
    return this.jobsById.size
  }

  getPendingCount(componentId?: string): number {
    return this.getJobsForComponent(componentId).filter(
      (j) => j.status === 'queued' || j.status === 'running',
    ).length
  }
}
