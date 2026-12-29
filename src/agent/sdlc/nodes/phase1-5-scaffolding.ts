import type { MemoryStore } from 'engram-ts'
import { trace } from '../../../diagnostics'
import { SessionStatus } from '../../../enums'
import { writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import {
  executeCliViaMcp,
  findCliExecutionTool,
  isTetherAvailable,
  type McpAuthConnectContext,
} from '../../../mcp/mcp-client'
import { updateSessionMetrics } from '../../../memory/app-db'
import {
  saveSdlcPhaseArtifact,
  upsertScopedEngramArtifact,
} from '../../../memory/engram-memory'
import type {
  AssistedExecutionRequest,
  ComponentNode,
  ProjectCodingRulesProfile,
  ProjectFrameworkConfig,
  ProjectWorkspaceSpec,
  SDLCStateType,
  ScaffoldingCursorState,
  ScaffoldingStepEvidence,
  ShellInterpreter,
} from '../../sdlc-state'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import {
  hasExplicitFileExtension,
  scopePathToProjectRoot,
} from '../project-paths'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { resolveLocalloopDocPath } from '../guardrails'
import {
  alignProjectsWithComponentNamespaces,
  analyzeCommandOutputWithLlm,
  buildCheckProjectDirExistsCommand,
  buildCreateProjectDirCommand,
  buildListProjectDirCommand,
  detectHostInterpreter,
  extractAndPersistScaffoldingLesson,
  isInstallOnlyWithoutBuild,
  normalizeProjectRootDir,
  planBaseScaffoldWithLlm,
  planExtraDirsWithLlm,
  planInitialBuildHitlWithLlm,
  wrapCommandInProjectDir,
  type BaseScaffoldPlan,
  type CliOutputAnalysis,
  type ExtraDirsPlan,
  type InitialBuildHitlPlan,
} from '../scaffold/phase1-5-runner'
import {
  formatScaffoldingLessonsForContext,
  loadScaffoldingLessons,
  type ScaffoldingLesson,
} from '../scaffold/scaffolding-lessons'
import {
  collectProjectConfigFiles,
  extractProjectCodingRulesWithLlm,
  renderProjectCodingRulesMarkdown,
} from '../scaffold/project-coding-rules-extractor'

export interface Phase1_5Dependencies {
  checkTether?: (state: SDLCStateType) => Promise<{
    available: boolean
    interpreter?: ShellInterpreter
    executeCli?: (cmd: string, shell?: ShellInterpreter) => Promise<{ ok: boolean; output: string; exitCode: number }>
  }>
  planBaseScaffold?: typeof planBaseScaffoldWithLlm
  planExtraDirs?: typeof planExtraDirsWithLlm
  planInitialBuild?: typeof planInitialBuildHitlWithLlm
  analyzeOutput?: typeof analyzeCommandOutputWithLlm
  extractLesson?: typeof extractAndPersistScaffoldingLesson
  collectProjectConfigFiles?: typeof collectProjectConfigFiles
  extractProjectCodingRules?: typeof extractProjectCodingRulesWithLlm
  engramStore?: MemoryStore
}

function formatEvidenceViaLabel(via: ScaffoldingStepEvidence['via']): string {
  if (via === 'tether') return 'Tether CLI automático'
  if (via === 'hitl') return 'HITL manual (confirmado por usuario)'
  return 'Inspección automática vía Tether CLI'
}

function buildHitlEntryReason(cursor: ScaffoldingCursorState, fallback: string): string {
  if (cursor.hitlTrigger === 'tether_failed') {
    const detail = cursor.lastFailureReason?.trim()
    return detail
      ? `No fue posible completarlo automáticamente vía Tether (${detail}); se accedió al flujo HITL.`
      : 'El intento automático vía Tether falló; al no ser posible completarlo automáticamente, se accedió al flujo HITL.'
  }
  if (cursor.hitlTrigger === 'no_noninteractive_command') {
    const detail = cursor.lastFailureReason?.trim()
    return detail
      ? `No existe comando 100% no interactivo para ejecutar vía Tether (${detail}); se accedió directamente al flujo HITL.`
      : 'No existe comando 100% no interactivo para ejecutar vía Tether; se accedió al flujo HITL.'
  }
  if (cursor.hitlTrigger === 'mandatory_initial_build') {
    return cursor.lastFailureReason?.trim()
      ? `HITL obligatorio por política de Fase 1.5 para confirmar el primer build (nota previa: ${cursor.lastFailureReason.trim()}).`
      : 'HITL obligatorio por política de Fase 1.5 para confirmar compilación limpia antes de iniciar Fase 2.'
  }
  return cursor.lastFailureReason?.trim() || fallback
}

function formatLearnedLessonSummary(
  learned: ScaffoldingLesson | null | undefined,
  hadPriorAutoFailure: boolean,
): string {
  if (learned) {
    return `Anotada en Engram (\`scope: scaffolding\`, intérprete \`${learned.interpreter}\`): **${learned.fixRule}** *(Problema detectado: ${learned.problem})*.`
  }
  if (hadPriorAutoFailure) {
    return 'Evaluado el fallo automático previo: no se detectó una regla nueva generalizable que anotar en Engram.'
  }
  return 'No aplica (no hubo fallo automático previo en Tether).'
}

function renderScaffoldingStepSection(
  title: string,
  evidence: ScaffoldingStepEvidence | undefined,
  fallbackStatusText: string,
): string {
  if (!evidence) {
    return `## ${title}\n\n- **Estado:** ${fallbackStatusText}`
  }

  const statusText =
    evidence.status === 'verified'
      ? '✅ Verificado'
      : evidence.status === 'not_needed'
        ? '✅ Evaluado (no fue necesario crear carpetas adicionales)'
        : '⏳ Pendiente'

  const lines: string[] = [
    `## ${title}`,
    '',
    `- **Estado:** ${statusText}`,
    `- **Vía de resolución:** ${formatEvidenceViaLabel(evidence.via)}`,
    `- **Fecha de verificación:** ${evidence.completedAt}`,
  ]

  if (evidence.via === 'hitl') {
    lines.push('', '### Intento previo y justificación de entrada a HITL')
    if (evidence.attemptedAutoCommand) {
      lines.push(`- **Intento realizado (A):** \`${evidence.attemptedAutoCommand}\``)
    } else {
      lines.push('- **Intento realizado (A):** No se ejecutó comando automático previo (entrada directa a HITL).')
    }
    if (evidence.attemptedAutoSummary || typeof evidence.attemptedAutoExitCode === 'number') {
      const codeStr =
        typeof evidence.attemptedAutoExitCode === 'number'
          ? ` (exit code \`${evidence.attemptedAutoExitCode}\`)`
          : ''
      lines.push(
        `- **Resultado del intento previo (B):** ${evidence.attemptedAutoSummary || 'Ejecución no satisfactoria'}${codeStr}`,
      )
    }
    if (evidence.attemptedAutoOutput?.trim()) {
      lines.push(`\`\`\`\n${evidence.attemptedAutoOutput.trim().slice(0, 1200)}\n\`\`\``)
    }
    lines.push(
      `- **Justificación de acceso a HITL:** ${evidence.hitlEntryReason || 'Escalado al usuario en flujo HITL para confirmar el paso.'}`,
    )

    lines.push('', '### Confirmación OK en HITL')
    if (evidence.command) {
      lines.push(`- **Ejecución confirmada (C):** \`${evidence.command}\``)
    }
    const finalCodeStr =
      typeof evidence.exitCode === 'number' ? ` (exit code \`${evidence.exitCode}\`)` : ''
    lines.push(`- **Resultado confirmado (D):** ${evidence.summary}${finalCodeStr}`)
    if (evidence.output?.trim()) {
      lines.push(`\`\`\`\n${evidence.output.trim().slice(0, 2000)}\n\`\`\``)
    }

    lines.push('', '### Lecciones aprendidas (E)')
    lines.push(`- **Registro en Engram:** ${evidence.learnedLessonSummary || 'No aplica.'}`)
  } else {
    lines.push('', '### Ejecución automática vía Tether')
    if (evidence.command) {
      lines.push(`- **Acción ejecutada (A):** \`${evidence.command}\``)
    }
    const autoCodeStr =
      typeof evidence.exitCode === 'number' ? ` (exit code \`${evidence.exitCode}\`)` : ''
    lines.push(`- **Resultado (B):** ${evidence.summary}${autoCodeStr}`)
    lines.push(
      `- **Acceso a HITL:** ${evidence.hitlEntryReason || 'No requerido (completado automáticamente vía Tether sin errores).'}`,
    )
    if (evidence.output?.trim()) {
      lines.push(`\`\`\`\n${evidence.output.trim().slice(0, 2000)}\n\`\`\``)
    }
  }

  if (evidence.directorySnapshot?.trim()) {
    lines.push(
      '',
      '### Estructura detectada en el directorio del proyecto',
      `\`\`\`\n${evidence.directorySnapshot.trim().slice(0, 1500)}\n\`\`\``,
    )
  }

  return lines.join('\n')
}

async function persistProjectScaffoldingEvidence(
  project: ProjectWorkspaceSpec,
): Promise<string> {
  const evidencePath = resolveLocalloopDocPath(
    'doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md',
    project.rootDir || project.projectId,
  )
  const ev = project.scaffoldingEvidences || {}
  const extraDirsHeaderStatus = project.extraDirsValidated
    ? ev.extraDirs?.status === 'not_needed'
      ? '✅ Evaluado (no necesarias)'
      : '✅ Verificado (creadas)'
    : '⏳ Pendiente'
  const codingRulesHeaderStatus = project.codingRulesValidated
    ? project.codingRules?.applicable
      ? '✅ Extraídas para Fase 3 (`[S5]`)'
      : 'ℹ️ Evaluado (no aplican restricciones adicionales)'
    : '⏳ Pendiente'

  const sections = [
    renderScaffoldingStepSection(
      '1. Creación del Proyecto con Generador (Scaffolding Base)',
      ev.baseScaffold,
      project.baseScaffoldValidated ? '✅ Verificado' : '⏳ Pendiente',
    ),
    renderScaffoldingStepSection(
      '2. Evaluación y Creación de Carpetas Adicionales',
      ev.extraDirs,
      extraDirsHeaderStatus,
    ),
    renderScaffoldingStepSection(
      '3. Primer Build de la Estructura Inicial (HITL)',
      ev.initialBuild,
      project.initialBuildValidated ? '✅ Confirmado' : '⏳ Pendiente',
    ),
    renderScaffoldingStepSection(
      '4. Análisis Automático de Reglas de Codificación y Pruebas (Fase 3 [S5])',
      ev.codingRulesAnalysis,
      codingRulesHeaderStatus,
    ),
  ]

  const content =
    `# Fase 1.5: Evidencia de Scaffolding — Proyecto \`${project.name}\` (\`${project.projectId}\`)\n\n` +
    `- **Carpeta de trabajo:** \`${project.rootDir}\`\n` +
    `- **Stack:** \`${project.frameworkTitle}\`\n` +
    `- **Intérprete:** \`${project.interpreter || 'powershell'}\`\n` +
    `- **1. Scaffolding base (generador):** ${project.baseScaffoldValidated ? '✅ Verificado' : '⏳ Pendiente'}\n` +
    `- **2. Carpetas adicionales:** ${extraDirsHeaderStatus}\n` +
    `- **3. Build básico inicial (HITL):** ${project.initialBuildValidated ? '✅ Confirmado' : '⏳ Pendiente'}\n` +
    `- **4. Reglas de codificación (Fase 3 [S5]):** ${codingRulesHeaderStatus}\n\n` +
    sections.join('\n\n---\n\n')
  try {
    await writeWorkspaceFileDirect(evidencePath, content)
  } catch (err) {
    trace(`[Phase1.5] Aviso guardando evidencia (${evidencePath}): ${err}`)
  }
  return evidencePath
}

async function persistProjectCodingRulesDoc(
  project: ProjectWorkspaceSpec,
  profile: ProjectCodingRulesProfile,
): Promise<{ rulesPath: string; profileJsonPath: string }> {
  const rulesPath = resolveLocalloopDocPath(
    'doc/fase-1-5-scaffolding/REGLAS_CODIFICACION.md',
    project.rootDir || project.projectId,
  )
  const profileJsonPath = resolveLocalloopDocPath(
    'doc/fase-1-5-scaffolding/project-profile.json',
    project.rootDir || project.projectId,
  )
  try {
    await writeWorkspaceFileDirect(rulesPath, renderProjectCodingRulesMarkdown(profile))
  } catch (err) {
    trace(`[Phase1.5] Aviso guardando reglas de codificación (${rulesPath}): ${err}`)
  }
  try {
    const profilePayload = {
      schemaVersion: '1.0',
      projectId: profile.projectId,
      projectName: profile.projectName,
      projectRootDir: profile.projectRootDir,
      stackTitle: profile.stackTitle,
      analyzedAt: profile.analyzedAt,
      sourceConfigFiles: profile.sourceConfigFiles,
      allowedExternalPackages: profile.allowedExternalPackages || [],
      ...(profile.checkCommand ? { checkCommand: profile.checkCommand } : {}),
      ...(profile.testCommand ? { testCommand: profile.testCommand } : {}),
      ...(profile.requiresExplicitTypeOnlyImports !== undefined
        ? { requiresExplicitTypeOnlyImports: profile.requiresExplicitTypeOnlyImports }
        : {}),
      applicable: profile.applicable,
      summary: profile.summary,
      compilerAndLanguageRules: profile.compilerAndLanguageRules,
      forbiddenPatterns: profile.forbiddenPatterns,
      moduleAndImportConventions: profile.moduleAndImportConventions,
      lintAndQualityRules: profile.lintAndQualityRules,
      testingRules: profile.testingRules,
    }
    await writeWorkspaceFileDirect(profileJsonPath, JSON.stringify(profilePayload, null, 2))
  } catch (err) {
    trace(`[Phase1.5] Aviso guardando perfil JSON de Fase 1.5 (${profileJsonPath}): ${err}`)
  }
  return { rulesPath, profileJsonPath }
}

function normalizeProjectsOrder(state: SDLCStateType): ProjectWorkspaceSpec[] {
  const componentsGraph = state.componentsGraph || {}
  if (state.projects && state.projects.length > 0) {
    const normalized = state.projects.map((p, idx) => {
      const projectId = (p.projectId || `project_${idx + 1}`).trim()
      return {
        ...p,
        projectId,
        name: (p.name || projectId).trim(),
        rootDir: normalizeProjectRootDir(p.rootDir, projectId),
        runtime: p.runtime || state.frameworkConfig?.runtime || 'generic',
        archetype: p.archetype || state.frameworkConfig?.archetype || 'MODULAR_SOLUTION',
        frameworkTitle: p.frameworkTitle || state.frameworkConfig?.framework || 'Proyecto Principal',
        hasUI: typeof p.hasUI === 'boolean' ? p.hasUI : Boolean(state.frameworkConfig?.hasUI),
      }
    })
    return alignProjectsWithComponentNamespaces(normalized, componentsGraph)
  }

  // Fallback defensivo mínimo si Fase 1 no pobló `state.projects` (1 proyecto por defecto)
  const fallbackId = 'app'
  const compIds = Object.keys(componentsGraph)
  return alignProjectsWithComponentNamespaces(
    [
      {
        projectId: fallbackId,
        name: state.phase0Data?.step1?.featureTitle || state.frameworkConfig?.framework || 'Proyecto Principal',
        rootDir: normalizeProjectRootDir(undefined, fallbackId),
        runtime: state.frameworkConfig?.runtime || 'generic',
        archetype: state.frameworkConfig?.archetype || 'MODULAR_SOLUTION',
        frameworkTitle: state.frameworkConfig?.framework || state.marketArchStandard || 'Proyecto Principal',
        hasUI: Boolean(state.frameworkConfig?.hasUI),
        componentIds: compIds,
      },
    ],
    componentsGraph,
  )
}

async function defaultCheckTether(state: SDLCStateType): Promise<{
  available: boolean
  interpreter: ShellInterpreter
  executeCli?: (cmd: string, shell?: ShellInterpreter) => Promise<{ ok: boolean; output: string; exitCode: number }>
}> {
  const interpreter = detectHostInterpreter()
  const authContext: McpAuthConnectContext = {
    agentId: state.sessionId ? `localloop-session-${state.sessionId}` : 'localloop-scaffolder',
    agentName: 'LocalLoop (Project_Scaffolder)',
    workspace: state.workspacePath || '',
    sessionId: state.sessionId ? String(state.sessionId) : undefined,
  }
  const mcpReport = await RuntimeSkillLoader.syncMcpCapabilities({ authContext }).catch(() => null)
  const cliTool = findCliExecutionTool(mcpReport)
  const available = Boolean(mcpReport && isTetherAvailable(mcpReport) && cliTool)

  if (!available || !cliTool) {
    return { available: false, interpreter }
  }

  return {
    available: true,
    interpreter,
    executeCli: async (cmd: string, shell?: ShellInterpreter) =>
      executeCliViaMcp(cmd, { ...authContext, shell: shell ?? interpreter }, cliTool),
  }
}

async function pauseForHitl(params: {
  state: SDLCStateType
  projects: ProjectWorkspaceSpec[]
  cursor: ScaffoldingCursorState
  command: string
  reason: string
  expectedOutcome: string
  assistantMessage: string
  progressLabel: string
}): Promise<Partial<SDLCStateType>> {
  const hitlReq: AssistedExecutionRequest = {
    requestId: `p15_hitl_${Date.now().toString(36)}`,
    phase: '1_5_PROJECT_SCAFFOLDING',
    command: params.command,
    reason: params.reason,
    expectedOutcome: params.expectedOutcome,
    requestedAt: new Date().toISOString(),
  }

  if (params.state.sessionId) {
    await updateSessionMetrics(params.state.sessionId, {
      currentPhase: '1_5_PROJECT_SCAFFOLDING',
      status: SessionStatus.WAITING_APPROVAL,
    }).catch(() => {})
  }

  const msg = {
    role: 'assistant' as const,
    content: params.assistantMessage,
    thought: params.progressLabel,
  }

  await emitSDLCProgress(
    params.state.sessionId,
    msg,
    params.progressLabel,
    '1_5_PROJECT_SCAFFOLDING',
    undefined,
    'Fase 1.5: Scaffolding (HITL Requerido)',
  )

  return {
    projects: params.projects,
    scaffoldingCursor: params.cursor,
    phase1_5ScaffoldingCompleted: false,
    pendingAssistedExecution: hitlReq,
    assistedExecutionResponse: null,
    currentPhase: '1_5_PROJECT_SCAFFOLDING',
    activeComponentId: null,
    activeSkill: 'Project_Scaffolder',
    messages: [...params.state.messages, msg],
  }
}

/**
 * NODO 1.5: Scaffolding por Proyecto (Redefinido desde cero)
 *
 * Responsable único de materializar el scaffolding para 1..N proyectos recibidos desde Fase 1:
 * - Paso 0: Valida dependencia 100% de Tether. Sin Tether → HITL de prerequisito.
 * - Para cada proyecto i = 1..N:
 *   - Paso 1 (`mkdir_root`): Crea la carpeta raíz del proyecto vía Tether.
 *   - Paso A (`base_scaffold`): Define generador no interactivo (usando lecciones de Engram `scope: scaffolding`).
 *     1 intento en Tether acotado a `rootDir`. Si no es no interactivo o falla → HITL solicitando salida completa
 *     de consola + aprendizaje de lecciones subsanables en Engram.
 *   - Paso B (`extra_dirs`): Analiza viabilidad de carpetas adicionales sugeridas en Fase 1 dentro de `rootDir`.
 *     1 intento en Tether con comandos del intérprete concreto. Si falla → HITL + aprendizaje en Engram.
 *   - Paso C (`initial_build`): HITL obligatorio solicitando la salida completa del build básico inicial para
 *     confirmar que estamos en disposición de comenzar Fase 2.
 * - Al finalizar todos los proyectos: acota `projectId` y `projectRootDir` en `componentsGraph` para Fase 2 y 3.
 */
export async function runPhase1_5Scaffolding(
  state: SDLCStateType,
  deps?: Phase1_5Dependencies,
): Promise<Partial<SDLCStateType>> {
  trace('[Phase1.5] Iniciando / reanudando Fase 1.5 (Scaffolding por Proyecto)...')

  const projects = normalizeProjectsOrder(state)
  const checkTetherFn = deps?.checkTether ?? defaultCheckTether
  const planBaseFn = deps?.planBaseScaffold ?? planBaseScaffoldWithLlm
  const planExtraFn = deps?.planExtraDirs ?? planExtraDirsWithLlm
  const planBuildFn = deps?.planInitialBuild ?? planInitialBuildHitlWithLlm
  const analyzeOutputFn = deps?.analyzeOutput ?? analyzeCommandOutputWithLlm
  const extractLessonFn = deps?.extractLesson ?? extractAndPersistScaffoldingLesson
  const collectConfigFn = deps?.collectProjectConfigFiles ?? collectProjectConfigFiles
  const extractCodingRulesFn = deps?.extractProjectCodingRules ?? extractProjectCodingRulesWithLlm

  let cursor: ScaffoldingCursorState = state.scaffoldingCursor
    ? { ...state.scaffoldingCursor }
    : { projectIndex: 0, step: 'tether_check' }

  let incomingHitlResponse = state.assistedExecutionResponse ?? null
  const learnedLessonsThisRun: ScaffoldingLesson[] = []

  // Paso 0: Validación de prerequisito — dependencia 100% de Tether
  const tether = await checkTetherFn(state)
  const interpreter: ShellInterpreter =
    cursor.interpreter || tether.interpreter || detectHostInterpreter()

  if (!tether.available || !tether.executeCli) {
    return pauseForHitl({
      state,
      projects,
      cursor: {
        ...cursor,
        step: cursor.step === 'tether_check' ? 'tether_check' : cursor.step,
        interpreter,
        hitlTrigger: 'tether_missing',
      },
      command: 'Conectar Tether MCP',
      reason: 'Fase 1.5 tiene dependencia 100% de Tether CLI y no se detecta una conexión activa.',
      expectedOutcome: 'Servidor Tether MCP conectado y autorizado para ejecutar comandos en el workspace.',
      assistantMessage:
        `### 🔌 Fase 1.5: Tether CLI Requerido para Iniciar Scaffolding\n\n` +
        `Esta fase tiene una **dependencia del 100% con Tether CLI** para crear las carpetas de proyecto y ejecutar las herramientas de scaffolding.\n\n` +
        `* **Proyectos en cola (${projects.length}):** ${projects.map((p) => `\`${p.name}\` (\`${p.rootDir}\`)`).join(', ')}\n` +
        `* **Acción requerida:** Conecta y autoriza **Tether MCP** en **Configuración → Ecosistema MCP (Tether)** y pulsa continuar.`,
      progressLabel: 'Fase 1.5 detenida: esperando conexión activa de Tether MCP...',
    })
  }

  if (cursor.step === 'tether_check') {
    cursor = { projectIndex: 0, step: 'mkdir_root', interpreter }
    incomingHitlResponse = null
  }

  // Cargar lecciones aprendidas desde Engram (`scope: scaffolding`) como contexto variable de esta ejecución
  const engramLessons = await loadScaffoldingLessons({
    store: deps?.engramStore,
    interpreter,
  })
  let scaffoldingLessonsMarkdown = formatScaffoldingLessonsForContext(engramLessons)

  const refreshLessonsMarkdown = async () => {
    const updated = await loadScaffoldingLessons({
      store: deps?.engramStore,
      interpreter,
    })
    scaffoldingLessonsMarkdown = formatScaffoldingLessonsForContext(updated)
  }

  // Bucle secuencial sobre cada proyecto (1..N)
  while (cursor.projectIndex < projects.length) {
    const existingProj = projects[cursor.projectIndex]
    const project: ProjectWorkspaceSpec = {
      ...existingProj,
      interpreter,
      scaffoldingEvidences: { ...(existingProj.scaffoldingEvidences || {}) },
    }
    projects[cursor.projectIndex] = project
    const projectLabel = `**${project.name}** (\`${project.rootDir}\`) [${cursor.projectIndex + 1}/${projects.length}]`

    // -------------------------------------------------------------------------
    // PASO 1: Crear carpeta raíz del proyecto (solo si no existe ya)
    // -------------------------------------------------------------------------
    if (cursor.step === 'mkdir_root') {
      // Si el scaffolding base ya fue validado (p. ej. generado manualmente por un generador), saltar mkdir_root
      if (project.baseScaffoldValidated) {
        cursor = { projectIndex: cursor.projectIndex, step: 'extra_dirs', interpreter }
        continue
      }

      const mkdirCmd = buildCreateProjectDirCommand(project.rootDir, interpreter)

      if (incomingHitlResponse && incomingHitlResponse.confirmed) {
        const hitlCmd = incomingHitlResponse.command || mkdirCmd
        const hitlOut = incomingHitlResponse.output || ''
        const hitlExitCode = incomingHitlResponse.exitCode
        const analysis = await analyzeOutputFn({
          purpose: `Creación de carpeta raíz "${project.rootDir}" para ${project.name}`,
          command: hitlCmd,
          output: hitlOut,
          exitCode: hitlExitCode,
          project,
        })
        incomingHitlResponse = null

        if (!analysis.ok) {
          return pauseForHitl({
            state,
            projects,
            cursor,
            command: mkdirCmd,
            reason: analysis.errorDetails || analysis.summary,
            expectedOutcome: `Carpeta raíz "${project.rootDir}" creada correctamente.`,
            assistantMessage:
              `### ⚠️ Fase 1.5 — Carpeta de Proyecto no Confirmada (${projectLabel})\n\n` +
              `* **Diagnóstico:** ${analysis.summary}\n` +
              (analysis.errorDetails ? `* **Detalle:** ${analysis.errorDetails}\n` : '') +
              `\n> El éxito de este paso depende 100% de tu ejecución manual. Crea la carpeta \`${project.rootDir}\` con:\n` +
              `\`\`\`${interpreter}\n${mkdirCmd}\n\`\`\`\n` +
              `y pega **toda la salida generada en la línea de comandos**.`,
            progressLabel: `Esperando confirmación HITL de creación de carpeta ${project.rootDir}...`,
          })
        }

        // Si el usuario ya ejecutó el generador oficial creando tanto la carpeta como el proyecto base,
        // marcar `baseScaffoldValidated`, guardar la evidencia del Paso 1 y avanzar directamente a `extra_dirs`.
        if (analysis.scaffoldCompleted) {
          project.baseScaffoldValidated = true
          project.scaffoldingEvidences = {
            ...(project.scaffoldingEvidences || {}),
            baseScaffold: {
              status: 'verified',
              via: 'hitl',
              attemptedAutoCommand: cursor.lastAttemptedCommand,
              attemptedAutoExitCode: cursor.lastFailureExitCode,
              attemptedAutoSummary: cursor.lastFailureReason,
              attemptedAutoOutput: cursor.lastFailureOutput?.slice(0, 1200),
              hitlEntryReason: buildHitlEntryReason(
                cursor,
                `No se pudo crear automáticamente la carpeta "${project.rootDir}" vía Tether; el usuario resolvió la creación y el generador en HITL.`,
              ),
              command: hitlCmd,
              exitCode: hitlExitCode,
              summary: analysis.summary,
              output: hitlOut.slice(0, 2000),
              learnedLessonSummary: formatLearnedLessonSummary(null, false),
              completedAt: new Date().toISOString(),
            },
          }
          await persistProjectScaffoldingEvidence(project)
          cursor = { projectIndex: cursor.projectIndex, step: 'extra_dirs', interpreter }
        } else {
          cursor = { projectIndex: cursor.projectIndex, step: 'base_scaffold', interpreter }
        }
        continue
      }

      // Comprobar primero si la carpeta ya existe (p. ej. generada previamente por un generador)
      const checkDirCmd = buildCheckProjectDirExistsCommand(project.rootDir, interpreter)
      const checkDirRes = await tether.executeCli(checkDirCmd, interpreter).catch(() => ({
        ok: false,
        output: '',
        exitCode: 1,
      }))
      if (checkDirRes.ok && /\bDIR_EXISTS\b/.test(checkDirRes.output || '')) {
        cursor = { projectIndex: cursor.projectIndex, step: 'base_scaffold', interpreter }
        continue
      }

      const mkdirRes = await tether.executeCli(mkdirCmd, interpreter)
      if (!mkdirRes.ok || mkdirRes.exitCode !== 0) {
        return pauseForHitl({
          state,
          projects,
          cursor: {
            projectIndex: cursor.projectIndex,
            step: 'mkdir_root',
            interpreter,
            lastAttemptedCommand: mkdirCmd,
            lastFailureOutput: mkdirRes.output,
            lastFailureExitCode: mkdirRes.exitCode,
            lastFailureReason: `Fallo al crear la carpeta del proyecto "${project.rootDir}" mediante Tether.`,
            hitlTrigger: 'tether_failed',
          },
          command: mkdirCmd,
          reason: `Fallo al crear la carpeta del proyecto "${project.rootDir}" mediante Tether.`,
          expectedOutcome: `Carpeta "${project.rootDir}" creada sin errores.`,
          assistantMessage:
            `### ⚠️ Fase 1.5 — Acción Manual Requerida: Crear Carpeta del Proyecto (${projectLabel})\n\n` +
            `No se pudo crear automáticamente la carpeta \`${project.rootDir}\` vía Tether.\n` +
            `* **Comando intentado (${interpreter}):**\n\`\`\`${interpreter}\n${mkdirCmd}\n\`\`\`\n` +
            `* **Salida de error:**\n\`\`\`\n${mkdirRes.output.slice(0, 1200)}\n\`\`\`\n\n` +
            `> **Importante:** El éxito de este paso depende 100% de tu ejecución manual. Crea la carpeta \`${project.rootDir}\` y pega aquí **toda la salida generada en la línea de comandos** para analizarla y continuar.`,
          progressLabel: `HITL requerido para crear carpeta raíz ${project.rootDir}...`,
        })
      }

      cursor = { projectIndex: cursor.projectIndex, step: 'base_scaffold', interpreter }
      continue
    }

    // -------------------------------------------------------------------------
    // PASO A: Scaffolding base dentro de `project.rootDir` (1 intento Tether -> HITL + Aprendizaje)
    // -------------------------------------------------------------------------
    if (cursor.step === 'base_scaffold') {
      if (incomingHitlResponse && incomingHitlResponse.confirmed) {
        const userCmd = incomingHitlResponse.command || cursor.lastAttemptedCommand || '(manual)'
        const userOut = incomingHitlResponse.output || ''
        const userExitCode = incomingHitlResponse.exitCode
        const analysis: CliOutputAnalysis = await analyzeOutputFn({
          purpose: `Scaffolding base del proyecto "${project.name}" (${project.frameworkTitle}) dentro de "${project.rootDir}"`,
          command: userCmd,
          output: userOut,
          exitCode: userExitCode,
          project,
        })
        incomingHitlResponse = null

        if (!analysis.ok) {
          return pauseForHitl({
            state,
            projects,
            cursor,
            command: userCmd,
            reason: analysis.errorDetails || analysis.summary,
            expectedOutcome: `Scaffolding base de ${project.name} completado correctamente en ${project.rootDir}.`,
            assistantMessage:
              `### ⚠️ Fase 1.5 — Scaffolding Base Aún con Errores (${projectLabel})\n\n` +
              `* **Análisis de tu salida:** ${analysis.summary}\n` +
              (analysis.errorDetails ? `* **Error detectado:** ${analysis.errorDetails}\n` : '') +
              `\n> **El éxito de este paso depende 100% de tu ejecución manual.** Corrige el problema dentro de \`${project.rootDir}\` y vuelve a pegar **toda la salida generada en la línea de comandos** para dar por OK el scaffolding del proyecto.`,
            progressLabel: `Scaffolding base de ${project.name} requiere nueva confirmación HITL...`,
          })
        }

        // Aprendizaje en Engram (`scope: scaffolding`) si hubo un fallo previo en Tether
        const hadPriorAutoFailure = Boolean(cursor.lastAttemptedCommand && cursor.lastFailureOutput)
        let learnedBaseLesson: ScaffoldingLesson | null = null
        if (hadPriorAutoFailure && cursor.lastAttemptedCommand && cursor.lastFailureOutput) {
          learnedBaseLesson = await extractLessonFn({
            project,
            interpreter,
            failedCommand: cursor.lastAttemptedCommand,
            failureOutput: cursor.lastFailureOutput,
            workingCommand: userCmd,
            workingOutput: userOut,
            store: deps?.engramStore,
          }).catch(() => null)
          if (learnedBaseLesson) {
            learnedLessonsThisRun.push(learnedBaseLesson)
            await refreshLessonsMarkdown()
          }
        }

        project.baseScaffoldValidated = true
        project.scaffoldingEvidences = {
          ...(project.scaffoldingEvidences || {}),
          baseScaffold: {
            status: 'verified',
            via: 'hitl',
            attemptedAutoCommand: cursor.lastAttemptedCommand,
            attemptedAutoExitCode: cursor.lastFailureExitCode,
            attemptedAutoSummary: cursor.lastFailureReason,
            attemptedAutoOutput: cursor.lastFailureOutput?.slice(0, 1200),
            hitlEntryReason: buildHitlEntryReason(
              cursor,
              `Se requirió ejecución asistida HITL para completar el generador base de "${project.name}".`,
            ),
            command: userCmd,
            exitCode: userExitCode,
            summary: analysis.summary,
            output: userOut.slice(0, 2000),
            learnedLessonSummary: formatLearnedLessonSummary(learnedBaseLesson, hadPriorAutoFailure),
            completedAt: new Date().toISOString(),
          },
        }
        await persistProjectScaffoldingEvidence(project)
        cursor = { projectIndex: cursor.projectIndex, step: 'extra_dirs', interpreter }
        continue
      }

      const plan: BaseScaffoldPlan = await planBaseFn({
        state,
        project,
        interpreter,
        scaffoldingLessonsMarkdown,
      })
      if (plan.buildCommand && !project.buildCmd) project.buildCmd = plan.buildCommand
      if (plan.testCommand && !project.testCmd) project.testCmd = plan.testCommand
      if (plan.command && !project.standardGeneratorCmd) project.standardGeneratorCmd = plan.command

      if (plan.mode === 'hitl' || !plan.command) {
        return pauseForHitl({
          state,
          projects,
          cursor: {
            projectIndex: cursor.projectIndex,
            step: 'base_scaffold',
            interpreter: plan.interpreter,
            lastFailureReason: plan.reason,
            hitlTrigger: 'no_noninteractive_command',
            lastHitlInstructions: plan.userInstructions,
          },
          command: `Scaffolding manual en ${project.rootDir}`,
          reason: plan.reason,
          expectedOutcome: `Scaffolding base de ${project.name} generado dentro de "${project.rootDir}".`,
          assistantMessage:
            `### 🛠️ Fase 1.5 — Scaffolding Base Manual Requerido (HITL) — ${projectLabel}\n\n` +
            `No se dispone de una herramienta o instrucción 100% no interactiva para inicializar **${project.frameworkTitle}**.\n` +
            `* **Motivo:** ${plan.reason}\n` +
            `* **Carpeta de trabajo:** \`${project.rootDir}\`\n\n` +
            `#### Instrucciones\n${plan.userInstructions}\n\n` +
            `> **Importante:** El éxito de este proceso depende **100% de tu ejecución manual** y el sistema aprenderá de esta experiencia para futuras ejecuciones. Al terminar, pega **toda la salida generada en la línea de comandos** para analizarla y dar por OK el scaffolding del proyecto.`,
          progressLabel: `HITL requerido para scaffolding base de ${project.name}...`,
        })
      }

      // 1 único intento automático vía Tether en el intérprete exacto:
      // Si el generador ya recibe `project.rootDir` como destino (crea la carpeta él mismo), ejecutarlo
      // en la raíz del workspace para no anidar `${rootDir}/${rootDir}`; si no, acotarlo a `project.rootDir`.
      const commandTargetsRootDir =
        Boolean(plan.createsRootDir) ||
        new RegExp(`(?:^|\\s)["']?${project.rootDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?(?:\\s|$)`).test(
          plan.command,
        )
      const scopedCmd = commandTargetsRootDir
        ? plan.command.trim()
        : wrapCommandInProjectDir(project.rootDir, plan.command, plan.interpreter)
      const execRes = await tether.executeCli(scopedCmd, plan.interpreter)
      const analysis = await analyzeOutputFn({
        purpose: `Scaffolding base (${plan.generatorName || project.frameworkTitle}) en "${project.rootDir}"`,
        command: scopedCmd,
        output: execRes.output,
        exitCode: execRes.exitCode,
        project,
      })

      if (!execRes.ok || execRes.exitCode !== 0 || !analysis.ok) {
        return pauseForHitl({
          state,
          projects,
          cursor: {
            projectIndex: cursor.projectIndex,
            step: 'base_scaffold',
            interpreter: plan.interpreter,
            lastAttemptedCommand: scopedCmd,
            lastFailureOutput: execRes.output || analysis.errorDetails || analysis.summary,
            lastFailureExitCode: execRes.exitCode,
            lastFailureReason: analysis.errorDetails || analysis.summary,
            hitlTrigger: 'tether_failed',
            lastHitlInstructions: plan.userInstructions,
          },
          command: plan.command,
          reason: analysis.errorDetails || analysis.summary,
          expectedOutcome: `Scaffolding base de ${project.name} completado en "${project.rootDir}".`,
          assistantMessage:
            `### ⚠️ Fase 1.5 — Fallo en Scaffolding Automático (HITL Requerido) — ${projectLabel}\n\n` +
            `Se realizó el intento automático vía Tether dentro de \`${project.rootDir}\`, pero no finalizó correctamente.\n` +
            `* **Comando ejecutado (${plan.interpreter}):**\n\`\`\`${plan.interpreter}\n${scopedCmd}\n\`\`\`\n` +
            `* **Diagnóstico:** ${analysis.summary}\n` +
            `* **Salida obtenida:**\n\`\`\`\n${(execRes.output || '').slice(0, 1500)}\n\`\`\`\n\n` +
            `#### Instrucciones para completar manualmente\n${plan.userInstructions}\n\n` +
            `> **Importante:** El éxito de este paso depende **100% de tu ejecución manual**. Al pegar aquí **toda la salida generada en la línea de comandos**, la analizaremos para dar por OK el proyecto y **guardaremos en Engram la lección aprendida** si el error era subsanable (ej. separador o sintaxis del intérprete).`,
          progressLabel: `Scaffolding automático falló para ${project.name}; esperando HITL...`,
        })
      }

      project.baseScaffoldValidated = true
      project.scaffoldingEvidences = {
        ...(project.scaffoldingEvidences || {}),
        baseScaffold: {
          status: 'verified',
          via: 'tether',
          command: scopedCmd,
          exitCode: execRes.exitCode,
          summary: analysis.summary,
          output: (execRes.output || '').slice(0, 2000),
          hitlEntryReason: 'No requerido (el generador oficial completó el scaffolding automáticamente vía Tether).',
          completedAt: new Date().toISOString(),
        },
      }
      await persistProjectScaffoldingEvidence(project)
      cursor = { projectIndex: cursor.projectIndex, step: 'extra_dirs', interpreter: plan.interpreter }
      continue
    }

    // -------------------------------------------------------------------------
    // PASO B: Evaluación y creación de carpetas adicionales (dentro de `project.rootDir`)
    // -------------------------------------------------------------------------
    if (cursor.step === 'extra_dirs') {
      if (incomingHitlResponse && incomingHitlResponse.confirmed) {
        const userCmd = incomingHitlResponse.command || cursor.lastAttemptedCommand || '(manual)'
        const userOut = incomingHitlResponse.output || ''
        const userExitCode = incomingHitlResponse.exitCode
        const analysis = await analyzeOutputFn({
          purpose: `Creación de carpetas adicionales de arquitectura para "${project.name}" dentro de "${project.rootDir}"`,
          command: userCmd,
          output: userOut,
          exitCode: userExitCode,
          project,
        })
        incomingHitlResponse = null

        if (!analysis.ok) {
          return pauseForHitl({
            state,
            projects,
            cursor,
            command: userCmd,
            reason: analysis.errorDetails || analysis.summary,
            expectedOutcome: `Carpetas adicionales creadas dentro de "${project.rootDir}".`,
            assistantMessage:
              `### ⚠️ Fase 1.5 — Carpetas Adicionales Aún con Errores (${projectLabel})\n\n` +
              `* **Análisis de tu salida:** ${analysis.summary}\n` +
              (analysis.errorDetails ? `* **Error detectado:** ${analysis.errorDetails}\n` : '') +
              `\n> **El éxito depende 100% de tu ejecución manual.** Ejecuta la creación de carpetas dentro de \`${project.rootDir}\` y pega **toda la salida generada en la línea de comandos**.`,
            progressLabel: `Carpetas adicionales de ${project.name} requieren nueva confirmación HITL...`,
          })
        }

        // Aprendizaje en Engram (`scope: scaffolding`) tras fallo previo en Tether
        const hadPriorDirsFailure = Boolean(cursor.lastAttemptedCommand && cursor.lastFailureOutput)
        let learnedDirsLesson: ScaffoldingLesson | null = null
        if (hadPriorDirsFailure && cursor.lastAttemptedCommand && cursor.lastFailureOutput) {
          learnedDirsLesson = await extractLessonFn({
            project,
            interpreter,
            failedCommand: cursor.lastAttemptedCommand,
            failureOutput: cursor.lastFailureOutput,
            workingCommand: userCmd,
            workingOutput: userOut,
            store: deps?.engramStore,
          }).catch(() => null)
          if (learnedDirsLesson) {
            learnedLessonsThisRun.push(learnedDirsLesson)
            await refreshLessonsMarkdown()
          }
        }

        const postHitlListCmd = buildListProjectDirCommand(project.rootDir, interpreter)
        const postHitlList = await tether.executeCli(postHitlListCmd, interpreter).catch(() => ({ ok: false, output: '', exitCode: 1 }))

        project.extraDirsValidated = true
        project.scaffoldingEvidences = {
          ...(project.scaffoldingEvidences || {}),
          extraDirs: {
            status: 'verified',
            via: 'hitl',
            attemptedAutoCommand: cursor.lastAttemptedCommand,
            attemptedAutoExitCode: cursor.lastFailureExitCode,
            attemptedAutoSummary: cursor.lastFailureReason,
            attemptedAutoOutput: cursor.lastFailureOutput?.slice(0, 1200),
            hitlEntryReason: buildHitlEntryReason(
              cursor,
              `No se pudieron crear automáticamente las carpetas adicionales en "${project.rootDir}"; se accedió a HITL.`,
            ),
            command: userCmd,
            exitCode: userExitCode,
            summary: analysis.summary,
            output: userOut.slice(0, 2000),
            directorySnapshot: postHitlList.ok ? (postHitlList.output || '').trim() : undefined,
            learnedLessonSummary: formatLearnedLessonSummary(learnedDirsLesson, hadPriorDirsFailure),
            completedAt: new Date().toISOString(),
          },
        }
        await persistProjectScaffoldingEvidence(project)
        cursor = { projectIndex: cursor.projectIndex, step: 'initial_build', interpreter }
        continue
      }

      // Inspeccionar SIEMPRE qué carpetas/ficheros existen ya dentro de `project.rootDir`
      // para dejar evidencia real del Punto 2 (ya sea creando carpetas o documentando por qué no hacen falta).
      const listCmd = buildListProjectDirCommand(project.rootDir, interpreter)
      const listRes = await tether.executeCli(listCmd, interpreter).catch(() => ({ ok: false, output: '', exitCode: 1 }))
      const existingEntriesSnapshot = (listRes.output || '').trim()

      // Enriquecer la evidencia del Paso 1 con el listado inicial real del generador si aún no lo tenía
      if (
        existingEntriesSnapshot &&
        project.scaffoldingEvidences?.baseScaffold &&
        !project.scaffoldingEvidences.baseScaffold.directorySnapshot
      ) {
        project.scaffoldingEvidences = {
          ...(project.scaffoldingEvidences || {}),
          baseScaffold: {
            ...project.scaffoldingEvidences.baseScaffold,
            directorySnapshot: existingEntriesSnapshot,
          },
        }
      }

      const dirsPlan: ExtraDirsPlan = await planExtraFn({
        state,
        project,
        interpreter,
        existingEntriesOutput: existingEntriesSnapshot,
        scaffoldingLessonsMarkdown,
      })

      if (!dirsPlan.needed || !dirsPlan.command) {
        project.extraDirsValidated = true
        project.scaffoldingEvidences = {
          ...(project.scaffoldingEvidences || {}),
          extraDirs: {
            status: 'not_needed',
            via: 'inspection',
            command: listCmd,
            exitCode: listRes.exitCode,
            summary:
              dirsPlan.reason?.trim() ||
              `Inspección completada en "${project.rootDir}": la estructura creada por el generador es suficiente y no requiere carpetas adicionales.`,
            hitlEntryReason: 'No requerido (la inspección automática confirmó que no faltan carpetas adicionales).',
            directorySnapshot: existingEntriesSnapshot || '(sin entradas listadas)',
            completedAt: new Date().toISOString(),
          },
        }
        await persistProjectScaffoldingEvidence(project)
        cursor = { projectIndex: cursor.projectIndex, step: 'initial_build', interpreter }
        continue
      }

      // 1 único intento automático vía Tether acotado a `project.rootDir` en el intérprete exacto
      const scopedDirsCmd = wrapCommandInProjectDir(project.rootDir, dirsPlan.command, dirsPlan.interpreter)
      const dirsExec = await tether.executeCli(scopedDirsCmd, dirsPlan.interpreter)
      const dirsAnalysis = await analyzeOutputFn({
        purpose: `Creación de carpetas adicionales sugeridas por arquitectura en "${project.rootDir}"`,
        command: scopedDirsCmd,
        output: dirsExec.output,
        exitCode: dirsExec.exitCode,
        project,
      })

      if (!dirsExec.ok || dirsExec.exitCode !== 0 || !dirsAnalysis.ok) {
        return pauseForHitl({
          state,
          projects,
          cursor: {
            projectIndex: cursor.projectIndex,
            step: 'extra_dirs',
            interpreter: dirsPlan.interpreter,
            lastAttemptedCommand: scopedDirsCmd,
            lastFailureOutput: dirsExec.output || dirsAnalysis.errorDetails || dirsAnalysis.summary,
            lastFailureExitCode: dirsExec.exitCode,
            lastFailureReason: dirsAnalysis.errorDetails || dirsAnalysis.summary,
            hitlTrigger: 'tether_failed',
            lastHitlInstructions: dirsPlan.userInstructions,
          },
          command: dirsPlan.command,
          reason: dirsAnalysis.errorDetails || dirsAnalysis.summary,
          expectedOutcome: `Carpetas adicionales creadas dentro de "${project.rootDir}".`,
          assistantMessage:
            `### ⚠️ Fase 1.5 — Fallo al Crear Carpetas Adicionales (HITL Requerido) — ${projectLabel}\n\n` +
            `No se pudieron crear automáticamente las carpetas adicionales dentro de \`${project.rootDir}\`.\n` +
            `* **Comando ejecutado (${dirsPlan.interpreter}):**\n\`\`\`${dirsPlan.interpreter}\n${scopedDirsCmd}\n\`\`\`\n` +
            `* **Diagnóstico:** ${dirsAnalysis.summary}\n` +
            `* **Salida obtenida:**\n\`\`\`\n${(dirsExec.output || '').slice(0, 1500)}\n\`\`\`\n\n` +
            `#### Instrucciones para completar manualmente\n${dirsPlan.userInstructions}\n\n` +
            `> **Importante:** El éxito de este paso depende **100% de tu ejecución manual**. Pega aquí **toda la salida generada en la línea de comandos** para validar las carpetas y registrar la lección aprendida en Engram si es subsanable.`,
          progressLabel: `Fallo al crear carpetas adicionales de ${project.name}; esperando HITL...`,
        })
      }

      const postDirsList = await tether.executeCli(listCmd, dirsPlan.interpreter).catch(() => listRes)
      project.extraDirsValidated = true
      project.scaffoldingEvidences = {
        ...(project.scaffoldingEvidences || {}),
        extraDirs: {
          status: 'verified',
          via: 'tether',
          command: scopedDirsCmd,
          exitCode: dirsExec.exitCode,
          summary: dirsAnalysis.summary || dirsPlan.reason,
          output: (dirsExec.output || '').slice(0, 2000),
          hitlEntryReason: 'No requerido (carpetas adicionales creadas automáticamente vía Tether).',
          directorySnapshot: (postDirsList.output || existingEntriesSnapshot).trim() || undefined,
          completedAt: new Date().toISOString(),
        },
      }
      await persistProjectScaffoldingEvidence(project)
      cursor = { projectIndex: cursor.projectIndex, step: 'initial_build', interpreter: dirsPlan.interpreter }
      continue
    }

    // -------------------------------------------------------------------------
    // PASO C: Build básico inicial (HITL OBLIGATORIO por proyecto)
    // -------------------------------------------------------------------------
    if (cursor.step === 'initial_build') {
      if (incomingHitlResponse && incomingHitlResponse.confirmed) {
        const userCmd = incomingHitlResponse.command || project.buildCmd || 'build'
        const userOut = incomingHitlResponse.output || ''
        const userExitCode = incomingHitlResponse.exitCode
        let analysis = await analyzeOutputFn({
          purpose: `Build básico inicial del proyecto "${project.name}" (${project.frameworkTitle}) en "${project.rootDir}" para confirmar disposición para Fase 2`,
          command: userCmd,
          output: userOut,
          exitCode: userExitCode,
          project,
          requireBuildVerification: true,
        })
        // Salvaguarda determinista adicional: nunca aceptar un mero `pnpm install` / `npm install` sin build real
        if (analysis.ok && isInstallOnlyWithoutBuild(userCmd, userOut)) {
          const pm = project.packageManager || (/\bnpm\b/i.test(userCmd) ? 'npm' : /\byarn\b/i.test(userCmd) ? 'yarn' : 'pnpm')
          const suggestedBuild = project.buildCmd?.trim() || `${pm} run build`
          analysis = {
            ok: false,
            scaffoldCompleted: false,
            summary: 'Solo se detectó la instalación de dependencias; falta ejecutar la compilación/build real.',
            errorDetails: `El comando "${userCmd}" únicamente instaló paquetes sin compilar el proyecto. Ejecuta \`${suggestedBuild}\` dentro de "${project.rootDir}" y pega la salida completa del build.`,
          }
        }
        incomingHitlResponse = null

        if (!analysis.ok) {
          return pauseForHitl({
            state,
            projects,
            cursor: {
              ...cursor,
              lastAttemptedCommand: userCmd,
              lastFailureOutput: userOut.slice(0, 1200),
              lastFailureExitCode: userExitCode,
              lastFailureReason: analysis.errorDetails || analysis.summary,
              hitlTrigger: 'mandatory_initial_build',
            },
            command: project.buildCmd || userCmd,
            reason: analysis.errorDetails || analysis.summary,
            expectedOutcome: `Build básico inicial sin errores para confirmar el paso a Fase 2.`,
            assistantMessage:
              `### ⚠️ Fase 1.5 — Build Básico Inicial Incompleto o con Errores (HITL) — ${projectLabel}\n\n` +
              `* **Análisis de tu salida:** ${analysis.summary}\n` +
              (analysis.errorDetails ? `* **Detalle detectado:** ${analysis.errorDetails}\n` : '') +
              `\n> **El éxito depende 100% de tu ejecución manual.** Ejecuta el build real dentro de \`${project.rootDir}\` (no solo la instalación de dependencias) y pega **toda la salida completa de la línea de comandos** para confirmar que podemos iniciar Fase 2.`,
            progressLabel: `Build básico inicial de ${project.name} requiere nueva confirmación HITL...`,
          })
        }

        project.initialBuildValidated = true
        project.scaffoldValidated = true
        project.scaffoldValidationOutput = userOut.slice(0, 1500)
        project.scaffoldingEvidences = {
          ...(project.scaffoldingEvidences || {}),
          initialBuild: {
            status: 'verified',
            via: 'hitl',
            attemptedAutoCommand: cursor.lastAttemptedCommand,
            attemptedAutoExitCode: cursor.lastFailureExitCode,
            attemptedAutoSummary: cursor.lastFailureReason,
            attemptedAutoOutput: cursor.lastFailureOutput?.slice(0, 1200),
            hitlEntryReason: buildHitlEntryReason(
              cursor,
              'HITL obligatorio por política de Fase 1.5 para confirmar compilación limpia antes de iniciar Fase 2.',
            ),
            command: userCmd,
            exitCode: userExitCode,
            summary: analysis.summary,
            output: userOut.slice(0, 2000),
            learnedLessonSummary: formatLearnedLessonSummary(null, false),
            completedAt: new Date().toISOString(),
          },
        }

        await persistProjectScaffoldingEvidence(project)

        // Avanzar al Paso D automático: extracción de reglas de codificación y pruebas del proyecto generado
        cursor = {
          projectIndex: cursor.projectIndex,
          step: 'coding_rules_analysis',
          interpreter,
        }
        continue
      }

      const buildPlan: InitialBuildHitlPlan = await planBuildFn({
        state,
        project,
        interpreter,
        scaffoldingLessonsMarkdown,
      })
      if (buildPlan.command && !project.buildCmd) project.buildCmd = buildPlan.command

      return pauseForHitl({
        state,
        projects,
        cursor: {
          projectIndex: cursor.projectIndex,
          step: 'initial_build',
          interpreter: buildPlan.interpreter,
          hitlTrigger: 'mandatory_initial_build',
          lastHitlInstructions: buildPlan.userInstructions,
        },
        command: buildPlan.command,
        reason: `Validación obligatoria HITL del build básico inicial de "${project.name}" antes de iniciar Fase 2.`,
        expectedOutcome: `Salida completa del build básico inicial confirmando compilación limpia en "${project.rootDir}".`,
        assistantMessage:
          `### ✅ Fase 1.5 — Confirmación de Build Básico Inicial (HITL Obligatorio) — ${projectLabel}\n\n` +
          `El scaffolding base y la estructura de carpetas de **${project.name}** están listos dentro de \`${project.rootDir}\`.\n\n` +
          `#### Acción requerida\n${buildPlan.userInstructions}\n\n` +
          `> **Importante:** El éxito de esta verificación depende **100% de tu ejecución manual**. Pega aquí **la salida completa generada en la línea de comandos** para confirmar que estamos en disposición de comenzar **Fase 2 (Diseño Técnico)**.`,
        progressLabel: `Esperando HITL de build básico inicial para ${project.name}...`,
      })
    }

    // -------------------------------------------------------------------------
    // PASO D: Análisis automático de reglas de codificación y pruebas (sin HITL)
    // Inspecciona los ficheros de configuración reales generados en `project.rootDir`
    // para construir el bloque fijo `[S5]` exclusivo de Fase 3 (programación y pruebas unitarias).
    // -------------------------------------------------------------------------
    if (cursor.step === 'coding_rules_analysis') {
      const snapshot = await collectConfigFn({
        project,
        interpreter,
        executeCli: tether.executeCli,
      }).catch(() => ({
        directoryTree: '',
        files: [],
        source: 'empty' as const,
      }))

      const profile = await extractCodingRulesFn({
        project,
        snapshot,
      }).catch(
        (): ProjectCodingRulesProfile => ({
          projectId: project.projectId,
          projectName: project.name,
          projectRootDir: project.rootDir,
          stackTitle: project.frameworkTitle,
          analyzedAt: new Date().toISOString(),
          applicable: false,
          summary: `No se pudieron extraer reglas adicionales de configuración para "${project.name}" (${project.frameworkTitle}).`,
          sourceConfigFiles: snapshot.files.map((f) => f.path),
          compilerAndLanguageRules: [],
          forbiddenPatterns: [],
          moduleAndImportConventions: [],
          lintAndQualityRules: [],
          testingRules: [],
        }),
      )

      const { rulesPath: rulesDocPath, profileJsonPath } = await persistProjectCodingRulesDoc(
        project,
        profile,
      )
      const rulesCount =
        profile.compilerAndLanguageRules.length +
        profile.forbiddenPatterns.length +
        profile.moduleAndImportConventions.length +
        profile.lintAndQualityRules.length +
        profile.testingRules.length

      project.codingRules = profile
      project.codingRulesValidated = true
      if (Array.isArray(profile.allowedExternalPackages)) {
        project.allowedExternalPackages = [...profile.allowedExternalPackages]
      }
      if (profile.checkCommand && !project.checkCmd) {
        project.checkCmd = profile.checkCommand
      }
      if (profile.testCommand && !project.testCmd) {
        project.testCmd = profile.testCommand
      }
      project.scaffoldingEvidences = {
        ...(project.scaffoldingEvidences || {}),
        codingRulesAnalysis: {
          status: profile.applicable ? 'verified' : 'not_needed',
          via: 'inspection',
          summary: profile.applicable
            ? `${profile.summary} (${rulesCount} regla(s) documentadas en \`${rulesDocPath}\` y perfil JSON en \`${profileJsonPath}\` para el bloque fijo \`[S5]\` de Fase 3).`
            : `${profile.summary} (documentado en \`${rulesDocPath}\` y \`${profileJsonPath}\`).`,
          hitlEntryReason:
            'No aplica HITL (análisis automático del proyecto generado para ingeniería de contexto de Fase 3).',
          output:
            profile.sourceConfigFiles.length > 0
              ? `Ficheros inspeccionados (${snapshot.source}): ${profile.sourceConfigFiles.join(', ')}`
              : 'Sin ficheros de configuración estrictos detectados en el proyecto.',
          completedAt: profile.analyzedAt,
        },
      }

      await persistProjectScaffoldingEvidence(project)

      // Avanzar al siguiente proyecto (1..N)
      cursor = {
        projectIndex: cursor.projectIndex + 1,
        step: 'mkdir_root',
        interpreter,
      }
      continue
    }
  }

  // ---------------------------------------------------------------------------
  // CIERRE DE FASE 1.5: Todos los proyectos (1..N) están validados
  // Acotar la visibilidad de cada componente en `componentsGraph` a la carpeta `rootDir` de su proyecto
  // ---------------------------------------------------------------------------
  const updatedComponents: Record<string, ComponentNode> = {}
  const defaultProject = projects[0]

  for (const [id, comp] of Object.entries(state.componentsGraph || {})) {
    const ownerProject =
      projects.find((p) => p.projectId === comp.projectId) ||
      projects.find((p) => p.componentIds?.includes(id)) ||
      defaultProject

    const cleanRoot = ownerProject.rootDir.replace(/\/+$/, '')
    const currentTarget = comp.targetPath?.trim().replace(/\\/g, '/').replace(/^\/+/, '')
    // No fabricar rutas sintéticas sin extensión (ej. `${cleanRoot}/src/${id}`):
    // cada fichero y su extensión concreta se definen en Fase 2 (Diseño Técnico).
    const scopedTargetPath =
      currentTarget && hasExplicitFileExtension(currentTarget)
        ? scopePathToProjectRoot(currentTarget, cleanRoot)
        : undefined
    const scopedTargetPaths = (comp.targetPaths || [])
      .map((p) => p?.trim().replace(/\\/g, '/').replace(/^\/+/, ''))
      .filter((p): p is string => Boolean(p && hasExplicitFileExtension(p)))
      .map((p) => scopePathToProjectRoot(p, cleanRoot))

    updatedComponents[id] = {
      ...comp,
      dependsOn: [...(comp.dependsOn || [])],
      projectId: ownerProject.projectId,
      projectRootDir: cleanRoot,
      targetPath: scopedTargetPath,
      targetPaths:
        scopedTargetPaths.length > 0
          ? scopedTargetPaths
          : scopedTargetPath
            ? [scopedTargetPath]
            : undefined,
    }
  }

  const updatedFrameworkConfig: ProjectFrameworkConfig = {
    ...(state.frameworkConfig || {
      framework: defaultProject.frameworkTitle,
      projectStructureSummary: '',
      setupScriptsGenerated: false,
    }),
    framework: defaultProject.frameworkTitle,
    packageManager: defaultProject.packageManager || state.frameworkConfig?.packageManager,
    buildCommand: defaultProject.buildCmd || state.frameworkConfig?.buildCommand,
    testCommand: defaultProject.testCmd || state.frameworkConfig?.testCommand,
    runtime: defaultProject.runtime,
    archetype: defaultProject.archetype,
    hasUI: defaultProject.hasUI,
    projectStructureSummary: projects
      .map((p) => `${p.name} (${p.projectId}): ./${p.rootDir} [${p.frameworkTitle}]`)
      .join(' | '),
  }

  const projectCodingRules: Record<string, ProjectCodingRulesProfile> = {
    ...(state.projectCodingRules || {}),
  }
  for (const p of projects) {
    if (p.codingRules) {
      projectCodingRules[p.projectId] = p.codingRules
    }
  }

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '1_5_PROJECT_SCAFFOLDING',
        artifactTitle: `Scaffolding Completado (${projects.length} proyecto(s))`,
        artifactType: 'project_scaffolding',
        payload: {
          projects,
          projectCodingRules,
          learnedLessonsCount: learnedLessonsThisRun.length,
        },
        tags: ['phase:1_5_PROJECT_SCAFFOLDING', 'scaffolding', 'multi_project'],
      })
      if (Object.keys(projectCodingRules).length > 0) {
        await upsertScopedEngramArtifact({
          sessionId: state.sessionId,
          scope: 'global',
          artifactType: 'phase1_5_coding_rules_anchor',
          title: `Reglas de Codificación y Pruebas Fase 1.5 (${Object.keys(projectCodingRules).length} proyecto(s))`,
          payload: projectCodingRules,
          tags: ['phase:1_5_PROJECT_SCAFFOLDING', 'coding_rules', 'phase3_s5'],
        })
      }
    } catch {
      // ignore
    }
  }

  const summaryLines = projects
    .map((p) => {
      const rulesBadge = p.codingRules?.applicable
        ? 'Reglas Fase 3 [S5] ✅'
        : 'Reglas Fase 3 [S5] ℹ️ No aplica'
      return `- **${p.name}** (\`${p.projectId}\`) → carpeta \`${p.rootDir}/\` | Stack: \`${p.frameworkTitle}\` | Base ✅ | Carpetas ✅ | Build Inicial HITL ✅ | ${rulesBadge}`
    })
    .join('\n')

  const doneMsg = {
    role: 'assistant' as const,
    content:
      `### 🏗️ Fase 1.5 Completada: Scaffolding Verificado (${projects.length} proyecto(s))\n\n` +
      `${summaryLines}\n` +
      (learnedLessonsThisRun.length > 0
        ? `\n* **Lecciones aprendidas guardadas en Engram (\`scope: scaffolding\`):** ${learnedLessonsThisRun.length}\n`
        : '') +
      `\n> 🚀 Todos los proyectos están inicializados, con su build básico confirmado y sus reglas de codificación/pruebas congeladas para el bloque \`[S5]\` de Fase 3. Iniciando **Fase 2 (Diseño Técnico y Diseño Externo)** con visibilidad acotada a cada directorio de proyecto.`,
    thought: 'Fase 1.5 completada para todos los proyectos. Avanzando a Fase 2.',
  }

  await emitSDLCProgress(
    state.sessionId,
    doneMsg,
    'Scaffolding verificado para todos los proyectos. Iniciando Fase 2 (Diseño Técnico)...',
    '1_5_PROJECT_SCAFFOLDING',
    undefined,
    'Fase 1.5: Scaffolding Completado',
  )

  return {
    projects,
    projectCodingRules,
    frameworkConfig: updatedFrameworkConfig,
    componentsGraph: updatedComponents,
    scaffoldingCursor: null,
    phase1_5ScaffoldingCompleted: true,
    pendingAssistedExecution: null,
    assistedExecutionResponse: null,
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    activeComponentId: null,
    activeSkill: 'ComponentTechnical_Designer',
    messages: [...state.messages, doneMsg],
  }
}

export async function node_phase1_5_scaffolding(
  state: SDLCStateType,
): Promise<Partial<SDLCStateType>> {
  return runPhase1_5Scaffolding(state)
}
