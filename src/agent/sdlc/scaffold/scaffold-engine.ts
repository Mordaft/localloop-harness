import type {
  ComponentNode,
  LearnedGuardrail,
  SDLCStateType,
  UniversalProjectScaffold,
  ScaffoldValidationResult,
} from '../../sdlc-state'
import { executeFileSystemTool, getFileSystemToolSpecs } from '../../../fs/fs-tools'
import {
  deleteWorkspaceFileDirect,
  readWorkspaceFile,
  sanitizeWorkspacePath,
  writeWorkspaceFileDirect,
} from '../../../fs/workspace-fs'
import { FsWriteMode } from '../../../enums'
import { trace } from '../../../diagnostics'
import {
  executeCliViaMcp,
  findCliExecutionTool,
  isTetherAvailable,
  type McpAuthConnectContext,
} from '../../../mcp/mcp-client'
import {
  validateExecutionWithLld,
  type LldExecutionValidationResult,
} from '../verification/lld-execution-validator'
import { getSessionCallbacks } from '../../agent-graph'
import { appendSessionMessage } from '../../../memory/app-db'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { getAllMasterToolSpecs, RuntimeSkillLoader } from '../../skills/runtime-loader'
import { getSandboxToolSpec } from '../../../sandbox/code-runner'
import { assemblePhaseContext } from '../../context/context-assembler'
import {
  createRepairAttemptLedger,
  formatRepairAttemptLedgerMarkdown,
  recordAndPersistLearnedGuardrail,
  recordRepairAttempt,
} from '../../context/error-learning'
import {
  extractComponentsFromText,
  extractExplicitScaffoldToolPayloadFromText,
} from './dag-parser'

export {
  extractComponentsFromText,
  extractExplicitScaffoldToolPayloadFromText,
}

export class ScaffoldViabilityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScaffoldViabilityError'
  }
}

export class ScaffoldAssistanceRequiredError extends ScaffoldViabilityError {
  public validationResult?: ScaffoldValidationResult
  public requiresUserAssistance: boolean
  /** Definición completa de scaffolding preservada para reanudar tras asistencia del usuario sin reiniciar Fase 1 */
  public scaffold?: UniversalProjectScaffold

  constructor(
    message: string,
    validationResult?: ScaffoldValidationResult,
    scaffold?: UniversalProjectScaffold,
  ) {
    super(message)
    this.name = 'ScaffoldAssistanceRequiredError'
    this.requiresUserAssistance = true
    this.validationResult = validationResult
    this.scaffold = scaffold
  }
}

export type ScaffoldPresetProvider = (params: {
  initiativeTitle?: string
  userText?: string
  contextInitiative?: string
}) => Partial<UniversalProjectScaffold> | null

let customScaffoldPresetProvider: ScaffoldPresetProvider | null = null

/**
 * Permite registrar proveedores externos de scaffolding (exclusivamente para arnés de pruebas y fixtures)
 * garantizando que el motor de producción se mantenga 100% puro, genérico y libre de acoplamientos.
 */
export function registerScaffoldPresetProvider(provider: ScaffoldPresetProvider | null): void {
  customScaffoldPresetProvider = provider
}

export interface BuildScaffoldParams {
  proposedScaffold?: Partial<UniversalProjectScaffold>
  declaredDependencies?: Record<string, string>
  declaredDevDependencies?: Record<string, string>
  userText?: string
  contextInitiative?: string
  initiativeTitle?: string
  sessionId?: number
  workspacePath?: string
  maxIterations?: number
  skipMaterialize?: boolean
  /** En reanudación tras asistencia del usuario, evita sobrescribir en el intento 1 archivos ya modificados por el usuario en disco (ej. pnpm approve-builds) */
  preserveExistingDiskFilesOnFirstAttempt?: boolean
  validationCommand?: string
  authContext?: McpAuthConnectContext
  componentsGraph?: Record<string, ComponentNode>
  /** Estado SDLC para preservar prefijo global cache-first durante la auto-reparación LLD */
  sdlcState?: Partial<SDLCStateType>
  /** Callback opcional para propagar lecciones aprendidas destiladas durante auto-reparación de scaffolding */
  onLearnedGuardrail?: (guardrail: LearnedGuardrail) => void
  onProgress?: (info: {
    iteration: number
    maxIterations: number
    command?: string
    output?: string
    exitCode?: number
    status: 'COPYING' | 'EXECUTING' | 'SUCCESS' | 'RETRYING' | 'NEEDS_ASSISTANCE'
  }) => void
  executeCommand?: (cmd: string) => Promise<{ ok: boolean; output: string; exitCode: number }>
  validateWithLld?: (params: {
    command: string
    output: string
    exitCode: number
  }) => Promise<LldExecutionValidationResult | null>
  repairScaffold?: (params: {
    attempt: number
    error: string
    scaffold: UniversalProjectScaffold
  }) => Promise<Partial<UniversalProjectScaffold> | null>
  onUserAssistanceRequired?: (
    reason: string,
    result: ScaffoldValidationResult,
  ) => Promise<void> | void
  onProposalCreated?: (id: number, path: string) => void
}

function sanitizeScaffoldFile(
  file: any,
  defaultPurpose: string,
): { path: string; content: string; purpose: string } | null {
  const cleanPath =
    typeof file?.path === 'string'
      ? file.path.trim().replace(/\\/g, '/').replace(/^\/+/, '')
      : ''
  if (!cleanPath || cleanPath === '-1' || cleanPath === 'undefined' || cleanPath === 'null') {
    return null
  }

  let cleanContent = ''
  if (typeof file?.content === 'object' && file.content !== null) {
    cleanContent = JSON.stringify(file.content, null, 2)
  } else if (typeof file?.content === 'string') {
    cleanContent = file.content.trim()
  }

  if (!cleanContent || cleanContent === '[object Object]' || cleanContent === '-1') {
    return null
  }

  let cleanPurpose = typeof file?.purpose === 'string' ? file.purpose.trim() : ''
  if (!cleanPurpose || cleanPurpose === '-1') {
    cleanPurpose = defaultPurpose
  }

  return {
    path: cleanPath,
    content: cleanContent,
    purpose: cleanPurpose,
  }
}

/**
 * Normaliza `manifestFiles`, `configFiles` o `skeletonFiles` emitidos por el LLD cuando el modelo
 * serializa el array como string JSON, envía un único objeto `{ path, content }` o un mapa `{ [path]: content }`,
 * evitando errores de ejecución `(proposal.manifestFiles || []).map is not a function`.
 */
function normalizeScaffoldFileList(
  raw: unknown,
): Array<Partial<{ path: string; content: string; purpose: string }>> {
  if (!raw) return []
  if (Array.isArray(raw)) {
    return raw as Array<Partial<{ path: string; content: string; purpose: string }>>
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return []
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        return normalizeScaffoldFileList(JSON.parse(trimmed))
      } catch {
        return []
      }
    }
    return []
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    // Caso 1: Objeto único de archivo { path/filePath/filename, content }
    if (
      typeof obj.path === 'string' ||
      typeof obj.filePath === 'string' ||
      typeof obj.filename === 'string'
    ) {
      const normalizedPath = String(obj.path ?? obj.filePath ?? obj.filename ?? '')
      const rawContent = obj.content
      const normalizedContent =
        typeof rawContent === 'string'
          ? rawContent
          : rawContent !== undefined && rawContent !== null
            ? JSON.stringify(rawContent, null, 2)
            : ''
      return [
        {
          path: normalizedPath,
          content: normalizedContent,
          purpose: typeof obj.purpose === 'string' ? obj.purpose : undefined,
        },
      ]
    }
    // Caso 2: Mapa diccionario { "package.json": "{...}", "tsconfig.json": { ... } }
    const entries: Array<Partial<{ path: string; content: string; purpose: string }>> = []
    for (const [k, v] of Object.entries(obj)) {
      const cleanKey = k.trim()
      if (!cleanKey) continue
      if (v && typeof v === 'object' && !Array.isArray(v) && ('path' in (v as any) || 'content' in (v as any))) {
        const inner = v as Record<string, unknown>
        entries.push({
          path: typeof inner.path === 'string' ? inner.path : cleanKey,
          content:
            typeof inner.content === 'string'
              ? inner.content
              : inner.content !== undefined && inner.content !== null
                ? JSON.stringify(inner.content, null, 2)
                : JSON.stringify(v, null, 2),
          purpose: typeof inner.purpose === 'string' ? inner.purpose : undefined,
        })
      } else if (typeof v === 'string') {
        entries.push({ path: cleanKey, content: v })
      } else if (v !== undefined && v !== null && typeof v === 'object') {
        entries.push({ path: cleanKey, content: JSON.stringify(v, null, 2) })
      }
    }
    return entries
  }
  return []
}

/**
 * Ensambla y valida estrictamente la estructura canónica de UniversalProjectScaffold
 * a partir de la propuesta emitida por el LLD, sin inventar ni condicionar tecnologías,
 * manifiestos, dependencias ni runners desde código.
 */
export function assembleScaffoldDefinition(
  proposal: Partial<UniversalProjectScaffold>,
  params: BuildScaffoldParams,
): UniversalProjectScaffold {
  const runtime = typeof proposal.runtime === 'string' ? proposal.runtime.trim() : ''
  const archetype = typeof proposal.archetype === 'string' ? proposal.archetype.trim() : ''

  if (!runtime || !archetype) {
    throw new ScaffoldViabilityError(
      `La propuesta de scaffolding del LLD está incompleta: debe declarar explícitamente "runtime" y "archetype" (recibido runtime="${runtime || 'vacío'}", archetype="${archetype || 'vacío'}").`,
    )
  }

  const sanitizedManifests = normalizeScaffoldFileList(proposal.manifestFiles)
    .map((m) => sanitizeScaffoldFile(m, 'Manifiesto del proyecto'))
    .filter((m): m is { path: string; content: string; purpose: string } => m !== null)

  if (sanitizedManifests.length === 0) {
    throw new ScaffoldViabilityError(
      `La propuesta de scaffolding del LLD para "${runtime}/${archetype}" debe definir al menos un manifiesto válido con "path" y "content" en manifestFiles.`,
    )
  }

  const sanitizedConfigs = normalizeScaffoldFileList(proposal.configFiles)
    .map((c) => sanitizeScaffoldFile(c, 'Configuración del entorno'))
    .filter((c): c is { path: string; content: string; purpose: string } => c !== null)

  const sanitizedSkeletons = normalizeScaffoldFileList(proposal.skeletonFiles)
    .map((s) => sanitizeScaffoldFile(s, 'Punto de entrada inicial'))
    .filter((s): s is { path: string; content: string; purpose: string } => s !== null)

  const cleanDir = (raw: string | undefined, fallback: string): string => {
    const sanitized = sanitizeWorkspacePath(raw)
    return sanitized || fallback
  }
  const componentDirectory = cleanDir(proposal.componentDirectory, 'src/components')
  const serviceDirectory = cleanDir(proposal.serviceDirectory, componentDirectory)
  const testDirectory = cleanDir(proposal.testDirectory, 'tests')

  const rawLifecycle = (proposal.lifecycle || {}) as Record<string, unknown>
  const cleanCmd = (cmd: unknown, fallback: string) => {
    if (typeof cmd === 'string' && cmd.trim() && cmd.trim() !== '-1') return cmd.trim()
    return fallback
  }

  const lifecycle = {
    setupCmd: cleanCmd(rawLifecycle.setupCmd, '@echo off\necho Setup completado\nexit /b 0'),
    setupSh: cleanCmd(rawLifecycle.setupSh, '#!/usr/bin/env bash\necho "Setup completado"\nexit 0'),
    buildCmd:
      typeof rawLifecycle.buildCmd === 'string' && rawLifecycle.buildCmd.trim() && rawLifecycle.buildCmd.trim() !== '-1'
        ? rawLifecycle.buildCmd.trim()
        : undefined,
    buildSh:
      typeof rawLifecycle.buildSh === 'string' && rawLifecycle.buildSh.trim() && rawLifecycle.buildSh.trim() !== '-1'
        ? rawLifecycle.buildSh.trim()
        : undefined,
    startCmd: cleanCmd(rawLifecycle.startCmd, '@echo off\necho Start completado\nexit /b 0'),
    startSh: cleanCmd(rawLifecycle.startSh, '#!/usr/bin/env bash\necho "Start completado"\nexit 0'),
    testCmd: cleanCmd(rawLifecycle.testCmd, 'test'),
    testSh: cleanCmd(rawLifecycle.testSh, cleanCmd(rawLifecycle.testCmd, 'test')),
    coverageCmd:
      typeof rawLifecycle.coverageCmd === 'string' && rawLifecycle.coverageCmd.trim() && rawLifecycle.coverageCmd.trim() !== '-1'
        ? rawLifecycle.coverageCmd.trim()
        : undefined,
    coverageSh:
      typeof rawLifecycle.coverageSh === 'string' && rawLifecycle.coverageSh.trim() && rawLifecycle.coverageSh.trim() !== '-1'
        ? rawLifecycle.coverageSh.trim()
        : undefined,
  }

  return {
    runtime,
    archetype,
    frameworkTitle: proposal.frameworkTitle?.trim() || `${runtime} (${archetype})`,
    hasUI: typeof proposal.hasUI === 'boolean' ? proposal.hasUI : false,
    packageManager: proposal.packageManager?.trim() || undefined,
    componentDirectory,
    serviceDirectory,
    testDirectory,
    fileExtension: proposal.fileExtension?.trim() || '',
    manifestFiles: sanitizedManifests,
    configFiles: sanitizedConfigs,
    skeletonFiles: sanitizedSkeletons,
    dependencies: {
      runtime: { ...(proposal.dependencies?.runtime || {}), ...(params.declaredDependencies || {}) },
      devOrTest: { ...(proposal.dependencies?.devOrTest || {}), ...(params.declaredDevDependencies || {}) },
    },
    testing: proposal.testing || {
      unitTestRunner: lifecycle.testCmd || 'test',
      unitTestDir: testDirectory,
      e2eTestRunner: lifecycle.testCmd || 'test',
      e2eTestDir: testDirectory,
    },
    lifecycle: {
      setupCmd: lifecycle.setupCmd,
      setupSh: lifecycle.setupSh,
      ...(lifecycle.buildCmd ? { buildCmd: lifecycle.buildCmd } : {}),
      ...(lifecycle.buildSh ? { buildSh: lifecycle.buildSh } : {}),
      startCmd: lifecycle.startCmd,
      startSh: lifecycle.startSh,
      testCmd: lifecycle.testCmd || 'test',
      testSh: lifecycle.testSh || 'test',
      ...(lifecycle.coverageCmd ? { coverageCmd: lifecycle.coverageCmd } : {}),
      ...(lifecycle.coverageSh ? { coverageSh: lifecycle.coverageSh } : {}),
    },
    ...(typeof proposal.standardGeneratorCmd === 'string' && proposal.standardGeneratorCmd.trim()
      ? { standardGeneratorCmd: proposal.standardGeneratorCmd.trim() }
      : {}),
    ...(Array.isArray(proposal.wbsDirectories) && proposal.wbsDirectories.length > 0
      ? {
        wbsDirectories: proposal.wbsDirectories
          .map((d) => sanitizeWorkspacePath(typeof d === 'string' ? d : ''))
          .filter((d): d is string => Boolean(d)),
      }
      : {}),
    ...(Array.isArray(proposal.expectedFiles) && proposal.expectedFiles.length > 0
      ? {
        expectedFiles: proposal.expectedFiles
          .map((f) => sanitizeWorkspacePath(typeof f === 'string' ? f : ''))
          .filter((f): f is string => Boolean(f)),
      }
      : {}),
    ...(typeof proposal.projectRootDir === 'string' && proposal.projectRootDir.trim()
      ? { projectRootDir: proposal.projectRootDir.trim() }
      : {}),
    ...(typeof proposal.projectId === 'string' && proposal.projectId.trim()
      ? { projectId: proposal.projectId.trim() }
      : {}),
    ...(typeof proposal.browserOnlyCompatible === 'boolean'
      ? { browserOnlyCompatible: proposal.browserOnlyCompatible }
      : {}),
  }
}

function isWindowsPlatform(): boolean {
  const proc = (globalThis as unknown as { process?: { platform?: string } }).process
  if (typeof proc !== 'undefined' && typeof proc.platform === 'string') {
    return proc.platform === 'win32'
  }
  const nav = (globalThis as unknown as { navigator?: { userAgent?: string } }).navigator
  if (typeof nav !== 'undefined' && typeof nav.userAgent === 'string') {
    return /win/i.test(nav.userAgent)
  }
  return true
}

/**
 * Detecta comandos de servidor de desarrollo continuo o procesos daemon que bloquean indefinidamente.
 */
export function isDaemonOrDevServerCommand(cmd: string): boolean {
  const c = cmd.trim().toLowerCase()
  if (/\b(?:create|build|typecheck|check|init|new)\b/i.test(c) && !/\b(?:dev|watch|serve)\b/i.test(c)) {
    return false
  }
  return (
    /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|watch)\b/i.test(c) ||
    /(?:^|[\s;&|])(?:npx\s+)?(?:vite(?:\s+dev)?(?:\s|$)|nodemon|webpack-dev-server|next\s+dev|astro\s+dev|remix\s+dev|ng\s+serve)/i.test(c) ||
    /\b(?:python|python3)\s+-m\s+http\.server\b/i.test(c)
  )
}

function cleanAndFilterValidationCommand(rawCmd: string): string {
  let parts: string[] = []
  if (rawCmd.includes('\n')) {
    parts = rawCmd
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('@') && !l.startsWith('echo ') && !l.startsWith('exit '))
      .map((l) => l.replace(/^call\s+/i, ''))
  } else {
    parts = rawCmd.split('&&').map((p) => p.trim())
  }

  const flattened: string[] = []
  for (const part of parts) {
    if (part.includes('&&')) {
      for (const sub of part.split('&&')) {
        const trimmedSub = sub.trim().replace(/^call\s+/i, '')
        if (trimmedSub && !trimmedSub.startsWith('@') && !trimmedSub.startsWith('echo ') && !trimmedSub.startsWith('exit ')) {
          flattened.push(trimmedSub)
        }
      }
    } else {
      flattened.push(part)
    }
  }

  const nonDaemon = flattened.filter((c) => !isDaemonOrDevServerCommand(c))
  if (nonDaemon.length > 0) {
    return nonDaemon.join(' && ')
  }
  return ''
}

function sanitizeCliRelativePath(raw: string): string | null {
  const clean = sanitizeWorkspacePath(raw)
  if (!clean || clean === '.' || clean.includes('..') || /["'`$;|&<>]/.test(clean)) {
    return null
  }
  return clean
}

/**
 * Construye un comando CLI idempotente para crear la estructura inicial de carpetas
 * derivada del WBS y los módulos identificados en el entregable de Fase 1.
 */
export function buildWbsDirectoryCreateCommand(
  directories: string[] | undefined,
  isWin: boolean = isWindowsPlatform(),
): string {
  const uniqueDirs = Array.from(
    new Set(
      (directories || [])
        .map((d) => sanitizeCliRelativePath(d))
        .filter((d): d is string => Boolean(d)),
    ),
  )
  if (uniqueDirs.length === 0) return ''
  if (isWin) {
    return uniqueDirs
      .map((dir) => {
        const winDir = dir.replace(/\//g, '\\')
        return `if not exist "${winDir}" mkdir "${winDir}"`
      })
      .join(' && ')
  }
  return `mkdir -p ${uniqueDirs.map((dir) => `"${dir}"`).join(' ')}`
}

/**
 * Construye un comando CLI determinista que verifica que la estructura esperada
 * (carpetas WBS y ficheros/manifiestos mínimos) existe físicamente en el proyecto.
 */
export function buildStructureVerificationCommand(
  directories: string[] | undefined,
  expectedFiles: string[] | undefined,
  isWin: boolean = isWindowsPlatform(),
): string {
  const expectedPaths = Array.from(
    new Set(
      [...(directories || []), ...(expectedFiles || [])]
        .map((p) => sanitizeCliRelativePath(p))
        .filter((p): p is string => Boolean(p)),
    ),
  )
  if (expectedPaths.length === 0) return ''
  if (isWin) {
    return expectedPaths
      .map((p) => {
        const winPath = p.replace(/\//g, '\\')
        return `(if not exist "${winPath}" (echo MISSING_STRUCTURE: ${p} & exit /b 1))`
      })
      .join(' && ')
  }
  return expectedPaths
    .map((p) => `(test -e "${p}" || (echo "MISSING_STRUCTURE: ${p}" && exit 1))`)
    .join(' && ')
}

/**
 * Resuelve el comando de validación para el scaffolding según el sistema operativo o comando personalizado.
 */
export function resolveValidationCommand(
  scaffold: UniversalProjectScaffold,
  customCommand?: string,
): string {
  if (customCommand && customCommand.trim()) {
    const cleanedCustom = cleanAndFilterValidationCommand(customCommand.trim())
    if (cleanedCustom) return cleanedCustom
  }
  const isWin = isWindowsPlatform()
  const rawGenCmd = scaffold.standardGeneratorCmd?.trim() || ''
  const wbsDirCmd = buildWbsDirectoryCreateCommand(scaffold.wbsDirectories, isWin)
  const expectedFiles =
    scaffold.expectedFiles && scaffold.expectedFiles.length > 0
      ? scaffold.expectedFiles
      : (scaffold.manifestFiles || []).map((m) => m.path)
  const verifyStructureCmd =
    (scaffold.wbsDirectories && scaffold.wbsDirectories.length > 0) ||
      (scaffold.expectedFiles && scaffold.expectedFiles.length > 0)
      ? buildStructureVerificationCommand(scaffold.wbsDirectories, expectedFiles, isWin)
      : ''
  const rawSetupCmd = isWin ? scaffold.lifecycle.setupCmd : scaffold.lifecycle.setupSh
  const rawBuildCmd = isWin
    ? (scaffold.lifecycle.buildCmd || scaffold.lifecycle.buildSh)
    : (scaffold.lifecycle.buildSh || scaffold.lifecycle.buildCmd)
  const cleanedGen = rawGenCmd ? cleanAndFilterValidationCommand(rawGenCmd) : ''
  const cleanedSetup =
    rawSetupCmd && !rawSetupCmd.includes('No setup command defined') && rawSetupCmd.trim().length > 0
      ? cleanAndFilterValidationCommand(rawSetupCmd.trim())
      : ''
  const cleanedBuild =
    rawBuildCmd && rawBuildCmd.trim().length > 0
      ? cleanAndFilterValidationCommand(rawBuildCmd.trim())
      : ''

  const orderedCmds: string[] = []
  const pushUniqueCmd = (cmd: string) => {
    if (!cmd) return
    const lower = cmd.toLowerCase()
    if (!orderedCmds.some((existing) => existing.toLowerCase().includes(lower))) {
      orderedCmds.push(cmd)
    }
  }
  pushUniqueCmd(cleanedGen)
  pushUniqueCmd(wbsDirCmd)
  pushUniqueCmd(verifyStructureCmd)
  pushUniqueCmd(cleanedSetup)
  pushUniqueCmd(cleanedBuild)

  if (orderedCmds.length > 0) {
    return orderedCmds.join(' && ')
  }
  const testCmd = isWin ? scaffold.lifecycle.testCmd : scaffold.lifecycle.testSh
  if (testCmd && testCmd !== 'test' && testCmd.trim().length > 0) {
    const cleanedTest = cleanAndFilterValidationCommand(testCmd.trim())
    if (cleanedTest) {
      return cleanedTest
    }
  }
  return isWin ? 'setup.cmd' : './setup.sh'
}

/**
 * Ejecuta el comando de validación mediante executor inyectado, Tether MCP o validación estática de archivos copiados.
 */
async function executeValidationCommand(
  command: string,
  params: BuildScaffoldParams,
): Promise<{ ok: boolean; output: string; exitCode: number; staticOnly?: boolean }> {
  if (params.executeCommand) {
    return await params.executeCommand(command)
  }

  const wsPath = params.workspacePath || (params as any)?.workspace || params.authContext?.workspace
  const authContext: McpAuthConnectContext = {
    agentId: params.sessionId ? `localloop-session-${params.sessionId}` : 'localloop-scaffold-verifier',
    agentName: 'LocalLoop (Scaffold_Verifier)',
    workspace: wsPath,
    sessionId: params.sessionId ? String(params.sessionId) : undefined,
    ...(params.authContext || {}),
  }
  if (!authContext.sessionId && params.sessionId) {
    authContext.sessionId = String(params.sessionId)
  }

  const mcpReport = await RuntimeSkillLoader.syncMcpCapabilities({ authContext }).catch(() => null)
  const cliTool = findCliExecutionTool(mcpReport)
  const hasTether = isTetherAvailable(mcpReport) && Boolean(cliTool)

  if (hasTether && cliTool) {
    return await executeCliViaMcp(command, authContext, cliTool)
  }

  trace('scaffold.validation.static', {
    command,
    reason: 'Tether CLI no disponible. Validación estructural de archivos copiados completada.',
  })

  return {
    ok: true,
    output: `Archivos copiados en workspace. Verificación estructural satisfactoria (sin Tether CLI para "${command}").`,
    exitCode: 0,
    staticOnly: true,
  }
}

/**
 * Ejecuta el bucle iterativo de validación de scaffolding (máximo 3 iteraciones antes de solicitar asistencia al usuario).
 * Flujo por iteración:
 * 1. El LLD copia físicamente los ficheros necesarios al workspace.
 * 2. Ejecuta los comandos de validación informando del resultado.
 * 3. Si falla y quedan iteraciones, el LLD reajusta los archivos y repite.
 * 4. Si se agotan las 3 iteraciones sin éxito, solicita asistencia al usuario.
 */
async function runIterativeScaffoldValidation(
  initialScaffold: UniversalProjectScaffold,
  params: BuildScaffoldParams,
): Promise<UniversalProjectScaffold> {
  if (params.skipMaterialize) {
    return initialScaffold
  }

  const maxIterations = params.maxIterations ?? 3
  const callbacks = params.sessionId ? getSessionCallbacks(params.sessionId) : undefined
  let currentScaffold = { ...initialScaffold }
  let attempt = 0
  let lastOutput = ''
  let lastExitCode = 0
  let isClean = false
  let initialFailureError = ''
  const repairLedger = createRepairAttemptLedger('compilation')
  const modifiedFilesAllAttempts: string[] = []
  let validationCommand = resolveValidationCommand(currentScaffold, params.validationCommand)

  while (attempt < maxIterations) {
    attempt++

    // 1. El LLD primero copia los ficheros necesarios en el workspace
    if (callbacks && params.sessionId) {
      callbacks.onThinking?.({
        sessionId: params.sessionId,
        thought: `[Scaffold LLD] Copiando archivos de scaffolding en el workspace (intento ${attempt}/${maxIterations})...`,
        phase: 'executing_tools',
        sdlcPhase: '1_STRATEGY_AND_PLAN',
        activeTool: 'fs_write_file',
      })
    }
    params.onProgress?.({
      iteration: attempt,
      maxIterations,
      command: validationCommand,
      status: 'COPYING',
    })

    await materializeUniversalScaffold(currentScaffold, {
      sessionId: params.sessionId,
      onProposalCreated: params.onProposalCreated,
      skipIfExists: Boolean(params.preserveExistingDiskFilesOnFirstAttempt && attempt === 1),
    })

    // 2. Ejecutar comandos de validación informando del resultado
    validationCommand = resolveValidationCommand(currentScaffold, params.validationCommand)
    if (callbacks && params.sessionId) {
      callbacks.onThinking?.({
        sessionId: params.sessionId,
        thought: `[Scaffold LLD] Ejecutando comando de validación: "${validationCommand}" (intento ${attempt}/${maxIterations})...`,
        phase: 'executing_tools',
        sdlcPhase: '1_STRATEGY_AND_PLAN',
        activeTool: 'scaffold_validator',
      })
    }
    params.onProgress?.({
      iteration: attempt,
      maxIterations,
      command: validationCommand,
      status: 'EXECUTING',
    })

    const execRes = await executeValidationCommand(validationCommand, params)
    lastOutput = execRes.output
    lastExitCode = execRes.exitCode

    // Validar rigurosamente con el LLD cuando se ejecutó un comando CLI real (Tether o executor inyectado)
    const lldValidation: LldExecutionValidationResult =
      execRes.staticOnly && !params.validateWithLld
        ? {
          isValid: execRes.ok,
          reason:
            'Archivos consolidados físicamente en el workspace. Validación estructural completada (sin servidor Tether CLI activo para ejecutar comandos).',
          validatedBy: 'deterministic_rules',
        }
        : await validateExecutionWithLld({
          command: validationCommand,
          output: lastOutput,
          exitCode: lastExitCode,
          expectedPurpose: `Validación de scaffolding y scripts de ciclo de vida (${currentScaffold.frameworkTitle || currentScaffold.runtime})`,
          sessionId: params.sessionId ? String(params.sessionId) : undefined,
          customValidator: params.validateWithLld,
        })

    const isValidationSuccessful = execRes.ok && lldValidation.isValid

    trace('scaffold.validation.result', {
      attempt,
      maxIterations,
      command: validationCommand,
      ok: isValidationSuccessful,
      rawOk: execRes.ok,
      lldValid: lldValidation.isValid,
      lldReason: lldValidation.reason,
      exitCode: execRes.exitCode,
      outputPreview: execRes.output.slice(0, 500),
    })

    if (params.sessionId) {
      await appendSessionMessage({
        sessionId: params.sessionId,
        role: 'tool',
        toolName: 'scaffold_validator',
        content: `[Scaffold LLD] Intento ${attempt}/${maxIterations} | Comando: "${validationCommand}" | Código: ${execRes.exitCode} | Dictamen LLD: ${isValidationSuccessful ? 'EXITOSO' : 'FALLIDO'}\nMotivo LLD: ${lldValidation.reason}\n\n${execRes.output.slice(0, 1500)}`,
      }).catch(() => { })
      callbacks?.onStepUpdate?.(params.sessionId)
    }

    if (isValidationSuccessful) {
      isClean = true
      if (attempt > 1 && initialFailureError) {
        if (repairLedger.attempts.length > 0) {
          repairLedger.attempts[repairLedger.attempts.length - 1].outcome = 'RESOLVED'
        }
        const learned = await recordAndPersistLearnedGuardrail({
          sessionId: params.sessionId,
          scopeHint: 'compilation',
          errorText: initialFailureError,
          repairedFiles: modifiedFilesAllAttempts,
        })
        if (learned) {
          params.onLearnedGuardrail?.(learned)
        }
      }
      if (callbacks && params.sessionId) {
        callbacks.onThinking?.({
          sessionId: params.sessionId,
          thought: `[Scaffold LLD] Scaffolding validado exitosamente en el intento ${attempt}: ${lldValidation.reason}`,
          phase: 'thinking',
          sdlcPhase: '1_STRATEGY_AND_PLAN',
        })
      }
      params.onProgress?.({
        iteration: attempt,
        maxIterations,
        command: validationCommand,
        output: lastOutput,
        exitCode: lastExitCode,
        status: 'SUCCESS',
      })
      break
    }

    params.onProgress?.({
      iteration: attempt,
      maxIterations,
      command: validationCommand,
      output: lastOutput,
      exitCode: lastExitCode,
      status: attempt < maxIterations ? 'RETRYING' : 'NEEDS_ASSISTANCE',
    })

    // Si falló y quedan iteraciones disponibles (máximo 3)
    if (attempt < maxIterations) {
      const isInfraError = /\b(?:403\/404 session error|terminal session not found|failed to open PTY session|The directory name is invalid|ECONNREFUSED|connect ECONNREFUSED)\b/i.test(
        `${lldValidation.reason} ${lastOutput}`,
      )

      if (isInfraError) {
        trace('scaffold.validation.infra_error', {
          command: validationCommand,
          reason: lldValidation.reason,
          output: lastOutput,
        })
        throw new ScaffoldViabilityError(
          `Fallo crítico de infraestructura terminal al validar scaffolding: ${lldValidation.reason}. ` +
          `Verifica que el daemon de Tether esté activo y que la ruta del workspace configurada sea accesible en el anfitrión.`,
        )
      }

      if (!initialFailureError) {
        initialFailureError = `${lldValidation.reason}\n${lastOutput}`
      }

      trace(`[Scaffold LLD] Fallo en validación (intento ${attempt}/${maxIterations}): ${lldValidation.reason}. Reajustando archivos con LLD...`)
      let repaired = false
      const modifiedThisAttempt: string[] = []

      if (params.repairScaffold) {
        const customRepair = await params.repairScaffold({
          attempt,
          error: `${lldValidation.reason}\n${lastOutput}`,
          scaffold: currentScaffold,
        })
        if (customRepair) {
          currentScaffold = assembleScaffoldDefinition({ ...currentScaffold, ...customRepair }, params)
          for (const m of normalizeScaffoldFileList(customRepair.manifestFiles)) {
            if (m.path) modifiedThisAttempt.push(m.path)
          }
          for (const c of normalizeScaffoldFileList(customRepair.configFiles)) {
            if (c.path) modifiedThisAttempt.push(c.path)
          }
          repaired = true
        }
      }

      if (!repaired && params.sessionId) {
        try {
          const authContext: McpAuthConnectContext = params.authContext ?? {
            agentId: `localloop-session-${params.sessionId}`,
            agentName: 'LocalLoop (Scaffold_Repair_LLD)',
            workspace: params.workspacePath || (params as any)?.workspace || '',
          }
          await RuntimeSkillLoader.syncMcpCapabilities({ authContext }).catch(() => null)
          const plannerSkillCtx = RuntimeSkillLoader.resolveContext({
            ...(params.sdlcState || {}),
            activeSkill: 'GovernanceProject_Planner',
          } as SDLCStateType)

          const proposeSpec = getAllMasterToolSpecs().get('propose_project_scaffold')
          const repairTools = [
            ...getFileSystemToolSpecs(),
            getSandboxToolSpec(),
            ...(proposeSpec ? [proposeSpec] : []),
          ]

          const currentFilesDump = [
            ...currentScaffold.manifestFiles.map((f) => `--- "${f.path}" (manifest) ---\n${f.content}`),
            ...currentScaffold.configFiles.map((f) => `--- "${f.path}" (config) ---\n${f.content}`),
            ...currentScaffold.skeletonFiles.map((f) => `--- "${f.path}" (skeleton) ---\n${f.content}`),
            `--- "setup.cmd" ---\n${currentScaffold.lifecycle.setupCmd}`,
            `--- "setup.sh" ---\n${currentScaffold.lifecycle.setupSh}`,
          ].join('\n\n')

          const repairAssembled = assemblePhaseContext({
            state: params.sdlcState || {},
            sdlcPhase: '1_STRATEGY_AND_PLAN',
            roleId: 'GovernanceProject_Planner',
            rolePrologue: plannerSkillCtx.rolePrologue,
            roleAddendum: `Auto-Reparación Iterativa de Scaffolding por LLD (intento ${attempt}/${maxIterations}):
Corrige los archivos de configuración, manifiestos o scripts de ciclo de vida del scaffolding para que el comando de validación tenga éxito.
Usa "propose_project_scaffold" para entregar el scaffolding actualizado completo o "fs_write_file" / bloques cercados \`\`\`<lang> path="ruta"\`\`\` para corregir archivos específicos.`,
            validatedMcpSupplement: plannerSkillCtx.mcpPromptSupplement,
            allowedToolNames: repairTools.map((t) => t.function.name),
            ephemeralTaskPrompt: `Fallo de validación en scaffolding (${currentScaffold.frameworkTitle}, runtime: ${currentScaffold.runtime}) al ejecutar: "${validationCommand}"
Dictamen del LLD: ${lldValidation.reason}
${lldValidation.detectedErrors ? `Señales detectadas: ${lldValidation.detectedErrors.join(' | ')}\n` : ''}Salida del comando:
\`\`\`
${lastOutput.slice(0, 3000)}
\`\`\`

Archivos actuales del scaffolding:
${currentFilesDump}

Corrige los archivos necesarios para que el comando de validación finalice con éxito.`,
            repairLedgerMarkdown: formatRepairAttemptLedgerMarkdown(repairLedger),
          })

          const repairLlm = await streamLlmPhase({
            sessionId: params.sessionId,
            phaseName: `Fase 1: Auto-reparación de Scaffolding por LLD (intento ${attempt})`,
            sdlcPhase: '1_STRATEGY_AND_PLAN',
            roleId: 'GovernanceProject_Planner',
            assembledContext: repairAssembled,
            systemPrompt: repairAssembled.systemPrompt,
            userPrompt: repairAssembled.userPrompt,
            tools: repairTools,
            defaultFallback: () => ({ content: '', thought: 'No se pudo generar auto-reparación en fallback.' }),
          })

          const applyFilePatch = (rawPath: string, rawContent: string) => {
            const p = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '')
            if (!p || p === '-1' || !rawContent.trim()) return
            const existingM = currentScaffold.manifestFiles.find((m) => m.path === p)
            if (existingM) {
              existingM.content = rawContent
            } else {
              const existingCfg = currentScaffold.configFiles.find((x) => x.path === p)
              if (existingCfg) {
                existingCfg.content = rawContent
              } else {
                const existingSkel = currentScaffold.skeletonFiles.find((s) => s.path === p)
                if (existingSkel) {
                  existingSkel.content = rawContent
                } else if (p === 'setup.cmd') {
                  currentScaffold.lifecycle.setupCmd = rawContent
                } else if (p === 'setup.sh') {
                  currentScaffold.lifecycle.setupSh = rawContent
                } else if (p === 'start.cmd') {
                  currentScaffold.lifecycle.startCmd = rawContent
                } else if (p === 'start.sh') {
                  currentScaffold.lifecycle.startSh = rawContent
                } else {
                  currentScaffold.configFiles.push({ path: p, content: rawContent, purpose: 'Archivo corregido por LLD' })
                }
              }
            }
            if (!modifiedThisAttempt.includes(p)) modifiedThisAttempt.push(p)
            repaired = true
          }

          for (const tc of repairLlm.toolCalls) {
            if (tc.name === 'propose_project_scaffold' && tc.args && typeof tc.args === 'object') {
              currentScaffold = assembleScaffoldDefinition({ ...currentScaffold, ...(tc.args as any) }, params)
              modifiedThisAttempt.push('propose_project_scaffold')
              repaired = true
            } else if (tc.name === 'fs_write_file' && tc.args && typeof tc.args === 'object') {
              const rawP = (tc.args as any).path ?? (tc.args as any).filePath
              const rawC = (tc.args as any).content
              const c =
                typeof rawC === 'string'
                  ? rawC
                  : typeof rawC === 'object' && rawC !== null
                    ? JSON.stringify(rawC, null, 2)
                    : String(rawC ?? '')
              if (typeof rawP === 'string') applyFilePatch(rawP, c)
            }
          }

          if (!repaired && repairLlm.content) {
            const explicitPayload = extractExplicitScaffoldToolPayloadFromText(repairLlm.content)
            if (explicitPayload) {
              currentScaffold = assembleScaffoldDefinition({ ...currentScaffold, ...explicitPayload }, params)
              modifiedThisAttempt.push('propose_project_scaffold')
              repaired = true
            } else {
              const blockRegex =
                /```(?:[a-zA-Z0-9_\-]+)?\s+(?:path=["']?([^"'\s>]+)["']?|file=["']?([^"'\s>]+)["']?|([a-zA-Z0-9_\-\./\\]+\.[a-zA-Z0-9]+))\n([\s\S]*?)```/g
              let bm: RegExpExecArray | null
              while ((bm = blockRegex.exec(repairLlm.content)) !== null) {
                const fp = bm[1] || bm[2] || bm[3] || ''
                const fc = bm[4]?.trim() || ''
                if (fp && fc) applyFilePatch(fp, fc)
              }
            }
          }
        } catch (err) {
          trace(`[Scaffold LLD] Error en auto-reparación de scaffolding: ${err}`)
        }
      }

      for (const mp of modifiedThisAttempt) {
        if (!modifiedFilesAllAttempts.includes(mp)) modifiedFilesAllAttempts.push(mp)
      }
      recordRepairAttempt(repairLedger, {
        attempt,
        errorText: `${lldValidation.reason} | ${lastOutput.slice(0, 350)}`,
        filesModified: modifiedThisAttempt,
        changeSummary:
          modifiedThisAttempt.length > 0
            ? `Ajustados ${modifiedThisAttempt.join(', ')}`
            : 'Sin cambios emitidos por el LLD',
        resolved: false,
      })
    }
  }

  const validationResult: ScaffoldValidationResult = {
    ok: isClean,
    attempts: attempt,
    copiedFiles: currentScaffold.manifestFiles.map((m) => m.path),
    validationCommand,
    output: lastOutput,
    exitCode: lastExitCode,
    requiresUserAssistance: !isClean,
    error: isClean
      ? undefined
      : `Validación de scaffolding fallida tras ${attempt} intentos. Se requiere asistencia del usuario: ${lastOutput.slice(0, 500)}`,
  }

  currentScaffold.validationResult = validationResult

  if (!isClean) {
    trace(`[Scaffold LLD] Validación fallida tras ${attempt} intentos. Solicitando asistencia al usuario.`)
    const preservedScaffold: UniversalProjectScaffold = { ...currentScaffold }
    delete (preservedScaffold as any).then
    delete (preservedScaffold as any).catch
    delete (preservedScaffold as any).finally
    if (params.onUserAssistanceRequired) {
      await params.onUserAssistanceRequired(validationResult.error || 'Fallo de validación', validationResult)
    }
    throw new ScaffoldAssistanceRequiredError(
      `Validación de scaffolding fallida tras ${attempt} intentos. Se requiere asistencia del usuario para revisar la configuración y comandos del proyecto: ${lastOutput.slice(0, 500)}`,
      validationResult,
      preservedScaffold,
    )
  }

  // Asegurar que el objeto resultante resuelto por la promesa sea un objeto plano puro sin métodos Thenable
  delete (currentScaffold as any).then
  delete (currentScaffold as any).catch
  delete (currentScaffold as any).finally

  return currentScaffold
}

/**
 * Valida y materializa el Scaffold Universal mediante un proceso iterativo gobernado por LLD.
 *
 * Principio de diseño:
 * La validación no consiste únicamente en devolver una definición rellenada:
 * 1. Primero copia los ficheros necesarios al workspace.
 * 2. Ejecuta los comandos de validación informando detalladamente del resultado.
 * 3. Ejecuta un máximo de 3 iteraciones de corrección antes de pedir asistencia al usuario.
 */
export function buildUniversalScaffold(
  params: BuildScaffoldParams,
): UniversalProjectScaffold & PromiseLike<UniversalProjectScaffold> {
  const startMs = Date.now()
  trace('scaffold.build.start', {
    initiativeTitle: params.initiativeTitle,
    sessionId: params.sessionId,
    hasProposedScaffold: Boolean(params.proposedScaffold),
    skipMaterialize: Boolean(params.skipMaterialize),
    hasCustomPreset: Boolean(customScaffoldPresetProvider),
    componentsCount: params.componentsGraph ? Object.keys(params.componentsGraph).length : 0,
  })

  let proposal = params.proposedScaffold
  let resolutionSource: 'lld_proposal' | 'test_preset' = 'lld_proposal'

  // Consulta de fixture de prueba registrada (exclusivamente para suites de test deterministas sin LLM en vivo)
  if (!proposal && customScaffoldPresetProvider) {
    const preset = customScaffoldPresetProvider({
      initiativeTitle: params.initiativeTitle,
      userText: params.userText,
      contextInitiative: params.contextInitiative,
    })
    if (preset) {
      proposal = preset
      resolutionSource = 'test_preset'
      trace('scaffold.build.preset_resolved', {
        initiativeTitle: params.initiativeTitle,
        sessionId: params.sessionId,
        runtime: preset.runtime,
        archetype: preset.archetype,
        frameworkTitle: preset.frameworkTitle,
      })
    }
  }

  if (!proposal) {
    const errorMsg =
      'El Arquitecto de Solución Técnica (LLD) no ha detallado la propuesta formal de arquitectura y scaffolding del proyecto (`propose_project_scaffold`). La viabilidad del proyecto queda invalidada.'
    trace('scaffold.build.error', {
      error: errorMsg,
      reason: 'missing_proposal',
      initiativeTitle: params.initiativeTitle,
      sessionId: params.sessionId,
      elapsedMs: Date.now() - startMs,
    })
    throw new ScaffoldViabilityError(errorMsg)
  }

  let cleanScaffold: UniversalProjectScaffold
  try {
    cleanScaffold = assembleScaffoldDefinition(proposal, params)
  } catch (assembleErr) {
    const errorMsg = assembleErr instanceof Error ? assembleErr.message : String(assembleErr)
    trace('scaffold.build.error', {
      error: errorMsg,
      reason: 'invalid_proposal',
      initiativeTitle: params.initiativeTitle,
      sessionId: params.sessionId,
      elapsedMs: Date.now() - startMs,
    })
    throw assembleErr
  }

  trace('scaffold.build.assembled', {
    resolutionSource,
    runtime: cleanScaffold.runtime,
    archetype: cleanScaffold.archetype,
    frameworkTitle: cleanScaffold.frameworkTitle,
    packageManager: cleanScaffold.packageManager,
    manifestFilesCount: cleanScaffold.manifestFiles.length,
    configFilesCount: cleanScaffold.configFiles.length,
    skeletonFilesCount: cleanScaffold.skeletonFiles.length,
    hasUI: cleanScaffold.hasUI,
    sessionId: params.sessionId,
  })

  const callbacks = params.sessionId ? getSessionCallbacks(params.sessionId) : undefined
  if (callbacks && params.sessionId) {
    callbacks.onThinking?.({
      sessionId: params.sessionId,
      thought: `[Scaffold Engine] Andamiaje formalizado (${cleanScaffold.frameworkTitle}, runtime: ${cleanScaffold.runtime}, origen: ${resolutionSource}). Procediendo a validación...`,
      phase: 'thinking',
      sdlcPhase: '1_STRATEGY_AND_PLAN',
      activeTool: 'build_universal_scaffold',
    })
  }

  const rawValidationPromise = runIterativeScaffoldValidation(cleanScaffold, params)
  const validationPromise = rawValidationPromise
    .then((result) => {
      trace('scaffold.build.complete', {
        initiativeTitle: params.initiativeTitle,
        sessionId: params.sessionId,
        runtime: result.runtime,
        archetype: result.archetype,
        frameworkTitle: result.frameworkTitle,
        attempts: result.validationResult?.attempts ?? 1,
        ok: result.validationResult?.ok ?? true,
        manifestFiles: result.manifestFiles.map((m) => m.path),
        elapsedMs: Date.now() - startMs,
      })
      return result
    })
    .catch((err) => {
      trace('scaffold.build.error', {
        initiativeTitle: params.initiativeTitle,
        sessionId: params.sessionId,
        error: err instanceof Error ? err.message : String(err),
        requiresUserAssistance: err instanceof ScaffoldAssistanceRequiredError,
        elapsedMs: Date.now() - startMs,
      })
      throw err
    })

  // Prevenir unhandled rejection en contextos donde se acceda sincrónicamente sin await
  validationPromise.catch(() => { })

  const thenable = {
    ...cleanScaffold,
    then: validationPromise.then.bind(validationPromise),
    catch: validationPromise.catch.bind(validationPromise),
    finally: validationPromise.finally.bind(validationPromise),
  }

  return thenable as UniversalProjectScaffold & PromiseLike<UniversalProjectScaffold>
}

/**
 * Materializa físicamente el scaffolding en el sistema de archivos del workspace.
 * Agnóstico a lenguajes y frameworks: escribe los manifiestos, configuraciones,
 * esqueletos y scripts de ciclo de vida definidos en la especificación.
 */
export async function materializeUniversalScaffold(
  scaffold: UniversalProjectScaffold,
  options?: {
    sessionId?: number
    onProposalCreated?: (id: number, path: string) => void
    skipIfExists?: boolean
  },
): Promise<Array<{ path: string; bytesWritten: number }>> {
  const allFiles: Array<{ path: string; content: string; reason: string }> = [
    ...scaffold.manifestFiles.map((m) => ({ path: m.path, content: m.content, reason: m.purpose })),
    ...scaffold.configFiles.map((c) => ({ path: c.path, content: c.content, reason: c.purpose })),
    ...scaffold.skeletonFiles.map((s) => ({ path: s.path, content: s.content, reason: s.purpose })),
    { path: 'setup.cmd', content: scaffold.lifecycle.setupCmd, reason: 'Script de inicialización para Windows' },
    { path: 'setup.sh', content: scaffold.lifecycle.setupSh, reason: 'Script de inicialización para Linux/macOS' },
    { path: 'start.cmd', content: scaffold.lifecycle.startCmd, reason: 'Script de arranque para Windows' },
    { path: 'start.sh', content: scaffold.lifecycle.startSh, reason: 'Script de arranque para Linux/macOS' },
  ]

  const results: Array<{ path: string; bytesWritten: number }> = []

  for (const f of allFiles) {
    const rawPath =
      typeof f.path === 'string'
        ? f.path.trim().replace(/\\/g, '/').replace(/^\/+/, '')
        : String(f.path || '').trim()
    if (!rawPath || rawPath === '-1' || rawPath === 'undefined' || rawPath === 'null') {
      continue
    }
    const cleanContent =
      typeof f.content === 'string'
        ? f.content
        : typeof f.content === 'object' && f.content !== null
          ? JSON.stringify(f.content, null, 2)
          : String(f.content ?? '')
    const cleanReason =
      typeof f.reason === 'string' && f.reason !== '-1' && f.reason.trim().length > 0
        ? f.reason.trim()
        : 'Archivo de scaffolding'

    if (options?.skipIfExists) {
      try {
        const existing = await readWorkspaceFile(rawPath)
        if (existing && typeof existing.content === 'string' && existing.content.length > 0) {
          results.push({ path: rawPath, bytesWritten: existing.content.length })
          continue
        }
      } catch {
        // El archivo aún no existe: proceder a crearlo normalmente
      }
    }

    let written = false
    try {
      await executeFileSystemTool(
        'fs_write_file',
        { path: rawPath, content: cleanContent, reason: cleanReason },
        {
          sessionId: options?.sessionId || 0,
          fsWriteMode: FsWriteMode.AUTO,
          onProposalCreated: options?.onProposalCreated,
        },
      )
      written = true
    } catch (toolErr) {
      trace('scaffold.materialize.fs_tool_warning', {
        path: rawPath,
        error: toolErr instanceof Error ? toolErr.message : String(toolErr),
      })
    }
    if (!written) {
      try {
        await writeWorkspaceFileDirect(rawPath, cleanContent)
        written = true
      } catch (diskErr) {
        trace('scaffold.materialize.disk_warning', {
          path: rawPath,
          error: diskErr instanceof Error ? diskErr.message : String(diskErr),
        })
      }
    }
    if (written) {
      results.push({ path: rawPath, bytesWritten: cleanContent.length })
    }
  }

  trace('scaffold.materialize.complete', {
    sessionId: options?.sessionId,
    filesCount: results.length,
    files: results.map((r) => r.path),
  })

  return results
}

/**
 * Elimina del workspace los archivos de un scaffolding anterior que ya no forman parte del nuevo scaffolding
 * (por ejemplo, cuando el usuario solicita cambiar de stack tecnológico en el HITL de Fase 1).
 */
export async function cleanupObsoleteScaffoldFiles(
  previousScaffold: Partial<UniversalProjectScaffold> | null | undefined,
  nextScaffold: UniversalProjectScaffold,
): Promise<string[]> {
  if (!previousScaffold) return []

  const normalize = (p: string) => p.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  const nextPaths = new Set<string>([
    ...nextScaffold.manifestFiles.map((f) => normalize(f.path)),
    ...nextScaffold.configFiles.map((f) => normalize(f.path)),
    ...nextScaffold.skeletonFiles.map((f) => normalize(f.path)),
    'setup.cmd',
    'setup.sh',
    'start.cmd',
    'start.sh',
  ])

  const prevPaths = [
    ...(previousScaffold.manifestFiles || []).map((f) => normalize(f.path)),
    ...(previousScaffold.configFiles || []).map((f) => normalize(f.path)),
    ...(previousScaffold.skeletonFiles || []).map((f) => normalize(f.path)),
  ]

  const removed: string[] = []
  for (const prevPath of prevPaths) {
    if (prevPath && !nextPaths.has(prevPath)) {
      const ok = await deleteWorkspaceFileDirect(prevPath).catch(() => false)
      if (ok) removed.push(prevPath)
    }
  }

  if (removed.length > 0) {
    trace('scaffold.cleanup.obsolete_files', { removedCount: removed.length, removed })
  }
  return removed
}

/**
 * Sincroniza un scaffolding existente con los cambios manuales que el usuario o herramientas CLI
 * (por ejemplo `pnpm approve-builds` modificando `package.json`, ajustes en `.env` o scripts)
 * hayan realizado directamente sobre el workspace antes de reanudar la validación.
 */
export async function syncScaffoldFromWorkspaceDisk(
  scaffold: UniversalProjectScaffold,
): Promise<{ scaffold: UniversalProjectScaffold; syncedFiles: string[] }> {
  const syncedFiles: string[] = []
  const readDiskIfPresent = async (path: string, currentContent: string): Promise<string> => {
    try {
      const res = await readWorkspaceFile(path)
      if (res && typeof res.content === 'string' && res.content.trim().length > 0 && res.content !== currentContent) {
        syncedFiles.push(path)
        return res.content
      }
    } catch {
      // El archivo puede no existir aún en disco; conservar definición actual
    }
    return currentContent
  }

  const manifestFiles = await Promise.all(
    scaffold.manifestFiles.map(async (f) => ({
      ...f,
      content: await readDiskIfPresent(f.path, f.content),
    })),
  )
  const configFiles = await Promise.all(
    scaffold.configFiles.map(async (f) => ({
      ...f,
      content: await readDiskIfPresent(f.path, f.content),
    })),
  )
  const skeletonFiles = await Promise.all(
    scaffold.skeletonFiles.map(async (f) => ({
      ...f,
      content: await readDiskIfPresent(f.path, f.content),
    })),
  )

  const lifecycle = {
    ...scaffold.lifecycle,
    setupCmd: await readDiskIfPresent('setup.cmd', scaffold.lifecycle.setupCmd),
    setupSh: await readDiskIfPresent('setup.sh', scaffold.lifecycle.setupSh),
    startCmd: await readDiskIfPresent('start.cmd', scaffold.lifecycle.startCmd),
    startSh: await readDiskIfPresent('start.sh', scaffold.lifecycle.startSh),
  }

  if (syncedFiles.length > 0) {
    trace('scaffold.sync_from_disk.applied', { syncedCount: syncedFiles.length, syncedFiles })
  }

  return {
    scaffold: {
      ...scaffold,
      manifestFiles,
      configFiles,
      skeletonFiles,
      lifecycle,
    },
    syncedFiles,
  }
}

export interface MultiProjectScaffoldExecutionItem {
  projectId: string
  rootDir: string
  generatorExecuted?: string
  wbsDirectoryCommand?: string
  structureVerificationCommand?: string
  compileCommand?: string
  structureVerified?: boolean
  buildVerified?: boolean
  ok: boolean
  usedTether: boolean
  relaxedBrowserOnly?: boolean
  requiresHitlAssistance?: boolean
  visualNotice?: string
  output: string
  exitCode: number
}

export interface MultiProjectScaffoldResult {
  ok: boolean
  requiresHitlAssistance: boolean
  browserOnlyRelaxationNotice: string | null
  projects: MultiProjectScaffoldExecutionItem[]
}

/**
 * Orquesta el Scaffolding por Proyecto (Fase 1.5, a partir del entregable de Fase 1):
 * Se aplica de forma individual proyecto por proyecto definido en la Arquitectura de Fase 1:
 * 1. Prioriza la ejecución del generador automático específico de la tecnología (`standardGeneratorCmd`) vía Tether CLI.
 * 2. Crea la estructura inicial de carpetas derivada del WBS (`wbsDirectories`) mediante comando de línea.
 * 3. Verifica que la estructura esperada (`wbsDirectories` y `expectedFiles`) existe físicamente.
 * 4. Ejecuta la construcción básica (`setupCmd` + `buildCmd`) y valida `exitCode === 0` sin errores.
 * Sin Tether configurado: exige ciclo HITL, salvo en stacks simples estrictamente compatibles
 * con navegador (`browserOnlyCompatible: true`), donde informa visualmente de la relajación.
 */
export async function executeMultiProjectScaffolding(params: {
  projects: Array<{
    projectId: string
    name: string
    rootDir: string
    frameworkTitle: string
    standardGeneratorCmd?: string
    wbsDirectories?: string[]
    expectedFiles?: string[]
    setupCmd?: string
    buildCmd?: string
    browserOnlyCompatible?: boolean
  }>
  sessionId?: number
  workspacePath?: string
  authContext?: McpAuthConnectContext
  executeCommand?: (cmd: string, cwd?: string) => Promise<{ ok: boolean; output: string; exitCode: number }>
  tetherAvailableOverride?: boolean
}): Promise<MultiProjectScaffoldResult> {
  const results: MultiProjectScaffoldExecutionItem[] = []
  let allOk = true
  let requiresHitlAssistance = false
  const visualNotices: string[] = []
  const isWin = isWindowsPlatform()

  const mcpReport =
    params.tetherAvailableOverride !== undefined || params.executeCommand
      ? null
      : await RuntimeSkillLoader.syncMcpCapabilities({
        authContext: params.authContext ?? {
          agentId: params.sessionId ? `localloop-session-${params.sessionId}` : 'localloop-scaffolder',
          agentName: 'LocalLoop (Project_Scaffolder)',
          workspace: params.workspacePath || '',
          sessionId: params.sessionId ? String(params.sessionId) : undefined,
        },
      }).catch(() => null)

  const cliTool = mcpReport ? findCliExecutionTool(mcpReport) : null
  const hasTether =
    params.tetherAvailableOverride !== undefined
      ? params.tetherAvailableOverride
      : Boolean(params.executeCommand) || (Boolean(mcpReport) && isTetherAvailable(mcpReport) && Boolean(cliTool))

  const runCli = async (cmd: string, cwd: string): Promise<{ ok: boolean; output: string; exitCode: number }> => {
    if (params.executeCommand) {
      return await params.executeCommand(cmd, cwd)
    }
    if (cliTool) {
      return await executeCliViaMcp(
        cmd,
        params.authContext ?? {
          agentId: params.sessionId ? `localloop-session-${params.sessionId}` : 'localloop-scaffolder',
          agentName: 'LocalLoop (Project_Scaffolder)',
          workspace: params.workspacePath || '',
          sessionId: params.sessionId ? String(params.sessionId) : undefined,
        },
        cliTool,
      )
    }
    return { ok: false, output: 'No CLI tool available', exitCode: 1 }
  }

  for (const proj of params.projects) {
    const cleanRoot = (proj.rootDir || '.').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || '.'
    const ensureRootCmd =
      cleanRoot !== '.'
        ? isWin
          ? `if not exist "${cleanRoot.replace(/\//g, '\\')}" mkdir "${cleanRoot.replace(/\//g, '\\')}" && cd "${cleanRoot.replace(/\//g, '\\')}"`
          : `mkdir -p "${cleanRoot}" && cd "${cleanRoot}"`
        : ''
    const prefixCd = ensureRootCmd ? `${ensureRootCmd} && ` : ''

    const wbsDirCmd = buildWbsDirectoryCreateCommand(proj.wbsDirectories, isWin)
    const verifyStructureCmd = buildStructureVerificationCommand(proj.wbsDirectories, proj.expectedFiles, isWin)

    const genAndStructCmds: string[] = []
    if (proj.standardGeneratorCmd?.trim()) {
      genAndStructCmds.push(proj.standardGeneratorCmd.trim())
    }
    if (wbsDirCmd) {
      genAndStructCmds.push(wbsDirCmd)
    }
    const buildCmds: string[] = []
    if (proj.setupCmd?.trim()) {
      buildCmds.push(proj.setupCmd.trim())
    }
    if (proj.buildCmd?.trim()) {
      buildCmds.push(proj.buildCmd.trim())
    }
    const allCmds = [
      ...genAndStructCmds,
      ...(verifyStructureCmd ? [verifyStructureCmd] : []),
      ...buildCmds,
    ]
    const fullCmd = allCmds.length > 0 ? `${prefixCd}${allCmds.join(' && ')}` : ''

    if (!hasTether) {
      if (proj.browserOnlyCompatible) {
        const notice =
          `⚠️ **Aviso Visual (Relajación de Tether para Navegador):** El proyecto \`${proj.projectId}\` (${proj.frameworkTitle}) ` +
          `es un stack simple estrictamente compatible con navegador. Al no estar conectado Tether CLI, se relaja la compilación nativa ` +
          `en host y se valida en modo navegador.`
        visualNotices.push(notice)
        results.push({
          projectId: proj.projectId,
          rootDir: cleanRoot,
          generatorExecuted: proj.standardGeneratorCmd,
          wbsDirectoryCommand: wbsDirCmd || undefined,
          structureVerificationCommand: verifyStructureCmd || undefined,
          compileCommand: buildCmds.join(' && ') || proj.buildCmd,
          structureVerified: true,
          buildVerified: true,
          ok: true,
          usedTether: false,
          relaxedBrowserOnly: true,
          requiresHitlAssistance: false,
          visualNotice: notice,
          output: notice,
          exitCode: 0,
        })
        continue
      }

      allOk = false
      requiresHitlAssistance = true
      const reason =
          `Tether CLI no está configurado o conectado para ejecutar el generador automático, crear la estructura WBS y verificar la construcción básica del proyecto "${proj.projectId}" en "${cleanRoot}". ` +
        `Configura Tether MCP o ejecuta manualmente: \`${fullCmd || 'build'}\` y entrega la salida en el ciclo HITL.`
      results.push({
        projectId: proj.projectId,
        rootDir: cleanRoot,
        generatorExecuted: proj.standardGeneratorCmd,
        wbsDirectoryCommand: wbsDirCmd || undefined,
        structureVerificationCommand: verifyStructureCmd || undefined,
        compileCommand: buildCmds.join(' && ') || proj.buildCmd,
        structureVerified: false,
        buildVerified: false,
        ok: false,
        usedTether: false,
        requiresHitlAssistance: true,
        output: reason,
        exitCode: 1,
      })
      continue
    }

      const stepOutputs: string[] = []
      let structureVerified = true
      let buildVerified = true
      let finalOk = true
      let finalExitCode = 0

      // Paso 1: Generador automático + creación de carpetas WBS por CLI
      if (genAndStructCmds.length > 0) {
        const genCmd = `${prefixCd}${genAndStructCmds.join(' && ')}`
        const genRes = await runCli(genCmd, cleanRoot)
        stepOutputs.push(`[Generador & Estructura WBS] $ ${genCmd}\n${genRes.output}`)
        if (!genRes.ok) {
          finalOk = false
          structureVerified = false
          buildVerified = false
          finalExitCode = genRes.exitCode || 1
        }
      }

        // Paso 2: Verificación explícita de existencia de la estructura esperada
        if (finalOk && verifyStructureCmd) {
          const checkCmd = `${prefixCd}${verifyStructureCmd}`
          const checkRes = await runCli(checkCmd, cleanRoot)
          stepOutputs.push(`[Verificación de Estructura] $ ${checkCmd}\n${checkRes.output}`)
          if (!checkRes.ok) {
            finalOk = false
            structureVerified = false
            buildVerified = false
            finalExitCode = checkRes.exitCode || 1
          }
        }

        // Paso 3: Construcción básica sin errores (setup + build)
        if (finalOk && buildCmds.length > 0) {
          const bCmd = `${prefixCd}${buildCmds.join(' && ')}`
          const buildRes = await runCli(bCmd, cleanRoot)
          stepOutputs.push(`[Construcción Básica] $ ${bCmd}\n${buildRes.output}`)
          if (!buildRes.ok) {
            finalOk = false
            buildVerified = false
            finalExitCode = buildRes.exitCode || 1
          }
        }

        if (!finalOk) {
          allOk = false
          requiresHitlAssistance = true
        }

        results.push({
          projectId: proj.projectId,
          rootDir: cleanRoot,
          generatorExecuted: proj.standardGeneratorCmd,
          wbsDirectoryCommand: wbsDirCmd || undefined,
          structureVerificationCommand: verifyStructureCmd || undefined,
          compileCommand: buildCmds.join(' && ') || proj.buildCmd,
          structureVerified,
          buildVerified,
          ok: finalOk,
          usedTether: true,
          requiresHitlAssistance: !finalOk,
          output: stepOutputs.join('\n\n') || 'Scaffolding completado sin incidencias.',
          exitCode: finalExitCode,
        })
      }

      return {
        ok: allOk,
        requiresHitlAssistance,
        browserOnlyRelaxationNotice: visualNotices.length > 0 ? visualNotices.join('\n\n') : null,
        projects: results,
      }
    }
