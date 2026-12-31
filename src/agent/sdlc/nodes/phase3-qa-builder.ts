import { z } from 'zod'
import { trace } from '../../../diagnostics'
import { SessionStatus } from '../../../enums'
import {
  getActiveWorkspacePath,
  readWorkspaceFile,
  writeWorkspaceFileDirect,
} from '../../../fs/workspace-fs'
import {
  safeParseJsonObject,
  streamChatCompletion,
  type OpenAiToolSpec,
} from '../../../llm/llm-client'
import {
  executeCliViaMcp,
  findCliExecutionTool,
  isTetherAvailable,
  type McpAuthConnectContext,
} from '../../../mcp/mcp-client'
import { updateSessionMetrics } from '../../../memory/app-db'
import { saveSdlcPhaseArtifact, type AtomicTestEvidence } from '../../../memory/engram-memory'
import { extractPublicImportedPackagesFromFiles } from '../../context/context-assembler'
import { extractComponentInterfaceDigest } from '../../context/interface-digest-extractor'
import {
  type ComponentInterfaceDigest,
  type ComponentNode,
  type GeneratedComponentFile,
  type PendingManualResolutionHitl,
  type ProjectWorkspaceSpec,
  type QaBuildReport,
  type QaProjectBuildReport,
  type QaRepairIterationRecord,
  type SDLCStateType,
  type ShellInterpreter,
} from '../../sdlc-state'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import { getRequireLiveLlm } from '../execution/llm-phase-streamer'
import { emitSDLCProgress } from '../execution/progress-emitter'
import {
  appendPhaseDebugEntry,
  resolveDefaultTraceProjectRoot,
} from '../timeline/traceability-journal'
import {
  ComponentSubagentPool,
  hasSubagentRunnerOverride,
  type SubagentFileTaskInput,
} from '../execution/subagent-file-worker'
import {
  evaluateFileWritePolicy,
  parseCoverageOutput,
  resolveLocalloopDocPath,
} from '../guardrails'
import { compilePartialFileSpecJson, type ComponentTechnicalSpec } from '../contracts'
import { isTestFilePath, normalizePosixDir } from '../project-paths'
import { detectHostInterpreter, wrapCommandInProjectDir } from '../scaffold/phase1-5-runner'
import { runStaticCrossComponentIntegrationAudit } from '../verification/compilation-verifier'

export const MAX_QA_REPAIR_ITERATIONS = 8
export const CLASSIFY_BUILD_DIAGNOSTICS_TOOL_NAME = 'classify_build_diagnostics'

export type QaDiagnosticCategory =
  | 'syntax'
  | 'local_compile'
  | 'contract_type'
  | 'test_failure'
  | 'global_env'

export interface ClassifiedQaDiagnostic {
  filePath: string | null
  line?: number
  category: QaDiagnosticCategory
  isRootCause: boolean
  message: string
}

export interface ClassifiedQaDiagnosticsResult {
  usedClassifier: boolean
  diagnostics: ClassifiedQaDiagnostic[]
  syntaxByFile: Record<string, string[]>
  localCompileByFile: Record<string, string[]>
  contractTypeByFile: Record<string, string[]>
  testFailureByFile: Record<string, string[]>
  globalErrors: string[]
  syntaxCount: number
  localCompileCount: number
  contractTypeCount: number
  testFailureCount: number
}

export type QaDiagnosticsClassifierOverride = (params: {
  stage: 'build' | 'tests'
  output: string
  knownPaths: string[]
  projectRootDir?: string
}) => Promise<ClassifiedQaDiagnostic[] | null> | ClassifiedQaDiagnostic[] | null

let qaDiagnosticsClassifierOverride: QaDiagnosticsClassifierOverride | null = null

export function setQaDiagnosticsClassifierOverride(
  override: QaDiagnosticsClassifierOverride | null,
): void {
  qaDiagnosticsClassifierOverride = override
}

const ClassifiedBuildDiagnosticsSchema = z.object({
  diagnostics: z.array(
    z.object({
      filePath: z.string().nullable(),
      line: z.number().finite().positive().optional(),
      category: z.enum(['syntax', 'local_compile', 'contract_type', 'test_failure', 'global_env']),
      isRootCause: z.boolean().optional(),
      message: z.string().min(1),
    }),
  ),
})

const CLASSIFY_BUILD_DIAGNOSTICS_TOOL_SPEC: OpenAiToolSpec = {
  type: 'function',
  function: {
    name: CLASSIFY_BUILD_DIAGNOSTICS_TOOL_NAME,
    description:
      'Clasifica los diagnósticos de la salida de compilación o pruebas en categorías agnósticas a la tecnología, normalizando cada ruta contra knownPaths.',
    parameters: {
      type: 'object',
      properties: {
        diagnostics: {
          type: 'array',
          description: 'Lista de errores identificados en la salida del compilador o runner.',
          items: {
            type: 'object',
            properties: {
              filePath: {
                type: ['string', 'null'],
                description:
                  'Ruta exacta tomada de knownPaths donde está el error, o null si es un error global/de entorno/dependencia externa.',
              },
              line: {
                type: 'number',
                description: 'Número de línea aproximado si aparece en el error.',
              },
              category: {
                type: 'string',
                enum: ['syntax', 'local_compile', 'contract_type', 'test_failure', 'global_env'],
                description:
                  'syntax: error de sintaxis/parseo/indentación/llaves/tokens. local_compile: import/visibilidad/variable o tipo local reparable dentro del propio fichero. contract_type: incompatibilidad de contrato, firma o tipos entre distintos ficheros/módulos. test_failure: fallo de aserción o comportamiento en test. global_env: configuración global, manifiesto, toolchain o dependencia externa.',
              },
              isRootCause: {
                type: 'boolean',
                description: 'true si es un error raíz; false si es un error derivado/en cascada de otro anterior.',
              },
              message: {
                type: 'string',
                description: 'Descripción concisa del error tal como lo reporta el compilador o runner.',
              },
            },
            required: ['filePath', 'category', 'isRootCause', 'message'],
          },
        },
      },
      required: ['diagnostics'],
    },
  },
}

export interface QaBuilderProjectExecutionResult {
  installedDependencies: string[]
  modifiedManifests: string[]
  buildCommand?: string
  buildOk: boolean
  buildOutput: string
  testCommand?: string
  testsOk: boolean
  testOutput: string
  testsTotal?: number
  testsPassed?: number
  testsFailed?: number
  coveragePercent?: number
  coverageOk?: boolean
  implicatedPaths?: string[]
  errors?: string[]
  usedTether: boolean
}

export type QaBuilderRunnerOverride = (params: {
  state: SDLCStateType
  project: ProjectWorkspaceSpec
  projectFiles: GeneratedComponentFile[]
  missingDependencies: string[]
}) => Promise<QaBuilderProjectExecutionResult>

let qaBuilderRunnerOverride: QaBuilderRunnerOverride | null = null

export function setQaBuilderRunnerOverride(runner: QaBuilderRunnerOverride | null): void {
  qaBuilderRunnerOverride = runner
}

export interface ParsedQaDiagnostics {
  totalErrorCount: number
  errorsByFile: Record<string, string[]>
  globalErrors: string[]
  errorSignature: string
  testsTotal?: number
  testsPassed?: number
  testsFailed?: number
}

const ANSI_ESCAPE_RE = /\x1B\[[0-9;]*[a-zA-Z]/g

const FILE_PATH_IN_ERROR_RE =
  /([a-zA-Z0-9_.\-/\\]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|cs|java|kt|rb|php|vue|svelte|html|css))(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\))?/g

const SOURCE_OR_TEST_EXT_RE =
  /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|cs|java|kt|rb|php|vue|svelte|html|css)$/i

export function stripAnsiCodes(raw: string): string {
  return (raw || '').replace(ANSI_ESCAPE_RE, '')
}

function buildKnownPathResolver(
  knownPaths: string[],
  rootPrefix: string,
): (rawCandidate: string) => string | null {
  const exactLower = new Map<string, string>()
  const relLower = new Map<string, string>()
  const baseLower = new Map<string, string[]>()
  const cleanRoot = rootPrefix.replace(/\/+$/, '').toLowerCase()

  for (const kp of knownPaths) {
    const norm = normalizePosixDir(kp)
    if (!norm) continue
    exactLower.set(norm.toLowerCase(), norm)
    if (cleanRoot && norm.toLowerCase().startsWith(`${cleanRoot}/`)) {
      relLower.set(norm.slice(cleanRoot.length + 1).toLowerCase(), norm)
    }
    const base = norm.split('/').pop()?.toLowerCase()
    if (base) {
      const list = baseLower.get(base) || []
      list.push(norm)
      baseLower.set(base, list)
    }
  }

  return (rawCandidate: string): string | null => {
    const cleaned = rawCandidate
      .trim()
      .replace(/\\/g, '/')
      .replace(/^[A-Za-z]:\/.*?(?=(?:src|tests?|__tests__|app|pkg|lib)\/)/i, '')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '')
    if (!cleaned || cleaned.includes('node_modules/') || !SOURCE_OR_TEST_EXT_RE.test(cleaned)) {
      return null
    }
    const lower = cleaned.toLowerCase()
    if (exactLower.has(lower)) return exactLower.get(lower)!
    if (relLower.has(lower)) return relLower.get(lower)!
    if (cleanRoot && !lower.startsWith(`${cleanRoot}/`)) {
      const prefixed = `${cleanRoot}/${lower}`
      if (exactLower.has(prefixed)) return exactLower.get(prefixed)!
    }
    // Buscar coincidencia por sufijo único dentro de knownPaths (ej. ruta absoluta del workspace)
    for (const [knownL, knownCanon] of exactLower.entries()) {
      if (lower.endsWith(`/${knownL}`)) return knownCanon
    }
    for (const [relL, knownCanon] of relLower.entries()) {
      if (lower.endsWith(`/${relL}`)) return knownCanon
    }
    const base = lower.split('/').pop()
    if (base && baseLower.get(base)?.length === 1) {
      return baseLower.get(base)![0]
    }
    if (cleaned.includes('/')) {
      return cleanRoot && !lower.startsWith(`${cleanRoot}/`)
        ? `${rootPrefix}${cleaned}`
        : cleaned
    }
    return null
  }
}

/**
 * Recompone líneas partidas por el ancho fijo de consola/PTY (p. ej. 80/100/120 columnas en Windows ConPTY),
 * donde el terminal inserta un salto de línea en mitad de un diagnóstico sin indentar la continuación
 * (`...does not exist in t\nype 'Foo'.`). 100 % agnóstico a lenguaje y herramienta.
 */
export function unwrapTerminalHardWrappedLines(cleanOutput: string): string {
  const rawLines = (cleanOutput || '').replace(/\r\n/g, '\n').split('\n')
  if (rawLines.length <= 1) return cleanOutput || ''

  const NEW_ENTRY_START_RE =
    /^(?:(?:[A-Za-z]:[\\/]|\/|\.\.?\/|[a-zA-Z0-9_.\-/\\]+\.[a-z0-9]{1,6}(?::\d+|\(\d+))|(?:FAIL|FAILED|PASS|PASSED|ERROR:|WARNING:|INFO:|Tests\b|Test Files\b|Duration\b|Start at\b|Found \d+ error|×|✕|✓|❯|>\s|-->|===|---))/i

  const out: string[] = []
  let prevRawLen = 0
  for (const rawLine of rawLines) {
    const looksLikeTerminalWrapWidth =
      prevRawLen === 80 ||
      prevRawLen === 100 ||
      prevRawLen === 120 ||
      (prevRawLen >= 78 && prevRawLen <= 160 && /[a-zA-Z0-9_'".,:;()[\]-]$/.test(out[out.length - 1] || '') && /^[a-z0-9_'")\].,;:]/.test(rawLine))
    const canJoinOntoPrev =
      out.length > 0 &&
      looksLikeTerminalWrapWidth &&
      rawLine.length > 0 &&
      !/^\s/.test(rawLine) &&
      !NEW_ENTRY_START_RE.test(rawLine) &&
      !/^(?:===|---)/.test(out[out.length - 1].trim())

    if (canJoinOntoPrev) {
      out[out.length - 1] = `${out[out.length - 1]}${rawLine}`
    } else {
      out.push(rawLine)
    }
    prevRawLen = rawLine.length
  }
  return out.join('\n')
}

/**
 * Parsea la salida completa de build o pruebas unitarias (tsc, Vite/esbuild, Vitest, Jest,
 * Pytest, Go, Rust, .NET y fallback genérico) y agrupa los errores exactos por fichero.
 */
export function parseBuildAndTestErrorsByFile(params: {
  stage: 'build' | 'tests'
  output: string
  knownPaths: string[]
  projectRootDir?: string
}): ParsedQaDiagnostics {
  const { stage, knownPaths, projectRootDir } = params
  const rootPrefix =
    projectRootDir && projectRootDir !== '.'
      ? `${normalizePosixDir(projectRootDir).replace(/\/+$/, '')}/`
      : ''
  const resolvePath = buildKnownPathResolver(knownPaths, rootPrefix)
  const cleanOutput = unwrapTerminalHardWrappedLines(stripAnsiCodes(params.output || ''))
  const lines = cleanOutput.split(/\r?\n/)

  const fileErrorsMap = new Map<string, string[]>()
  const globalErrors: string[] = []
  let parsedDiagnosticCount = 0
  let testsTotal: number | undefined
  let testsPassed: number | undefined
  let testsFailed: number | undefined

  const addFileError = (filePath: string, message: string, countAsDiagnostic = true) => {
    const trimmed = message.trim()
    if (!trimmed) return
    const list = fileErrorsMap.get(filePath) || []
    if (!list.includes(trimmed)) {
      list.push(trimmed)
      fileErrorsMap.set(filePath, list)
      if (countAsDiagnostic) parsedDiagnosticCount++
    }
  }

  // 1. Extraer métricas agregadas de runners de tests (Vitest / Jest / Pytest)
  if (stage === 'tests') {
    const vitestTestsMatch = cleanOutput.match(
      /Tests\s+(?:(\d+)\s+failed\s*\|?\s*)?(?:(\d+)\s+passed)?(?:\s*\|\s*\d+\s+\w+)*\s*\((\d+)\)/i,
    )
    if (vitestTestsMatch) {
      testsFailed = vitestTestsMatch[1] ? Number(vitestTestsMatch[1]) : 0
      testsPassed = vitestTestsMatch[2] ? Number(vitestTestsMatch[2]) : 0
      testsTotal = vitestTestsMatch[3] ? Number(vitestTestsMatch[3]) : (testsFailed + testsPassed)
    } else {
      const jestTestsMatch = cleanOutput.match(
        /Tests:\s*(?:(\d+)\s+failed,\s*)?(?:(\d+)\s+passed,\s*)?(\d+)\s+total/i,
      )
      if (jestTestsMatch) {
        testsFailed = jestTestsMatch[1] ? Number(jestTestsMatch[1]) : 0
        testsPassed = jestTestsMatch[2] ? Number(jestTestsMatch[2]) : 0
        testsTotal = jestTestsMatch[3] ? Number(jestTestsMatch[3]) : (testsFailed + testsPassed)
      } else {
        const pytestFailed = cleanOutput.match(/(\d+)\s+failed/i)?.[1]
        const pytestPassed = cleanOutput.match(/(\d+)\s+passed/i)?.[1]
        if (pytestFailed || pytestPassed) {
          testsFailed = pytestFailed ? Number(pytestFailed) : 0
          testsPassed = pytestPassed ? Number(pytestPassed) : 0
          testsTotal = testsFailed + testsPassed
        }
      }
    }
  }

  // 2. Recorrer línea a línea capturando diagnósticos por fichero y su contexto inmediato
  let activeTestFile: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) continue

    // 2a. TypeScript / .NET: `src/foo.ts(12,5): error TS2339: ...` o `src/foo.ts:12:5 - error TS2339: ...`
    const tsMatch = trimmed.match(
      /^([^\s():]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|cs))(?:\((\d+),(\d+)\)|:(\d+):(\d+))\s*[-:]\s*(error\s+[A-Z]+\d+\s*:\s*.+|error\s*:\s*.+)$/i,
    )
    if (tsMatch) {
      const resolved = resolvePath(tsMatch[1])
      if (resolved) {
        const ln = tsMatch[2] || tsMatch[4]
        const col = tsMatch[3] || tsMatch[5]
        const detailParts = [`L${ln}:${col} ${tsMatch[6].trim()}`]
        // Capturar hasta 2 líneas indentadas de continuación (p. ej. "Type 'X' is not assignable to type 'Y'")
        let k = i + 1
        while (k < lines.length && k <= i + 2 && /^\s{2,}\S/.test(lines[k])) {
          detailParts.push(lines[k].trim())
          k++
        }
        addFileError(resolved, detailParts.join(' | '))
        continue
      }
    }

    // 2b. Vite / Rollup / esbuild / Go / Rust / Python: `path:line(:col): error/message`
    const colonDiagMatch = trimmed.match(
      /^(?:ERROR:\s*|error(?:\[[^\]]+\])?:\s*|-->\s*|file:\s*)?([a-zA-Z0-9_.\-/\\]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|cs|java|kt|vue|svelte|html|css)):(\d+)(?::(\d+))?\s*[:\-]?\s*(.*)$/i,
    )
    if (
      colonDiagMatch &&
      (stage === 'build' || /error|fail|expected|assert|typeerror|referenceerror|syntaxerror/i.test(trimmed))
    ) {
      const resolved = resolvePath(colonDiagMatch[1])
      if (resolved) {
        const msg = colonDiagMatch[4]?.trim() || trimmed
        addFileError(resolved, `L${colonDiagMatch[2]}${colonDiagMatch[3] ? `:${colonDiagMatch[3]}` : ''} ${msg}`)
        continue
      }
    }

    // 2c. Vitest / Jest / Pytest: cabeceras de fallo `FAIL path` o `FAILED path::test - reason` o `❯ path:line:col`
    if (stage === 'tests') {
      const failHeaderMatch = trimmed.match(
        /^(?:FAIL|FAILED|×|✕)\s+([^\s:>]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|cs))(?:::([^\s]+))?(.*)$/i,
      )
      if (failHeaderMatch) {
        const resolved = resolvePath(failHeaderMatch[1])
        if (resolved) {
          activeTestFile = resolved
          addFileError(resolved, trimmed)
          continue
        }
      }

      const vitestPointerMatch = trimmed.match(
        /^[❯>]\s+([^\s:]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)):(\d+)(?::(\d+))?/,
      )
      if (vitestPointerMatch) {
        const resolved = resolvePath(vitestPointerMatch[1])
        if (resolved) {
          activeTestFile = resolved
          const ctxLines = [trimmed]
          for (let back = Math.max(0, i - 3); back < i; back++) {
            const prevTrim = lines[back].trim()
            if (/AssertionError|TypeError|ReferenceError|RangeError|Error:|Expected|Received/i.test(prevTrim)) {
              ctxLines.unshift(prevTrim)
            }
          }
          addFileError(resolved, ctxLines.join(' | '))
          continue
        }
      }

      if (
        activeTestFile &&
        /^(?:AssertionError|TypeError|ReferenceError|SyntaxError|Error:|Expected:|Received:|\-\s+Expected|\+\s+Received)/i.test(
          trimmed,
        )
      ) {
        addFileError(activeTestFile, trimmed, false)
        continue
      }
    }

    // 2d. Captura genérica de líneas con mención explícita de error y ruta de fichero
    if (/\b(error|failed|exception|cannot find|syntaxerror|typeerror|referenceerror)\b/i.test(trimmed)) {
      const pathRe = new RegExp(FILE_PATH_IN_ERROR_RE.source, 'g')
      let matchedAnyFile = false
      let pm: RegExpExecArray | null
      while ((pm = pathRe.exec(trimmed)) !== null) {
        const resolved = resolvePath(pm[1])
        if (resolved) {
          matchedAnyFile = true
          addFileError(resolved, trimmed)
        }
      }
      if (!matchedAnyFile && globalErrors.length < 12) {
        globalErrors.push(trimmed.slice(0, 400))
      }
    }
  }

  // Fallback si la salida no coincidió con patrones específicos pero contiene texto de error
  if (fileErrorsMap.size === 0 && globalErrors.length === 0 && cleanOutput.trim().length > 0) {
    const nonEmpty = lines
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .slice(0, 8)
    globalErrors.push(...nonEmpty.map((l) => l.slice(0, 400)))
  }

  const errorsByFile: Record<string, string[]> = {}
  const signatureParts: string[] = []
  for (const [fp, errs] of Array.from(fileErrorsMap.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    errorsByFile[fp] = errs
    for (const e of errs) {
      signatureParts.push(`${fp}::${e.toLowerCase().replace(/\s+/g, ' ').slice(0, 140)}`)
    }
  }
  if (signatureParts.length === 0) {
    for (const ge of globalErrors) {
      signatureParts.push(`global::${ge.toLowerCase().replace(/\s+/g, ' ').slice(0, 140)}`)
    }
  }

  const totalErrorCount =
    stage === 'tests' && typeof testsFailed === 'number' && testsFailed > 0
      ? testsFailed
      : parsedDiagnosticCount > 0
        ? parsedDiagnosticCount
        : globalErrors.length > 0
          ? globalErrors.length
          : 0

  return {
    totalErrorCount,
    errorsByFile,
    globalErrors,
    errorSignature: signatureParts.join('\n'),
    testsTotal,
    testsPassed,
    testsFailed,
  }
}

function deduplicateAndBoundCompilerOutput(rawOutput: string, maxChars = 12_000): string {
  const clean = unwrapTerminalHardWrappedLines(stripAnsiCodes(rawOutput || ''))
  const lines = clean.split(/\r?\n/)
  const out: string[] = []
  let prev = ''
  let used = 0
  for (const line of lines) {
    const trimmedRight = line.trimEnd()
    if (!trimmedRight && !prev) continue
    if (trimmedRight === prev) continue
    if (used + trimmedRight.length + 1 > maxChars) {
      out.push('...[salida truncada para triaje; se priorizan los primeros errores]...')
      break
    }
    out.push(trimmedRight)
    used += trimmedRight.length + 1
    prev = trimmedRight
  }
  return out.join('\n').trim()
}

function buildClassifiedResult(
  rawDiagnostics: Array<{
    filePath: string | null
    line?: number
    category: QaDiagnosticCategory
    isRootCause?: boolean
    message: string
  }>,
  knownPaths: string[],
  projectRootDir?: string,
): ClassifiedQaDiagnosticsResult {
  const rootPrefix =
    projectRootDir && projectRootDir !== '.'
      ? `${normalizePosixDir(projectRootDir).replace(/\/+$/, '')}/`
      : ''
  const resolvePath = buildKnownPathResolver(knownPaths, rootPrefix)
  const knownNormalizedSet = new Set(
    knownPaths.map((p) => normalizePosixDir(p).replace(/^\.\//, '').toLowerCase()),
  )

  const syntaxByFile: Record<string, string[]> = {}
  const localCompileByFile: Record<string, string[]> = {}
  const contractTypeByFile: Record<string, string[]> = {}
  const testFailureByFile: Record<string, string[]> = {}
  const globalErrors: string[] = []
  const normalized: ClassifiedQaDiagnostic[] = []

  let syntaxCount = 0
  let localCompileCount = 0
  let contractTypeCount = 0
  let testFailureCount = 0

  const pushUnique = (bucket: Record<string, string[]>, fp: string, msg: string): boolean => {
    const list = bucket[fp] || []
    if (list.includes(msg)) return false
    list.push(msg)
    bucket[fp] = list
    return true
  }

  for (const item of rawDiagnostics) {
    const cleanMsg = item.message.trim()
    if (!cleanMsg) continue
    const lineNum =
      typeof item.line === 'number' && Number.isFinite(item.line) && item.line > 0
        ? Math.floor(item.line)
        : undefined
    const formattedMsg = lineNum ? `L${lineNum} ${cleanMsg}` : cleanMsg
    const candidateResolved = item.filePath ? resolvePath(item.filePath) : null
    const resolvedPath =
      candidateResolved &&
      knownNormalizedSet.has(normalizePosixDir(candidateResolved).replace(/^\.\//, '').toLowerCase())
        ? candidateResolved
        : null
    const isRootCause = item.isRootCause ?? true

    // Guardrail determinista: nunca despachar sub-agentes sobre rutas no presentes en `knownPaths`
    if (!resolvedPath || item.category === 'global_env') {
      if (!globalErrors.includes(formattedMsg)) globalErrors.push(formattedMsg)
      normalized.push({
        filePath: null,
        line: lineNum,
        category: 'global_env',
        isRootCause,
        message: cleanMsg,
      })
      continue
    }

    normalized.push({
      filePath: resolvedPath,
      line: lineNum,
      category: item.category,
      isRootCause,
      message: cleanMsg,
    })

    if (item.category === 'syntax') {
      if (pushUnique(syntaxByFile, resolvedPath, formattedMsg)) syntaxCount++
    } else if (item.category === 'local_compile') {
      if (pushUnique(localCompileByFile, resolvedPath, formattedMsg)) localCompileCount++
    } else if (item.category === 'contract_type') {
      if (pushUnique(contractTypeByFile, resolvedPath, formattedMsg)) contractTypeCount++
    } else if (item.category === 'test_failure') {
      if (pushUnique(testFailureByFile, resolvedPath, formattedMsg)) testFailureCount++
    }
  }

  return {
    usedClassifier: true,
    diagnostics: normalized,
    syntaxByFile,
    localCompileByFile,
    contractTypeByFile,
    testFailureByFile,
    globalErrors,
    syntaxCount,
    localCompileCount,
    contractTypeCount,
    testFailureCount,
  }
}

/**
 * Clasificador agnóstico a la tecnología (single-shot, solo lectura, `modelProfile: 'coding'`).
 * Devuelve `null` si no hay LLM vivo, si falla la validación Zod o si no produce diagnósticos,
 * permitiendo hacer fallback limpio al parser genérico `parseBuildAndTestErrorsByFile`.
 */
export async function classifyBuildDiagnostics(params: {
  sessionId?: number
  stage: 'build' | 'tests'
  output: string
  knownPaths: string[]
  projectRootDir?: string
  cache?: Map<string, ClassifiedQaDiagnosticsResult | null>
}): Promise<ClassifiedQaDiagnosticsResult | null> {
  const { sessionId, stage, output, knownPaths, projectRootDir, cache } = params
  const boundedOutput = deduplicateAndBoundCompilerOutput(output, 12_000)
  if (!boundedOutput) return null

  const cacheKey = `${stage}::${boundedOutput}`
  if (cache?.has(cacheKey)) {
    return cache.get(cacheKey) ?? null
  }

  let rawDiagnostics: ClassifiedQaDiagnostic[] | null = null

  try {
    if (qaDiagnosticsClassifierOverride) {
      rawDiagnostics = await qaDiagnosticsClassifierOverride({
        stage,
        output: boundedOutput,
        knownPaths,
        projectRootDir,
      })
    } else if (!getRequireLiveLlm()) {
      cache?.set(cacheKey, null)
      return null
    } else {
      const response = await streamChatCompletion({
        scopeId: `sdlc_${sessionId ?? 'test'}_phase3_classify_${stage}`,
        modelProfile: 'coding',
        tools: [CLASSIFY_BUILD_DIAGNOSTICS_TOOL_SPEC],
        toolChoice: 'required',
        requestTimeoutMs: 45_000,
        messages: [
          {
            role: 'system',
            content:
              'Eres un clasificador estricto de diagnósticos de compilación y pruebas, agnóstico al lenguaje de programación. ' +
              'Analiza la salida del comando e invoca OBLIGATORIAMENTE `classify_build_diagnostics`. ' +
              'Reglas:\n' +
              '1. Usa exclusivamente rutas exactas de `knownPaths` en `filePath`, o `null` si es un error global/configuración/dependencia externa.\n' +
              '2. `syntax`: solo errores de sintaxis, parseo, indentación, llaves/paréntesis o tokens inesperados.\n' +
              '3. `local_compile`: errores locales de compilación reparables dentro del propio fichero (imports faltantes/tipo, visibilidad local, variable/símbolo no usado o typo local).\n' +
              '4. `contract_type`: incompatibilidad de contrato, firma, interfaz o tipos entre distintos ficheros/módulos.\n' +
              '5. `test_failure`: fallo de aserción o comportamiento en pruebas unitarias.\n' +
              '6. `global_env`: fallo de configuración global, manifiesto, toolchain o dependencia externa.\n' +
              '7. Marca `isRootCause: false` en errores claramente derivados/en cascada de otro error anterior.',
          },
          {
            role: 'user',
            content:
              `Etapa: ${stage}\n` +
              `Rutas conocidas del proyecto (knownPaths):\n${knownPaths.map((p) => `- ${p}`).join('\n')}\n\n` +
              `Salida del comando:\n\`\`\`\n${boundedOutput}\n\`\`\``,
          },
        ],
      })

      const toolCall = response.toolCalls.find((tc) => tc.name === CLASSIFY_BUILD_DIAGNOSTICS_TOOL_NAME)
      const candidate = toolCall?.args ?? safeParseJsonObject(response.contentBuffer)
      const parsed = ClassifiedBuildDiagnosticsSchema.safeParse(candidate)
      if (parsed.success && parsed.data.diagnostics.length > 0) {
        rawDiagnostics = parsed.data.diagnostics.map((d) => ({
          ...d,
          isRootCause: d.isRootCause ?? true,
        }))
      }
    }
  } catch (err) {
    trace('sdlc.phase3.diagnostics_classifier.fallback', {
      stage,
      reason: err instanceof Error ? err.message : String(err),
    })
    rawDiagnostics = null
  }

  if (!rawDiagnostics || rawDiagnostics.length === 0) {
    cache?.set(cacheKey, null)
    return null
  }

  const parsedCheck = ClassifiedBuildDiagnosticsSchema.safeParse({ diagnostics: rawDiagnostics })
  if (!parsedCheck.success || parsedCheck.data.diagnostics.length === 0) {
    cache?.set(cacheKey, null)
    return null
  }

  const result = buildClassifiedResult(parsedCheck.data.diagnostics, knownPaths, projectRootDir)
  trace('sdlc.phase3.diagnostics_classified', {
    stage,
    syntaxCount: result.syntaxCount,
    localCompileCount: result.localCompileCount,
    contractTypeCount: result.contractTypeCount,
    testFailureCount: result.testFailureCount,
    globalCount: result.globalErrors.length,
  })
  cache?.set(cacheKey, result)
  return result
}

interface DeterministicRepairWave {
  waveCategory?: QaDiagnosticCategory
  errorsByFile: Record<string, string[]>
  waveErrorCount: number
  escalateToPhase5: boolean
  escalatedErrorsByFile?: Record<string, string[]>
}

function selectRootCauseFilesIfMixed(
  bucket: Record<string, string[]>,
  diagnostics: ClassifiedQaDiagnostic[],
  category: QaDiagnosticCategory,
): Record<string, string[]> {
  const allFiles = Object.keys(bucket)
  if (allFiles.length <= 1) return bucket
  const rootFiles = new Set(
    diagnostics
      .filter((d) => d.category === category && d.isRootCause && d.filePath)
      .map((d) => d.filePath!),
  )
  const cascadeFiles = new Set(
    diagnostics
      .filter((d) => d.category === category && !d.isRootCause && d.filePath)
      .map((d) => d.filePath!),
  )
  if (rootFiles.size === 0 || cascadeFiles.size === 0) return bucket
  const filtered: Record<string, string[]> = {}
  for (const fp of allFiles) {
    if (rootFiles.has(fp)) filtered[fp] = bucket[fp]
  }
  return Object.keys(filtered).length > 0 ? filtered : bucket
}

function selectDeterministicRepairWave(params: {
  stage: 'build' | 'tests'
  parsed: ParsedQaDiagnostics
  classified: ClassifiedQaDiagnosticsResult | null
  beforeCount: number
}): DeterministicRepairWave {
  const { stage, parsed, classified, beforeCount } = params

  if (!classified || !classified.usedClassifier) {
    return {
      waveCategory: undefined,
      errorsByFile: parsed.errorsByFile,
      waveErrorCount: beforeCount,
      escalateToPhase5: false,
    }
  }

  // Oleada 1 (siempre prioritaria): errores de sintaxis/parseo (evita tocar consumidores rotos por cascada)
  if (classified.syntaxCount > 0) {
    const targeted = selectRootCauseFilesIfMixed(classified.syntaxByFile, classified.diagnostics, 'syntax')
    return {
      waveCategory: 'syntax',
      errorsByFile: targeted,
      waveErrorCount: classified.syntaxCount,
      escalateToPhase5: false,
    }
  }

  // Oleada 2 (en build): errores locales de compilación reparables dentro del propio fichero
  if (stage === 'build' && classified.localCompileCount > 0) {
    const targeted = selectRootCauseFilesIfMixed(
      classified.localCompileByFile,
      classified.diagnostics,
      'local_compile',
    )
    return {
      waveCategory: 'local_compile',
      errorsByFile: targeted,
      waveErrorCount: classified.localCompileCount,
      escalateToPhase5: false,
    }
  }

  // En build: sin sintaxis ni errores locales -> reparar directamente desviaciones de contrato/tipos
  // contra el diseño cerrado (.spec.json) dentro de Fase 3, SIN escalar a Fase 5 ni reabrir Fase 2.1.
  if (stage === 'build' && (classified.contractTypeCount > 0 || classified.testFailureCount > 0)) {
    const contractErrors: Record<string, string[]> = { ...classified.contractTypeByFile }
    for (const [fp, errs] of Object.entries(classified.testFailureByFile)) {
      contractErrors[fp] = Array.from(new Set([...(contractErrors[fp] || []), ...errs]))
    }
    const targeted =
      Object.keys(contractErrors).length > 0 ? contractErrors : parsed.errorsByFile
    return {
      waveCategory: 'contract_type',
      errorsByFile: targeted,
      waveErrorCount: classified.contractTypeCount + classified.testFailureCount,
      escalateToPhase5: false,
    }
  }

  // En tests: si el build pasó, reparar errores locales o desviaciones de contrato frente al `.spec.json`
  // directamente dentro de Fase 3 sin derivar a Fase 5.
  if (stage === 'tests') {
    if (classified.localCompileCount > 0) {
      return {
        waveCategory: 'local_compile',
        errorsByFile: classified.localCompileByFile,
        waveErrorCount: classified.localCompileCount,
        escalateToPhase5: false,
      }
    }
    if (classified.contractTypeCount > 0) {
      return {
        waveCategory: 'contract_type',
        errorsByFile:
          Object.keys(classified.contractTypeByFile).length > 0
            ? classified.contractTypeByFile
            : parsed.errorsByFile,
        waveErrorCount: classified.contractTypeCount,
        escalateToPhase5: false,
      }
    }
    return {
      waveCategory: undefined,
      errorsByFile: parsed.errorsByFile,
      waveErrorCount: beforeCount,
      escalateToPhase5: false,
    }
  }

  // Solo errores globales / de entorno
  return {
    waveCategory: 'global_env',
    errorsByFile: {},
    waveErrorCount: classified.globalErrors.length || beforeCount,
    escalateToPhase5: false,
  }
}

function didWaveImprove(params: {
  wave: DeterministicRepairWave
  beforeCount: number
  afterCount: number
  classifiedAfter: ClassifiedQaDiagnosticsResult | null
}): boolean {
  const { wave, beforeCount, afterCount, classifiedAfter } = params
  if (afterCount < beforeCount) return true
  if (!classifiedAfter || !classifiedAfter.usedClassifier) return false
  // Arreglar sintaxis puede destapar errores de tipos antes ocultos: si baja syntaxCount, es progreso real
  if (wave.waveCategory === 'syntax' && classifiedAfter.syntaxCount < wave.waveErrorCount) {
    return true
  }
  if (
    wave.waveCategory === 'local_compile' &&
    classifiedAfter.syntaxCount === 0 &&
    classifiedAfter.localCompileCount < wave.waveErrorCount
  ) {
    return true
  }
  return false
}

function extractImplicatedPathsFromOutput(output: string, knownPaths: string[], rootPrefix = ''): string[] {
  const resolvePath = buildKnownPathResolver(knownPaths, rootPrefix)
  const found = new Set<string>()
  const clean = stripAnsiCodes(output || '')
  let m: RegExpExecArray | null
  const re = new RegExp(FILE_PATH_IN_ERROR_RE.source, 'g')
  while ((m = re.exec(clean)) !== null) {
    const resolved = resolvePath(m[1] || '')
    if (resolved) found.add(resolved)
  }
  return Array.from(found)
}

function buildInstallDependencyCommand(
  project: ProjectWorkspaceSpec,
  missingDeps: string[],
): { command: string; manifestPath: string } | null {
  if (missingDeps.length === 0) return null
  const runtime = (project.runtime || '').toLowerCase()
  const pm = (project.packageManager || '').toLowerCase()
  const rootPrefix = project.rootDir && project.rootDir !== '.' ? `${project.rootDir.replace(/\/$/, '')}/` : ''

  if (runtime.includes('python') || pm === 'pip' || pm === 'uv' || pm === 'poetry') {
    if (pm === 'poetry') {
      return {
        command: `poetry add ${missingDeps.join(' ')}`,
        manifestPath: `${rootPrefix}pyproject.toml`,
      }
    }
    if (pm === 'uv') {
      return {
        command: `uv add ${missingDeps.join(' ')}`,
        manifestPath: `${rootPrefix}pyproject.toml`,
      }
    }
    return {
      command: `pip install ${missingDeps.join(' ')}`,
      manifestPath: `${rootPrefix}requirements.txt`,
    }
  }
  if (runtime.includes('go') || pm === 'go') {
    return {
      command: `go get ${missingDeps.join(' ')}`,
      manifestPath: `${rootPrefix}go.mod`,
    }
  }
  if (runtime.includes('rust') || pm === 'cargo') {
    return {
      command: `cargo add ${missingDeps.join(' ')}`,
      manifestPath: `${rootPrefix}Cargo.toml`,
    }
  }
  if (runtime.includes('csharp') || runtime.includes('dotnet') || pm === 'dotnet') {
    return {
      command: missingDeps.map((d) => `dotnet add package ${d}`).join(' ; '),
      manifestPath: `${rootPrefix}project.csproj`,
    }
  }
  if (pm === 'pnpm') {
    return { command: `pnpm add ${missingDeps.join(' ')}`, manifestPath: `${rootPrefix}package.json` }
  }
  if (pm === 'yarn') {
    return { command: `yarn add ${missingDeps.join(' ')}`, manifestPath: `${rootPrefix}package.json` }
  }
  return { command: `npm install ${missingDeps.join(' ')}`, manifestPath: `${rootPrefix}package.json` }
}

function resolveDefaultBuildCommand(project: ProjectWorkspaceSpec, state: SDLCStateType): string {
  if (project.buildCmd?.trim()) return project.buildCmd.trim()
  if (state.frameworkConfig?.buildCommand?.trim()) return state.frameworkConfig.buildCommand.trim()
  if (state.projectScaffold?.lifecycle?.buildCmd?.trim()) return state.projectScaffold.lifecycle.buildCmd.trim()
  const runtime = (project.runtime || state.projectScaffold?.runtime || '').toLowerCase()
  const pm = (project.packageManager || state.projectScaffold?.packageManager || 'npm').toLowerCase()
  if (runtime.includes('go')) return 'go build ./...'
  if (runtime.includes('rust')) return 'cargo build'
  if (runtime.includes('csharp') || runtime.includes('dotnet')) return 'dotnet build'
  if (runtime.includes('python')) return 'python -m compileall .'
  return pm === 'pnpm' ? 'pnpm run build' : 'npm run build'
}

function resolveDefaultTestCommand(project: ProjectWorkspaceSpec, state: SDLCStateType): string {
  if (project.coverageCmd?.trim()) return project.coverageCmd.trim()
  if (project.testCmd?.trim()) return project.testCmd.trim()
  if (state.frameworkConfig?.testCommand?.trim()) return state.frameworkConfig.testCommand.trim()
  if (state.projectScaffold?.lifecycle?.testCmd?.trim()) return state.projectScaffold.lifecycle.testCmd.trim()
  const runtime = (project.runtime || state.projectScaffold?.runtime || '').toLowerCase()
  const pm = (project.packageManager || state.projectScaffold?.packageManager || 'npm').toLowerCase()
  if (runtime.includes('go')) return 'go test ./...'
  if (runtime.includes('rust')) return 'cargo test'
  if (runtime.includes('csharp') || runtime.includes('dotnet')) return 'dotnet test'
  if (runtime.includes('python')) return 'pytest'
  return pm === 'pnpm' ? 'pnpm test' : 'npm test'
}

async function readDeclaredDependenciesFromManifests(
  project: ProjectWorkspaceSpec,
  state: SDLCStateType,
): Promise<Set<string>> {
  const declared = new Set<string>([
    ...Object.keys(state.projectScaffold?.dependencies?.runtime || {}),
    ...Object.keys(state.projectScaffold?.dependencies?.devOrTest || {}),
    ...Object.keys(state.declaredDependencies || {}),
    ...Object.keys(state.declaredDevDependencies || {}),
  ])

  const rootPrefix = project.rootDir && project.rootDir !== '.' ? `${project.rootDir.replace(/\/$/, '')}/` : ''

  const pkgJson = await readWorkspaceFile(`${rootPrefix}package.json`).catch(() => null)
  if (pkgJson?.content) {
    try {
      const parsed = JSON.parse(pkgJson.content) as {
        dependencies?: Record<string, string>
        devDependencies?: Record<string, string>
        peerDependencies?: Record<string, string>
      }
      for (const k of [
        ...Object.keys(parsed.dependencies || {}),
        ...Object.keys(parsed.devDependencies || {}),
        ...Object.keys(parsed.peerDependencies || {}),
      ]) {
        declared.add(k)
      }
    } catch {
      // ignore
    }
  }

  const reqTxt = await readWorkspaceFile(`${rootPrefix}requirements.txt`).catch(() => null)
  if (reqTxt?.content) {
    for (const line of reqTxt.content.split(/\r?\n/)) {
      const clean = line.split('#')[0].trim()
      const pkg = clean.match(/^([a-zA-Z0-9_.-]+)/)?.[1]
      if (pkg) declared.add(pkg)
    }
  }

  const goMod = await readWorkspaceFile(`${rootPrefix}go.mod`).catch(() => null)
  if (goMod?.content) {
    for (const m of goMod.content.matchAll(/^\s*([a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\/[^\s]+)\s+v/gm)) {
      if (m[1]) declared.add(m[1])
    }
  }

  return declared
}

async function appendPythonRequirementsIfAllowed(
  manifestPath: string,
  missingDeps: string[],
): Promise<boolean> {
  const policy = evaluateFileWritePolicy({
    roleId: 'QA_Tester_Builder',
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    path: manifestPath,
  })
  if (!policy.allowed) return false
  const existing = await readWorkspaceFile(manifestPath).catch(() => null)
  const existingLines = (existing?.content || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const existingNames = new Set(existingLines.map((l) => l.split(/[=<>!~]/)[0].trim().toLowerCase()))
  const additions = missingDeps.filter((d) => !existingNames.has(d.toLowerCase()))
  if (additions.length === 0) return false
  const nextContent = [...existingLines, ...additions].join('\n') + '\n'
  await writeWorkspaceFileDirect(manifestPath, nextContent)
  return true
}

function findOwnerComponentIdForFile(
  filePath: string,
  componentsGraph: Record<string, ComponentNode>,
  persistedSpecs?: Record<string, SubagentFileTaskInput>,
  technicalSpecArtifacts?: SDLCStateType['technicalSpecArtifacts'],
): string {
  const normLower = normalizePosixDir(filePath).toLowerCase()
  if (persistedSpecs) {
    for (const [k, spec] of Object.entries(persistedSpecs)) {
      if (normalizePosixDir(k).toLowerCase() === normLower && spec.id_componente) {
        return spec.id_componente
      }
    }
  }
  for (const [cid, comp] of Object.entries(componentsGraph)) {
    const matches =
      (comp.files || []).some((f) => normalizePosixDir(f.path).toLowerCase() === normLower) ||
      (comp.targetPaths || []).some((p) => normalizePosixDir(p).toLowerCase() === normLower) ||
      (comp.targetPath && normalizePosixDir(comp.targetPath).toLowerCase() === normLower) ||
      (technicalSpecArtifacts?.[cid]?.specJson?.files || []).some(
        (sf) => normalizePosixDir(sf.path).toLowerCase() === normLower,
      )
    if (matches) return cid
  }
  return Object.keys(componentsGraph)[0] || 'project_qa_fix'
}

function syncRepairedFilesIntoState(
  repairedFiles: GeneratedComponentFile[],
  componentsGraph: Record<string, ComponentNode>,
  digests: Record<string, ComponentInterfaceDigest>,
  effectiveProjectFiles: GeneratedComponentFile[],
  state: SDLCStateType,
): void {
  const touchedCompIds = new Set<string>()
  for (const rf of repairedFiles) {
    const normRf = normalizePosixDir(rf.path)
    const projIdx = effectiveProjectFiles.findIndex(
      (pf) => normalizePosixDir(pf.path).toLowerCase() === normRf.toLowerCase(),
    )
    if (projIdx >= 0) effectiveProjectFiles[projIdx] = rf
    else effectiveProjectFiles.push(rf)

    const ownerId = findOwnerComponentIdForFile(
      rf.path,
      componentsGraph,
      state.fileTaskSpecsByPath,
      state.technicalSpecArtifacts,
    )
    const owner = componentsGraph[ownerId]
    if (!owner) continue
    const existing = [...(owner.files || [])]
    const idx = existing.findIndex(
      (f) => normalizePosixDir(f.path).toLowerCase() === normRf.toLowerCase(),
    )
    if (idx >= 0) existing[idx] = rf
    else existing.push(rf)
    componentsGraph[ownerId] = {
      ...owner,
      files: existing,
      targetPaths: Array.from(new Set([...(owner.targetPaths || []), rf.path])),
      status: 'VERIFIED',
    }
    touchedCompIds.add(ownerId)
  }

  for (const cid of touchedCompIds) {
    const node = componentsGraph[cid]
    if (node) {
      digests[cid] = extractComponentInterfaceDigest({
        component: node,
        approvedDesign: state.technicalDesigns?.[cid]?.[0],
      })
    }
  }
}

async function runPerFileSubagentRepairBatch(params: {
  state: SDLCStateType
  project: ProjectWorkspaceSpec
  stage: 'build' | 'tests' | 'phase5_replan'
  iteration: number
  errorsByFile: Record<string, string[]>
  effectiveProjectFiles: GeneratedComponentFile[]
  componentsGraph: Record<string, ComponentNode>
  extraInstructions?: string
  errorCategory?: QaDiagnosticCategory
}): Promise<{ repairedFiles: GeneratedComponentFile[]; targetedFiles: string[] }> {
  const {
    state,
    project,
    stage,
    iteration,
    errorsByFile,
    effectiveProjectFiles,
    componentsGraph,
    extraInstructions,
    errorCategory,
  } = params
  const rootDir = project.rootDir && project.rootDir !== '.' ? normalizePosixDir(project.rootDir) : undefined
  const testDir = project.testDirectory
    ? `${rootDir ? `${rootDir}/` : ''}${project.testDirectory}`.replace(/\/+/g, '/')
    : undefined
  const sourceDir = project.sourceDirectory
    ? `${rootDir ? `${rootDir}/` : ''}${project.sourceDirectory}`.replace(/\/+/g, '/')
    : undefined
  const codingRules =
    (project.projectId ? state.projectCodingRules?.[project.projectId] : undefined) ||
    project.codingRules ||
    Object.values(state.projectCodingRules || {})[0]
  const allowedExternalPackages =
    codingRules?.allowedExternalPackages ?? project.allowedExternalPackages

  const pool = new ComponentSubagentPool({
    sessionId: state.sessionId,
    projectRootDir: rootDir,
    sourceDir,
    testDir,
    knownProjectRoots: (state.projects || []).map((p) => p.rootDir).filter(Boolean),
    projectId: project.projectId,
    codingRules,
    allowedExternalPackages,
    learnedGuardrails: state.learnedGuardrails,
    persistedFileTaskSpecs: state.fileTaskSpecsByPath,
    projectFiles: effectiveProjectFiles,
    defaultMode: 'fix',
  })

  const allSpecsByComponent: Record<string, ComponentTechnicalSpec> = {}
  for (const [cid, art] of Object.entries(state.technicalSpecArtifacts || {})) {
    if (art?.specJson) allSpecsByComponent[cid] = art.specJson
  }
  const existingFileKeysLower = new Set(
    effectiveProjectFiles
      .filter((f) => typeof f.content === 'string' && f.content.trim().length > 0)
      .map((f) => normalizePosixDir(f.path).toLowerCase()),
  )

  const targetedFiles = Object.keys(errorsByFile)
  for (const filePath of targetedFiles) {
    const fileErrors = errorsByFile[filePath] || []
    if (fileErrors.length === 0) continue
    const compId = findOwnerComponentIdForFile(
      filePath,
      componentsGraph,
      state.fileTaskSpecsByPath,
      state.technicalSpecArtifacts,
    )
    const isTest = isTestFilePath(filePath, testDir)
    const compSpecArt = state.technicalSpecArtifacts?.[compId]
    const exactFileSpecJson = compSpecArt?.specJson?.files?.find(
      (f) => f.path.replace(/\\/g, '/').toLowerCase() === filePath.replace(/\\/g, '/').toLowerCase(),
    )
    const normLowerPath = normalizePosixDir(filePath).toLowerCase()
    const fileExistsOnDisk =
      existingFileKeysLower.has(normLowerPath) ||
      Boolean(await readWorkspaceFile(filePath).then((r) => r?.content?.trim()).catch(() => ''))

    if (!fileExistsOnDisk && compSpecArt?.specJson && exactFileSpecJson) {
      const { subagentTask } = compilePartialFileSpecJson({
        spec: compSpecArt.specJson,
        file: exactFileSpecJson,
        mode: 'create',
        allSpecsByComponent,
        verifiedDigestsByComponent: state.componentInterfaceDigests || {},
        extraErrorsToFix: fileErrors.join('\n'),
        extraRepairInstructions: extraInstructions,
      })
      pool.enqueue({
        ...subagentTask,
        ...(allowedExternalPackages ? { allowed_external_packages: allowedExternalPackages } : {}),
      })
      continue
    }

    const contractWithoutSpeculativeImports = exactFileSpecJson
      ? (() => {
          const { imports: _speculativeImports, ...rest } = exactFileSpecJson
          return rest
        })()
      : null
    const compSpecContext = contractWithoutSpeculativeImports
      ? `\n\n[CONTRATO JSON EXACTO FASE 2 — ${filePath}]\n${JSON.stringify(contractWithoutSpeculativeImports, null, 2)}`
      : compSpecArt?.specMarkdown
        ? `\n\n[EXTRACTO ESPECIFICACIÓN FASE 2 — ${compId}]\n${compSpecArt.specMarkdown.slice(0, 1400)}`
        : ''

    const stageLabel =
      stage === 'phase5_replan'
        ? `Replanificación Fase 5 → Fase 3 (oleada dirigida)`
        : `Iteración de auto-reparación Fase 3 #${iteration} (${stage === 'build' ? 'Compilación / Build' : 'Pruebas Unitarias'}${errorCategory ? ` — tipo: ${errorCategory}` : ''})`
    const categoryHeader =
      errorCategory === 'syntax'
        ? '[TIPO DE ERROR IDENTIFICADO EN LA VERSIÓN PREVIA: SINTAXIS / PARSEO (syntax)]\n'
        : errorCategory === 'local_compile'
          ? '[TIPO DE ERROR IDENTIFICADO EN LA VERSIÓN PREVIA: COMPILACIÓN LOCAL (local_compile)]\n'
          : errorCategory === 'contract_type'
            ? '[TIPO DE ERROR IDENTIFICADO EN LA VERSIÓN PREVIA: DESVIACIÓN DE CONTRATO / TIPOS FRENTE AL .spec.json CERRADO (contract_type)]\n'
            : ''
    const categoryInstruction =
      errorCategory === 'syntax'
        ? `Repara ÚNICAMENTE los errores de sintaxis/parseo indicados en la versión previa de "${filePath}". ` +
          `NO modifiques la lógica de negocio, NO renombres símbolos ni alteres firmas/contratos exportados ni elimines casos de prueba.`
        : errorCategory === 'local_compile'
          ? `Repara ÚNICAMENTE los errores locales de compilación indicados en la versión previa de "${filePath}" ` +
            `(imports, visibilidad, tipos, variables o parámetros locales). Elimina declaraciones o imports que queden sin usar ` +
            `y aplica el mecanismo idiomático del lenguaje para parámetros requeridos por firma pero no leídos, preservando ` +
            `estrictamente todos los símbolos exportados consumidos por otros ficheros y todos los casos de prueba activos.`
          : errorCategory === 'contract_type'
            ? `El diseño técnico (.spec.json) certificado en Fase 2.2 es INMUTABLE y es la única fuente de verdad. ` +
              `Corrige la implementación de "${filePath}" para cumplir exactamente las firmas, tipos, exports e imports ` +
              `declarados en su contrato JSON adjunto sin inventar ni alterar contratos cerrados.`
            : `corrige TODOS los errores reportados en "${filePath}" preservando estrictamente el contrato original, ` +
              `todos los símbolos exportados consumidos por otros ficheros y todos los casos de prueba activos.`
    const taskInput: SubagentFileTaskInput = {
      id_componente: compId,
      mode: 'fix',
      ...(exactFileSpecJson?.kind ? { file_kind: exactFileSpecJson.kind } : { file_kind: isTest ? 'test' : 'source' }),
      ...(exactFileSpecJson?.dependsOnFiles?.length ? { depends_on_files: exactFileSpecJson.dependsOnFiles } : {}),
      ...(exactFileSpecJson?.exports?.length ? { exports_to_define: exactFileSpecJson.exports } : {}),
      ...(allowedExternalPackages ? { allowed_external_packages: allowedExternalPackages } : {}),
      ...(isTest ? { ruta_test: filePath } : { ruta_codigo: filePath }),
      errores_a_corregir: `${categoryHeader}${fileErrors.join('\n')}`,
      instrucciones_reparacion:
        `${stageLabel}: ${categoryInstruction}` +
        (extraInstructions ? `\n\n[PLAN DE REMEDIACIÓN FASE 5]\n${extraInstructions}` : '') +
        compSpecContext,
    }
    pool.enqueue(taskInput)
  }

  const drained = await pool.drainAndCollectFiles('__all__')
  return {
    repairedFiles: drained.files,
    targetedFiles,
  }
}

function formatQaBuildReportMarkdown(report: QaBuildReport): string {
  const headerStatus = report.passed
    ? '✅ **APROBADO (Build limpio + Pruebas unitarias superadas)**'
    : report.stagnated
      ? '🛑 **ESTANCADO — REQUIERE RESOLUCIÓN MANUAL (HITL)**'
      : '❌ **ERRORES DETECTADOS (Requiere evaluación en Fase 4 / RCA Fase 5)**'
  const lines: string[] = [
    `### 🧪 Fase 3: QA Tester & Builder — Informe Global (Ciclo #${report.cycleNumber})`,
    '',
    `- **Veredicto QA & Build:** ${headerStatus}`,
    `- **Modo de ejecución:** ${report.usedTether ? 'Tether CLI en host real' : 'Auditoría Estática / Sandbox Offline'}`,
    `- **Fecha:** ${report.executedAt}`,
  ]
  if (report.repairIterationsCount && report.repairIterationsCount > 0) {
    lines.push(`- **Iteraciones de auto-reparación (Sub-Agentes Fase 3):** ${report.repairIterationsCount}`)
  }
  lines.push('')

  for (const proj of report.projects) {
    lines.push(`#### Proyecto: \`${proj.projectName}\` (\`${proj.projectRootDir}\`)`)
    if (proj.installedDependencies.length > 0) {
      lines.push(`- **Dependencias estándar instaladas:** ${proj.installedDependencies.map((d) => `\`${d}\``).join(', ')}`)
    }
    if (proj.modifiedManifests.length > 0) {
      lines.push(`- **Manifiestos/configuración actualizados:** ${proj.modifiedManifests.map((m) => `\`${m}\``).join(', ')}`)
    }
    lines.push(`- **Build (${proj.buildCommand || 'N/A'}):** ${proj.buildOk ? '✅ PASS' : '❌ FAIL'} — ${proj.buildOutputSummary}`)
    lines.push(`- **Pruebas unitarias (${proj.testCommand || 'N/A'}):** ${proj.testsOk ? '✅ PASS' : '❌ FAIL'} — ${proj.testOutputSummary}`)
    if (typeof proj.coveragePercent === 'number') {
      lines.push(`- **Cobertura media:** ${proj.coveragePercent.toFixed(1)}%`)
    }
    if (proj.repairIterations && proj.repairIterations.length > 0) {
      lines.push(`- **Progresión de auto-reparación por fichero:**`)
      for (const it of proj.repairIterations) {
        const badge =
          it.outcome === 'resolved'
            ? '✅ resuelto'
            : it.outcome === 'improved'
              ? '📉 redujo errores'
              : it.outcome === 'grace_retry'
                ? '🔄 nuevos errores desenmascarados (1 reintento)'
                : it.outcome === 'no_file_errors'
                  ? '⚠️ error global/entorno (sin ficheros de código)'
                  : '🛑 estancado'
        const stageDisplay =
          it.stage === 'phase5_replan'
            ? 'replan-F5→F3'
            : it.errorCategory
              ? `${it.stage}:${it.errorCategory}`
              : it.stage
        lines.push(
          `  - Iteración #${it.iteration} [${stageDisplay}]: ${it.errorCountBefore} → ${it.errorCountAfter} error(es) (${badge}) | Ficheros: ${it.targetedFiles.map((f) => `\`${f}\``).join(', ') || 'N/A'}`,
        )
      }
    }
    if (proj.implicatedPaths.length > 0) {
      lines.push(`- **Ficheros implicados en errores:** ${proj.implicatedPaths.map((p) => `\`${p}\``).join(', ')}`)
    }
    if (proj.errors.length > 0) {
      lines.push(`- **Detalle de errores:**`)
      for (const err of proj.errors.slice(0, 12)) {
        lines.push(`  - ${err}`)
      }
    }
    lines.push('')
  }

  return lines.join('\n').trim()
}

/**
 * NODO FASE 3: QA Tester & Builder (Global, posterior a TODAS las implementaciones de Fase 2)
 * Responsabilidades:
 * 1. Resolver e instalar dependencias estándar faltantes en manifiestos vía Tether (pasando `shell: interp`).
 * 2. Ejecutar build limpio global y suite completa de pruebas unitarias.
 * 3. Ante errores atribuibles a ficheros fuente/test, lanzar un bucle iterativo dirigido
 *    con 1 sub-agente de programación (`mode: 'fix'`) por fichero fallido, recuperando su contrato
 *    original de Fase 2 (`fileTaskSpecsByPath`) y sus símbolos consumidos (guardrail anti-borrado),
 *    iterando por etapa (`build` → `tests`) mientras se reduzca el número de errores.
 * 4. Si los errores llegan a 0 -> avanza a Fase 4 (E2E & Aprobación Formal de Negocio).
 *    Si el bucle se estanca (no bajan los errores) o hay un error global no atribuible a código
 *    -> escala a HITL de resolución manual (`pendingManualResolutionHitl`) sin pasar código roto a Fase 4.
 */
export async function node_phase3_qa_builder(
  state: SDLCStateType,
): Promise<Partial<SDLCStateType>> {
  const cycleNumber = (state.phase5RcaCycles ?? 0) + 1
  const allComponents = Object.values(state.componentsGraph || {})
  const unimplementedComponents = allComponents.filter((c) => c.status !== 'VERIFIED')
  if (allComponents.length > 0 && unimplementedComponents.length > 0) {
    trace(
      `[SDLCGraph] Fase 3 (QA Tester & Builder) bloqueada: aún hay ${unimplementedComponents.length}/${allComponents.length} componente(s) sin implementar en Fase 2 (${unimplementedComponents.map((c) => `${c.id}:${c.status}`).join(', ')}). Retornando al scheduler de Fase 2...`,
    )
    return {
      qaBuildReport: null,
      activeComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  trace(`[SDLCGraph] Fase 3 (QA Tester & Builder): Iniciando ciclo global #${cycleNumber}...`)

  // Copias mutables para sincronizar cualquier fichero corregido por los sub-agentes de Fase 3
  const updatedComponentsGraph: Record<string, ComponentNode> = {}
  for (const [cid, c] of Object.entries(state.componentsGraph || {})) {
    updatedComponentsGraph[cid] = {
      ...c,
      dependsOn: [...(c.dependsOn || [])],
      files: c.files ? c.files.map((f) => ({ ...f })) : undefined,
      targetPaths: c.targetPaths ? [...c.targetPaths] : undefined,
    }
  }
  const updatedDigests: Record<string, ComponentInterfaceDigest> = {
    ...(state.componentInterfaceDigests || {}),
  }

  const allFiles: GeneratedComponentFile[] = []
  const seenPaths = new Set<string>()
  for (const comp of Object.values(updatedComponentsGraph)) {
    for (const f of comp.files || []) {
      if (f.path && !seenPaths.has(f.path)) {
        seenPaths.add(f.path)
        allFiles.push(f)
      }
    }
  }

  const projects: ProjectWorkspaceSpec[] =
    state.projects && state.projects.length > 0
      ? state.projects
      : [
          {
            projectId: 'default',
            name: state.frameworkConfig?.framework || state.projectScaffold?.frameworkTitle || 'Proyecto Principal',
            rootDir: '.',
            runtime: state.projectScaffold?.runtime || state.frameworkConfig?.runtime || 'typescript',
            archetype: state.projectScaffold?.archetype || state.frameworkConfig?.archetype || 'WEB_APP',
            frameworkTitle: state.projectScaffold?.frameworkTitle || state.frameworkConfig?.framework || 'TypeScript',
            hasUI: state.projectScaffold?.hasUI ?? state.frameworkConfig?.hasUI ?? false,
            packageManager: state.projectScaffold?.packageManager || state.frameworkConfig?.packageManager,
            buildCmd: state.frameworkConfig?.buildCommand || state.projectScaffold?.lifecycle?.buildCmd,
            testCmd: state.frameworkConfig?.testCommand || state.projectScaffold?.lifecycle?.testCmd,
            coverageCmd: state.projectScaffold?.lifecycle?.coverageCmd,
          },
        ]

  const workspacePath = state.workspacePath || getActiveWorkspacePath() || ''
  const authContext: McpAuthConnectContext = {
    agentId: state.sessionId ? `localloop-session-${state.sessionId}` : 'localloop-qa-builder',
    agentName: 'LocalLoop (QA_Tester_Builder)',
    workspace: workspacePath,
    sessionId: state.sessionId ? String(state.sessionId) : undefined,
  }
  const mcpReport = qaBuilderRunnerOverride
    ? null
    : await RuntimeSkillLoader.syncMcpCapabilities({ authContext }).catch(() => null)
  const cliTool = mcpReport ? findCliExecutionTool(mcpReport) : null
  const tetherReady = Boolean(mcpReport && isTetherAvailable(mcpReport) && cliTool)

  // Activar el bucle iterativo de auto-reparación por sub-agentes en ejecución real con Tether/LLM vivo
  // o en pruebas unitarias que inyectan `setSubagentRunnerOverride`.
  const canRunSubagentRepairs =
    hasSubagentRunnerOverride() || (tetherReady && !qaBuilderRunnerOverride && getRequireLiveLlm())

  const projectReports: QaProjectBuildReport[] = []
  let anyUsedTether = false
  let anyStagnated = false
  let anyNeedsPhase5Rca = false
  let totalRepairIterations = 0

  for (const project of projects) {
    const rootPrefix = project.rootDir && project.rootDir !== '.' ? `${project.rootDir.replace(/\/$/, '')}/` : ''
    const projectFiles =
      projects.length === 1
        ? [...allFiles]
        : allFiles.filter(
            (f) =>
              (rootPrefix && f.path.startsWith(rootPrefix)) ||
              (project.componentIds || []).some((cid) =>
                (updatedComponentsGraph[cid]?.files || []).some((cf) => cf.path === f.path),
              ),
          )
    const effectiveProjectFiles = projectFiles.length > 0 ? projectFiles : [...allFiles]

    const importedPackages = extractPublicImportedPackagesFromFiles(effectiveProjectFiles)
    const declaredDeps = await readDeclaredDependenciesFromManifests(project, state)
    const declaredLower = new Set(Array.from(declaredDeps).map((d) => d.toLowerCase()))
    const missingDeps = importedPackages.filter((pkg) => !declaredLower.has(pkg.toLowerCase()))

    const repairIterations: QaRepairIterationRecord[] = []
    let projectStagnated = false
    let projectNeedsPhase5Rca = false
    const diagnosticsCache = new Map<string, ClassifiedQaDiagnosticsResult | null>()

    // =========================================================================
    // OLEADA PREVIA DE REPLANIFICACIÓN DESDE FASE 5 (Fase 5 -> Fase 3):
    // Cuando Fase 5 detectó múltiples defectos o terminó sin modificar ficheros,
    // despacha determinísticamente 1 sub-agente (`mode: 'fix'`) por fichero antes de build/tests.
    // =========================================================================
    const phase5FileDefects = state.phase5RemediationPlan?.fileDefectsByPath
    if (canRunSubagentRepairs && phase5FileDefects && Object.keys(phase5FileDefects).length > 0) {
      const projectPhase5ErrorsByFile: Record<string, string[]> = {}
      for (const [fp, errs] of Object.entries(phase5FileDefects)) {
        if (!errs || errs.length === 0) continue
        const normFp = normalizePosixDir(fp)
        const belongsToProject =
          projects.length === 1 ||
          (rootPrefix && normFp.startsWith(rootPrefix)) ||
          (project.componentIds || []).some(
            (cid) =>
              (updatedComponentsGraph[cid]?.files || []).some(
                (cf) => normalizePosixDir(cf.path).toLowerCase() === normFp.toLowerCase(),
              ) ||
              (state.technicalSpecArtifacts?.[cid]?.specJson?.files || []).some(
                (sf) => normalizePosixDir(sf.path).toLowerCase() === normFp.toLowerCase(),
              ),
          )
        if (belongsToProject) {
          projectPhase5ErrorsByFile[normFp] = errs
        }
      }
      const replanTargetFiles = Object.keys(projectPhase5ErrorsByFile)
      if (replanTargetFiles.length > 0) {
        trace(
          `[SDLCGraph] Fase 3 ejecutando oleada previa de replanificación Fase 5 sobre ${replanTargetFiles.length} fichero(s): ${replanTargetFiles.join(', ')}`,
        )
        const preBatch = await runPerFileSubagentRepairBatch({
          state,
          project,
          stage: 'phase5_replan',
          iteration: 0,
          errorsByFile: projectPhase5ErrorsByFile,
          effectiveProjectFiles,
          componentsGraph: updatedComponentsGraph,
          extraInstructions: state.phase5RemediationPlan?.reason,
        })
        totalRepairIterations++
        if (preBatch.repairedFiles.length > 0) {
          syncRepairedFilesIntoState(
            preBatch.repairedFiles,
            updatedComponentsGraph,
            updatedDigests,
            effectiveProjectFiles,
            state,
          )
        }
        const totalDefectsBefore = Object.values(projectPhase5ErrorsByFile).reduce(
          (sum, list) => sum + list.length,
          0,
        )
        repairIterations.push({
          iteration: 0,
          stage: 'phase5_replan',
          errorCountBefore: totalDefectsBefore,
          errorCountAfter: Math.max(0, replanTargetFiles.length - preBatch.repairedFiles.length),
          targetedFiles: preBatch.targetedFiles,
          repairedFiles: preBatch.repairedFiles.map((f) => f.path),
          outcome: preBatch.repairedFiles.length > 0 ? 'improved' : 'stagnated',
        })
      }
    }

    // =========================================================================
    // RUTA A: Runner inyectado para pruebas deterministas (`qaBuilderRunnerOverride`)
    // =========================================================================
    if (qaBuilderRunnerOverride) {
      let res = await qaBuilderRunnerOverride({
        state: { ...state, componentsGraph: updatedComponentsGraph },
        project,
        projectFiles: effectiveProjectFiles,
        missingDependencies: missingDeps,
      })
      if (res.usedTether) anyUsedTether = true

      if (canRunSubagentRepairs && (!res.buildOk || !res.testsOk)) {
        let nonImprovingStreak = 0
        for (let iter = 1; iter <= MAX_QA_REPAIR_ITERATIONS; iter++) {
          const stage: 'build' | 'tests' = !res.buildOk ? 'build' : 'tests'
          const stageOutput = stage === 'build' ? res.buildOutput : res.testOutput
          const knownPaths = effectiveProjectFiles.map((f) => f.path)
          const parsedBefore = parseBuildAndTestErrorsByFile({
            stage,
            output: stageOutput,
            knownPaths,
            projectRootDir: project.rootDir,
          })
          const beforeCount =
            stage === 'tests' && typeof res.testsFailed === 'number' && res.testsFailed > 0
              ? res.testsFailed
              : Math.max(1, parsedBefore.totalErrorCount)

          const classifiedBefore = await classifyBuildDiagnostics({
            sessionId: state.sessionId,
            stage,
            output: stageOutput,
            knownPaths,
            projectRootDir: project.rootDir,
            cache: diagnosticsCache,
          })
          const wave = selectDeterministicRepairWave({
            stage,
            parsed: parsedBefore,
            classified: classifiedBefore,
            beforeCount,
          })

          if (wave.escalateToPhase5) {
            repairIterations.push({
              iteration: iter,
              stage,
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: beforeCount,
              targetedFiles: Object.keys(wave.escalatedErrorsByFile || {}),
              repairedFiles: [],
              outcome: 'escalated_to_phase5',
            })
            projectNeedsPhase5Rca = true
            break
          }

          const targetFiles = Object.keys(wave.errorsByFile)
          if (targetFiles.length === 0) {
            repairIterations.push({
              iteration: iter,
              stage,
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: beforeCount,
              targetedFiles: [],
              repairedFiles: [],
              outcome: 'no_file_errors',
            })
            projectStagnated = true
            break
          }

          const batch = await runPerFileSubagentRepairBatch({
            state,
            project,
            stage,
            iteration: iter,
            errorsByFile: wave.errorsByFile,
            effectiveProjectFiles,
            componentsGraph: updatedComponentsGraph,
            errorCategory: wave.waveCategory,
          })
          totalRepairIterations++

          if (batch.repairedFiles.length === 0) {
            repairIterations.push({
              iteration: iter,
              stage,
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: beforeCount,
              targetedFiles: batch.targetedFiles,
              repairedFiles: [],
              outcome: 'stagnated',
            })
            projectStagnated = true
            break
          }

          syncRepairedFilesIntoState(
            batch.repairedFiles,
            updatedComponentsGraph,
            updatedDigests,
            effectiveProjectFiles,
            state,
          )

          const nextRes = await qaBuilderRunnerOverride({
            state: { ...state, componentsGraph: updatedComponentsGraph },
            project,
            projectFiles: effectiveProjectFiles,
            missingDependencies: [],
          })
          res = {
            ...nextRes,
            installedDependencies: Array.from(
              new Set([...(res.installedDependencies || []), ...(nextRes.installedDependencies || [])]),
            ),
            modifiedManifests: Array.from(
              new Set([...(res.modifiedManifests || []), ...(nextRes.modifiedManifests || [])]),
            ),
          }

          const stageNowPassed = stage === 'build' ? res.buildOk : res.testsOk
          if (stageNowPassed) {
            repairIterations.push({
              iteration: iter,
              stage,
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: 0,
              targetedFiles: batch.targetedFiles,
              repairedFiles: batch.repairedFiles.map((f) => f.path),
              outcome: 'resolved',
            })
            nonImprovingStreak = 0
            if (res.buildOk && res.testsOk) break
            continue
          }

          const nextStageOutput = stage === 'build' ? res.buildOutput : res.testOutput
          const nextKnownPaths = effectiveProjectFiles.map((f) => f.path)
          const parsedAfter = parseBuildAndTestErrorsByFile({
            stage,
            output: nextStageOutput,
            knownPaths: nextKnownPaths,
            projectRootDir: project.rootDir,
          })
          const classifiedAfter = await classifyBuildDiagnostics({
            sessionId: state.sessionId,
            stage,
            output: nextStageOutput,
            knownPaths: nextKnownPaths,
            projectRootDir: project.rootDir,
            cache: diagnosticsCache,
          })
          const afterCount =
            stage === 'tests' && typeof res.testsFailed === 'number' && res.testsFailed > 0
              ? res.testsFailed
              : Math.max(1, parsedAfter.totalErrorCount)

          if (didWaveImprove({ wave, beforeCount, afterCount, classifiedAfter })) {
            repairIterations.push({
              iteration: iter,
              stage,
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: afterCount,
              targetedFiles: batch.targetedFiles,
              repairedFiles: batch.repairedFiles.map((f) => f.path),
              outcome: 'improved',
            })
            nonImprovingStreak = 0
          } else if (parsedAfter.errorSignature !== parsedBefore.errorSignature && nonImprovingStreak === 0) {
            repairIterations.push({
              iteration: iter,
              stage,
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: afterCount,
              targetedFiles: batch.targetedFiles,
              repairedFiles: batch.repairedFiles.map((f) => f.path),
              outcome: 'grace_retry',
            })
            nonImprovingStreak = 1
          } else {
            repairIterations.push({
              iteration: iter,
              stage,
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: afterCount,
              targetedFiles: batch.targetedFiles,
              repairedFiles: batch.repairedFiles.map((f) => f.path),
              outcome: 'stagnated',
            })
            projectStagnated = true
            break
          }
        }
        if ((!res.buildOk || !res.testsOk) && !projectStagnated && !projectNeedsPhase5Rca) {
          projectStagnated = true
        }
      }

      if (projectStagnated) anyStagnated = true
      if (projectNeedsPhase5Rca) anyNeedsPhase5Rca = true

      const knownPaths = effectiveProjectFiles.map((f) => f.path)
      const combinedOut = `${res.buildOutput || ''}\n${res.testOutput || ''}`
      const finalParsed = parseBuildAndTestErrorsByFile({
        stage: !res.buildOk ? 'build' : 'tests',
        output: !res.buildOk ? res.buildOutput : res.testOutput,
        knownPaths,
        projectRootDir: project.rootDir,
      })
      const implicated =
        res.implicatedPaths && res.implicatedPaths.length > 0 && repairIterations.length === 0
          ? res.implicatedPaths
          : !res.buildOk || !res.testsOk
            ? Array.from(
                new Set([
                  ...Object.keys(finalParsed.errorsByFile),
                  ...extractImplicatedPathsFromOutput(combinedOut, knownPaths, rootPrefix),
                ]),
              )
            : []
      const errors =
        res.errors && res.errors.length > 0 && repairIterations.length === 0
          ? res.errors
          : [
              ...(!res.buildOk ? [`Error de build (${res.buildCommand || 'build'}): ${stripAnsiCodes(res.buildOutput).slice(0, 800)}`] : []),
              ...(!res.testsOk ? [`Fallos en pruebas unitarias (${res.testCommand || 'test'}): ${stripAnsiCodes(res.testOutput).slice(0, 800)}`] : []),
            ]

      projectReports.push({
        projectId: project.projectId,
        projectName: project.name,
        projectRootDir: project.rootDir || '.',
        installedDependencies: res.installedDependencies || [],
        modifiedManifests: res.modifiedManifests || [],
        buildCommand: res.buildCommand,
        buildOk: res.buildOk,
        buildOutputSummary: (stripAnsiCodes(res.buildOutput) || (res.buildOk ? 'Compilación limpia sin errores.' : 'Build fallido.')).slice(0, 600),
        testCommand: res.testCommand,
        testsOk: res.testsOk,
        testsTotal: res.testsTotal ?? finalParsed.testsTotal,
        testsPassed: res.testsPassed ?? finalParsed.testsPassed,
        testsFailed: res.testsFailed ?? finalParsed.testsFailed,
        testOutputSummary: (stripAnsiCodes(res.testOutput) || (res.testsOk ? 'Todas las pruebas unitarias superadas.' : 'Pruebas unitarias fallidas.')).slice(0, 600),
        coveragePercent: res.coveragePercent,
        coverageOk: res.coverageOk,
        implicatedPaths: implicated,
        errors,
        errorsByFile: Object.keys(finalParsed.errorsByFile).length > 0 ? finalParsed.errorsByFile : undefined,
        repairIterations: repairIterations.length > 0 ? repairIterations : undefined,
        stagnated: projectStagnated || undefined,
      })
      continue
    }

    // =========================================================================
    // RUTA B: Ejecución real en host vía Tether CLI (con `shell: interp` alineado)
    // =========================================================================
    const installedDependencies: string[] = []
    const modifiedManifests: string[] = []
    const buildCmd = resolveDefaultBuildCommand(project, state)
    const testCmd = resolveDefaultTestCommand(project, state)

    if (tetherReady && cliTool) {
      anyUsedTether = true
      const interp: ShellInterpreter = project.interpreter || detectHostInterpreter()
      const projectAuthContext: McpAuthConnectContext = {
        ...authContext,
        shell: interp,
      }

      // 1. Resolver e instalar dependencias estándar faltantes en archivos de compilación/manifiestos vía Tether
      const depInstall = buildInstallDependencyCommand(project, missingDeps)
      if (depInstall && missingDeps.length > 0) {
        const policy = evaluateFileWritePolicy({
          roleId: 'QA_Tester_Builder',
          sdlcPhase: '3_COMPONENT_CONSTRUCTION',
          path: depInstall.manifestPath,
        })
        if (policy.allowed) {
          const wrappedInstall = wrapCommandInProjectDir(project.rootDir || '.', depInstall.command, interp)
          const installExec = await executeCliViaMcp(wrappedInstall, projectAuthContext, cliTool).catch((err) => ({
            ok: false,
            output: err instanceof Error ? err.message : String(err),
            exitCode: 1,
          }))
          if (installExec.ok) {
            installedDependencies.push(...missingDeps)
            modifiedManifests.push(depInstall.manifestPath)
            if (depInstall.manifestPath.toLowerCase().endsWith('requirements.txt')) {
              await appendPythonRequirementsIfAllowed(depInstall.manifestPath, missingDeps).catch(() => false)
            }
          }
        }
      }

      const runBuildCmd = async () => {
        const wrappedBuild = wrapCommandInProjectDir(project.rootDir || '.', buildCmd, interp)
        return executeCliViaMcp(wrappedBuild, projectAuthContext, cliTool).catch((err) => ({
          ok: false,
          output: err instanceof Error ? err.message : String(err),
          exitCode: 1,
        }))
      }

      const runTestCmd = async () => {
        const wrappedTest = wrapCommandInProjectDir(project.rootDir || '.', testCmd, interp)
        return executeCliViaMcp(wrappedTest, projectAuthContext, cliTool).catch((err) => ({
          ok: false,
          output: err instanceof Error ? err.message : String(err),
          exitCode: 1,
        }))
      }

      // 2. Etapa BUILD + bucle iterativo de auto-reparación por fichero (mientras bajen los errores)
      let buildExec = await runBuildCmd()
      let iterCounter = 0

      if (!buildExec.ok && canRunSubagentRepairs) {
        let nonImprovingStreak = 0
        while (!buildExec.ok && iterCounter < MAX_QA_REPAIR_ITERATIONS) {
          iterCounter++
          const knownPaths = effectiveProjectFiles.map((f) => f.path)
          const parsedBefore = parseBuildAndTestErrorsByFile({
            stage: 'build',
            output: buildExec.output || '',
            knownPaths,
            projectRootDir: project.rootDir,
          })
          const beforeCount = Math.max(1, parsedBefore.totalErrorCount)
          const classifiedBefore = await classifyBuildDiagnostics({
            sessionId: state.sessionId,
            stage: 'build',
            output: buildExec.output || '',
            knownPaths,
            projectRootDir: project.rootDir,
            cache: diagnosticsCache,
          })
          const wave = selectDeterministicRepairWave({
            stage: 'build',
            parsed: parsedBefore,
            classified: classifiedBefore,
            beforeCount,
          })

          if (wave.escalateToPhase5) {
            repairIterations.push({
              iteration: iterCounter,
              stage: 'build',
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: beforeCount,
              targetedFiles: Object.keys(wave.escalatedErrorsByFile || {}),
              repairedFiles: [],
              outcome: 'escalated_to_phase5',
            })
            projectNeedsPhase5Rca = true
            break
          }

          const targetFiles = Object.keys(wave.errorsByFile)

          if (targetFiles.length === 0) {
            repairIterations.push({
              iteration: iterCounter,
              stage: 'build',
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: beforeCount,
              targetedFiles: [],
              repairedFiles: [],
              outcome: 'no_file_errors',
            })
            projectStagnated = true
            break
          }

          trace('sdlc.phase3.repair_iteration.start', {
            projectId: project.projectId,
            stage: 'build',
            errorCategory: wave.waveCategory,
            iteration: iterCounter,
            errorCountBefore: beforeCount,
            targetedFiles: targetFiles,
          })

          const batch = await runPerFileSubagentRepairBatch({
            state,
            project,
            stage: 'build',
            iteration: iterCounter,
            errorsByFile: wave.errorsByFile,
            effectiveProjectFiles,
            componentsGraph: updatedComponentsGraph,
            errorCategory: wave.waveCategory,
          })
          totalRepairIterations++

          if (batch.repairedFiles.length === 0) {
            repairIterations.push({
              iteration: iterCounter,
              stage: 'build',
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: beforeCount,
              targetedFiles: batch.targetedFiles,
              repairedFiles: [],
              outcome: 'stagnated',
            })
            projectStagnated = true
            break
          }

          syncRepairedFilesIntoState(
            batch.repairedFiles,
            updatedComponentsGraph,
            updatedDigests,
            effectiveProjectFiles,
            state,
          )

          buildExec = await runBuildCmd()
          if (buildExec.ok) {
            repairIterations.push({
              iteration: iterCounter,
              stage: 'build',
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: 0,
              targetedFiles: batch.targetedFiles,
              repairedFiles: batch.repairedFiles.map((f) => f.path),
              outcome: 'resolved',
            })
            break
          }

          const nextKnownPaths = effectiveProjectFiles.map((f) => f.path)
          const parsedAfter = parseBuildAndTestErrorsByFile({
            stage: 'build',
            output: buildExec.output || '',
            knownPaths: nextKnownPaths,
            projectRootDir: project.rootDir,
          })
          const classifiedAfter = await classifyBuildDiagnostics({
            sessionId: state.sessionId,
            stage: 'build',
            output: buildExec.output || '',
            knownPaths: nextKnownPaths,
            projectRootDir: project.rootDir,
            cache: diagnosticsCache,
          })
          const afterCount = Math.max(1, parsedAfter.totalErrorCount)

          if (didWaveImprove({ wave, beforeCount, afterCount, classifiedAfter })) {
            repairIterations.push({
              iteration: iterCounter,
              stage: 'build',
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: afterCount,
              targetedFiles: batch.targetedFiles,
              repairedFiles: batch.repairedFiles.map((f) => f.path),
              outcome: 'improved',
            })
            nonImprovingStreak = 0
          } else if (parsedAfter.errorSignature !== parsedBefore.errorSignature && nonImprovingStreak === 0) {
            repairIterations.push({
              iteration: iterCounter,
              stage: 'build',
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: afterCount,
              targetedFiles: batch.targetedFiles,
              repairedFiles: batch.repairedFiles.map((f) => f.path),
              outcome: 'grace_retry',
            })
            nonImprovingStreak = 1
          } else {
            repairIterations.push({
              iteration: iterCounter,
              stage: 'build',
              errorCategory: wave.waveCategory,
              errorCountBefore: beforeCount,
              errorCountAfter: afterCount,
              targetedFiles: batch.targetedFiles,
              repairedFiles: batch.repairedFiles.map((f) => f.path),
              outcome: 'stagnated',
            })
            projectStagnated = true
            break
          }
        }
        if (!buildExec.ok && !projectStagnated && !projectNeedsPhase5Rca) {
          projectStagnated = true
        }
      }

      // 3. Etapa TESTS UNITARIOS + bucle iterativo de auto-reparación (solo si build pasó)
      let testOk = false
      let testOutput = ''
      let coveragePercent: number | undefined
      let testsTotal: number | undefined
      let testsPassed: number | undefined
      let testsFailed: number | undefined

      if (buildExec.ok) {
        let testExec = await runTestCmd()
        testOk = Boolean(testExec.ok)
        testOutput = testExec.output || ''

        if (!testOk && canRunSubagentRepairs) {
          let nonImprovingStreak = 0
          while (!testOk && iterCounter < MAX_QA_REPAIR_ITERATIONS) {
            iterCounter++
            const parsedBefore = parseBuildAndTestErrorsByFile({
              stage: 'tests',
              output: testOutput,
              knownPaths: effectiveProjectFiles.map((f) => f.path),
              projectRootDir: project.rootDir,
            })
            const beforeCount = Math.max(1, parsedBefore.totalErrorCount)
            const targetFiles = Object.keys(parsedBefore.errorsByFile)

            if (targetFiles.length === 0) {
              repairIterations.push({
                iteration: iterCounter,
                stage: 'tests',
                errorCountBefore: beforeCount,
                errorCountAfter: beforeCount,
                targetedFiles: [],
                repairedFiles: [],
                outcome: 'no_file_errors',
              })
              projectStagnated = true
              break
            }

            trace('sdlc.phase3.repair_iteration.start', {
              projectId: project.projectId,
              stage: 'tests',
              iteration: iterCounter,
              errorCountBefore: beforeCount,
              targetedFiles: targetFiles,
            })

            const batch = await runPerFileSubagentRepairBatch({
              state,
              project,
              stage: 'tests',
              iteration: iterCounter,
              errorsByFile: parsedBefore.errorsByFile,
              effectiveProjectFiles,
              componentsGraph: updatedComponentsGraph,
            })
            totalRepairIterations++

            if (batch.repairedFiles.length === 0) {
              repairIterations.push({
                iteration: iterCounter,
                stage: 'tests',
                errorCountBefore: beforeCount,
                errorCountAfter: beforeCount,
                targetedFiles: batch.targetedFiles,
                repairedFiles: [],
                outcome: 'stagnated',
              })
              projectStagnated = true
              break
            }

            syncRepairedFilesIntoState(
              batch.repairedFiles,
              updatedComponentsGraph,
              updatedDigests,
              effectiveProjectFiles,
              state,
            )

            // Si la reparación tocó código fuente, reconfirmar que el build sigue verde antes de re-ejecutar tests
            const touchedSource = batch.repairedFiles.some((f) => !isTestFilePath(f.path, project.testDirectory))
            if (touchedSource) {
              buildExec = await runBuildCmd()
              if (!buildExec.ok) {
                repairIterations.push({
                  iteration: iterCounter,
                  stage: 'build',
                  errorCountBefore: 0,
                  errorCountAfter: Math.max(
                    1,
                    parseBuildAndTestErrorsByFile({
                      stage: 'build',
                      output: buildExec.output || '',
                      knownPaths: effectiveProjectFiles.map((f) => f.path),
                      projectRootDir: project.rootDir,
                    }).totalErrorCount,
                  ),
                  targetedFiles: batch.targetedFiles,
                  repairedFiles: batch.repairedFiles.map((f) => f.path),
                  outcome: 'stagnated',
                })
                projectStagnated = true
                break
              }
            }

            testExec = await runTestCmd()
            testOk = Boolean(testExec.ok)
            testOutput = testExec.output || ''

            if (testOk) {
              repairIterations.push({
                iteration: iterCounter,
                stage: 'tests',
                errorCountBefore: beforeCount,
                errorCountAfter: 0,
                targetedFiles: batch.targetedFiles,
                repairedFiles: batch.repairedFiles.map((f) => f.path),
                outcome: 'resolved',
              })
              break
            }

            const parsedAfter = parseBuildAndTestErrorsByFile({
              stage: 'tests',
              output: testOutput,
              knownPaths: effectiveProjectFiles.map((f) => f.path),
              projectRootDir: project.rootDir,
            })
            const afterCount = Math.max(1, parsedAfter.totalErrorCount)

            if (afterCount < beforeCount) {
              repairIterations.push({
                iteration: iterCounter,
                stage: 'tests',
                errorCountBefore: beforeCount,
                errorCountAfter: afterCount,
                targetedFiles: batch.targetedFiles,
                repairedFiles: batch.repairedFiles.map((f) => f.path),
                outcome: 'improved',
              })
              nonImprovingStreak = 0
            } else if (parsedAfter.errorSignature !== parsedBefore.errorSignature && nonImprovingStreak === 0) {
              repairIterations.push({
                iteration: iterCounter,
                stage: 'tests',
                errorCountBefore: beforeCount,
                errorCountAfter: afterCount,
                targetedFiles: batch.targetedFiles,
                repairedFiles: batch.repairedFiles.map((f) => f.path),
                outcome: 'grace_retry',
              })
              nonImprovingStreak = 1
            } else {
              repairIterations.push({
                iteration: iterCounter,
                stage: 'tests',
                errorCountBefore: beforeCount,
                errorCountAfter: afterCount,
                targetedFiles: batch.targetedFiles,
                repairedFiles: batch.repairedFiles.map((f) => f.path),
                outcome: 'stagnated',
              })
              projectStagnated = true
              break
            }
          }
          if (!testOk && !projectStagnated) {
            projectStagnated = true
          }
        }

        const parsedCov = parseCoverageOutput(testOutput)
        if (parsedCov.length > 0) {
          coveragePercent = parsedCov.reduce((acc, c) => acc + c.linePercent, 0) / parsedCov.length
        }
        const parsedTestsMetrics = parseBuildAndTestErrorsByFile({
          stage: 'tests',
          output: testOutput,
          knownPaths: effectiveProjectFiles.map((f) => f.path),
          projectRootDir: project.rootDir,
        })
        testsTotal = parsedTestsMetrics.testsTotal
        testsPassed = parsedTestsMetrics.testsPassed
        testsFailed = parsedTestsMetrics.testsFailed
      } else {
        testOutput = 'Pruebas unitarias omitidas hasta resolver los errores de compilación del build.'
      }

      if (projectStagnated) anyStagnated = true
      if (projectNeedsPhase5Rca) anyNeedsPhase5Rca = true

      const knownPaths = effectiveProjectFiles.map((f) => f.path)
      const finalParsed = parseBuildAndTestErrorsByFile({
        stage: !buildExec.ok ? 'build' : 'tests',
        output: !buildExec.ok ? buildExec.output || '' : testOutput,
        knownPaths,
        projectRootDir: project.rootDir,
      })
      const implicated =
        !buildExec.ok || !testOk
          ? Array.from(
              new Set([
                ...Object.keys(finalParsed.errorsByFile),
                ...extractImplicatedPathsFromOutput(`${buildExec.output || ''}\n${testOutput}`, knownPaths, rootPrefix),
              ]),
            )
          : []
      const errors: string[] = []
      if (!buildExec.ok) {
        errors.push(`Error de build (${buildCmd}): ${(stripAnsiCodes(buildExec.output || '') || 'exit code != 0').slice(0, 800)}`)
      }
      if (buildExec.ok && !testOk) {
        errors.push(`Error en pruebas unitarias (${testCmd}): ${(stripAnsiCodes(testOutput) || 'exit code != 0').slice(0, 800)}`)
      }

      projectReports.push({
        projectId: project.projectId,
        projectName: project.name,
        projectRootDir: project.rootDir || '.',
        installedDependencies,
        modifiedManifests,
        buildCommand: buildCmd,
        buildOk: Boolean(buildExec.ok),
        buildOutputSummary: (stripAnsiCodes(buildExec.output || '') || (buildExec.ok ? 'Build limpio superado.' : 'Build fallido.')).slice(0, 600),
        testCommand: testCmd,
        testsOk: testOk,
        testsTotal,
        testsPassed,
        testsFailed,
        testOutputSummary: (stripAnsiCodes(testOutput) || (testOk ? 'Pruebas unitarias superadas.' : 'Pruebas fallidas.')).slice(0, 600),
        coveragePercent,
        coverageOk: typeof coveragePercent === 'number' ? coveragePercent >= 75 : testOk,
        implicatedPaths: implicated,
        errors,
        errorsByFile: Object.keys(finalParsed.errorsByFile).length > 0 ? finalParsed.errorsByFile : undefined,
        repairIterations: repairIterations.length > 0 ? repairIterations : undefined,
        stagnated: projectStagnated || undefined,
      })
    } else {
      // =======================================================================
      // RUTA C: Modo offline / sin Tether (auditoría estática de integración)
      // =======================================================================
      const staticAudit = await runStaticCrossComponentIntegrationAudit({
        ...state,
        componentsGraph: updatedComponentsGraph,
      })
      const buildOk = staticAudit.ok
      const testsOk = staticAudit.ok
      const implicated = staticAudit.issues.map((i) => i.sourceFile).filter(Boolean)
      const errors = staticAudit.issues.map((i) => `[${i.sourceFile}] ${i.message}`)

      projectReports.push({
        projectId: project.projectId,
        projectName: project.name,
        projectRootDir: project.rootDir || '.',
        installedDependencies: [],
        modifiedManifests: [],
        buildCommand: buildCmd,
        buildOk,
        buildOutputSummary: buildOk
          ? 'Auditoría estática de compilación e integración limpia (sin Tether activo).'
          : `Auditoría estática detectó ${staticAudit.issues.length} problema(s) de integración.`,
        testCommand: testCmd,
        testsOk,
        testOutputSummary: testsOk
          ? 'Verificación estática de suite unitaria superada (sin Tether activo).'
          : `Pruebas bloqueadas por ${staticAudit.issues.length} error(es) de integración.`,
        implicatedPaths: Array.from(new Set(implicated)),
        errors,
      })
    }
  }

  const allPassed = projectReports.length > 0 && projectReports.every((p) => p.buildOk && p.testsOk)
  const allImplicatedPaths = Array.from(new Set(projectReports.flatMap((p) => p.implicatedPaths)))
  const allErrors = projectReports.flatMap((p) => p.errors)
  const reportFilePath = resolveLocalloopDocPath(
    `doc/fase-3-qa-build/qa-report-ciclo-${cycleNumber}.md`,
    projects.length === 1 && projects[0].rootDir !== '.' ? projects[0].rootDir : undefined,
  )

  const report: QaBuildReport = {
    passed: allPassed,
    cycleNumber,
    executedAt: new Date().toISOString(),
    usedTether: anyUsedTether,
    reportFilePath,
    summaryMarkdown: '',
    projects: projectReports,
    allImplicatedPaths,
    allErrors,
    repairIterationsCount: totalRepairIterations,
    stagnated: !allPassed && anyStagnated,
  }
  report.summaryMarkdown = formatQaBuildReportMarkdown(report)

  try {
    await writeWorkspaceFileDirect(reportFilePath, report.summaryMarkdown)
  } catch (wErr) {
    trace(`[SDLCGraph] Aviso guardando informe QA & Build (${reportFilePath}): ${wErr}`)
  }

  // Trazabilidad estandarizada en disco para Fase 3 (`.debug.md` + snapshot `.json`)
  const traceProjectRoot = resolveDefaultTraceProjectRoot(state)
  await appendPhaseDebugEntry({
    phaseDir: 'doc/fase-3-qa-build/debug',
    baseFileName: 'qa-builder-fase-3',
    documentTitle: 'Diagnóstico y Trazabilidad en Vivo Fase 3 — QA Tester & Builder',
    documentMetaLines: [
      `- **Proyectos evaluados (${projects.length}):** ${projects.map((p) => `\`${p.projectId}\``).join(', ')}`,
    ],
    sectionHeading: `Ciclo #${cycleNumber} — ${allPassed ? '✅ APROBADO' : anyStagnated ? '🛑 ESTANCADO (HITL)' : '❌ ERRORES'}`,
    lines: [
      `- **Modo de ejecución:** ${anyUsedTether ? 'Tether CLI' : 'Sandbox / Auditoría Estática'}`,
      `- **Informe consolidado:** \`${reportFilePath}\``,
      `- **Iteraciones de auto-reparación:** ${totalRepairIterations}`,
      ...projectReports.flatMap((pr) => [
        `- **Proyecto \`${pr.projectName}\`:** build=${pr.buildOk ? '✅' : '❌'} (\`${pr.buildCommand || 'N/A'}\`) · tests=${pr.testsOk ? '✅' : '❌'} (\`${pr.testCommand || 'N/A'}\`)${typeof pr.coveragePercent === 'number' ? ` · cobertura=${pr.coveragePercent.toFixed(1)}%` : ''}`,
        ...(pr.installedDependencies.length > 0
          ? [`  - Dependencias instaladas: ${pr.installedDependencies.map((d) => `\`${d}\``).join(', ')}`]
          : []),
        ...(pr.repairIterations || []).map(
          (it) =>
            `  - Iter #${it.iteration} [${it.stage}${it.errorCategory ? `:${it.errorCategory}` : ''}]: ${it.errorCountBefore} → ${it.errorCountAfter} (${it.outcome}) · ficheros: ${it.targetedFiles.map((f) => `\`${f}\``).join(', ') || 'N/A'}`,
        ),
        ...(pr.errors.length > 0
          ? pr.errors.slice(0, 5).map((e) => `  - Error: ${e.slice(0, 260)}`)
          : []),
      ]),
    ],
    projectRootDir: traceProjectRoot,
    jsonFileName: `fase-3-ciclo-${cycleNumber}.json`,
    jsonPayload: {
      cycleNumber,
      executedAt: report.executedAt,
      passed: allPassed,
      stagnated: report.stagnated,
      usedTether: anyUsedTether,
      reportFilePath,
      repairIterationsCount: totalRepairIterations,
      allImplicatedPaths,
      allErrors,
      projects: projectReports,
    },
  })

  // Sincronizar evidencias unitarias agregadas por componente para trazabilidad en Fase 4 y Fase 6
  const updatedUnitEvidences: Record<string, AtomicTestEvidence> = { ...(state.unitEvidences || {}) }
  for (const comp of Object.values(updatedComponentsGraph)) {
    const compFilePaths = new Set((comp.files || []).map((f) => normalizePosixDir(f.path).toLowerCase()))
    const compHasError =
      !allPassed &&
      allImplicatedPaths.some((ip) => compFilePaths.has(normalizePosixDir(ip).toLowerCase()))
    updatedUnitEvidences[comp.id] = {
      ejecutada: true,
      exito: allPassed || !compHasError,
      modo: anyUsedTether ? 'tether_cli' : 'js_sandbox',
      resumen: allPassed
        ? `Fase 3 QA & Builder (ciclo #${cycleNumber}): build limpio y pruebas superadas.`
        : compHasError
          ? `Fase 3 QA & Builder (ciclo #${cycleNumber}): errores detectados.`
          : `Fase 3 QA & Builder (ciclo #${cycleNumber}): sin errores directos en este componente.`,
      logs: allPassed
        ? [`Fase 3 QA & Builder (ciclo #${cycleNumber}): build limpio y pruebas unitarias superadas.`]
        : allErrors.slice(0, 5),
      error: !allPassed && compHasError ? allErrors[0] : undefined,
    }
  }

  // Fase 3 NUNCA deriva a Fase 5 ni reabre diseños de Fase 2.1:
  // si el bucle iterativo de Fase 3 se estancó o agotó sus iteraciones contra el `.spec.json` cerrado,
  // escala limpiamente a HITL de resolución manual (`pendingManualResolutionHitl`).
  const shouldEscalateDirectlyToHitl =
    !allPassed && (anyStagnated || anyNeedsPhase5Rca || canRunSubagentRepairs)

  if (shouldEscalateDirectlyToHitl) {
    const repairHistorySummary = projectReports.flatMap((p) =>
      (p.repairIterations || []).map(
        (it) =>
          `[${p.projectName}] Iteración #${it.iteration} (${it.stage}): ${it.errorCountBefore} → ${it.errorCountAfter} error(es) [${it.outcome}]`,
      ),
    )
    const pendingManual: PendingManualResolutionHitl = {
      sourcePhase: '3_COMPONENT_CONSTRUCTION',
      reason:
        totalRepairIterations > 0
          ? `El bucle iterativo de Fase 3 ejecutó ${totalRepairIterations} iteración(es) de sub-agentes y se detuvo porque el número de errores dejó de reducirse.`
          : 'Se detectaron errores globales/de entorno en Fase 3 que no son atribuibles a ficheros de código fuente individuales.',
      cyclesExhausted: totalRepairIterations,
      maxCycles: MAX_QA_REPAIR_ITERATIONS,
      reportSummary: report.summaryMarkdown,
      implicatedPaths: allImplicatedPaths,
      errors: allErrors,
      repairHistorySummary,
      createdAt: new Date().toISOString(),
    }

    const hitlPromptMd =
      `${report.summaryMarkdown}\n\n---\n` +
      `### 🛠️ Fase 3: Intervención Manual Requerida (HITL — Resolución de Errores)\n\n` +
      `${pendingManual.reason}\n\n` +
      `Por favor, **resuelve manualmente los errores indicados en tu workspace** (o aporta instrucciones concretas) y pulsa **Confirmar y Revalidar Fase 3** para volver a ejecutar el build y las pruebas unitarias.`

    const qaHitlMsg = {
      role: 'assistant' as const,
      content: hitlPromptMd,
      thought: `Fase 3 detenida tras ${totalRepairIterations} iteración(es) sin reducción de errores. Escalando a HITL de resolución manual.`,
    }

    if (state.sessionId) {
      await updateSessionMetrics(state.sessionId, {
        currentPhase: '3_COMPONENT_CONSTRUCTION',
        status: SessionStatus.WAITING_APPROVAL,
      }).catch(() => {})
    }

    await emitSDLCProgress(
      state.sessionId,
      qaHitlMsg,
      `Fase 3 QA & Builder: resolución manual requerida (HITL) tras ${totalRepairIterations} iteración(es)`,
      '3_COMPONENT_CONSTRUCTION',
      undefined,
      `Fase 3: QA Tester & Builder — HITL Requerido`,
    )

    if (state.sessionId) {
      try {
        await saveSdlcPhaseArtifact({
          sessionId: state.sessionId,
          phaseName: '3_QA_TESTER_BUILDER',
          artifactTitle: `Informe QA Tester & Builder (HITL) — Ciclo #${cycleNumber}`,
          artifactType: 'qa_build_report',
          payload: report as unknown as Record<string, unknown>,
          tags: ['qa_build', 'stagnated', 'hitl', `cycle:${cycleNumber}`],
        })
      } catch {
        // ignore
      }
    }

    return {
      componentsGraph: updatedComponentsGraph,
      componentInterfaceDigests: updatedDigests,
      qaBuildReport: report,
      unitEvidences: updatedUnitEvidences,
      phase5RemediationPlan: null,
      activeComponentId: null,
      activeSkill: 'QA_Tester_Builder',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      pendingManualResolutionHitl: pendingManual,
      manualResolutionHitlResponse: null,
      messages: [...state.messages, qaHitlMsg],
    }
  }

  const qaMsg = {
    role: 'assistant' as const,
    content: report.summaryMarkdown,
    thought: `Fase 3 (QA Tester & Builder) finalizada — ciclo #${cycleNumber}: ${allPassed ? 'APROBADO' : `${allErrors.length} error(es) detectado(s)`}.`,
  }

  await emitSDLCProgress(
    state.sessionId,
    qaMsg,
    allPassed
      ? `Fase 3 QA & Builder (ciclo #${cycleNumber}): build limpio y pruebas superadas`
      : `Fase 3 QA & Builder (ciclo #${cycleNumber}): ${allErrors.length} error(es) reportados a Fase 4`,
    '3_COMPONENT_CONSTRUCTION',
    undefined,
    `Fase 3: QA Tester & Builder (Ciclo #${cycleNumber})`,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '3_QA_TESTER_BUILDER',
        artifactTitle: `Informe QA Tester & Builder — Ciclo #${cycleNumber}`,
        artifactType: 'qa_build_report',
        payload: report as unknown as Record<string, unknown>,
        tags: ['qa_build', allPassed ? 'passed' : 'failed', `cycle:${cycleNumber}`],
      })
    } catch {
      // ignore
    }
  }

  return {
    componentsGraph: updatedComponentsGraph,
    componentInterfaceDigests: updatedDigests,
    qaBuildReport: report,
    unitEvidences: updatedUnitEvidences,
    phase5RemediationPlan: null,
    activeComponentId: null,
    activeSkill: 'E2EAutomation_Runner',
    currentPhase: '4_E2E_BUSINESS_AUDIT',
    pendingManualResolutionHitl: null,
    manualResolutionHitlResponse: null,
    messages: [...state.messages, qaMsg],
  }
}
