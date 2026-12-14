import { trace } from '../../../diagnostics'
import {
  getActiveWorkspacePath,
  readWorkspaceFile,
  writeWorkspaceFileDirect,
} from '../../../fs/workspace-fs'
import {
  executeCliViaMcp,
  findCliExecutionTool,
  isTetherAvailable,
  type McpAuthConnectContext,
} from '../../../mcp/mcp-client'
import { saveSdlcPhaseArtifact, type AtomicTestEvidence } from '../../../memory/engram-memory'
import { extractPublicImportedPackagesFromFiles } from '../../context/context-assembler'
import type {
  GeneratedComponentFile,
  ProjectWorkspaceSpec,
  QaBuildReport,
  QaProjectBuildReport,
  SDLCStateType,
} from '../../sdlc-state'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import { emitSDLCProgress } from '../execution/progress-emitter'
import {
  evaluateFileWritePolicy,
  parseCoverageOutput,
  resolveLocalloopDocPath,
} from '../guardrails'
import { wrapCommandInProjectDir } from '../scaffold/phase1-5-runner'
import { runStaticCrossComponentIntegrationAudit } from '../verification/compilation-verifier'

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

const FILE_PATH_IN_ERROR_RE =
  /([a-zA-Z0-9_.\-/\\]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|cs|java|kt|rb|php|vue|svelte|html|css))(?::\d+(?::\d+)?)?/g

function extractImplicatedPathsFromOutput(output: string, knownPaths: string[]): string[] {
  const found = new Set<string>()
  const knownLowerMap = new Map<string, string>()
  for (const kp of knownPaths) {
    knownLowerMap.set(kp.toLowerCase(), kp)
    const base = kp.split('/').pop()?.toLowerCase()
    if (base) knownLowerMap.set(base, kp)
  }

  let m: RegExpExecArray | null
  const re = new RegExp(FILE_PATH_IN_ERROR_RE.source, 'g')
  while ((m = re.exec(output || '')) !== null) {
    const raw = (m[1] || '').replace(/\\/g, '/').replace(/^\.\//, '')
    if (!raw || raw.includes('node_modules/')) continue
    const exact = knownLowerMap.get(raw.toLowerCase())
    if (exact) {
      found.add(exact)
      continue
    }
    const base = raw.split('/').pop()?.toLowerCase()
    if (base && knownLowerMap.has(base)) {
      found.add(knownLowerMap.get(base)!)
      continue
    }
    if (raw.includes('/')) {
      found.add(raw)
    }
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
  // Node / TS / JS por defecto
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

  // package.json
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

  // requirements.txt
  const reqTxt = await readWorkspaceFile(`${rootPrefix}requirements.txt`).catch(() => null)
  if (reqTxt?.content) {
    for (const line of reqTxt.content.split(/\r?\n/)) {
      const clean = line.split('#')[0].trim()
      const pkg = clean.match(/^([a-zA-Z0-9_.-]+)/)?.[1]
      if (pkg) declared.add(pkg)
    }
  }

  // go.mod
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

function formatQaBuildReportMarkdown(report: QaBuildReport): string {
  const headerStatus = report.passed ? '✅ **APROBADO (Build limpio + Pruebas unitarias superadas)**' : '❌ **ERRORES DETECTADOS (Requiere evaluación en Fase 4 / RCA Fase 5)**'
  const lines: string[] = [
    `### 🧪 Fase 3: QA Tester & Builder — Informe Global (Ciclo #${report.cycleNumber})`,
    '',
    `- **Veredicto QA & Build:** ${headerStatus}`,
    `- **Modo de ejecución:** ${report.usedTether ? 'Tether CLI en host real' : 'Auditoría Estática / Sandbox Offline'}`,
    `- **Fecha:** ${report.executedAt}`,
    '',
  ]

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
    if (proj.implicatedPaths.length > 0) {
      lines.push(`- **Ficheros implicados en errores:** ${proj.implicatedPaths.map((p) => `\`${p}\``).join(', ')}`)
    }
    if (proj.errors.length > 0) {
      lines.push(`- **Detalle de errores:**`)
      for (const err of proj.errors.slice(0, 8)) {
        lines.push(`  - ${err}`)
      }
    }
    lines.push('')
  }

  return lines.join('\n').trim()
}

/**
 * NODO FASE 3: QA Tester & Builder (Global, posterior a TODAS las implementaciones de Fase 2)
 * Responsabilidades estrictas:
 * 1. Resolver e instalar dependencias estándar faltantes modificando ÚNICAMENTE manifiestos/archivos
 *    de compilación vía Tether (ej. package.json, requirements.txt, pyproject.toml, go.mod).
 *    PROHIBIDO modificar ficheros fuente de la aplicación o ficheros de pruebas unitarias.
 * 2. Conseguir un build limpio global sin depender de iteraciones parciales.
 * 3. Ejecutar toda la suite de pruebas unitarias y cobertura.
 * 4. Emitir un Informe QA & Build estructurado (`qaBuildReport`) para que Fase 4 decida:
 *    - HITL de cierre formal (si verde),
 *    - Reconducción a Fase 5 RCA & Resolución (si hay errores y `phase5RcaCycles < 2`), o
 *    - HITL de resolución manual (si tras 2 ciclos persisten errores).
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

  // Recolectar todos los ficheros generados por los componentes de Fase 2 / corregidos en Fase 5
  const allFiles: GeneratedComponentFile[] = []
  const seenPaths = new Set<string>()
  for (const comp of allComponents) {
    for (const f of comp.files || []) {
      if (f.path && !seenPaths.has(f.path)) {
        seenPaths.add(f.path)
        allFiles.push(f)
      }
    }
  }

  // Resolver lista de proyectos a validar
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

  // Comprobar disponibilidad de Tether CLI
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

  const projectReports: QaProjectBuildReport[] = []
  let anyUsedTether = false

  for (const project of projects) {
    const rootPrefix = project.rootDir && project.rootDir !== '.' ? `${project.rootDir.replace(/\/$/, '')}/` : ''
    const projectFiles =
      projects.length === 1
        ? allFiles
        : allFiles.filter(
            (f) =>
              (rootPrefix && f.path.startsWith(rootPrefix)) ||
              (project.componentIds || []).some((cid) =>
                (state.componentsGraph?.[cid]?.files || []).some((cf) => cf.path === f.path),
              ),
          )
    const effectiveProjectFiles = projectFiles.length > 0 ? projectFiles : allFiles

    const importedPackages = extractPublicImportedPackagesFromFiles(effectiveProjectFiles)
    const declaredDeps = await readDeclaredDependenciesFromManifests(project, state)
    const declaredLower = new Set(Array.from(declaredDeps).map((d) => d.toLowerCase()))
    const missingDeps = importedPackages.filter((pkg) => !declaredLower.has(pkg.toLowerCase()))

    if (qaBuilderRunnerOverride) {
      const res = await qaBuilderRunnerOverride({
        state,
        project,
        projectFiles: effectiveProjectFiles,
        missingDependencies: missingDeps,
      })
      if (res.usedTether) anyUsedTether = true
      const knownPaths = effectiveProjectFiles.map((f) => f.path)
      const combinedOut = `${res.buildOutput || ''}\n${res.testOutput || ''}`
      const implicated =
        res.implicatedPaths && res.implicatedPaths.length > 0
          ? res.implicatedPaths
          : !res.buildOk || !res.testsOk
            ? extractImplicatedPathsFromOutput(combinedOut, knownPaths)
            : []
      const errors =
        res.errors && res.errors.length > 0
          ? res.errors
          : [
              ...(!res.buildOk ? [`Error de build (${res.buildCommand || 'build'}): ${res.buildOutput.slice(0, 600)}`] : []),
              ...(!res.testsOk ? [`Fallos en pruebas unitarias (${res.testCommand || 'test'}): ${res.testOutput.slice(0, 600)}`] : []),
            ]

      projectReports.push({
        projectId: project.projectId,
        projectName: project.name,
        projectRootDir: project.rootDir || '.',
        installedDependencies: res.installedDependencies || [],
        modifiedManifests: res.modifiedManifests || [],
        buildCommand: res.buildCommand,
        buildOk: res.buildOk,
        buildOutputSummary: (res.buildOutput || (res.buildOk ? 'Compilación limpia sin errores.' : 'Build fallido.')).slice(0, 600),
        testCommand: res.testCommand,
        testsOk: res.testsOk,
        testsTotal: res.testsTotal,
        testsPassed: res.testsPassed,
        testsFailed: res.testsFailed,
        testOutputSummary: (res.testOutput || (res.testsOk ? 'Todas las pruebas unitarias superadas.' : 'Pruebas unitarias fallidas.')).slice(0, 600),
        coveragePercent: res.coveragePercent,
        coverageOk: res.coverageOk,
        implicatedPaths: implicated,
        errors,
      })
      continue
    }

    const installedDependencies: string[] = []
    const modifiedManifests: string[] = []
    const buildCmd = resolveDefaultBuildCommand(project, state)
    const testCmd = resolveDefaultTestCommand(project, state)

    if (tetherReady && cliTool) {
      anyUsedTether = true
      const interp = project.interpreter || 'powershell'

      // 1. Resolver e instalar dependencias estándar faltantes en archivos de compilación/manifiestos vía Tether
      const depInstall = buildInstallDependencyCommand(project, missingDeps)
      if (depInstall && missingDeps.length > 0) {
        const policy = evaluateFileWritePolicy({
          roleId: 'QA_Tester_Builder',
          sdlcPhase: '3_COMPONENT_CONSTRUCTION',
          path: depInstall.manifestPath,
        })
        if (policy.allowed) {
          const wrappedInstall = wrapCommandInProjectDir(depInstall.command, project.rootDir, interp)
          const installExec = await executeCliViaMcp(wrappedInstall, authContext, cliTool).catch((err) => ({
            ok: false,
            output: err instanceof Error ? err.message : String(err),
            exitCode: 1,
          }))
          if (installExec.ok) {
            installedDependencies.push(...missingDeps)
            modifiedManifests.push(depInstall.manifestPath)
            // En Python (pip), sincronizar también requirements.txt bajo política QA_BUILD_MANIFESTS_ONLY
            if (depInstall.manifestPath.toLowerCase().endsWith('requirements.txt')) {
              await appendPythonRequirementsIfAllowed(depInstall.manifestPath, missingDeps).catch(() => false)
            }
          }
        }
      }

      // 2. Ejecutar build limpio global vía Tether (SIN modificar ficheros fuente)
      const wrappedBuild = wrapCommandInProjectDir(buildCmd, project.rootDir, interp)
      const buildExec = await executeCliViaMcp(wrappedBuild, authContext, cliTool).catch((err) => ({
        ok: false,
        output: err instanceof Error ? err.message : String(err),
        exitCode: 1,
      }))

      // 3. Ejecutar suite completa de pruebas unitarias vía Tether (solo si build pasó, o intentar también si aplica)
      let testOk = false
      let testOutput = ''
      let coveragePercent: number | undefined
      if (buildExec.ok) {
        const wrappedTest = wrapCommandInProjectDir(testCmd, project.rootDir, interp)
        const testExec = await executeCliViaMcp(wrappedTest, authContext, cliTool).catch((err) => ({
          ok: false,
          output: err instanceof Error ? err.message : String(err),
          exitCode: 1,
        }))
        testOk = Boolean(testExec.ok)
        testOutput = testExec.output || ''
        const parsedCov = parseCoverageOutput(testOutput)
        if (parsedCov.length > 0) {
          coveragePercent = parsedCov.reduce((acc, c) => acc + c.linePercent, 0) / parsedCov.length
        }
      } else {
        testOutput = 'Pruebas unitarias omitidas hasta resolver los errores de compilación del build.'
      }

      const knownPaths = effectiveProjectFiles.map((f) => f.path)
      const implicated =
        !buildExec.ok || !testOk
          ? extractImplicatedPathsFromOutput(`${buildExec.output || ''}\n${testOutput}`, knownPaths)
          : []
      const errors: string[] = []
      if (!buildExec.ok) {
        errors.push(`Error de build (${buildCmd}): ${(buildExec.output || 'exit code != 0').slice(0, 800)}`)
      }
      if (buildExec.ok && !testOk) {
        errors.push(`Error en pruebas unitarias (${testCmd}): ${(testOutput || 'exit code != 0').slice(0, 800)}`)
      }

      projectReports.push({
        projectId: project.projectId,
        projectName: project.name,
        projectRootDir: project.rootDir || '.',
        installedDependencies,
        modifiedManifests,
        buildCommand: buildCmd,
        buildOk: Boolean(buildExec.ok),
        buildOutputSummary: (buildExec.output || (buildExec.ok ? 'Build limpio superado.' : 'Build fallido.')).slice(0, 600),
        testCommand: testCmd,
        testsOk: testOk,
        testOutputSummary: (testOutput || (testOk ? 'Pruebas unitarias superadas.' : 'Pruebas fallidas.')).slice(0, 600),
        coveragePercent,
        coverageOk: typeof coveragePercent === 'number' ? coveragePercent >= 75 : testOk,
        implicatedPaths: implicated,
        errors,
      })
    } else {
      // Modo offline / sin Tether (p. ej. tests unitarios deterministas de LocalLoop):
      // Ejecuta auditoría estática transversal de imports/exports sin modificar código fuente.
      const staticAudit = await runStaticCrossComponentIntegrationAudit(state)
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
  }
  report.summaryMarkdown = formatQaBuildReportMarkdown(report)

  try {
    await writeWorkspaceFileDirect(reportFilePath, report.summaryMarkdown)
  } catch (wErr) {
    trace(`[SDLCGraph] Aviso guardando informe QA & Build (${reportFilePath}): ${wErr}`)
  }

  // Sincronizar evidencias unitarias agregadas por componente para trazabilidad en Fase 4 y Fase 6
  const updatedUnitEvidences: Record<string, AtomicTestEvidence> = { ...(state.unitEvidences || {}) }
  for (const comp of allComponents) {
    const compFilePaths = new Set((comp.files || []).map((f) => f.path))
    const compHasError = !allPassed && allImplicatedPaths.some((ip) => compFilePaths.has(ip))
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
    qaBuildReport: report,
    unitEvidences: updatedUnitEvidences,
    activeComponentId: null,
    activeSkill: 'E2EAutomation_Runner',
    currentPhase: '4_E2E_BUSINESS_AUDIT',
    pendingManualResolutionHitl: null,
    manualResolutionHitlResponse: null,
    messages: [...state.messages, qaMsg],
  }
}
