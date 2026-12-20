import { trace } from '../../../diagnostics'
import {
  getActiveWorkspacePath,
  getVirtualFile,
  readWorkspaceFile,
  writeWorkspaceFileDirect,
} from '../../../fs/workspace-fs'
import { getFileSystemToolSpecs } from '../../../fs/fs-tools'
import {
  extractCleanSourceCode,
  isValidSourceCodeForPath,
} from '../../../sandbox/code-runner'
import {
  executeCliViaMcp,
  findCliExecutionTool,
  isTetherAvailable,
  isContext7Available,
  type McpAuthConnectContext,
} from '../../../mcp/mcp-client'
import {
  validateExecutionWithLld,
  type LldExecutionValidationResult,
} from './lld-execution-validator'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { getSessionCallbacks } from '../../agent-graph'
import { appendSessionMessage } from '../../../memory/app-db'
import { upsertScopedEngramArtifact } from '../../../memory/engram-memory'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import {
  assemblePhaseContext,
  formatE2eInterfaceAtlasMarkdown,
} from '../../context/context-assembler'
import { extractComponentInterfaceDigest } from '../../context/interface-digest-extractor'
import {
  createRepairAttemptLedger,
  extractImplicatedFilePathsFromError,
  formatRepairAttemptLedgerMarkdown,
  recordAndPersistLearnedGuardrail,
  recordRepairAttempt,
} from '../../context/error-learning'
import type {
  ComponentInterfaceDigest,
  LearnedGuardrail,
  SDLCStateType,
} from '../../sdlc-state'

export interface StaticIntegrationIssue {
  kind: 'MISSING_RELATIVE_MODULE' | 'MISSING_NAMED_EXPORT' | 'UNDECLARED_DEPENDENCY'
  sourceFile: string
  targetRef: string
  symbol?: string
  message: string
}

export interface StaticIntegrationAuditResult {
  ok: boolean
  checkedFiles: number
  issues: StaticIntegrationIssue[]
  summary: string
}

export interface ProductionQualityStageResult {
  stage: 'static_integration' | 'build' | 'typecheck' | 'test'
  command?: string
  ok: boolean
  skipped?: boolean
  exitCode?: number
  outputSummary: string
}

export interface CompilationVerificationResult {
  ok: boolean
  usedTether: boolean
  toolName?: string
  command?: string
  output: string
  repairedFiles: string[]
  attempts: number
  error?: string
  lldReason?: string
  learnedGuardrails?: LearnedGuardrail[]
  updatedDigests?: Record<string, ComponentInterfaceDigest>
  staticAudit?: StaticIntegrationAuditResult
  qualityStages?: ProductionQualityStageResult[]
}

const NODE_BUILTIN_MODULES = new Set([
  'assert', 'buffer', 'child_process', 'cluster', 'console', 'constants', 'crypto',
  'dgram', 'dns', 'domain', 'events', 'fs', 'http', 'http2', 'https', 'inspector',
  'module', 'net', 'os', 'path', 'perf_hooks', 'process', 'punycode', 'querystring',
  'readline', 'repl', 'stream', 'string_decoder', 'timers', 'tls', 'tty', 'url',
  'util', 'v8', 'vm', 'worker_threads', 'zlib',
])

function normalizePosixPath(p: string): string {
  const parts = p.replace(/\\/g, '/').replace(/^\.\//, '').split('/')
  const stack: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0) stack.pop()
    } else {
      stack.push(part)
    }
  }
  return stack.join('/')
}

function resolveRelativeImportPath(fromFile: string, specifier: string): string[] {
  const dirParts = normalizePosixPath(fromFile).split('/')
  dirParts.pop()
  const joined = normalizePosixPath([...dirParts, specifier].join('/'))
  const baseNoJs = joined.replace(/\.(?:js|mjs|jsx)$/i, '')
  const candidates = new Set<string>([joined])
  if (!/\.[a-z0-9]+$/i.test(joined)) {
    for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js']) {
      candidates.add(`${joined}${ext}`)
    }
  } else if (baseNoJs !== joined) {
    for (const ext of ['.ts', '.tsx', '.js', '.jsx']) {
      candidates.add(`${baseNoJs}${ext}`)
    }
  }
  return Array.from(candidates)
}

function extractExportedSymbols(content: string): { symbols: Set<string>; hasWildcardReExport: boolean } {
  const symbols = new Set<string>()
  const hasWildcardReExport = /\bexport\s+\*\s+from\s+['"]/.test(content)

  const declRegex =
    /\bexport\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:class|function|const|let|var|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g
  let m: RegExpExecArray | null
  while ((m = declRegex.exec(content)) !== null) {
    if (m[1]) symbols.add(m[1])
  }

  const braceExportRegex = /\bexport\s+(?:type\s+)?\{([^}]+)\}/g
  while ((m = braceExportRegex.exec(content)) !== null) {
    const items = m[1].split(',')
    for (const raw of items) {
      const clean = raw.replace(/\btype\b/g, '').trim()
      if (!clean) continue
      const asParts = clean.split(/\s+as\s+/i)
      const exportedName = (asParts[1] || asParts[0]).trim()
      if (exportedName) symbols.add(exportedName)
    }
  }

  if (/\bexport\s+default\b/.test(content)) {
    symbols.add('default')
  }

  return { symbols, hasWildcardReExport }
}

/**
 * Auditoría estática determinista de integración entre componentes y fases:
 * 1. Verifica que todo `import` relativo entre archivos TS/JS resuelva a un archivo real en el workspace.
 * 2. Verifica que todo símbolo nombrado (`import { X } from './y'`) exista como `export` en el módulo destino.
 * 3. Si existe `package.json`, verifica que los paquetes npm externos importados estén declarados.
 */
export async function runStaticCrossComponentIntegrationAudit(
  state: SDLCStateType,
): Promise<StaticIntegrationAuditResult> {
  const filesMap = new Map<string, string>()

  const addIfSource = (rawPath: string | undefined, content: string | undefined) => {
    if (!rawPath || typeof content !== 'string') return
    const norm = normalizePosixPath(rawPath)
    if (!norm || norm.startsWith('.localloop/')) return
    filesMap.set(norm, content)
  }

  for (const comp of Object.values(state.componentsGraph || {})) {
    for (const f of comp.files || []) {
      addIfSource(f.path, f.content)
    }
    if (comp.targetPath && !filesMap.has(normalizePosixPath(comp.targetPath))) {
      const vf = getVirtualFile(comp.targetPath)
      if (vf) addIfSource(comp.targetPath, vf)
    }
  }

  for (const entry of ['src/main.ts', 'src/main.tsx', 'src/index.ts']) {
    if (!filesMap.has(entry)) {
      const vf = getVirtualFile(entry)
      if (vf) addIfSource(entry, vf)
    }
  }

  // Recopilar paquetes permitidos estrictamente desde Fase 1.5 o package.json del workspace/proyectos
  let declaredPackages: Set<string> | null = null
  const phase15Pkgs = new Set<string>()
  let hasPhase15Profile = false
  for (const rules of Object.values(state.projectCodingRules || {})) {
    if (Array.isArray(rules?.allowedExternalPackages)) {
      hasPhase15Profile = true
      for (const p of rules.allowedExternalPackages) {
        if (p?.trim()) phase15Pkgs.add(p.trim())
      }
    }
  }
  for (const proj of state.projects || []) {
    if (Array.isArray(proj.allowedExternalPackages)) {
      hasPhase15Profile = true
      for (const p of proj.allowedExternalPackages) {
        if (p?.trim()) phase15Pkgs.add(p.trim())
      }
    }
  }
  if (hasPhase15Profile) {
    declaredPackages = phase15Pkgs
  } else {
    const pkgCandidates = [
      'package.json',
      ...(state.projects || [])
        .map((p) => (p.rootDir && p.rootDir !== '.' ? `${normalizePosixPath(p.rootDir)}/package.json` : ''))
        .filter(Boolean),
    ]
    const collected = new Set<string>()
    let foundAnyPkg = false
    for (const pkgPath of pkgCandidates) {
      const pkgRaw = getVirtualFile(pkgPath)
      if (!pkgRaw) continue
      try {
        const pkg = JSON.parse(pkgRaw) as Record<string, any>
        foundAnyPkg = true
        for (const k of [
          ...Object.keys(pkg.dependencies || {}),
          ...Object.keys(pkg.devDependencies || {}),
          ...Object.keys(pkg.peerDependencies || {}),
        ]) {
          collected.add(k)
        }
      } catch {
        // ignore invalid json
      }
    }
    declaredPackages = foundAnyPkg ? collected : null
  }

  const issues: StaticIntegrationIssue[] = []
  let checkedFiles = 0

  for (const [filePath, content] of filesMap.entries()) {
    if (!/\.(?:ts|tsx|js|jsx|mjs)$/i.test(filePath)) continue
    checkedFiles++

    const importRegex =
      /^\s*import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/gm
    let m: RegExpExecArray | null
    while ((m = importRegex.exec(content)) !== null) {
      const clause = (m[1] || '').trim()
      const spec = (m[2] || '').trim()
      if (!spec) continue

      // Ignorar assets no-JS/TS (CSS, imágenes, JSON, etc.)
      if (/\.(?:css|scss|less|svg|png|jpg|jpeg|webp|gif|woff2?|json|html|wasm)$/i.test(spec)) {
        continue
      }

      if (spec.startsWith('./') || spec.startsWith('../')) {
        const candidates = resolveRelativeImportPath(filePath, spec)
        let resolvedPath: string | undefined
        let resolvedContent: string | undefined

        for (const cand of candidates) {
          if (filesMap.has(cand)) {
            resolvedPath = cand
            resolvedContent = filesMap.get(cand)
            break
          }
          const vf = getVirtualFile(cand)
          if (vf !== undefined) {
            resolvedPath = cand
            resolvedContent = vf
            break
          }
        }

        if (!resolvedPath) {
          // Intentar lectura física antes de reportar error si hay handle real
          for (const cand of candidates) {
            try {
              const rf = await readWorkspaceFile(cand)
              if (rf?.content !== undefined) {
                resolvedPath = cand
                resolvedContent = rf.content
                break
              }
            } catch {
              // no existe
            }
          }
        }

        if (!resolvedPath) {
          issues.push({
            kind: 'MISSING_RELATIVE_MODULE',
            sourceFile: filePath,
            targetRef: spec,
            message: `${filePath}: no se puede resolver el módulo relativo "${spec}" (archivo inexistente en el workspace).`,
          })
          continue
        }

        // Verificar símbolos nombrados importados contra los exports reales del archivo destino
        if (resolvedContent !== undefined) {
          const braceMatch = /\{([^}]+)\}/.exec(clause)
          if (braceMatch?.[1]) {
            const { symbols, hasWildcardReExport } = extractExportedSymbols(resolvedContent)
            if (!hasWildcardReExport) {
              const importedItems = braceMatch[1].split(',')
              for (const rawItem of importedItems) {
                const clean = rawItem.replace(/\btype\b/g, '').trim()
                if (!clean) continue
                const importedName = clean.split(/\s+as\s+/i)[0].trim()
                if (importedName && !symbols.has(importedName)) {
                  issues.push({
                    kind: 'MISSING_NAMED_EXPORT',
                    sourceFile: filePath,
                    targetRef: resolvedPath,
                    symbol: importedName,
                    message: `${filePath}: importa "${importedName}" desde "${spec}" (${resolvedPath}), pero dicho símbolo no está exportado en el módulo destino.`,
                  })
                }
              }
            }
          }
        }
      } else if (declaredPackages) {
        if (spec.startsWith('node:') || spec.startsWith('http://') || spec.startsWith('https://')) {
          continue
        }
        const pkgName = spec.startsWith('@')
          ? spec.split('/').slice(0, 2).join('/')
          : spec.split('/')[0]
        if (
          pkgName &&
          !NODE_BUILTIN_MODULES.has(pkgName) &&
          !declaredPackages.has(pkgName)
        ) {
          issues.push({
            kind: 'UNDECLARED_DEPENDENCY',
            sourceFile: filePath,
            targetRef: pkgName,
            message: `${filePath}: importa el paquete externo "${pkgName}", que no está declarado en los manifiestos/allowedExternalPackages de Fase 1.5.`,
          })
        }
      }
    }
  }

  return {
    ok: issues.length === 0,
    checkedFiles,
    issues,
    summary:
      issues.length === 0
        ? `Auditoría estática de integración superada (${checkedFiles} archivo(s) verificados sin imports ni exports rotos).`
        : `Se detectaron ${issues.length} error(es) de integración entre componentes:\n${issues.map((i) => `- ${i.message}`).join('\n')}`,
  }
}

/**
 * Determina las etapas del Gate de Calidad para Producción de forma 100% AGNÓSTICA DE TECNOLOGÍA,
 * usando EXCLUSIVAMENTE los comandos declarados por el LLD en `frameworkConfig` y `projectScaffold`
 * (sin hardcodear nunca `tsc`, `vite`, `npm`, `pnpm` ni ningún comando ligado a un lenguaje concreto):
 * 1. Compilación / empaquetado de producción (`frameworkConfig.buildCommand`)
 * 2. Regresión completa de pruebas integradas (`frameworkConfig.testCommand` o `projectScaffold.lifecycle.testCmd`)
 * 3. Validación E2E declarada por el proyecto (`projectScaffold.testing.e2eTestRunner`, si es un comando distinto)
 */
export function resolveProductionQualityGateStages(
  state: SDLCStateType,
  primaryBuildCmd?: string,
): Array<{ stage: 'build' | 'test'; command: string; purpose: string }> {
  const stages: Array<{ stage: 'build' | 'test'; command: string; purpose: string }> = []
  const seen = new Set<string>()

  const pushStage = (stage: 'build' | 'test', rawCmd: string | undefined, purpose: string) => {
    const cmd = (rawCmd || '').trim()
    if (!cmd || cmd.toLowerCase() === 'test') return
    const key = cmd.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    stages.push({ stage, command: cmd, purpose })
  }

  const declaredBuild = (primaryBuildCmd || state.frameworkConfig?.buildCommand || '').trim()
  pushStage(
    'build',
    declaredBuild,
    `Compilación e integración global de producción (${state.projectScaffold?.frameworkTitle || state.frameworkConfig?.framework || state.projectScaffold?.runtime || 'proyecto'})`,
  )

  const declaredTest = (
    state.frameworkConfig?.testCommand ||
    state.projectScaffold?.lifecycle?.testCmd ||
    ''
  ).trim()
  pushStage(
    'test',
    declaredTest,
    'Regresión completa de pruebas sobre todos los componentes integrados (detecta roturas en componentes ya verificados)',
  )

  return stages
}

/**
 * Valida y corrige rutas de importación relativas rotas o importaciones alucinadas
 * en todos los archivos TypeScript de `src/` antes del arranque o compilación.
 */
export async function validateAndCleanWorkspaceImports(): Promise<string[]> {
  const correctedFiles: string[] = []

  // Lista de archivos TypeScript conocidos en el workspace
  const knownFiles: Array<{ path: string; content: string }> = []
  const candidatesToCheck = [
    'src/main.ts',
    'src/main.tsx',
    'index.html',
    'vite.config.ts',
  ]

  // Recoger archivos virtuales y físicos
  for (const p of candidatesToCheck) {
    const vf = getVirtualFile(p)
    if (vf) {
      knownFiles.push({ path: p, content: vf })
    } else {
      try {
        const rf = await readWorkspaceFile(p)
        if (rf?.content) knownFiles.push({ path: p, content: rf.content })
      } catch {
        // archivo no existe
      }
    }
  }

  // Corregir vite.config.ts si tiene 'test' sin referencia de tipos
  const viteConfig = knownFiles.find((f) => f.path === 'vite.config.ts')
  if (viteConfig && viteConfig.content.includes('test:') && !viteConfig.content.includes('/// <reference types="vitest" />')) {
    const fixedContent = `/// <reference types="vitest" />\n${viteConfig.content}`
    await writeWorkspaceFileDirect('vite.config.ts', fixedContent)
    correctedFiles.push('vite.config.ts')
  }

  // Corregir imports en src/main.ts
  const mainTs = knownFiles.find((f) => f.path === 'src/main.ts' || f.path === 'src/main.tsx')
  if (mainTs && mainTs.content) {
    let content = mainTs.content
    let modified = false

    // Eliminar importaciones alucinadas de DOM
    if (/from\s+['"](?:dom|html|browser|std)['"]/i.test(content)) {
      content = content.replace(
        /^\s*import\s+(?:type\s+)?\{[^}]*\}\s+from\s+['"](?:dom|html|browser|std)['"];?\s*\n?/gim,
        '',
      )
      modified = true
    }

    if (modified) {
      await writeWorkspaceFileDirect(mainTs.path, content)
      correctedFiles.push(mainTs.path)
    }
  }

  return correctedFiles
}

/**
 * Verifica y resuelve automáticamente errores de compilación y arranque de la aplicación generada.
 * Si Tether MCP está disponible:
 * 1. Ejecuta el comando real de compilación o arranque (`npm run build` o `npx tsc --noEmit`).
 * 2. Si se detectan errores de compilación, activa el bucle de auto-reparación asistido por LLM.
 * 3. Re-ejecuta la compilación con Tether hasta resolver los errores (hasta 3 iteraciones).
 * Si Tether no está conectado, realiza validación estática de resolución de módulos y dependencias.
 */
export async function verifyAndRepairApplicationCompilation(
  state: SDLCStateType,
  options?: {
    maxRepairIterations?: number
    authContext?: McpAuthConnectContext
    validateWithLld?: (params: {
      command: string
      output: string
      exitCode: number
    }) => Promise<LldExecutionValidationResult | null>
  },
): Promise<CompilationVerificationResult> {
  const maxIterations = options?.maxRepairIterations ?? 3
  const callbacks = state.sessionId ? getSessionCallbacks(state.sessionId) : undefined
  const buildCmd = (
    state.frameworkConfig?.buildCommand ||
    state.projectScaffold?.lifecycle?.testCmd ||
    ''
  ).trim()

  // Paso 0: Limpieza estática previa de imports + Auditoría estática de integración entre componentes
  const preCleaned = await validateAndCleanWorkspaceImports()
  const repairedFiles: string[] = [...preCleaned]
  const initialStaticAudit = await runStaticCrossComponentIntegrationAudit(state)

  const authContext: McpAuthConnectContext = {
    agentId: state.sessionId ? `localloop-session-${state.sessionId}` : 'localloop-verifier',
    agentName: 'LocalLoop (Compilation_Verifier)',
    workspace:
      state.workspacePath ||
      getActiveWorkspacePath() ||
      (state.mcpServerConfig as any)?.workspace ||
      '',
    sessionId: state.sessionId ? String(state.sessionId) : undefined,
    ...(options?.authContext || {}),
  }
  if (!authContext.sessionId && state.sessionId) {
    authContext.sessionId = String(state.sessionId)
  }

  // Sincronizar capacidades MCP para asegurar que Tether está descubierto y registrado en memoria
  const mcpReport = await RuntimeSkillLoader.syncMcpCapabilities({ authContext }).catch(() => null)
  const cliTool = findCliExecutionTool(mcpReport)
  const hasTether = isTetherAvailable(mcpReport) && Boolean(cliTool)

  if (!hasTether || !cliTool) {
    trace(
      initialStaticAudit.ok
        ? '[SDLCGraph] Tether CLI no disponible. Auditoría estática de integración superada.'
        : `[SDLCGraph] Tether CLI no disponible. Auditoría estática detectó ${initialStaticAudit.issues.length} error(es) de integración entre componentes.`,
    )
    const qualityStages: ProductionQualityStageResult[] = [
      {
        stage: 'static_integration',
        ok: initialStaticAudit.ok,
        outputSummary: initialStaticAudit.summary,
      },
      {
        stage: 'build',
        command: buildCmd,
        ok: false,
        skipped: true,
        outputSummary: 'No ejecutado en runtime (Tether CLI no conectado)',
      },
    ]
    return {
      ok: initialStaticAudit.ok,
      usedTether: false,
      command: buildCmd,
      output: initialStaticAudit.summary,
      repairedFiles,
      attempts: 1,
      error: initialStaticAudit.ok ? undefined : initialStaticAudit.summary,
      staticAudit: initialStaticAudit,
      qualityStages,
    }
  }

  const gateStages = resolveProductionQualityGateStages(state, buildCmd)
  if (gateStages.length === 0) {
    trace('[SDLCGraph] No hay comandos de build/test declarados en el scaffolding del proyecto. Se aplica auditoría estática de integración.')
    return {
      ok: initialStaticAudit.ok,
      usedTether: false,
      output: initialStaticAudit.summary,
      repairedFiles,
      attempts: 1,
      error: initialStaticAudit.ok ? undefined : initialStaticAudit.summary,
      staticAudit: initialStaticAudit,
      qualityStages: [
        {
          stage: 'static_integration',
          ok: initialStaticAudit.ok,
          outputSummary: initialStaticAudit.summary,
        },
      ],
    }
  }
  trace(
    `[SDLCGraph] Iniciando Gate de Calidad para Producción con Tether CLI (${cliTool.qualifiedName}): etapas [${gateStages.map((s) => `${s.stage}:${s.command}`).join(' → ')}]...`,
  )

  if (callbacks && state.sessionId) {
    callbacks.onThinking?.({
      sessionId: state.sessionId,
      thought: `Ejecutando Gate de Producción con Tether (${cliTool.qualifiedName}): ${gateStages.map((s) => s.command).join(' → ')}...`,
      phase: 'executing_tools',
      sdlcPhase: '4_E2E_BUSINESS_AUDIT',
      activeTool: cliTool.qualifiedName,
    })
  }

  let attempt = 0
  let lastOutput = ''
  let lastExitCode = 0
  let lastLldReason = ''
  let lastFailingCommand = buildCmd
  let isClean = false
  let initialFailureText = ''
  let lastStageResults: ProductionQualityStageResult[] = []
  const repairLedger = createRepairAttemptLedger('compilation')
  const learnedGuardrails: LearnedGuardrail[] = []
  const updatedDigests: Record<string, ComponentInterfaceDigest> = {}

  while (attempt < maxIterations) {
    attempt++
    trace(`[SDLCGraph] Intento ${attempt}/${maxIterations} del Gate de Producción mediante Tether (${gateStages.length} etapa(s))`)

    let allStagesCleanThisAttempt = true
    let failedLldValidation: LldExecutionValidationResult | null = null
    const attemptStageResults: ProductionQualityStageResult[] = []

    for (const stageDef of gateStages) {
      if (callbacks && state.sessionId) {
        callbacks.onThinking?.({
          sessionId: state.sessionId,
          thought: `[Tether CLI · ${stageDef.stage}] Ejecutando: "${stageDef.command}" (intento ${attempt}/${maxIterations})...`,
          phase: 'executing_tools',
          sdlcPhase: '4_E2E_BUSINESS_AUDIT',
          activeTool: cliTool.qualifiedName,
        })
      }

      const execRes = await executeCliViaMcp(stageDef.command, authContext, cliTool)
      lastOutput = execRes.output
      lastExitCode = execRes.exitCode
      lastFailingCommand = stageDef.command

      const lldValidation = await validateExecutionWithLld({
        command: stageDef.command,
        output: lastOutput,
        exitCode: lastExitCode,
        expectedPurpose: stageDef.purpose,
        sessionId: state.sessionId ? String(state.sessionId) : undefined,
        customValidator: options?.validateWithLld,
      })
      lastLldReason = lldValidation.reason

      const stageOk = execRes.ok && lldValidation.isValid
      attemptStageResults.push({
        stage: stageDef.stage,
        command: stageDef.command,
        ok: stageOk,
        exitCode: execRes.exitCode,
        outputSummary: stageOk
          ? lldValidation.reason
          : `${lldValidation.reason} | ${execRes.output.slice(0, 300)}`,
      })

      if (state.sessionId) {
        await appendSessionMessage({
          sessionId: state.sessionId,
          role: 'tool',
          toolName: cliTool.qualifiedName,
          content: `[Tether CLI] Comando: "${stageDef.command}" (etapa: ${stageDef.stage} | intento ${attempt}/${maxIterations}) | Código: ${execRes.exitCode} | Dictamen LLD: ${stageOk ? 'EXITOSO' : 'FALLIDO'}\nMotivo LLD: ${lldValidation.reason}\n\n${execRes.output.slice(0, 1500)}`,
        }).catch(() => {})
        callbacks?.onStepUpdate?.(state.sessionId)
      }

      if (callbacks && state.sessionId) {
        callbacks.onThinking?.({
          sessionId: state.sessionId,
          thought: stageOk
            ? `[Tether CLI · ${stageDef.stage}] Etapa superada ("${stageDef.command}"): ${lldValidation.reason}`
            : `[Tether CLI · ${stageDef.stage}] Fallo detectado ("${stageDef.command}"): ${lldValidation.reason}. Iniciando auto-reparación...`,
          phase: 'thinking',
          sdlcPhase: '4_E2E_BUSINESS_AUDIT',
          activeTool: cliTool.qualifiedName,
        })
      }

      if (!stageOk) {
        allStagesCleanThisAttempt = false
        failedLldValidation = lldValidation
        break
      }
    }

    lastStageResults = attemptStageResults
    const lldValidation = failedLldValidation || {
      isValid: true,
      reason: lastLldReason || 'Todas las etapas del Gate de Producción superadas.',
      validatedBy: 'deterministic_rules' as const,
    }
    const isCleanCompilation = allStagesCleanThisAttempt

    if (isCleanCompilation) {
      isClean = true
      trace(`[SDLCGraph] ✅ Compilación y arranque verificados exitosamente con Tether CLI y confirmados por LLD en el intento ${attempt}.`)
      if (attempt > 1 && repairedFiles.length > 0) {
        if (repairLedger.attempts.length > 0) {
          repairLedger.attempts[repairLedger.attempts.length - 1].outcome = 'RESOLVED'
        }
        const learned = await recordAndPersistLearnedGuardrail({
          sessionId: state.sessionId,
          scopeHint: 'compilation',
          errorText: initialFailureText || lastOutput,
          repairedFiles,
        })
        if (learned) learnedGuardrails.push(learned)

        // Refrescar el digest de interfaces de los componentes cuyos archivos fueron reparados
        for (const comp of Object.values(state.componentsGraph)) {
          if (comp.files?.some((f) => repairedFiles.includes(f.path))) {
            const refreshedDigest = extractComponentInterfaceDigest({
              component: comp,
              unitEvidence: state.unitEvidences?.[comp.id],
              approvedDesign: state.technicalDesigns?.[comp.id]?.[0],
            })
            updatedDigests[comp.id] = refreshedDigest
            await upsertScopedEngramArtifact({
              sessionId: state.sessionId,
              scope: `component_${comp.id}`,
              artifactType: 'component_interface_digest',
              title: `Digest de Interfaces Actualizado (post-reparación): ${comp.name} (${comp.id})`,
              payload: refreshedDigest,
              tags: [`comp:${comp.id}`, 'interface_digest', 'post_repair'],
            }).catch(() => {})
          }
        }
      }
      break
    }

    if (!initialFailureText) {
      initialFailureText = `${lldValidation.reason}\n${lastOutput}`
    }

    trace(
      `[SDLCGraph] ❌ Fallo de compilación confirmado por LLD (intento ${attempt}/${maxIterations}, exitCode ${lastExitCode}):\n${lldValidation.reason}\n${lastOutput}`,
    )

    if (callbacks && state.sessionId) {
      callbacks.onThinking?.({
        sessionId: state.sessionId,
        thought: `Error de compilación detectado con Tether en intento ${attempt}: ${lldValidation.reason}. Iniciando auto-reparación...`,
        phase: 'thinking',
        sdlcPhase: '4_E2E_BUSINESS_AUDIT',
      })
    }

    // Activar bucle de auto-reparación asistido por LLM (quirúrgico + cache-first + RepairAttemptLedger)
    try {
      const allSourceFiles: Array<{ path: string; content: string }> = []
      for (const comp of Object.values(state.componentsGraph)) {
        for (const f of comp.files || []) {
          if (!allSourceFiles.some((x) => x.path === f.path)) {
            allSourceFiles.push(f)
          }
        }
      }

      const mainTsFile = getVirtualFile('src/main.ts')
      if (mainTsFile && !allSourceFiles.some((x) => x.path === 'src/main.ts')) {
        allSourceFiles.push({ path: 'src/main.ts', content: mainTsFile })
      }

      // Selección quirúrgica: inyectar íntegros (sin cortar a 1500 chars) solo los archivos implicados en el error
      const implicatedPaths = extractImplicatedFilePathsFromError(
        `${lldValidation.reason}\n${(lldValidation.detectedErrors || []).join('\n')}\n${lastOutput}`,
        allSourceFiles.map((f) => f.path),
      )
      const selectedFiles =
        implicatedPaths.length > 0
          ? allSourceFiles.filter((f) => implicatedPaths.includes(f.path))
          : allSourceFiles.slice(0, 4)

      const filesSection = selectedFiles
        .map((f) =>
          implicatedPaths.length > 0
            ? `--- "${f.path}" (ARCHIVO IMPLICADO COMPLETO) ---\n${f.content}`
            : `--- "${f.path}" ---\n${f.content.slice(0, 6000)}`,
        )
        .join('\n\n')

      // Construir Atlas Comprimido de Interfaces para validar imports/exports entre archivos sanos
      const atlasDigests: Record<string, ComponentInterfaceDigest> = {
        ...(state.componentInterfaceDigests || {}),
      }
      for (const comp of Object.values(state.componentsGraph)) {
        if (!atlasDigests[comp.id]) {
          atlasDigests[comp.id] = extractComponentInterfaceDigest({
            component: comp,
            unitEvidence: state.unitEvidences?.[comp.id],
            approvedDesign: state.technicalDesigns?.[comp.id]?.[0],
          })
        }
      }
      const atlasMarkdown = formatE2eInterfaceAtlasMarkdown({
        digests: atlasDigests,
        dagOrder: Object.keys(state.componentsGraph),
        maxTokenBudget: 2400,
      })

      const hasContext7 = isContext7Available(mcpReport)
      const context7Hint = hasContext7
        ? '\n4. Si el error de compilación se debe a dependencias obsoletas, cambios en frameworks o signaturas de librerías externas, dispones de herramientas Context7 validadas (mcp_context7_*). Úsalas para consultar la documentación oficial vigente.'
        : ''

      const repairSkillCtx = RuntimeSkillLoader.resolveContext({
        ...state,
        activeSkill: 'Component_Implementer',
      })
      const repairCliSpec = mcpReport?.allSpecs.find((s) => s.function.name === cliTool.qualifiedName)
      const repairTools = [
        ...getFileSystemToolSpecs().filter(
          (s) => s.function.name === 'fs_read_file' || s.function.name === 'fs_write_file',
        ),
        ...(repairCliSpec ? [repairCliSpec] : []),
      ]

      const repairAssembled = assemblePhaseContext({
        state,
        sdlcPhase: '4_E2E_BUSINESS_AUDIT',
        roleId: 'Component_Implementer',
        rolePrologue: repairSkillCtx.rolePrologue,
        roleAddendum: `Especialista en Corrección Quirúrgica de Compilación (Tether CLI — intento ${attempt}/${maxIterations}):
Tu tarea es resolver de forma quirúrgica el error de compilación o arranque reportado.
Guarda las correcciones completas EXCLUSIVAMENTE con la herramienta "fs_write_file", sin añadir explicaciones ni código en la conversación.${context7Hint}`,
        validatedMcpSupplement: repairSkillCtx.mcpPromptSupplement,
        allowedToolNames: repairTools.map((t) => t.function.name),
        engramSliceMarkdown: atlasMarkdown,
        ephemeralTaskPrompt: `Se ha producido el siguiente error de compilación al arrancar o compilar la aplicación generada:
Comando ejecutado: "${buildCmd}"
Dictamen del LLD: ${lldValidation.reason}
${lldValidation.detectedErrors ? `Errores detectados: ${lldValidation.detectedErrors.join(' | ')}\n` : ''}Salida de la terminal:
\`\`\`
${lastOutput.slice(0, 3500)}
\`\`\`

Archivos implicados / relevantes:
${filesSection}

INSTRUCCIONES DE AUTO-REPARACIÓN:
1. Analiza el error del compilador (TypeScript/Vite/SyntaxError), identifica exactamente el archivo, línea y causa raíz (import roto, export no coincidente, tipo incorrecto o sintaxis inválida).
2. Usa EXCLUSIVAMENTE la herramienta "fs_write_file" para escribir el archivo corregido de forma completa y transpilable, sin emitir explicaciones ni bloques de código en la conversación.
3. Puedes invocar Tether (${cliTool.qualifiedName}) para revalidar antes de responder.${context7Hint}`,
        repairLedgerMarkdown: formatRepairAttemptLedgerMarkdown(repairLedger),
      })

      const repairLlm = await streamLlmPhase({
        sessionId: state.sessionId,
        phaseName: `Fase 4: Auto-reparación de Compilación con Tether (intento ${attempt})`,
        sdlcPhase: '4_E2E_BUSINESS_AUDIT',
        roleId: 'Component_Implementer',
        workspacePath: authContext.workspace || undefined,
        assembledContext: repairAssembled,
        systemPrompt: repairAssembled.systemPrompt,
        userPrompt: repairAssembled.userPrompt,
        tools: repairTools,
        defaultFallback: () => ({
          content: '',
          thought: 'No se pudo generar corrección automática en fallback.',
        }),
      })

      // Extraer y escribir archivos reparados
      const fixedFilesThisAttempt: string[] = []
      const updateGraphFile = (p: string, c: string) => {
        for (const comp of Object.values(state.componentsGraph)) {
          const f = comp.files?.find((x) => x.path === p)
          if (f) f.content = c
        }
      }

      for (const tc of repairLlm.toolCalls) {
        if (
          tc.name === 'fs_write_file' &&
          typeof tc.args.path === 'string' &&
          typeof tc.args.content === 'string'
        ) {
          const cleanP = tc.args.path.trim().replace(/\\/g, '/').replace(/^\/+/, '')
          const cleanC = extractCleanSourceCode(tc.args.content, cleanP)
          if (isValidSourceCodeForPath(cleanP, cleanC)) {
            await writeWorkspaceFileDirect(cleanP, cleanC)
            updateGraphFile(cleanP, cleanC)
            if (!repairedFiles.includes(cleanP)) repairedFiles.push(cleanP)
            if (!fixedFilesThisAttempt.includes(cleanP)) fixedFilesThisAttempt.push(cleanP)
          }
        }
      }

      const blockRegex =
        /```(?:[a-zA-Z0-9_\-]+)?\s+(?:path=["']?([^"'\s>]+)["']?|file=["']?([^"'\s>]+)["']?|([a-zA-Z0-9_\-\./\\]+\.[a-zA-Z0-9]+))\n([\s\S]*?)```/g
      let m: RegExpExecArray | null
      while ((m = blockRegex.exec(repairLlm.content)) !== null) {
        const filePath = (m[1] || m[2] || m[3] || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
        const fileContent = m[4]?.trim()
        if (filePath && fileContent) {
          const cleanC = extractCleanSourceCode(fileContent, filePath)
          if (isValidSourceCodeForPath(filePath, cleanC)) {
            await writeWorkspaceFileDirect(filePath, cleanC)
            updateGraphFile(filePath, cleanC)
            if (!repairedFiles.includes(filePath)) repairedFiles.push(filePath)
            if (!fixedFilesThisAttempt.includes(filePath)) fixedFilesThisAttempt.push(filePath)
          }
        }
      }

      recordRepairAttempt(repairLedger, {
        attempt,
        errorText: `${lldValidation.reason} | ${lastOutput.slice(0, 350)}`,
        filesModified: fixedFilesThisAttempt,
        changeSummary:
          fixedFilesThisAttempt.length > 0
            ? `Reescritos ${fixedFilesThisAttempt.join(', ')}`
            : 'Sin archivos modificados',
        resolved: false,
      })

      if (fixedFilesThisAttempt.length === 0) {
        trace('[SDLCGraph] El LLM no devolvió archivos reparados en esta iteración.')
        break
      }
    } catch (err) {
      trace(`[SDLCGraph] Error en bucle de auto-reparación: ${err}`)
      break
    }
  }

  const finalStaticAudit =
    repairedFiles.length > preCleaned.length
      ? await runStaticCrossComponentIntegrationAudit(state)
      : initialStaticAudit

  return {
    ok: isClean,
    usedTether: true,
    toolName: cliTool.qualifiedName,
    command: lastFailingCommand || buildCmd,
    output: lastOutput,
    repairedFiles,
    attempts: attempt,
    error: isClean ? undefined : `Error en Gate de Producción ("${lastFailingCommand || buildCmd}") persistente tras ${attempt} intentos: ${lastLldReason ? `[${lastLldReason}] ` : ''}${lastOutput.slice(0, 500)}`,
    lldReason: lastLldReason || undefined,
    staticAudit: finalStaticAudit,
    qualityStages: [
      {
        stage: 'static_integration',
        ok: finalStaticAudit.ok,
        outputSummary: finalStaticAudit.summary,
      },
      ...lastStageResults,
    ],
    ...(learnedGuardrails.length > 0 ? { learnedGuardrails } : {}),
    ...(Object.keys(updatedDigests).length > 0 ? { updatedDigests } : {}),
  }
}
