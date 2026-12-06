import { trace } from '../../../diagnostics'
import { streamChatCompletion, type ChatMessage } from '../../../llm/llm-client'
import { assemblePhaseContext } from '../../context/context-assembler'
import type {
  ProjectWorkspaceSpec,
  SDLCStateType,
  ShellInterpreter,
} from '../../sdlc-state'
import {
  saveScaffoldingLesson,
  type ScaffoldingLesson,
} from './scaffolding-lessons'
import type { MemoryStore } from 'engram-ts'

export interface BaseScaffoldPlan {
  mode: 'cli' | 'hitl'
  interpreter: ShellInterpreter
  command?: string
  /** True si el generador crea la propia carpeta `rootDir` desde la raíz del workspace (ej. `pnpm create vite mi-app`). */
  createsRootDir?: boolean
  generatorName?: string
  userInstructions: string
  reason: string
  buildCommand?: string
  testCommand?: string
}

export interface ExtraDirsPlan {
  needed: boolean
  interpreter: ShellInterpreter
  command?: string
  userInstructions: string
  reason: string
}

export interface InitialBuildHitlPlan {
  interpreter: ShellInterpreter
  command: string
  userInstructions: string
}

export interface CliOutputAnalysis {
  ok: boolean
  summary: string
  errorDetails?: string
  /** True cuando la salida demuestra que el generador ya creó el proyecto y completó el scaffolding base. */
  scaffoldCompleted?: boolean
}

export interface ExtractedLessonResult {
  shouldLearn: boolean
  lesson?: Omit<ScaffoldingLesson, 'id' | 'scope' | 'createdAt'>
}

export function detectHostInterpreter(): ShellInterpreter {
  const proc = (globalThis as unknown as { process?: { platform?: string } }).process
  if (typeof proc !== 'undefined' && typeof proc.platform === 'string') {
    return proc.platform === 'win32' ? 'powershell' : 'bash'
  }
  const nav = (globalThis as unknown as { navigator?: { userAgent?: string } }).navigator
  if (typeof nav !== 'undefined' && typeof nav.userAgent === 'string') {
    return /win/i.test(nav.userAgent) ? 'powershell' : 'bash'
  }
  return 'powershell'
}

/**
 * Convierte un identificador PascalCase / camelCase o texto a kebab-case en minúsculas.
 * Ejemplos:
 *  - "PersonalWorkboard" -> "personal-workboard"
 *  - "Workboard" -> "workboard"
 *  - "BillingERP" -> "billing-erp"
 *  - "workboard-ai-app" -> "workboard-ai-app"
 */
export function pascalCaseToKebabCase(raw: string): string {
  return (raw || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Extrae el namespace raíz en PascalCase (primer segmento antes de ".") de un identificador de componente.
 * Ej.: "PersonalWorkboard.Domain.Core" -> "PersonalWorkboard".
 */
export function extractComponentRootNamespace(componentId: string): string | null {
  const trimmed = (componentId || '').trim()
  if (!trimmed || !trimmed.includes('.')) return null
  const root = trimmed.split('.')[0]?.trim() || ''
  if (!/^[A-Z][A-Za-z0-9]+$/.test(root)) return null
  return root
}

/**
 * Extrae los dos primeros segmentos PascalCase (`Namespace.SubNamespace`) cuando varios proyectos
 * comparten el mismo namespace raíz (ej.: "Workboard.Web.Kanban" -> "Workboard-Web").
 */
export function extractComponentScopedNamespace(componentId: string): string | null {
  const trimmed = (componentId || '').trim()
  const parts = trimmed.split('.').map((p) => p.trim()).filter(Boolean)
  if (parts.length < 2) return null
  const [root, sub] = parts
  if (!/^[A-Z][A-Za-z0-9]+$/.test(root) || !/^[A-Z][A-Za-z0-9]+$/.test(sub)) return null
  return `${root}-${sub}`
}

/**
 * Deriva el nombre canónico (namespace PascalCase + slug kebab-case) de un proyecto
 * a partir de los identificadores de sus componentes.
 */
export function deriveProjectSlugFromComponents(
  componentIds: string[],
  options?: { includeSubNamespace?: boolean },
): { namespace: string; slug: string } | null {
  const counts = new Map<string, number>()
  for (const id of componentIds) {
    const ns = options?.includeSubNamespace
      ? extractComponentScopedNamespace(id) || extractComponentRootNamespace(id)
      : extractComponentRootNamespace(id)
    if (!ns) continue
    counts.set(ns, (counts.get(ns) || 0) + 1)
  }
  if (counts.size === 0) return null

  let bestNs = ''
  let bestCount = -1
  for (const [ns, count] of counts.entries()) {
    if (count > bestCount) {
      bestNs = ns
      bestCount = count
    }
  }
  const slug = pascalCaseToKebabCase(bestNs)
  if (!slug) return null
  return { namespace: bestNs, slug }
}

const GENERIC_PROJECT_ALIASES = new Set([
  'web',
  'app',
  'api',
  'frontend',
  'backend',
  'client',
  'server',
  'main',
  'core',
  'default',
  'project',
  'project_1',
  'proyecto',
  'spa',
  'pwa',
])

/**
 * Alinea `projectId` y `rootDir` de cada proyecto con el namespace raíz PascalCase de sus componentes
 * convertido a kebab-case (ej. `PersonalWorkboard.*` -> `personal-workboard`, `Workboard.*` -> `workboard`).
 * También actualiza `comp.projectId` y `comp.projectRootDir` en `componentsGraph` para mantener coherencia total.
 */
export function alignProjectsWithComponentNamespaces(
  projects: ProjectWorkspaceSpec[],
  componentsGraph: Record<string, { id: string; projectId?: string; projectRootDir?: string }>,
): ProjectWorkspaceSpec[] {
  if (!projects || projects.length === 0) return projects

  const allCompIds = Object.keys(componentsGraph)

  // Resolver los componentes pertenecientes a cada proyecto
  const ownedIdsByIndex: string[][] = projects.map((p) => {
    const explicit = (p.componentIds || []).filter((id) => Boolean(componentsGraph[id]))
    if (explicit.length > 0) return explicit
    const byProjectId = allCompIds.filter((id) => componentsGraph[id]?.projectId === p.projectId)
    if (byProjectId.length > 0) return byProjectId
    if (projects.length === 1) return allCompIds
    return []
  })

  // Calcular slug candidato desde el namespace raíz de cada proyecto
  const rootDerived = ownedIdsByIndex.map((ids) => deriveProjectSlugFromComponents(ids))

  // Detectar si dos o más proyectos colisionarían en el mismo namespace raíz
  const slugCounts = new Map<string, number>()
  for (const d of rootDerived) {
    if (!d) continue
    slugCounts.set(d.slug, (slugCounts.get(d.slug) || 0) + 1)
  }

  const finalDerived = ownedIdsByIndex.map((ids, idx) => {
    const base = rootDerived[idx]
    if (!base) return null
    if ((slugCounts.get(base.slug) || 0) <= 1) return base
    // Si varios proyectos comparten namespace raíz (ej. Workboard.Web.* y Workboard.Api.*), usar Namespace.SubNamespace
    const scoped = deriveProjectSlugFromComponents(ids, { includeSubNamespace: true })
    return scoped && scoped.slug !== base.slug ? scoped : null
  })

  // Comprobar unicidad tras el desempate
  const resolvedSlugCounts = new Map<string, number>()
  for (const d of finalDerived) {
    if (!d) continue
    resolvedSlugCounts.set(d.slug, (resolvedSlugCounts.get(d.slug) || 0) + 1)
  }

  return projects.map((proj, idx) => {
    // Nunca renombrar un proyecto cuyo scaffolding físico ya fue validado en disco
    if (proj.baseScaffoldValidated) {
      return proj
    }
    const derived = finalDerived[idx]
    if (!derived || (resolvedSlugCounts.get(derived.slug) || 0) > 1) {
      return proj
    }

    const oldProjectId = proj.projectId
    const newSlug = derived.slug
    const currentNameLower = (proj.name || '').trim().toLowerCase()
    const nextName =
      !proj.name?.trim() || GENERIC_PROJECT_ALIASES.has(currentNameLower)
        ? derived.namespace
        : proj.name.trim()

    // Sincronizar componentes del DAG hacia el nuevo projectId / projectRootDir
    for (const cid of ownedIdsByIndex[idx]) {
      const comp = componentsGraph[cid]
      if (comp) {
        comp.projectId = newSlug
        comp.projectRootDir = newSlug
      }
    }
    for (const comp of Object.values(componentsGraph)) {
      if (comp.projectId === oldProjectId) {
        comp.projectId = newSlug
        comp.projectRootDir = newSlug
      }
    }

    return {
      ...proj,
      projectId: newSlug,
      name: nextName,
      rootDir: newSlug,
      componentIds: ownedIdsByIndex[idx].length > 0 ? ownedIdsByIndex[idx] : proj.componentIds,
    }
  })
}

export function normalizeProjectRootDir(raw: string | undefined, fallbackId: string): string {
  const sanitizeSegment = (seg: string): string => pascalCaseToKebabCase(seg)

  const cleaned = (raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.\.+/g, '')

  if (cleaned && cleaned !== '.') {
    const segments = cleaned
      .split('/')
      .map(sanitizeSegment)
      .filter(Boolean)
    // Si el último segmento parece una descripción larga (>48 chars o >5 palabras), recortarlo a un slug corto válido
    const safeSegments = segments.map((s) => {
      if (s.length <= 48 && s.split('-').length <= 5) return s
      return s.split('-').slice(0, 4).join('-').slice(0, 40).replace(/-+$/g, '') || 'app'
    })
    if (safeSegments.length > 0) {
      return safeSegments.join('/')
    }
  }

  const safeId = sanitizeSegment(fallbackId)
  if (safeId && safeId.length <= 40 && safeId.split('-').length <= 4) {
    return safeId
  }
  return 'app'
}

/**
 * Genera el comando idempotente para crear la carpeta raíz de un proyecto
 * adaptado al intérprete concreto del host (`powershell`, `cmd` o `bash`).
 */
export function buildCreateProjectDirCommand(
  rootDir: string,
  interpreter: ShellInterpreter,
): string {
  const safe = rootDir.trim().replace(/^\/+|\/+$/g, '')
  if (interpreter === 'powershell') {
    const winDir = safe.replace(/\//g, '\\')
    return `New-Item -ItemType Directory -Force -Path "${winDir}" | Out-Null`
  }
  if (interpreter === 'cmd') {
    const winDir = safe.replace(/\//g, '\\')
    return `if not exist "${winDir}" mkdir "${winDir}"`
  }
  return `mkdir -p "${safe}"`
}

/**
 * Comprueba si la carpeta raíz del proyecto ya existe en el workspace (p. ej. creada por un generador).
 */
export function buildCheckProjectDirExistsCommand(
  rootDir: string,
  interpreter: ShellInterpreter,
): string {
  const safe = rootDir.trim().replace(/^\/+|\/+$/g, '')
  if (interpreter === 'powershell') {
    const winDir = safe.replace(/\//g, '\\')
    return `if (Test-Path -PathType Container "${winDir}") { Write-Output "DIR_EXISTS" } else { Write-Output "DIR_MISSING" }`
  }
  if (interpreter === 'cmd') {
    const winDir = safe.replace(/\//g, '\\')
    return `if exist "${winDir}\\NUL" (echo DIR_EXISTS) else (echo DIR_MISSING)`
  }
  return `if [ -d "${safe}" ]; then echo "DIR_EXISTS"; else echo "DIR_MISSING"; fi`
}

/**
 * Acota cualquier comando CLI a la carpeta de trabajo del proyecto (`rootDir`)
 * respetando la sintaxis de encadenamiento del intérprete concreto.
 */
export function wrapCommandInProjectDir(
  rootDir: string,
  command: string,
  interpreter: ShellInterpreter,
): string {
  const safe = rootDir.trim().replace(/^\/+|\/+$/g, '')
  const trimmedCmd = command.trim()
  if (!safe || safe === '.') return trimmedCmd
  if (interpreter === 'powershell') {
    const winDir = safe.replace(/\//g, '\\')
    return `Push-Location "${winDir}"; try { ${trimmedCmd} } finally { Pop-Location }`
  }
  if (interpreter === 'cmd') {
    const winDir = safe.replace(/\//g, '\\')
    return `cd /d "${winDir}" && ${trimmedCmd}`
  }
  return `cd "${safe}" && ${trimmedCmd}`
}

export function buildListProjectDirCommand(
  rootDir: string,
  interpreter: ShellInterpreter,
): string {
  if (interpreter === 'powershell') {
    return wrapCommandInProjectDir(
      rootDir,
      'Get-ChildItem -Name',
      interpreter,
    )
  }
  if (interpreter === 'cmd') {
    return wrapCommandInProjectDir(rootDir, 'dir /b', interpreter)
  }
  return wrapCommandInProjectDir(rootDir, 'ls -la', interpreter)
}

function parseJsonObjectFromLlm<T>(raw: string): T | null {
  const trimmed = raw.trim()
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

async function askJsonLlm<T>(params: {
  scopeId: string
  systemPrompt: string
  userPrompt: string
  timeoutMs?: number
}): Promise<T | null> {
  const messages: ChatMessage[] = [
    { role: 'system', content: params.systemPrompt },
    { role: 'user', content: params.userPrompt },
  ]
  try {
    const res = await streamChatCompletion({
      scopeId: params.scopeId,
      messages,
      tools: [],
      requestTimeoutMs: params.timeoutMs ?? 30000,
    })
    return parseJsonObjectFromLlm<T>(res.contentBuffer)
  } catch (err) {
    trace('phase1_5.llm_json.error', {
      scopeId: params.scopeId,
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/**
 * Paso A: Define cómo hacer el scaffolding base de un proyecto concreto en su carpeta `rootDir`.
 * Prioriza herramientas/generadores oficiales con una instrucción CLI **no interactiva**.
 * Si no existe herramienta o no puede hacerse de forma no interactiva, devuelve modo `hitl`.
 */
export async function planBaseScaffoldWithLlm(params: {
  state: Partial<SDLCStateType>
  project: ProjectWorkspaceSpec
  interpreter: ShellInterpreter
  scaffoldingLessonsMarkdown: string
}): Promise<BaseScaffoldPlan> {
  const { state, project, interpreter, scaffoldingLessonsMarkdown } = params

  const assembled = assemblePhaseContext({
    state,
    sdlcPhase: '1_5_PROJECT_SCAFFOLDING',
    roleId: 'Project_Scaffolder',
    rolePrologue:
      'Eres el especialista de Fase 1.5 (Scaffolding). No analizas qué proyecto construir ni diseñas arquitectura: te limitas a definir la instrucción exacta para inicializar el proyecto indicado dentro de su carpeta.',
    scaffoldingLessonsMarkdown,
    ephemeralTaskPrompt:
      `Proyecto a inicializar:\n` +
      `- ID: ${project.projectId}\n` +
      `- Nombre: ${project.name}\n` +
      `- Carpeta de trabajo (ya creada, el comando se ejecutará DENTRO de esta carpeta): ${project.rootDir}\n` +
      `- Stack / Tecnología: ${project.frameworkTitle} (runtime: ${project.runtime}, arquetipo: ${project.archetype}${project.packageManager ? `, gestor: ${project.packageManager}` : ''})\n` +
      `- Intérprete del host: ${interpreter}\n` +
      (project.standardGeneratorCmd ? `- Sugerencia de generador desde Fase 1: ${project.standardGeneratorCmd}\n` : '') +
      `\nReglas:\n` +
      `1. Prioriza usar una herramienta/generador oficial en MODO NO INTERACTIVO (ej. flags --yes, -y, --template, etc.) que funcione sobre el directorio actual (".") sin pedir inputs al usuario.\n` +
      `2. Usa estrictamente la sintaxis del intérprete "${interpreter}" y respeta todas las lecciones aprendidas de Engram.\n` +
      `3. Si NO existe una herramienta generadora o NO se puede garantizar una ejecución 100% no interactiva, devuelve "mode": "hitl" con instrucciones claras paso a paso para que el usuario lo ejecute manualmente dentro de "${project.rootDir}".\n` +
      `4. Devuelve ÚNICAMENTE un JSON válido con esta forma:\n` +
      `{\n` +
      `  "mode": "cli" | "hitl",\n` +
      `  "interpreter": "${interpreter}",\n` +
      `  "createsRootDir": false,\n` +
      `  "generatorName": "nombre de la herramienta",\n` +
      `  "command": "comando no interactivo (obligatorio si mode=cli)",\n` +
      `  "userInstructions": "instrucciones claras para el usuario si necesita ejecutarlo manualmente",\n` +
      `  "reason": "breve justificación",\n` +
      `  "buildCommand": "comando de build básico del proyecto",\n` +
      `  "testCommand": "comando de tests del proyecto"\n` +
      `}`,
  })

  const parsed = await askJsonLlm<Partial<BaseScaffoldPlan>>({
    scopeId: `p15_base_${project.projectId}_${Date.now().toString(36)}`,
    systemPrompt: assembled.systemPrompt,
    userPrompt: assembled.userPrompt,
  })

  if (parsed && (parsed.mode === 'cli' || parsed.mode === 'hitl')) {
    const mode = parsed.mode === 'cli' && parsed.command?.trim() ? 'cli' : 'hitl'
    return {
      mode,
      interpreter: parsed.interpreter || interpreter,
      command: parsed.command?.trim() || undefined,
      createsRootDir: Boolean(parsed.createsRootDir),
      generatorName: parsed.generatorName?.trim() || undefined,
      userInstructions:
        parsed.userInstructions?.trim() ||
        `Ejecuta el generador de ${project.frameworkTitle} dentro de la carpeta \`${project.rootDir}\` y pega aquí la salida completa de la consola.`,
      reason: parsed.reason?.trim() || 'Planificación de scaffolding base generada.',
      buildCommand: parsed.buildCommand?.trim() || project.buildCmd,
      testCommand: parsed.testCommand?.trim() || project.testCmd,
    }
  }

  // Fallback determinista si el LLM no devolvió JSON válido
  if (project.standardGeneratorCmd?.trim()) {
    return {
      mode: 'cli',
      interpreter,
      command: project.standardGeneratorCmd.trim(),
      generatorName: project.frameworkTitle,
      userInstructions: `Ejecuta \`${project.standardGeneratorCmd.trim()}\` dentro de la carpeta \`${project.rootDir}\` y pega la salida completa de consola.`,
      reason: 'Uso directo del comando generador indicado para el proyecto.',
      buildCommand: project.buildCmd,
      testCommand: project.testCmd,
    }
  }

  return {
    mode: 'hitl',
    interpreter,
    userInstructions: `Inicializa el proyecto **${project.name}** (${project.frameworkTitle}) dentro de la carpeta \`${project.rootDir}\` usando la herramienta oficial de la tecnología y pega aquí toda la salida de consola.`,
    reason: 'No se pudo determinar un comando CLI no interactivo automático.',
    buildCommand: project.buildCmd,
    testCommand: project.testCmd,
  }
}

/**
 * Paso B: Analiza si es viable y necesario crear carpetas adicionales sugeridas en Fase 1
 * dentro de la carpeta del proyecto (`rootDir`), generando los comandos exactos para el intérprete.
 */
export async function planExtraDirsWithLlm(params: {
  state: Partial<SDLCStateType>
  project: ProjectWorkspaceSpec
  interpreter: ShellInterpreter
  existingEntriesOutput: string
  scaffoldingLessonsMarkdown: string
}): Promise<ExtraDirsPlan> {
  const { state, project, interpreter, existingEntriesOutput, scaffoldingLessonsMarkdown } = params
  const suggestedText =
    project.suggestedStructure?.trim() ||
    (project.wbsDirectories && project.wbsDirectories.length > 0
      ? project.wbsDirectories.join('\n')
      : '')

  if (!suggestedText) {
    return {
      needed: false,
      interpreter,
      userInstructions: '',
      reason: 'Fase 1 no sugirió estructura de carpetas adicional para este proyecto.',
    }
  }

  const assembled = assemblePhaseContext({
    state,
    sdlcPhase: '1_5_PROJECT_SCAFFOLDING',
    roleId: 'Project_Scaffolder',
    rolePrologue:
      'Eres el especialista de Fase 1.5 (Scaffolding). Analizas si la estructura de carpetas sugerida en Fase 1 es viable dentro del proyecto ya inicializado y generas comandos exactos para crear las carpetas que falten.',
    scaffoldingLessonsMarkdown,
    ephemeralTaskPrompt:
      `Proyecto: ${project.name} (${project.projectId}) — Stack: ${project.frameworkTitle}\n` +
      `Carpeta de trabajo actual: ${project.rootDir}\n` +
      `Intérprete del host: ${interpreter}\n\n` +
      `Contenido actual detectado dentro de "${project.rootDir}":\n` +
      `\`\`\`\n${existingEntriesOutput.slice(0, 2000) || '(no disponible)'}\n\`\`\`\n\n` +
      `Estructura de carpetas sugerida en Fase 1:\n` +
      `${suggestedText}\n\n` +
      `Instrucciones:\n` +
      `1. La carpeta raíz "${project.rootDir}" YA EXISTE (fue creada por el generador). NUNCA generes comandos para crear "${project.rootDir}" ni dupliques el prefijo "${project.rootDir}/" en las rutas.\n` +
      `2. NO solicites crear carpetas que ya existan en "Contenido actual detectado dentro de ${project.rootDir}".\n` +
      `3. Evalúa si es viable y necesario crear únicamente carpetas adicionales faltantes dentro de "${project.rootDir}" respetando la estructura del generador. Si ya existen todas las necesarias, responde "needed": false.\n` +
      `4. Si aplica, genera una instrucción CLI idempotente válida para el intérprete "${interpreter}" (sin crear archivos de código, solo carpetas) respetando las lecciones aprendidas de Engram.\n` +
      `5. Devuelve ÚNICAMENTE un JSON válido:\n` +
      `{\n` +
      `  "needed": true | false,\n` +
      `  "interpreter": "${interpreter}",\n` +
      `  "command": "comandos para crear las carpetas adicionales (solo si needed=true)",\n` +
      `  "userInstructions": "instrucciones claras para el usuario si debe ejecutarlo manualmente en ${project.rootDir}",\n` +
      `  "reason": "justificación breve"\n` +
      `}`,
  })

  const parsed = await askJsonLlm<Partial<ExtraDirsPlan>>({
    scopeId: `p15_dirs_${project.projectId}_${Date.now().toString(36)}`,
    systemPrompt: assembled.systemPrompt,
    userPrompt: assembled.userPrompt,
  })

  if (parsed && typeof parsed.needed === 'boolean') {
    const needed = parsed.needed && Boolean(parsed.command?.trim())
    return {
      needed,
      interpreter: parsed.interpreter || interpreter,
      command: parsed.command?.trim() || undefined,
      userInstructions:
        parsed.userInstructions?.trim() ||
        `Ejecuta dentro de \`${project.rootDir}\` el comando:\n\`\`\`${interpreter}\n${parsed.command?.trim() || ''}\n\`\`\``,
      reason: parsed.reason?.trim() || (needed ? 'Carpetas adicionales planificadas.' : 'No se requieren carpetas adicionales.'),
    }
  }

  // Fallback determinista si existen wbsDirectories explícitos (filtrando rootDir y carpetas ya existentes)
  if (project.wbsDirectories && project.wbsDirectories.length > 0) {
    const cleanRoot = project.rootDir.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const existingSet = new Set(
      existingEntriesOutput
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase())
        .filter(Boolean),
    )
    const cleanDirs = project.wbsDirectories
      .map((d) => {
        let norm = d.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '')
        if (cleanRoot && norm.toLowerCase() === cleanRoot.toLowerCase()) return ''
        if (cleanRoot && norm.toLowerCase().startsWith(`${cleanRoot.toLowerCase()}/`)) {
          norm = norm.slice(cleanRoot.length + 1)
        }
        return norm
      })
      .filter((d) => Boolean(d) && d !== '.' && !existingSet.has(d.toLowerCase()))
    if (cleanDirs.length > 0) {
      const cmd =
        interpreter === 'powershell'
          ? cleanDirs.map((d) => `New-Item -ItemType Directory -Force -Path "${d.replace(/\//g, '\\')}" | Out-Null`).join('; ')
          : interpreter === 'cmd'
            ? cleanDirs.map((d) => `if not exist "${d.replace(/\//g, '\\')}" mkdir "${d.replace(/\//g, '\\')}"`).join(' && ')
            : `mkdir -p ${cleanDirs.map((d) => `"${d}"`).join(' ')}`
      return {
        needed: true,
        interpreter,
        command: cmd,
        userInstructions: `Crea las carpetas adicionales dentro de \`${project.rootDir}\` ejecutando:\n\`\`\`${interpreter}\n${cmd}\n\`\`\``,
        reason: 'Carpetas WBS definidas en Fase 1.',
      }
    }
    return {
      needed: false,
      interpreter,
      userInstructions: '',
      reason: `Todas las carpetas sugeridas ya existen dentro de "${project.rootDir}".`,
    }
  }

  return {
    needed: false,
    interpreter,
    userInstructions: '',
    reason: 'No se determinaron carpetas adicionales obligatorias.',
  }
}

/**
 * Paso C: Prepara las instrucciones claras para el HITL obligatorio de build básico inicial.
 */
export async function planInitialBuildHitlWithLlm(params: {
  state: Partial<SDLCStateType>
  project: ProjectWorkspaceSpec
  interpreter: ShellInterpreter
  scaffoldingLessonsMarkdown: string
}): Promise<InitialBuildHitlPlan> {
  const { state, project, interpreter, scaffoldingLessonsMarkdown } = params
  const suggestedBuild = [project.setupCmd, project.buildCmd].filter((s) => s && s.trim()).join(
    interpreter === 'powershell' ? '; ' : ' && ',
  )

  const assembled = assemblePhaseContext({
    state,
    sdlcPhase: '1_5_PROJECT_SCAFFOLDING',
    roleId: 'Project_Scaffolder',
    rolePrologue:
      'Eres el especialista de Fase 1.5 (Scaffolding). Preparas la instrucción de build básico inicial que el usuario ejecutará en HITL para confirmar que el proyecto compila antes de pasar a Fase 2.',
    scaffoldingLessonsMarkdown,
    ephemeralTaskPrompt:
      `Proyecto: ${project.name} (${project.projectId}) — Stack: ${project.frameworkTitle}\n` +
      `Carpeta de trabajo: ${project.rootDir}\n` +
      `Intérprete: ${interpreter}\n` +
      (suggestedBuild ? `Comando de referencia: ${suggestedBuild}\n` : '') +
      `\nDevuelve ÚNICAMENTE un JSON válido:\n` +
      `{\n` +
      `  "interpreter": "${interpreter}",\n` +
      `  "command": "comando de instalación/build básico a ejecutar dentro de ${project.rootDir}",\n` +
      `  "userInstructions": "mensaje claro al usuario indicando que ejecute el build básico dentro de ${project.rootDir} y pegue la salida completa de consola para confirmar el paso a Fase 2"\n` +
      `}`,
  })

  const parsed = await askJsonLlm<Partial<InitialBuildHitlPlan>>({
    scopeId: `p15_build_${project.projectId}_${Date.now().toString(36)}`,
    systemPrompt: assembled.systemPrompt,
    userPrompt: assembled.userPrompt,
  })

  const command = parsed?.command?.trim() || suggestedBuild || 'build'
  const userInstructions =
    parsed?.userInstructions?.trim() ||
    `Sitúate en la carpeta \`${project.rootDir}\` y ejecuta el build básico inicial:\n\`\`\`${interpreter}\n${command}\n\`\`\`\nPega aquí **toda la salida generada en la línea de comandos** para confirmar que el proyecto está listo para iniciar Fase 2.`

  return {
    interpreter: parsed?.interpreter || interpreter,
    command,
    userInstructions,
  }
}

/**
 * Analiza la salida de consola (ya sea de Tether o proporcionada por el usuario en HITL)
 * para dictaminar si el paso finalizó correctamente o si hay errores.
 */
export async function analyzeCommandOutputWithLlm(params: {
  purpose: string
  command: string
  output: string
  exitCode?: number
  project: ProjectWorkspaceSpec
}): Promise<CliOutputAnalysis> {
  const { purpose, command, output, exitCode, project } = params

  const parsed = await askJsonLlm<Partial<CliOutputAnalysis>>({
    scopeId: `p15_analyze_${project.projectId}_${Date.now().toString(36)}`,
    systemPrompt:
      'Eres un auditor técnico estricto pero pragmático de salidas de línea de comandos para Fase 1.5 (Scaffolding). ' +
      'Evalúa si la salida obtenida confirma que la operación terminó correctamente sin errores bloqueantes. ' +
      'IMPORTANTE: Si el usuario ejecutó un generador oficial (ej. vite, create-next-app, dotnet new, cargo new, uv init) que ya creó la carpeta del proyecto e inicializó los archivos base sin errores fatales (exit code 0), debes marcar "ok": true y "scaffoldCompleted": true. Ignora avisos informativos o nombres de paquetes que contengan la palabra error. ' +
      'Responde ÚNICAMENTE con JSON válido: { "ok": true | false, "scaffoldCompleted": true | false, "summary": "...", "errorDetails": "..." }.',
    userPrompt:
      `Proyecto: ${project.name} (${project.frameworkTitle}, carpeta: ${project.rootDir})\n` +
      `Propósito: ${purpose}\n` +
      `Comando: ${command}\n` +
      (exitCode !== undefined ? `Exit code reportado: ${exitCode}\n` : '') +
      `Salida completa de consola:\n\`\`\`\n${output.trim() ? output.slice(0, 6000) : '(salida vacía)'}\n\`\`\`\n` +
      `¿La ejecución ha sido completamente satisfactoria?`,
  })

  const looksLikeScaffoldCompleted =
    /\b(?:scaffolding project in|done\.\s*now run|created\s+(?:project|package|application)|project\s+(?:created|initialized)|successfully\s+created|template\s+.*created|initialized\s+empty|create-vite|create-next-app)\b/i.test(
      `${command}\n${output}`,
    )

  if (parsed && typeof parsed.ok === 'boolean') {
    return {
      ok: parsed.ok,
      scaffoldCompleted:
        typeof parsed.scaffoldCompleted === 'boolean'
          ? parsed.scaffoldCompleted
          : parsed.ok && looksLikeScaffoldCompleted,
      summary: parsed.summary?.trim() || (parsed.ok ? 'Ejecución verificada correctamente.' : 'Se detectaron errores en la salida.'),
      errorDetails: parsed.errorDetails?.trim() || undefined,
    }
  }

  // Fallback determinista si no hay LLM en vivo (evitando falsos positivos como "0 errors" o nombres de paquetes)
  const sanitizedOut = output.replace(/\b0\s+(?:errors?|failed|failures?)\b/gi, 'zero_issues')
  const hasExplicitFail =
    (exitCode !== undefined && exitCode !== 0) ||
    /(?:^|\n)\s*(?:error\b|err!|npm\s+err!|pnpm\s+err|fatal:|exception\b|traceback\b|enoent\b|command not found|is not recognized|no se reconoce)/im.test(
      sanitizedOut,
    )
  return {
    ok: !hasExplicitFail,
    scaffoldCompleted: !hasExplicitFail && looksLikeScaffoldCompleted,
    summary: hasExplicitFail
      ? 'Se detectaron señales de error o código de salida distinto de 0 en la consola.'
      : 'Salida sin errores bloqueantes detectados.',
    errorDetails: hasExplicitFail ? output.slice(0, 500) : undefined,
  }
}

/**
 * Cuando un paso HITL concluye con éxito tras un fallo previo en Tether, analiza qué impidió
 * hacerlo automáticamente. Si la causa es subsanable (ej. separador `&&` vs `;`, sintaxis de
 * intérprete, flag no interactivo faltante), persiste una lección aprendida en Engram (`scope: scaffolding`).
 */
export async function extractAndPersistScaffoldingLesson(params: {
  project: ProjectWorkspaceSpec
  interpreter: ShellInterpreter
  failedCommand: string
  failureOutput: string
  workingCommand: string
  workingOutput: string
  store?: MemoryStore
}): Promise<ScaffoldingLesson | null> {
  const { project, interpreter, failedCommand, failureOutput, workingCommand, workingOutput, store } = params

  const parsed = await askJsonLlm<ExtractedLessonResult>({
    scopeId: `p15_learn_${project.projectId}_${Date.now().toString(36)}`,
    systemPrompt:
      'Analizas un fallo automático de scaffolding en Tether que luego el usuario resolvió con éxito en HITL. ' +
      'Determina si existe una lección técnica subsanable y reutilizable para futuros proyectos (por ejemplo: usar `;` en lugar de `&&` en PowerShell, añadir flag `--yes` o no interactivo, sintaxis correcta de `mkdir`, etc.). ' +
      'No guardes lecciones triviales o específicas de un fallo puntual de red/permisos del usuario. ' +
      'Responde ÚNICAMENTE con JSON válido:\n' +
      '{\n' +
      '  "shouldLearn": true | false,\n' +
      '  "lesson": {\n' +
      '    "interpreter": "powershell" | "cmd" | "bash" | "any",\n' +
      '    "stack": "stack aplicable o general",\n' +
      '    "problem": "qué impidió que funcionara automáticamente",\n' +
      '    "fixRule": "regla concreta y accionable para aplicar en el futuro",\n' +
      '    "failedCommand": "comando que falló",\n' +
      '    "workingCommand": "patrón de comando correcto"\n' +
      '  }\n' +
      '}',
    userPrompt:
      `Proyecto: ${project.name} (${project.frameworkTitle})\n` +
      `Intérprete: ${interpreter}\n\n` +
      `Comando que falló en Tether:\n${failedCommand}\n` +
      `Error obtenido:\n${failureOutput.slice(0, 2000)}\n\n` +
      `Comando/acción que funcionó al usuario:\n${workingCommand}\n` +
      `Salida exitosa:\n${workingOutput.slice(0, 2000)}`,
  })

  if (!parsed?.shouldLearn || !parsed.lesson?.fixRule?.trim()) {
    return null
  }

  const lessonData: Omit<ScaffoldingLesson, 'id' | 'scope' | 'createdAt'> = {
    interpreter: parsed.lesson.interpreter || interpreter,
    stack: parsed.lesson.stack || project.frameworkTitle || 'general',
    problem: parsed.lesson.problem || 'Fallo en ejecución automática previa.',
    fixRule: parsed.lesson.fixRule.trim(),
    failedCommand: parsed.lesson.failedCommand || failedCommand,
    workingCommand: parsed.lesson.workingCommand || workingCommand,
  }

  await saveScaffoldingLesson(lessonData, { store })
  return {
    id: `learned_${Date.now().toString(36)}`,
    scope: 'scaffolding',
    createdAt: new Date().toISOString(),
    ...lessonData,
  }
}
