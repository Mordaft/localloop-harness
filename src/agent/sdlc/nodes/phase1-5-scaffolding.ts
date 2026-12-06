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
import { saveSdlcPhaseArtifact } from '../../../memory/engram-memory'
import type {
  AssistedExecutionRequest,
  ComponentNode,
  ProjectFrameworkConfig,
  ProjectWorkspaceSpec,
  SDLCStateType,
  ScaffoldingCursorState,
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
  engramStore?: MemoryStore
}

async function persistProjectScaffoldingEvidence(
  project: ProjectWorkspaceSpec,
  sections: string[],
): Promise<string> {
  const evidencePath = resolveLocalloopDocPath(
    'doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md',
    project.rootDir || project.projectId,
  )
  const content =
    `# Fase 1.5: Evidencia de Scaffolding — Proyecto \`${project.name}\` (\`${project.projectId}\`)\n\n` +
    `- **Carpeta de trabajo:** \`${project.rootDir}\`\n` +
    `- **Stack:** \`${project.frameworkTitle}\`\n` +
    `- **Intérprete:** \`${project.interpreter || 'powershell'}\`\n` +
    `- **Scaffolding base:** ${project.baseScaffoldValidated ? '✅ Verificado' : '⏳ Pendiente'}\n` +
    `- **Carpetas adicionales:** ${project.extraDirsValidated ? '✅ Verificado' : '⏳ Pendiente'}\n` +
    `- **Build básico inicial (HITL):** ${project.initialBuildValidated ? '✅ Confirmado' : '⏳ Pendiente'}\n\n` +
    sections.join('\n\n')
  try {
    await writeWorkspaceFileDirect(evidencePath, content)
  } catch (err) {
    trace(`[Phase1.5] Aviso guardando evidencia (${evidencePath}): ${err}`)
  }
  return evidencePath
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
    const project = { ...projects[cursor.projectIndex], interpreter }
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
        const analysis = await analyzeOutputFn({
          purpose: `Creación de carpeta raíz "${project.rootDir}" para ${project.name}`,
          command: incomingHitlResponse.command || mkdirCmd,
          output: incomingHitlResponse.output,
          exitCode: incomingHitlResponse.exitCode,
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
        // marcar `baseScaffoldValidated` y avanzar directamente a `extra_dirs`.
        if (analysis.scaffoldCompleted) {
          project.baseScaffoldValidated = true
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
        const analysis: CliOutputAnalysis = await analyzeOutputFn({
          purpose: `Scaffolding base del proyecto "${project.name}" (${project.frameworkTitle}) dentro de "${project.rootDir}"`,
          command: userCmd,
          output: userOut,
          exitCode: incomingHitlResponse.exitCode,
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
        if (cursor.lastAttemptedCommand && cursor.lastFailureOutput) {
          const learned = await extractLessonFn({
            project,
            interpreter,
            failedCommand: cursor.lastAttemptedCommand,
            failureOutput: cursor.lastFailureOutput,
            workingCommand: userCmd,
            workingOutput: userOut,
            store: deps?.engramStore,
          }).catch(() => null)
          if (learned) {
            learnedLessonsThisRun.push(learned)
            await refreshLessonsMarkdown()
          }
        }

        project.baseScaffoldValidated = true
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
      cursor = { projectIndex: cursor.projectIndex, step: 'extra_dirs', interpreter: plan.interpreter }
      continue
    }

    // -------------------------------------------------------------------------
    // PASO B: Estructura de carpetas adicional sugerida en Fase 1 (dentro de `project.rootDir`)
    // -------------------------------------------------------------------------
    if (cursor.step === 'extra_dirs') {
      if (incomingHitlResponse && incomingHitlResponse.confirmed) {
        const userCmd = incomingHitlResponse.command || cursor.lastAttemptedCommand || '(manual)'
        const userOut = incomingHitlResponse.output || ''
        const analysis = await analyzeOutputFn({
          purpose: `Creación de carpetas adicionales de arquitectura para "${project.name}" dentro de "${project.rootDir}"`,
          command: userCmd,
          output: userOut,
          exitCode: incomingHitlResponse.exitCode,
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
        if (cursor.lastAttemptedCommand && cursor.lastFailureOutput) {
          const learned = await extractLessonFn({
            project,
            interpreter,
            failedCommand: cursor.lastAttemptedCommand,
            failureOutput: cursor.lastFailureOutput,
            workingCommand: userCmd,
            workingOutput: userOut,
            store: deps?.engramStore,
          }).catch(() => null)
          if (learned) {
            learnedLessonsThisRun.push(learned)
            await refreshLessonsMarkdown()
          }
        }

        project.extraDirsValidated = true
        cursor = { projectIndex: cursor.projectIndex, step: 'initial_build', interpreter }
        continue
      }

      const hasSuggestedStructure =
        Boolean(project.suggestedStructure?.trim()) ||
        Boolean(project.wbsDirectories && project.wbsDirectories.length > 0)

      if (!hasSuggestedStructure) {
        project.extraDirsValidated = true
        cursor = { projectIndex: cursor.projectIndex, step: 'initial_build', interpreter }
        continue
      }

      // Inspeccionar qué carpetas/ficheros existen ya dentro de `project.rootDir`
      const listCmd = buildListProjectDirCommand(project.rootDir, interpreter)
      const listRes = await tether.executeCli(listCmd, interpreter).catch(() => ({ ok: false, output: '', exitCode: 1 }))

      const dirsPlan: ExtraDirsPlan = await planExtraFn({
        state,
        project,
        interpreter,
        existingEntriesOutput: listRes.output || '',
        scaffoldingLessonsMarkdown,
      })

      if (!dirsPlan.needed || !dirsPlan.command) {
        project.extraDirsValidated = true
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
            hitlTrigger: 'tether_failed',
            lastHitlInstructions: dirsPlan.userInstructions,
          },
          command: dirsPlan.command,
          reason: dirsAnalysis.errorDetails || dirsAnalysis.summary,
          expectedOutcome: `Carpetas adicionales creadas dentro de "${project.rootDir}".`,
          assistantMessage:
            `### ⚠️ Fase 1.5 — Fallo al Crear Carpetas Adicionales (HITL Requerido) — ${projectLabel}\n\n` +
            `No se pudieron crear automáticamente las carpetas adicionales sugeridas en Fase 1 dentro de \`${project.rootDir}\`.\n` +
            `* **Comando ejecutado (${dirsPlan.interpreter}):**\n\`\`\`${dirsPlan.interpreter}\n${scopedDirsCmd}\n\`\`\`\n` +
            `* **Diagnóstico:** ${dirsAnalysis.summary}\n` +
            `* **Salida obtenida:**\n\`\`\`\n${(dirsExec.output || '').slice(0, 1500)}\n\`\`\`\n\n` +
            `#### Instrucciones para completar manualmente\n${dirsPlan.userInstructions}\n\n` +
            `> **Importante:** El éxito de este paso depende **100% de tu ejecución manual**. Pega aquí **toda la salida generada en la línea de comandos** para validar las carpetas y registrar la lección aprendida en Engram si es subsanable.`,
          progressLabel: `Fallo al crear carpetas adicionales de ${project.name}; esperando HITL...`,
        })
      }

      project.extraDirsValidated = true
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
        const analysis = await analyzeOutputFn({
          purpose: `Build básico inicial del proyecto "${project.name}" (${project.frameworkTitle}) en "${project.rootDir}" para confirmar disposición para Fase 2`,
          command: userCmd,
          output: userOut,
          exitCode: incomingHitlResponse.exitCode,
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
            expectedOutcome: `Build básico inicial sin errores para confirmar el paso a Fase 2.`,
            assistantMessage:
              `### ⚠️ Fase 1.5 — Build Básico Inicial con Errores (HITL) — ${projectLabel}\n\n` +
              `* **Análisis de tu salida:** ${analysis.summary}\n` +
              (analysis.errorDetails ? `* **Error detectado:** ${analysis.errorDetails}\n` : '') +
              `\n> **El éxito depende 100% de tu ejecución manual.** Resuelve el fallo de build dentro de \`${project.rootDir}\` y pega **toda la salida completa de la línea de comandos** para confirmar que podemos iniciar Fase 2.`,
            progressLabel: `Build básico inicial de ${project.name} requiere nueva confirmación HITL...`,
          })
        }

        project.initialBuildValidated = true
        project.scaffoldValidated = true
        project.scaffoldValidationOutput = userOut.slice(0, 1500)

        await persistProjectScaffoldingEvidence(project, [
          `## Resultado del Build Básico Inicial (HITL)`,
          `- **Comando ejecutado:** \`${userCmd}\``,
          `- **Resumen del análisis:** ${analysis.summary}`,
          `\`\`\`\n${userOut.slice(0, 2000)}\n\`\`\``,
        ])

        // Avanzar al siguiente proyecto (1..N)
        cursor = {
          projectIndex: cursor.projectIndex + 1,
          step: 'mkdir_root',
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

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '1_5_PROJECT_SCAFFOLDING',
        artifactTitle: `Scaffolding Completado (${projects.length} proyecto(s))`,
        artifactType: 'project_scaffolding',
        payload: {
          projects,
          learnedLessonsCount: learnedLessonsThisRun.length,
        },
        tags: ['phase:1_5_PROJECT_SCAFFOLDING', 'scaffolding', 'multi_project'],
      })
    } catch {
      // ignore
    }
  }

  const summaryLines = projects
    .map(
      (p) =>
        `- **${p.name}** (\`${p.projectId}\`) → carpeta \`${p.rootDir}/\` | Stack: \`${p.frameworkTitle}\` | Base ✅ | Carpetas ✅ | Build Inicial HITL ✅`,
    )
    .join('\n')

  const doneMsg = {
    role: 'assistant' as const,
    content:
      `### 🏗️ Fase 1.5 Completada: Scaffolding Verificado (${projects.length} proyecto(s))\n\n` +
      `${summaryLines}\n` +
      (learnedLessonsThisRun.length > 0
        ? `\n* **Lecciones aprendidas guardadas en Engram (\`scope: scaffolding\`):** ${learnedLessonsThisRun.length}\n`
        : '') +
      `\n> 🚀 Todos los proyectos están inicializados y con su build básico confirmado. Iniciando **Fase 2 (Diseño Técnico y Diseño Externo)** con visibilidad acotada a cada directorio de proyecto.`,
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
