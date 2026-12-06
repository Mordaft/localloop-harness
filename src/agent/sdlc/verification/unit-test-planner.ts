import { trace } from '../../../diagnostics'
import { streamChatCompletion, type ChatMessage } from '../../../llm/llm-client'
import { buildScopedPhase1ComponentTestContext } from '../../context/context-assembler'
import type {
  ComponentNode,
  SDLCStateType,
  ShellInterpreter,
} from '../../sdlc-state'
import {
  resolveComponentProjectContext,
  toProjectRelativePath,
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
  /**
   * Comando previo opcional (OBLIGATORIO cuando el componente importa librerías de repositorios públicos
   * que deben instalarse/sincronizarse antes del build y los tests, ej. `pnpm add ...`, `pnpm install`, `pip install ...`, `go mod tidy`).
   */
  installCommand?: string
  /**
   * Comando obligatorio de build / compilación / typecheck del entregable antes de lanzar las pruebas unitarias
   * (ej. `pnpm run build`, `npx tsc --noEmit`, `go build ./...`, `dotnet build`, `cargo build`).
   */
  buildCommand?: string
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
  /** Comando de build/compilación validado para el proyecto (reutilizado antes de cada suite unitaria) */
  buildCommand?: string
  commandTemplate: string
  coverageCommand?: string
  /** Librerías públicas ya instaladas/verificadas en este proyecto */
  knownPackages?: string[]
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
    stage?: 'install' | 'build' | 'unit_test'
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

export const UNIT_TEST_FILE_PLACEHOLDER = '{{TEST_FILE}}'

/**
 * Parametriza un comando unitario validado sustituyendo la ruta concreta del fichero de test
 * por `{{TEST_FILE}}` para reutilizar la receta entre los componentes del mismo proyecto sin
 * invocar de nuevo al LLM planificador.
 */
export function buildUnitTestCommandTemplate(
  command: string,
  testFilePath?: string,
  projectRootDir?: string,
): string {
  const trimmed = (command || '').trim()
  if (!trimmed || !testFilePath) return trimmed
  const relToProject = toProjectRelativePath(testFilePath, projectRootDir || '')
  const candidates = Array.from(
    new Set([
      relToProject,
      relToProject.replace(/\//g, '\\'),
      testFilePath,
      testFilePath.replace(/\//g, '\\'),
    ].filter(Boolean)),
  ).sort((a, b) => b.length - a.length)

  for (const candidate of candidates) {
    if (trimmed.includes(candidate)) {
      return trimmed.split(candidate).join(UNIT_TEST_FILE_PLACEHOLDER)
    }
  }
  return trimmed
}

/**
 * Deriva un comando determinista de instalación de librerías públicas faltantes
 * cuando no hay LLM en vivo (fallback) y el componente importa paquetes no declarados.
 */
function inferFallbackInstallCommand(params: {
  missingPackages: string[]
  declaredSetupCmd?: string
  packageManager?: string
  runtime?: string
}): string | undefined {
  const { missingPackages, declaredSetupCmd, packageManager, runtime } = params
  if (!missingPackages || missingPackages.length === 0) return undefined
  const pm = (packageManager || '').trim().toLowerCase()
  const rt = (runtime || '').trim().toLowerCase()
  const pkgArgs = missingPackages.join(' ')
  if (pm === 'pnpm') return `pnpm add ${pkgArgs}`
  if (pm === 'yarn') return `yarn add ${pkgArgs}`
  if (pm === 'bun') return `bun add ${pkgArgs}`
  if (pm === 'npm' || rt === 'node' || rt === 'typescript' || rt === 'javascript') {
    return `npm install ${pkgArgs}`
  }
  if (pm === 'uv') return `uv add ${pkgArgs}`
  if (pm === 'poetry') return `poetry add ${pkgArgs}`
  if (rt === 'python') return `pip install ${pkgArgs}`
  if (rt === 'go') return `go mod tidy`
  if (rt === 'csharp') return `dotnet restore`
  if (rt === 'rust') return `cargo fetch`
  if (rt === 'dart') return `flutter pub get`
  return declaredSetupCmd?.trim() || undefined
}

/**
 * Instancia una receta cacheada del proyecto para el componente concreto si es directamente
 * reutilizable sin ambigüedad (evita un prefill adicional del LLM en componentes 2..N).
 * Si el componente introduce librerías públicas nuevas no presentes en `recipe.knownPackages`,
 * devuelve `null` para que el planificador `primary` determine el `installCommand` previo.
 */
export function tryInstantiateCachedUnitTestRecipe(params: {
  recipe: ProjectUnitTestRecipe | null | undefined
  testFilePath?: string
  projectRootDir?: string
  tetherAvailable: boolean
  excludeStrategies?: UnitTestExecutionStrategy[]
  missingDeclaredPackages?: string[]
}): Partial<UnitTestExecutionPlan> | null {
  const {
    recipe,
    testFilePath,
    projectRootDir,
    tetherAvailable,
    excludeStrategies = [],
    missingDeclaredPackages = [],
  } = params
  if (!recipe || !recipe.commandTemplate?.trim()) return null
  const excluded = new Set(excludeStrategies)
  if (excluded.has(recipe.strategy)) return null
  if (recipe.strategy === 'tether_cli' && !tetherAvailable) return null

  // Si el componente importa librerías públicas nuevas que aún no están en knownPackages,
  // no reutilizamos ciegamente la receta: debe planificarse el comando de instalación previo.
  if (missingDeclaredPackages.length > 0) {
    const knownLower = new Set((recipe.knownPackages || []).map((p) => p.toLowerCase()))
    const hasUninstalledNewPkg = missingDeclaredPackages.some((pkg) => !knownLower.has(pkg.toLowerCase()))
    if (hasUninstalledNewPkg) {
      return null
    }
  }

  const template = recipe.commandTemplate.trim()
  const relTestFile = testFilePath ? toProjectRelativePath(testFilePath, projectRootDir || '') : ''

  let resolvedCommand = template
  if (template.includes(UNIT_TEST_FILE_PLACEHOLDER)) {
    if (!relTestFile) return null
    resolvedCommand = template.split(UNIT_TEST_FILE_PLACEHOLDER).join(relTestFile)
  } else {
    // Si la receta previa apuntaba hardcoded a un fichero de test de otro componente,
    // no la reutilizamos ciegamente: dejamos que el planificador primary la adapte.
    const referencesSpecificTestFile =
      /(?:^|[\s"'`])[^\s"'`]+\.(?:test|spec)\.[a-z0-9]+(?:$|[\s"'`])|(?:^|[\s"'`])[^\s"'`]+_test\.[a-z0-9]+(?:$|[\s"'`])|(?:^|[\s"'`])test_[^\s"'`]+\.py(?:$|[\s"'`])/i.test(
        template,
      )
    if (referencesSpecificTestFile && relTestFile && !template.includes(relTestFile)) {
      return null
    }
  }

  let resolvedCoverage = recipe.coverageCommand?.trim()
  if (resolvedCoverage && resolvedCoverage.includes(UNIT_TEST_FILE_PLACEHOLDER)) {
    resolvedCoverage = relTestFile
      ? resolvedCoverage.split(UNIT_TEST_FILE_PLACEHOLDER).join(relTestFile)
      : undefined
  }

  return {
    strategy: recipe.strategy,
    shell: recipe.shell,
    workingDir: recipe.workingDir || projectRootDir || '.',
    ...(recipe.buildCommand?.trim() ? { buildCommand: recipe.buildCommand.trim() } : {}),
    command: resolvedCommand,
    coverageCommand: resolvedCoverage,
    reason: `Receta validada previamente para el proyecto "${recipe.projectKey}" reutilizada directamente (sin prefill adicional).`,
  }
}

/**
 * Planificador agnóstico de tecnología para pruebas unitarias (Fase 3.2), apoyado en el
 * modelo principal (`primary`) con contexto acotado exclusivamente a la parte de Fase 1
 * del componente concreto, reutilización de receta cacheada y fallback determinista seguro.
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
  const scopedPhase1Ctx = buildScopedPhase1ComponentTestContext({ state, compId, comp })
  const projectRootDir = scopedPhase1Ctx.projectRootDir
  const stackTitle = scopedPhase1Ctx.stackTitle
  const runtime = scopedPhase1Ctx.runtime
  const primaryTestFilePath = scopedPhase1Ctx.testFilePaths[0]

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
    options?: { allowAutoBuildFallback?: boolean },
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

    const isCliOrHitl = strategy === 'tether_cli' || strategy === 'hitl'
    const rawInstallCmd = typeof raw.installCommand === 'string' ? raw.installCommand.trim() : ''
    const scopedInstallCommand =
      isCliOrHitl && rawInstallCmd
        ? ensureCommandScopedToDir(rawInstallCmd, workingDir, resolvedShell)
        : undefined

    const rawBuildCandidate =
      typeof raw.buildCommand === 'string'
        ? raw.buildCommand.trim()
        : options?.allowAutoBuildFallback && isCliOrHitl && scopedPhase1Ctx.declaredBuildCmd
          ? scopedPhase1Ctx.declaredBuildCmd.trim()
          : ''
    const scopedBuildCommand =
      isCliOrHitl && rawBuildCandidate && rawBuildCandidate !== rawCmd
        ? ensureCommandScopedToDir(rawBuildCandidate, workingDir, resolvedShell)
        : undefined

    const shellLang = mapShellNameToInterpreter(resolvedShell)
    const hitlSteps: string[] = []
    if (scopedInstallCommand) {
      hitlSteps.push(`1. Instalar librerías públicas requeridas:\n\`\`\`${shellLang}\n${scopedInstallCommand}\n\`\`\``)
    }
    if (scopedBuildCommand) {
      hitlSteps.push(`${hitlSteps.length + 1}. Validar build/compilación del entregable:\n\`\`\`${shellLang}\n${scopedBuildCommand}\n\`\`\``)
    }
    hitlSteps.push(`${hitlSteps.length + 1}. Ejecutar pruebas unitarias:\n\`\`\`${shellLang}\n${scopedCommand}\n\`\`\``)

    const defaultUserInstructions =
      hitlSteps.length > 1
        ? `Ejecuta en tu terminal (${resolvedShell || 'shell del host'}) dentro de \`${workingDir}\` en este orden estricto:\n${hitlSteps.join('\n')}\nPega la salida completa de consola para continuar.`
        : `Ejecuta en tu terminal (${resolvedShell || 'shell del host'}) dentro de \`${workingDir}\`:\n\`\`\`${shellLang}\n${scopedCommand}\n\`\`\`\nPega la salida completa de consola para continuar.`

    return {
      strategy,
      shell: resolvedShell,
      workingDir,
      ...(scopedInstallCommand ? { installCommand: scopedInstallCommand } : {}),
      ...(scopedBuildCommand ? { buildCommand: scopedBuildCommand } : {}),
      command: scopedCommand,
      coverageCommand: raw.coverageCommand?.trim()
        ? ensureCommandScopedToDir(raw.coverageCommand.trim(), workingDir, resolvedShell)
        : undefined,
      expectedOutcome:
        raw.expectedOutcome?.trim() ||
        `Instalación/build/pruebas completados con éxito (exit code 0) sin errores de compilación ni tests fallidos para ${comp.name} (${compId}).`,
      userInstructions: raw.userInstructions?.trim() || defaultUserInstructions,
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
        return normalizePlan(injected, 'llm', { allowAutoBuildFallback: false })
      }
    } catch (err) {
      trace('phase3.unit_planner.custom_error', {
        compId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // 2. Reutilización directa de receta validada del mismo proyecto (0 prefills extra)
  if (!priorFailureContext && cachedRecipe) {
    const reused = tryInstantiateCachedUnitTestRecipe({
      recipe: cachedRecipe,
      testFilePath: primaryTestFilePath,
      projectRootDir,
      tetherAvailable,
      excludeStrategies,
      missingDeclaredPackages: scopedPhase1Ctx.missingDeclaredPackages,
    })
    if (reused) {
      const normalizedReused = normalizePlan(reused, 'cached_project_recipe', {
        allowAutoBuildFallback: true,
      })
      trace('phase3.unit_planner.cached_recipe_hit', {
        compId,
        projectKey: cachedRecipe.projectKey,
        strategy: normalizedReused.strategy,
        shell: normalizedReused.shell,
        buildCommand: normalizedReused.buildCommand,
        command: normalizedReused.command,
      })
      return normalizedReused
    }
  }

  // 3. Consulta al modelo principal (`primary`) con contexto mínimo acotado a Fase 1 del componente
  const shellsListText =
    availableShells.length > 0
      ? availableShells.map((s) => `\`${s}\``).join(', ')
      : `\`${fallbackShell}\` (intérprete detectado del host)`
  const shellHintsText =
    shellHints && shellHints.length > 0
      ? `\n- Detalles de sintaxis de shells del host: ${shellHints.join(' | ')}`
      : ''

  const compactSystemPrompt =
    'Eres el Planificador Agnóstico de Validación Unitaria (Fase 3.2) de LocalLoop. ' +
    'Tu única responsabilidad es decidir la estrategia de ejecución, el shell exacto y los comandos ordenados para validar el entregable del componente usando exclusivamente el contexto acotado de Fase 1 de ese componente: ' +
    '(1) instalación previa de librerías de repositorios públicos si el componente usa paquetes que requieren instalarse, ' +
    '(2) build/compilación obligatoria del entregable antes de los tests, y ' +
    '(3) ejecución de pruebas unitarias. ' +
    'NO escribas código, NO leas ficheros individuales y NO redactes informes: responde ÚNICAMENTE con un objeto JSON válido.'

  const compactUserPrompt =
    `${scopedPhase1Ctx.contextMarkdown}\n\n` +
    `Entorno de ejecución disponible:\n` +
    `- Tether MCP (ejecución CLI real en el host): ${tetherAvailable ? 'ACTIVO Y DISPONIBLE' : 'NO ACTIVO'}\n` +
    `- Shells disponibles en el host: [${shellsListText}]${shellHintsText}\n` +
    (excludeStrategies.length > 0 ? `- Estrategias EXCLUIDAS en este intento (no elegir): [${excludeStrategies.join(', ')}]\n` : '') +
    (cachedRecipe
      ? `- Receta validada previamente en este proyecto: strategy=\`${cachedRecipe.strategy}\`, shell=\`${cachedRecipe.shell || 'n/a'}\`${cachedRecipe.buildCommand ? `, build=\`${cachedRecipe.buildCommand}\`` : ''}, patrón_test=\`${cachedRecipe.commandTemplate}\`\n`
      : '') +
    (priorFailureContext
      ? `\n⚠️ FALLO PREVIO DE COMANDO/ENTORNO (RE-PLANIFICACIÓN${priorFailureContext.stage ? ` EN ETAPA ${priorFailureContext.stage.toUpperCase()}` : ''}):\n` +
        `- Comando que falló: \`${priorFailureContext.command}\` (shell: \`${priorFailureContext.shell || 'desconocido'}\`)\n` +
        `- Diagnóstico del error: ${priorFailureContext.error}\n` +
        `- Salida de consola:\n\`\`\`\n${priorFailureContext.output.slice(0, 1500)}\n\`\`\`\n` +
        `Corrige el tipo de shell, la sintaxis del comando, la ruta o los flags para que ejecute correctamente.\n`
      : '') +
    `\nReglas estrictas de decisión:\n` +
    `1. PRIORIDAD TETHER CLI: Si Tether MCP está ACTIVO (y \`tether_cli\` no está excluido), elige \`"strategy": "tether_cli"\` para ejecutar los comandos reales del stack.\n` +
    `2. VALIDACIÓN PREVIA DE LIBRERÍAS PÚBLICAS (\`installCommand\`): ANTES del build y los tests, evalúa las librerías externas/públicas importadas por el componente. Si se usan librerías que deben instalarse o sincronizarse desde repositorios públicos (especialmente si faltan en los manifiestos del proyecto o es la primera instalación del proyecto), DEBES devolver \`"installCommand"\` con el comando exacto del gestor (ej. \`pnpm add <pkg>\`, \`pnpm install\`, \`pip install <pkg>\`, \`go mod tidy\`, \`dotnet restore\`, \`flutter pub get\`). Si no hace falta instalar nada, omítelo o déjalo vacío \`""\`.\n` +
    `3. BUILD / COMPILACIÓN OBLIGATORIA (\`buildCommand\`): Como parte imprescindible del entregable de Fase 3, si el stack requiere compilación/typecheck/build o existe comando de build declarado (ej. \`pnpm run build\`, \`npx tsc --noEmit\`, \`go build ./...\`, \`dotnet build\`, \`cargo build\`, \`mvn test-compile\`), DEBES devolver \`"buildCommand"\` para ejecutarlo SIEMPRE antes de los tests unitarios. Solo déjalo vacío \`""\` en scripts interpretados puros sin fase de build ni chequeo de tipos.\n` +
    `4. SHELL Y SINTAXIS COMPATIBLE: DEBES indicar explícitamente \`"shell"\` eligiendo UNO de los shells disponibles en el host y escribir \`installCommand\`, \`buildCommand\` y \`command\` con sintaxis 100% compatible con ese shell (NUNCA uses \`&&\` ni \`||\` en \`powershell.exe\` 5.x; usa flags no interactivos como \`--run\` o \`--watch=false\`; si \`workingDir\` != \`.\`, sitúate en \`workingDir\` con la sintaxis del shell elegido).\n` +
    `5. SIN TETHER ACTIVO: Si Tether NO está activo, solo elige \`"browser_sandbox"\` o \`"js_sandbox"\` si el componente es JS/HTML/CSS puro autocontenido sin bundler, imports npm externos, TSX/JSX ni runtime nativo. En cualquier otro caso, devuelve directamente \`"strategy": "hitl"\` con \`shell\`, \`installCommand\` (si aplica), \`buildCommand\` (si aplica), \`command\` y \`userInstructions\` claros.\n` +
    `6. Si el stack soporta cobertura por fichero de forma sencilla sin romper el comando, indícalo en \`"coverageCommand"\` (opcional).\n` +
    `7. Devuelve ÚNICAMENTE un objeto JSON válido con esta estructura:\n` +
    `{\n` +
    `  "strategy": "tether_cli" | "browser_sandbox" | "js_sandbox" | "hitl",\n` +
    `  "shell": "uno de los shells disponibles en el host",\n` +
    `  "workingDir": "${projectRootDir}",\n` +
    `  "installCommand": "opcional/obligatorio si hay librerías públicas pendientes de instalar antes de build y tests",\n` +
    `  "buildCommand": "obligatorio si el stack tiene build/compilación/typecheck antes de los tests",\n` +
    `  "command": "comando exacto de pruebas unitarias para este componente adaptado al shell elegido",\n` +
    `  "coverageCommand": "opcional: comando con cobertura por fichero",\n` +
    `  "expectedOutcome": "resultado esperado en consola para dar PASS",\n` +
    `  "userInstructions": "instrucciones claras si strategy es hitl",\n` +
    `  "reason": "justificación breve de estrategia, dependencias públicas, build, runner y shell"\n` +
    `}`

  try {
    trace('phase3.unit_planner.start', {
      compId,
      modelProfile: 'primary',
      tetherAvailable,
      availableShells,
      excludeStrategies,
      isReplan: Boolean(priorFailureContext),
      externalPackagesCount: scopedPhase1Ctx.externalPackagesImported.length,
      missingPackagesCount: scopedPhase1Ctx.missingDeclaredPackages.length,
    })

    const res = await streamChatCompletion({
      scopeId: `p3_unit_plan_${compId}_${Date.now().toString(36)}`,
      modelProfile: 'primary',
      messages: [
        { role: 'system', content: compactSystemPrompt },
        { role: 'user', content: compactUserPrompt },
      ] as ChatMessage[],
      tools: [],
      requestTimeoutMs: 25000,
      signal,
    })

    const parsed = parseJsonObjectFromText<Partial<UnitTestExecutionPlan>>(res.contentBuffer)
    if (parsed && parsed.strategy && (parsed.command?.trim() || parsed.strategy === 'browser_sandbox' || parsed.strategy === 'js_sandbox')) {
      const normalized = normalizePlan(parsed, 'llm', { allowAutoBuildFallback: true })
      trace('phase3.unit_planner.complete', {
        compId,
        strategy: normalized.strategy,
        shell: normalized.shell,
        installCommand: normalized.installCommand,
        buildCommand: normalized.buildCommand,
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

  // 4. Fallback determinista (cuando no hay LLM en vivo o no devolvió JSON válido)
  const excluded = new Set<UnitTestExecutionStrategy>(excludeStrategies)
  const fallbackStrategy: UnitTestExecutionStrategy = !excluded.has(defaultSandboxStrategy)
    ? defaultSandboxStrategy
    : tetherAvailable && !excluded.has('tether_cli')
      ? 'tether_cli'
      : 'hitl'

  const fallbackInstallCmd = inferFallbackInstallCommand({
    missingPackages: scopedPhase1Ctx.missingDeclaredPackages,
    declaredSetupCmd: scopedPhase1Ctx.declaredSetupCmd,
    packageManager: scopedPhase1Ctx.packageManager,
    runtime: scopedPhase1Ctx.runtime,
  })

  return normalizePlan(
    {
      strategy: fallbackStrategy,
      shell: fallbackShell,
      workingDir: projectRootDir,
      ...(fallbackInstallCmd ? { installCommand: fallbackInstallCmd } : {}),
      ...(scopedPhase1Ctx.declaredBuildCmd ? { buildCommand: scopedPhase1Ctx.declaredBuildCmd } : {}),
      command: fallbackCommand,
      expectedOutcome: `Ejecución exitosa (código 0) y validación sin errores de compilación ni tests fallidos para ${comp.name} (${compId}).`,
      reason: `Fallback determinista (${fallbackStrategy}) para ${stackTitle} ante ausencia de planificación LLM en vivo.`,
    },
    'deterministic_fallback',
    { allowAutoBuildFallback: true },
  )
}
