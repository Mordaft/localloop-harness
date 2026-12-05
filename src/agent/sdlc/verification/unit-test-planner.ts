import { trace } from '../../../diagnostics'
import { streamChatCompletion, type ChatMessage } from '../../../llm/llm-client'
import { assemblePhaseContext } from '../../context/context-assembler'
import type {
  ComponentNode,
  SDLCStateType,
  ShellInterpreter,
} from '../../sdlc-state'
import {
  isTestFilePath,
  resolveComponentProjectContext,
} from '../project-paths'
import {
  detectHostInterpreter,
  wrapCommandInProjectDir,
} from '../scaffold/phase1-5-runner'
import { resolveComponentUnitTestCommand } from './assisted-execution'

export type UnitTestExecutionStrategy =
  | 'tether_cli'
  | 'browser_sandbox'
  | 'js_sandbox'
  | 'hitl'

export interface UnitTestExecutionPlan {
  strategy: UnitTestExecutionStrategy
  /** Intérprete / shell explícito seleccionado (ej. 'pwsh', 'powershell.exe', 'cmd.exe', 'git-bash', 'bash', 'zsh', 'sh') */
  shell?: string
  /** Carpeta relativa de trabajo del proyecto (ej. 'services/api' o '.') */
  workingDir?: string
  /** Comando exacto de ejecución de pruebas unitarias adaptado al `shell` */
  command: string
  /** Comando opcional para ejecutar pruebas con métricas de cobertura por fichero */
  coverageCommand?: string
  /** Criterio observable de éxito en la salida */
  expectedOutcome: string
  /** Instrucciones claras para el usuario cuando aplica ejecución manual asistida HITL */
  userInstructions?: string
  /** Justificación técnica de la estrategia, runner y shell elegidos */
  reason: string
  plannedBy: 'llm' | 'cached_project_recipe' | 'deterministic_fallback'
}

export interface ProjectUnitTestRecipe {
  projectKey: string
  strategy: UnitTestExecutionStrategy
  shell?: string
  workingDir?: string
  commandTemplate: string
  coverageCommand?: string
  updatedAt: string
}

export interface PlanUnitTestExecutionParams {
  compId: string
  comp: ComponentNode
  state: Partial<SDLCStateType>
  tetherAvailable: boolean
  availableShells: string[]
  shellHints?: string[]
  defaultSandboxMethod: 'browser_iframe_sandbox' | 'js_sandbox'
  excludeStrategies?: UnitTestExecutionStrategy[]
  priorFailureContext?: {
    command: string
    shell?: string
    error: string
    output: string
  }
  cachedRecipe?: ProjectUnitTestRecipe | null
  customPlanner?: (
    params: PlanUnitTestExecutionParams,
  ) => Promise<Partial<UnitTestExecutionPlan> | null>
  signal?: AbortSignal
}

/**
 * Convierte cualquier identificador de shell de Tether/host en el `ShellInterpreter`
 * utilizado por `wrapCommandInProjectDir`.
 */
export function mapShellNameToInterpreter(shell?: string): ShellInterpreter {
  const s = (shell || '').trim().toLowerCase()
  if (!s) return detectHostInterpreter()
  if (s.includes('powershell') || s.includes('pwsh')) return 'powershell'
  if (s === 'cmd' || s === 'cmd.exe') return 'cmd'
  return 'bash'
}

/**
 * Normaliza el nombre de shell propuesto por el LLM contra los shells publicados por el host Tether.
 */
function normalizeShellAgainstHost(
  proposedShell: string | undefined,
  availableShells: string[],
): string | undefined {
  const clean = (proposedShell || '').trim()
  if (!clean) {
    return availableShells[0] || undefined
  }
  if (availableShells.length === 0) {
    return clean
  }
  const exact = availableShells.find((s) => s.toLowerCase() === clean.toLowerCase())
  if (exact) return exact

  const lower = clean.toLowerCase()
  if (lower === 'powershell' || lower === 'powershell.exe') {
    return (
      availableShells.find((s) => s.toLowerCase() === 'powershell.exe') ||
      availableShells.find((s) => s.toLowerCase() === 'pwsh') ||
      availableShells[0]
    )
  }
  if (lower === 'pwsh' || lower === 'pwsh.exe') {
    return (
      availableShells.find((s) => s.toLowerCase() === 'pwsh') ||
      availableShells.find((s) => s.toLowerCase() === 'powershell.exe') ||
      availableShells[0]
    )
  }
  if (lower === 'cmd' || lower === 'cmd.exe') {
    return (
      availableShells.find((s) => s.toLowerCase() === 'cmd.exe') ||
      availableShells.find((s) => s.toLowerCase() === 'cmd') ||
      availableShells[0]
    )
  }
  if (['bash', 'sh', 'zsh', 'git-bash'].includes(lower)) {
    return (
      availableShells.find((s) => ['git-bash', 'bash', 'zsh', 'sh'].includes(s.toLowerCase())) ||
      availableShells[0]
    )
  }
  return availableShells[0]
}

function ensureCommandScopedToDir(
  command: string,
  workingDir: string | undefined,
  shell: string | undefined,
): string {
  const trimmed = command.trim()
  const safeDir = (workingDir || '').trim().replace(/^\/+|\/+$/g, '')
  if (!trimmed || !safeDir || safeDir === '.') return trimmed
  const winDir = safeDir.replace(/\//g, '\\')
  if (
    trimmed.includes(safeDir) ||
    trimmed.includes(winDir) ||
    /push-location|set-location|\bcd\s+/i.test(trimmed)
  ) {
    return trimmed
  }
  return wrapCommandInProjectDir(safeDir, trimmed, mapShellNameToInterpreter(shell))
}

function parseJsonObjectFromText<T>(raw: string): T | null {
  const trimmed = (raw || '').trim()
  if (!trimmed) return null
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed
  const objMatch = candidate.match(/\{[\s\S]*\}/)
  if (!objMatch) return null
  try {
    return JSON.parse(objMatch[0]) as T
  } catch {
    return null
  }
}

/**
 * Planificador agnóstico de tecnología para pruebas unitarias (Fase 3.2), apoyado en LLM
 * con fallback determinista seguro para entornos offline/tests.
 *
 * Decide explícitamente:
 * - Estrategia (`tether_cli` | `browser_sandbox` | `js_sandbox` | `hitl`)
 * - Tipo de shell del host (`shell`)
 * - Comando exacto adaptado al stack, proyecto y sintaxis de ese shell (`command`)
 */
export async function planUnitTestExecutionWithLlm(
  params: PlanUnitTestExecutionParams,
): Promise<UnitTestExecutionPlan> {
  const {
    compId,
    comp,
    state,
    tetherAvailable,
    availableShells,
    shellHints,
    defaultSandboxMethod,
    excludeStrategies = [],
    priorFailureContext,
    cachedRecipe,
    customPlanner,
    signal,
  } = params

  const projectCtx = resolveComponentProjectContext(comp, {
    projects: state.projects || [],
    projectScaffold: state.projectScaffold ?? null,
  })
  const ownerProject = projectCtx.ownerProject
  const projectRootDir = projectCtx.projectRootDir || '.'
  const compFiles = comp.files || []
  const testFiles = compFiles.filter((f) => isTestFilePath(f.path, projectCtx.testDir))
  const implFiles = compFiles.filter((f) => !isTestFilePath(f.path, projectCtx.testDir))

  const stackTitle =
    ownerProject?.frameworkTitle ||
    state.frameworkConfig?.framework ||
    state.projectScaffold?.frameworkTitle ||
    state.marketArchStandard ||
    'Stack del proyecto'
  const runtime =
    ownerProject?.runtime ||
    state.projectScaffold?.runtime ||
    state.frameworkConfig?.runtime ||
    'desconocido'
  const archetype =
    ownerProject?.archetype ||
    state.projectScaffold?.archetype ||
    state.frameworkConfig?.archetype ||
    'GENERAL'
  const packageManager =
    ownerProject?.packageManager ||
    state.frameworkConfig?.packageManager ||
    state.projectScaffold?.packageManager ||
    ''
  const declaredTestCmd =
    ownerProject?.testCmd ||
    state.projectScaffold?.lifecycle?.testCmd ||
    state.frameworkConfig?.testCommand ||
    ''
  const declaredBuildCmd =
    ownerProject?.buildCmd ||
    state.frameworkConfig?.buildCommand ||
    ''
  const declaredCoverageCmd =
    state.projectScaffold?.lifecycle?.coverageCmd || ''

  const defaultSandboxStrategy: UnitTestExecutionStrategy =
    defaultSandboxMethod === 'browser_iframe_sandbox' ? 'browser_sandbox' : 'js_sandbox'
  const fallbackCommand = resolveComponentUnitTestCommand(compId, comp, state)
  const fallbackShell =
    normalizeShellAgainstHost(
      ownerProject?.interpreter || cachedRecipe?.shell,
      availableShells,
    ) ||
    availableShells[0] ||
    ownerProject?.interpreter ||
    detectHostInterpreter()

  const normalizePlan = (
    raw: Partial<UnitTestExecutionPlan>,
    plannedBy: UnitTestExecutionPlan['plannedBy'],
  ): UnitTestExecutionPlan => {
    const excluded = new Set<UnitTestExecutionStrategy>(excludeStrategies)
    let strategy: UnitTestExecutionStrategy =
      raw.strategy === 'tether_cli' ||
      raw.strategy === 'browser_sandbox' ||
      raw.strategy === 'js_sandbox' ||
      raw.strategy === 'hitl'
        ? raw.strategy
        : tetherAvailable
          ? 'tether_cli'
          : 'hitl'

    if (strategy === 'tether_cli' && !tetherAvailable) {
      strategy = 'hitl'
    }
    if (excluded.has(strategy)) {
      if (tetherAvailable && !excluded.has('tether_cli')) {
        strategy = 'tether_cli'
      } else {
        strategy = 'hitl'
      }
    }

    const resolvedShell = normalizeShellAgainstHost(
      raw.shell || fallbackShell,
      availableShells,
    )
    const workingDir = (raw.workingDir || projectRootDir || '.').trim()
    const rawCmd = (raw.command || fallbackCommand).trim()
    const scopedCommand = ensureCommandScopedToDir(rawCmd, workingDir, resolvedShell)

    return {
      strategy,
      shell: resolvedShell,
      workingDir,
      command: scopedCommand,
      coverageCommand: raw.coverageCommand?.trim()
        ? ensureCommandScopedToDir(raw.coverageCommand.trim(), workingDir, resolvedShell)
        : undefined,
      expectedOutcome:
        raw.expectedOutcome?.trim() ||
        `Ejecución exitosa (exit code 0) sin errores de compilación ni tests fallidos para ${comp.name} (${compId}).`,
      userInstructions:
        raw.userInstructions?.trim() ||
        `Ejecuta en tu terminal (${resolvedShell || 'shell del host'}) dentro de \`${workingDir}\`:\n\`\`\`${mapShellNameToInterpreter(resolvedShell)}\n${scopedCommand}\n\`\`\`\nPega la salida completa de consola para continuar.`,
      reason:
        raw.reason?.trim() ||
        `Estrategia ${strategy} seleccionada para ${stackTitle} (${runtime}).`,
      plannedBy,
    }
  }

  // 1. Planificador inyectado (pruebas unitarias o personalización)
  if (customPlanner) {
    try {
      const injected = await customPlanner(params)
      if (injected && injected.strategy) {
        return normalizePlan(injected, 'llm')
      }
    } catch (err) {
      trace('phase3.unit_planner.custom_error', {
        compId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // 2. Consulta al LLM (patrón análogo a Fase 1.5)
  const shellsListText =
    availableShells.length > 0
      ? availableShells.map((s) => `\`${s}\``).join(', ')
      : `\`${fallbackShell}\` (intérprete detectado del host)`
  const shellHintsText =
    shellHints && shellHints.length > 0
      ? `\n- Detalles de sintaxis de shells del host: ${shellHints.join(' | ')}`
      : ''

  const assembled = assemblePhaseContext({
    state,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'UnitTest_Engineer',
    rolePrologue:
      'Eres el Planificador Agnóstico de Verificación Unitaria (Fase 3.2) de LocalLoop. ' +
      'Tu tarea NO es escribir código ni redactar informes, sino decidir la mejor estrategia, el tipo de shell exacto y el comando ejecutable para lanzar las pruebas unitarias de cualquier lenguaje o plataforma (backend, API, frontend web, mobile, desktop, CLI, etc.).',
    componentId: compId,
    ephemeralTaskPrompt:
      `Componente a validar: ${comp.name} (\`${compId}\`)\n` +
      `- Proyecto propietario: ${ownerProject?.name || 'principal'} | Carpeta raíz (\`workingDir\`): \`${projectRootDir}\`\n` +
      `- Stack / Tecnología: ${stackTitle} | Runtime: ${runtime} | Arquetipo: ${archetype}${packageManager ? ` | Gestor: ${packageManager}` : ''}\n` +
      `- Ficheros de implementación del componente: ${implFiles.map((f) => `\`${f.path}\``).join(', ') || '(ninguno registrado)'}\n` +
      `- Ficheros de pruebas unitarias del componente: ${testFiles.map((f) => `\`${f.path}\``).join(', ') || '(ninguno registrado)'}\n` +
      (declaredTestCmd ? `- Comando de test declarado en scaffolding/proyecto: \`${declaredTestCmd}\`\n` : '') +
      (declaredBuildCmd ? `- Comando de build declarado en scaffolding/proyecto: \`${declaredBuildCmd}\`\n` : '') +
      (declaredCoverageCmd ? `- Comando de cobertura declarado: \`${declaredCoverageCmd}\`\n` : '') +
      `- Tether MCP (ejecución CLI real en el host): ${tetherAvailable ? 'ACTIVO Y DISPONIBLE' : 'NO ACTIVO'}\n` +
      `- Shells disponibles en el host: [${shellsListText}]${shellHintsText}\n` +
      (excludeStrategies.length > 0 ? `- Estrategias EXCLUIDAS en este intento (no elegir): [${excludeStrategies.join(', ')}]\n` : '') +
      (cachedRecipe
        ? `- Receta validada previamente en este proyecto: strategy=\`${cachedRecipe.strategy}\`, shell=\`${cachedRecipe.shell || 'n/a'}\`, patrón=\`${cachedRecipe.commandTemplate}\`\n`
        : '') +
      (priorFailureContext
        ? `\n⚠️ FALLO PREVIO DE COMANDO/ENTORNO (RE-PLANIFICACIÓN):\n` +
          `- Comando que falló: \`${priorFailureContext.command}\` (shell: \`${priorFailureContext.shell || 'desconocido'}\`)\n` +
          `- Diagnóstico del error: ${priorFailureContext.error}\n` +
          `- Salida de consola:\n\`\`\`\n${priorFailureContext.output.slice(0, 1500)}\n\`\`\`\n` +
          `Corrige el tipo de shell, la sintaxis del comando, la ruta o los flags para que ejecute correctamente.\n`
        : '') +
      `\nReglas estrictas de decisión:\n` +
      `1. PRIORIDAD TETHER CLI: Si Tether MCP está ACTIVO (y \`tether_cli\` no está excluido), elige \`"strategy": "tether_cli"\` para ejecutar el runner real del stack (vitest, jest, pytest, go test, dotnet test, cargo test, mvn test, gradle test, flutter test, phpunit, rspec, mix test, etc.).\n` +
      `2. SHELL Y COMANDO OBLIGATORIOS: DEBES indicar explícitamente \`"shell"\` eligiendo UNO de los shells disponibles en el host y escribir \`"command"\` con sintaxis 100% compatible con ese shell (NUNCA uses \`&&\` ni \`||\` en \`powershell.exe\` 5.x; usa flags no interactivos como \`--run\` o \`--watch=false\`; si \`workingDir\` != \`.\`, sitúate en \`workingDir\` con la sintaxis del shell elegido).\n` +
      `3. SIN TETHER ACTIVO: Si Tether NO está activo, solo elige \`"browser_sandbox"\` o \`"js_sandbox"\` si el componente es JS/HTML/CSS puro autocontenido sin bundler, imports npm externos, TSX/JSX ni runtime nativo. En cualquier otro caso (backend, mobile, APIs, TypeScript modular, frameworks compilados), devuelve directamente \`"strategy": "hitl"\` con \`shell\`, \`command\` y \`userInstructions\` claros.\n` +
      `4. Si el stack soporta cobertura por fichero de forma sencilla sin romper el comando, indícalo en \`"coverageCommand"\` (opcional).\n` +
      `5. Devuelve ÚNICAMENTE un objeto JSON válido con esta estructura:\n` +
      `{\n` +
      `  "strategy": "tether_cli" | "browser_sandbox" | "js_sandbox" | "hitl",\n` +
      `  "shell": "uno de los shells disponibles en el host",\n` +
      `  "workingDir": "${projectRootDir}",\n` +
      `  "command": "comando exacto de pruebas unitarias para este componente adaptado al shell elegido",\n` +
      `  "coverageCommand": "opcional: comando con cobertura por fichero",\n` +
      `  "expectedOutcome": "resultado esperado en consola para dar PASS",\n` +
      `  "userInstructions": "instrucciones claras si strategy es hitl",\n` +
      `  "reason": "justificación breve de estrategia, runner y shell"\n` +
      `}`,
  })

  try {
    trace('phase3.unit_planner.start', {
      compId,
      tetherAvailable,
      availableShells,
      excludeStrategies,
      isReplan: Boolean(priorFailureContext),
    })

    const res = await streamChatCompletion({
      scopeId: `p3_unit_plan_${compId}_${Date.now().toString(36)}`,
      modelProfile: 'coding',
      messages: [
        { role: 'system', content: assembled.systemPrompt },
        { role: 'user', content: assembled.userPrompt },
      ] as ChatMessage[],
      tools: [],
      requestTimeoutMs: 25000,
      signal,
    })

    const parsed = parseJsonObjectFromText<Partial<UnitTestExecutionPlan>>(res.contentBuffer)
    if (parsed && parsed.strategy && (parsed.command?.trim() || parsed.strategy === 'browser_sandbox' || parsed.strategy === 'js_sandbox')) {
      const normalized = normalizePlan(parsed, 'llm')
      trace('phase3.unit_planner.complete', {
        compId,
        strategy: normalized.strategy,
        shell: normalized.shell,
        command: normalized.command,
        plannedBy: normalized.plannedBy,
      })
      return normalized
    }
  } catch (err) {
    trace('phase3.unit_planner.fallback', {
      compId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // 3. Fallback determinista (cuando no hay LLM en vivo o no devolvió JSON válido)
  const excluded = new Set<UnitTestExecutionStrategy>(excludeStrategies)
  const fallbackStrategy: UnitTestExecutionStrategy = !excluded.has(defaultSandboxStrategy)
    ? defaultSandboxStrategy
    : tetherAvailable && !excluded.has('tether_cli')
      ? 'tether_cli'
      : 'hitl'

  return normalizePlan(
    {
      strategy: fallbackStrategy,
      shell: fallbackShell,
      workingDir: projectRootDir,
      command: fallbackCommand,
      expectedOutcome: `Ejecución exitosa (código 0) y validación sin errores de compilación ni tests fallidos para ${comp.name} (${compId}).`,
      reason: `Fallback determinista (${fallbackStrategy}) para ${stackTitle} ante ausencia de planificación LLM en vivo.`,
    },
    'deterministic_fallback',
  )
}
