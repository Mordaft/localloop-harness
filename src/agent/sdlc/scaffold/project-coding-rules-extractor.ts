import { trace } from '../../../diagnostics'
import { listWorkspaceFiles, readWorkspaceFile } from '../../../fs/workspace-fs'
import { streamChatCompletion, type ChatMessage } from '../../../llm/llm-client'
import type {
  ProjectCodingRulesProfile,
  ProjectWorkspaceSpec,
  ShellInterpreter,
} from '../../sdlc-state'
import { wrapCommandInProjectDir } from './phase1-5-runner'

export interface CollectedProjectConfigFile {
  /** Ruta relativa a `project.rootDir` (formato POSIX, ej. `tsconfig.json`, `src/main.ts`) */
  path: string
  content: string
}

export interface CollectedProjectConfigSnapshot {
  directoryTree: string
  files: CollectedProjectConfigFile[]
  source: 'workspace_fs' | 'tether_cli' | 'empty'
}

const MAX_COLLECTED_FILES = 14
const MAX_SKELETON_FILES = 2
const MAX_CHARS_PER_FILE = 4500
const MAX_TOTAL_CHARS = 24000

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.vite',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'bin',
  'obj',
  '.localloop',
  '.idea',
  '.vscode',
])

const IGNORED_LOCKFILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'poetry.lock',
  'uv.lock',
  'go.sum',
  'composer.lock',
  'gemfile.lock',
  'pubspec.lock',
  'packages.lock.json',
])

export function isIgnoredProjectConfigPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
  if (!norm) return true
  const parts = norm.split('/')
  for (const seg of parts.slice(0, -1)) {
    if (IGNORED_PATH_SEGMENTS.has(seg.toLowerCase())) return true
  }
  const fileName = parts[parts.length - 1]?.toLowerCase() || ''
  if (!fileName || IGNORED_LOCKFILES.has(fileName)) return true
  if (/\.(?:png|jpe?g|gif|webp|ico|svg|woff2?|ttf|eot|otf|pdf|zip|tar|gz|exe|dll|so|dylib|wasm|map)$/i.test(fileName)) {
    return true
  }
  return false
}

/**
 * Clasifica la relevancia de un fichero del proyecto generado para inferir reglas de codificación:
 * - 1: Compilador, manifiesto principal, bundler y configuración de pruebas
 * - 2: Linters, formateadores, estilo y declaraciones globales de entorno
 * - 3: Muestra mínima de puntos de entrada / esqueleto
 * - 0: No relevante para extraer reglas de configuración
 */
export function classifyProjectConfigPriority(relPath: string): 0 | 1 | 2 | 3 {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
  if (isIgnoredProjectConfigPath(norm)) return 0
  const parts = norm.split('/')
  const depth = parts.length - 1
  const fileName = parts[parts.length - 1] || ''
  const lower = fileName.toLowerCase()
  const lowerNorm = norm.toLowerCase()

  // Prioridad 1 (raíz o profundidad <= 1): manifiestos, compilador, bundler, test runner
  if (depth <= 1) {
    if (
      lower === 'package.json' ||
      /^tsconfig(?:\.[^.]+)?\.json$/.test(lower) ||
      /^jsconfig(?:\.[^.]+)?\.json$/.test(lower) ||
      /^(?:vite|vitest|jest|webpack|rollup|esbuild|next|nuxt|astro|svelte|remix)\.config\.[a-z0-9]+$/.test(lower) ||
      lower === 'angular.json' ||
      lower === 'pyproject.toml' ||
      lower === 'requirements.txt' ||
      lower === 'setup.cfg' ||
      lower === 'mypy.ini' ||
      lower === 'pyrightconfig.json' ||
      lower === 'ruff.toml' ||
      lower === '.ruff.toml' ||
      lower === 'pytest.ini' ||
      lower === 'go.mod' ||
      lower === 'cargo.toml' ||
      lower === 'rust-toolchain.toml' ||
      lower === 'clippy.toml' ||
      lower === '.clippy.toml' ||
      /\.csproj$/.test(lower) ||
      /\.fsproj$/.test(lower) ||
      lower === 'directory.build.props' ||
      lower === 'global.json' ||
      lower === 'pom.xml' ||
      /^build\.gradle(?:\.kts)?$/.test(lower) ||
      lower === 'pubspec.yaml' ||
      lower === 'analysis_options.yaml' ||
      lower === 'cmakelists.txt' ||
      lower === 'composer.json' ||
      lower === 'phpstan.neon' ||
      lower === 'gemfile' ||
      lower === 'mix.exs'
    ) {
      return 1
    }
  }

  // Prioridad 2: linters, formateadores, estilos y declaraciones de tipos globales
  if (depth <= 2) {
    if (
      /^eslint\.config\.[a-z0-9]+$/.test(lower) ||
      /^\.eslintrc(?:\.[a-z0-9]+)?$/.test(lower) ||
      lower === 'biome.json' ||
      lower === 'biome.jsonc' ||
      /^\.prettierrc(?:\.[a-z0-9]+)?$/.test(lower) ||
      lower === 'prettier.config.js' ||
      lower === 'prettier.config.mjs' ||
      lower === 'prettier.config.cjs' ||
      lower === '.editorconfig' ||
      /^(?:postcss|tailwind)\.config\.[a-z0-9]+$/.test(lower) ||
      lowerNorm === 'src/vite-env.d.ts' ||
      lowerNorm === 'src/env.d.ts' ||
      lowerNorm === 'src/global.d.ts' ||
      /^vitest\.setup\.[a-z0-9]+$/.test(lower) ||
      lowerNorm.startsWith('tests/setup.') ||
      lowerNorm.startsWith('src/setupTests.')
    ) {
      return 2
    }
  }

  // Prioridad 3: muestra pequeña de esqueleto de entrada
  if (depth <= 2) {
    if (
      lowerNorm === 'index.html' ||
      /^src\/(?:main|index|app)\.(?:ts|tsx|js|jsx|vue|svelte|rs)$/.test(lowerNorm) ||
      lowerNorm === 'main.go' ||
      lowerNorm === 'program.cs' ||
      lowerNorm === 'main.py' ||
      lowerNorm === 'app/main.py'
    ) {
      return 3
    }
  }

  return 0
}

/**
 * Elimina comentarios `//` y `/* ... *\/` (respetando cadenas) y comas finales en JSONC
 * para parsear de forma segura `tsconfig.json` y variantes sin fallar en URLs ni comentarios.
 */
export function stripJsoncCommentsAndTrailingCommas(raw: string): string {
  let out = ''
  let inString = false
  let escaped = false
  let inLineComment = false
  let inBlockComment = false

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    const next = raw[i + 1]

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false
        out += '\n'
      }
      continue
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i += 1
      }
      continue
    }

    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }

    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      inLineComment = true
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i += 1
      continue
    }
    out += ch
  }

  return out.replace(/,\s*([}\]])/g, '$1')
}

export function parseJsoncObject(raw: string): Record<string, unknown> | null {
  try {
    const cleaned = stripJsoncCommentsAndTrailingCommas(raw).trim()
    if (!cleaned) return null
    const parsed = JSON.parse(cleaned)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function extractTsconfigLocalReferencedPaths(tsconfigRelPath: string, content: string): string[] {
  const parsed = parseJsoncObject(content)
  if (!parsed) return []

  const baseDir = tsconfigRelPath.includes('/')
    ? tsconfigRelPath.slice(0, tsconfigRelPath.lastIndexOf('/'))
    : ''
  const resolveLocal = (refPath: string): string | null => {
    const clean = refPath.trim().replace(/\\/g, '/')
    if (!clean || (!clean.startsWith('./') && !clean.startsWith('../') && !clean.endsWith('.json'))) {
      return null
    }
    const normalized = clean.replace(/^\.\//, '')
    if (normalized.startsWith('..')) return null
    const joined = baseDir ? `${baseDir}/${normalized}` : normalized
    return joined.endsWith('.json') ? joined : `${joined}.json`
  }

  const refs: string[] = []
  if (typeof parsed.extends === 'string') {
    const r = resolveLocal(parsed.extends)
    if (r) refs.push(r)
  } else if (Array.isArray(parsed.extends)) {
    for (const item of parsed.extends) {
      if (typeof item === 'string') {
        const r = resolveLocal(item)
        if (r) refs.push(r)
      }
    }
  }

  if (Array.isArray(parsed.references)) {
    for (const ref of parsed.references) {
      if (ref && typeof ref === 'object' && typeof (ref as { path?: unknown }).path === 'string') {
        const r = resolveLocal((ref as { path: string }).path)
        if (r) refs.push(r)
      }
    }
  }

  return Array.from(new Set(refs))
}

function selectRankedCandidatePaths(allRelPaths: string[]): string[] {
  const p1: string[] = []
  const p2: string[] = []
  const p3: string[] = []

  const uniqueSorted = Array.from(
    new Set(
      allRelPaths
        .map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, ''))
        .filter((p) => Boolean(p) && !isIgnoredProjectConfigPath(p)),
    ),
  ).sort((a, b) => a.localeCompare(b))

  for (const rel of uniqueSorted) {
    const prio = classifyProjectConfigPriority(rel)
    if (prio === 1) p1.push(rel)
    else if (prio === 2) p2.push(rel)
    else if (prio === 3) p3.push(rel)
  }

  return [...p1, ...p2, ...p3.slice(0, MAX_SKELETON_FILES)].slice(0, MAX_COLLECTED_FILES)
}

function buildTetherListProjectFilesCommand(
  rootDir: string,
  interpreter: ShellInterpreter,
): string {
  if (interpreter === 'powershell') {
    const inner =
      '$r = (Get-Location).Path; ' +
      'Get-ChildItem -File -Recurse -Depth 2 -ErrorAction SilentlyContinue | ' +
      "Where-Object { $_.FullName -notmatch '[\\\\/](node_modules|\\.git|dist|build|coverage|\\.venv|__pycache__|target|bin|obj|\\.localloop)([\\\\/]|$)' } | " +
      "ForEach-Object { $_.FullName.Substring($r.Length).TrimStart('\\','/') }"
    return wrapCommandInProjectDir(rootDir, inner, interpreter)
  }
  if (interpreter === 'cmd') {
    return wrapCommandInProjectDir(rootDir, 'dir /b /a-d', interpreter)
  }
  const bashInner =
    'find . -maxdepth 3 \\( -name node_modules -o -name .git -o -name dist -o -name build -o -name coverage -o -name .venv -o -name __pycache__ -o -name target -o -name bin -o -name obj -o -name .localloop \\) -prune -o -type f -print'
  return wrapCommandInProjectDir(rootDir, bashInner, interpreter)
}

function buildTetherReadFileCommand(
  rootDir: string,
  relPath: string,
  interpreter: ShellInterpreter,
): string {
  const safeRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (interpreter === 'powershell') {
    const winRel = safeRel.replace(/\//g, '\\').replace(/"/g, '')
    return wrapCommandInProjectDir(
      rootDir,
      `if (Test-Path -PathType Leaf "${winRel}") { $c = Get-Content -Raw -Path "${winRel}"; if ($c.Length -gt ${MAX_CHARS_PER_FILE}) { $c.Substring(0, ${MAX_CHARS_PER_FILE}) } else { $c } }`,
      interpreter,
    )
  }
  if (interpreter === 'cmd') {
    const winRel = safeRel.replace(/\//g, '\\').replace(/"/g, '')
    return wrapCommandInProjectDir(rootDir, `if exist "${winRel}" type "${winRel}"`, interpreter)
  }
  const unixRel = safeRel.replace(/"/g, '')
  return wrapCommandInProjectDir(
    rootDir,
    `if [ -f "${unixRel}" ]; then head -c ${MAX_CHARS_PER_FILE} "${unixRel}"; fi`,
    interpreter,
  )
}

/**
 * Recolecta de forma determinista los ficheros de configuración, compilador, manifiestos y linter
 * reales dentro de `project.rootDir` (primero vía Workspace FS y con fallback a Tether CLI).
 */
export async function collectProjectConfigFiles(params: {
  project: ProjectWorkspaceSpec
  interpreter: ShellInterpreter
  executeCli?: (cmd: string, shell?: ShellInterpreter) => Promise<{ ok: boolean; output: string; exitCode: number }>
}): Promise<CollectedProjectConfigSnapshot> {
  const { project, interpreter, executeCli } = params
  const cleanRoot = (project.rootDir || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const scopePrefix = cleanRoot && cleanRoot !== '.' ? `${cleanRoot}/` : ''

  // 1. Intentar vía Workspace FS API (rápido, sin dependencia de quoting de shell)
  try {
    const wsEntries = await listWorkspaceFiles(400)
    const projectRelPaths = wsEntries
      .map((e) => e.path.replace(/\\/g, '/').replace(/^\/+/, ''))
      .filter((p) => (scopePrefix ? p.startsWith(scopePrefix) : true))
      .map((p) => (scopePrefix ? p.slice(scopePrefix.length) : p))
      .filter((p) => Boolean(p) && !isIgnoredProjectConfigPath(p))

    if (projectRelPaths.length > 0) {
      const selected = selectRankedCandidatePaths(projectRelPaths)
      const collected: CollectedProjectConfigFile[] = []
      const seen = new Set<string>()
      let totalChars = 0

      const tryReadWsFile = async (rel: string) => {
        if (seen.has(rel) || collected.length >= MAX_COLLECTED_FILES || totalChars >= MAX_TOTAL_CHARS) return
        seen.add(rel)
        const fullWsPath = scopePrefix ? `${scopePrefix}${rel}` : rel
        try {
          const read = await readWorkspaceFile(fullWsPath)
          const raw = (read.content || '').trim()
          if (!raw) return
          const remaining = Math.max(0, MAX_TOTAL_CHARS - totalChars)
          const sliced = raw.slice(0, Math.min(MAX_CHARS_PER_FILE, remaining))
          if (!sliced) return
          collected.push({ path: rel, content: sliced })
          totalChars += sliced.length

          if (/tsconfig.*\.json$/i.test(rel)) {
            const refPaths = extractTsconfigLocalReferencedPaths(rel, raw)
            for (const refRel of refPaths) {
              await tryReadWsFile(refRel)
            }
          }
        } catch {
          // ignore unreadable file
        }
      }

      for (const rel of selected) {
        await tryReadWsFile(rel)
      }

      if (collected.length > 0) {
        return {
          directoryTree: projectRelPaths.slice(0, 60).join('\n'),
          files: collected,
          source: 'workspace_fs',
        }
      }
    }
  } catch (err) {
    trace('phase1_5.coding_rules.ws_fs_fallback', {
      projectId: project.projectId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // 2. Fallback vía Tether CLI (garantizado disponible en Fase 1.5)
  if (executeCli) {
    try {
      const listCmd = buildTetherListProjectFilesCommand(project.rootDir, interpreter)
      const listRes = await executeCli(listCmd, interpreter)
      const rawLines = (listRes.output || '')
        .split(/\r?\n/)
        .map((l) => l.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, ''))
        .filter((l) => Boolean(l) && !l.includes(' ') && !isIgnoredProjectConfigPath(l))

      if (rawLines.length > 0) {
        const selected = selectRankedCandidatePaths(rawLines)
        const collected: CollectedProjectConfigFile[] = []
        const seen = new Set<string>()
        let totalChars = 0

        const tryReadCliFile = async (rel: string) => {
          if (seen.has(rel) || collected.length >= MAX_COLLECTED_FILES || totalChars >= MAX_TOTAL_CHARS) return
          seen.add(rel)
          const readCmd = buildTetherReadFileCommand(project.rootDir, rel, interpreter)
          const readRes = await executeCli(readCmd, interpreter).catch(() => ({ ok: false, output: '', exitCode: 1 }))
          if (!readRes.ok || !readRes.output?.trim()) return
          const raw = readRes.output.trim()
          const remaining = Math.max(0, MAX_TOTAL_CHARS - totalChars)
          const sliced = raw.slice(0, Math.min(MAX_CHARS_PER_FILE, remaining))
          if (!sliced) return
          collected.push({ path: rel, content: sliced })
          totalChars += sliced.length

          if (/tsconfig.*\.json$/i.test(rel)) {
            const refPaths = extractTsconfigLocalReferencedPaths(rel, raw)
            for (const refRel of refPaths) {
              await tryReadCliFile(refRel)
            }
          }
        }

        for (const rel of selected) {
          await tryReadCliFile(rel)
        }

        return {
          directoryTree: rawLines.slice(0, 60).join('\n'),
          files: collected,
          source: collected.length > 0 ? 'tether_cli' : 'empty',
        }
      }
    } catch (err) {
      trace('phase1_5.coding_rules.tether_fallback_error', {
        projectId: project.projectId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return {
    directoryTree: '',
    files: [],
    source: 'empty',
  }
}

function dedupeAndCap(items: unknown, maxItems = 10): string[] {
  if (!Array.isArray(items)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of items) {
    if (typeof raw !== 'string') continue
    const clean = raw.trim().replace(/\s+/g, ' ')
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean.slice(0, 280))
    if (out.length >= maxItems) break
  }
  return out
}

/**
 * Fallback determinista (0 llamadas LLM) que extrae reglas críticas directamente desde
 * los ficheros reales recolectados (`tsconfig*.json`, `package.json`, `Cargo.toml`, `go.mod`, `pyproject.toml`, `*.csproj`)
 * cuando el LLM no está disponible o devuelve salida inválida.
 */
export function extractProjectCodingRulesDeterministic(
  project: ProjectWorkspaceSpec,
  snapshot: CollectedProjectConfigSnapshot,
): ProjectCodingRulesProfile {
  const compilerAndLanguageRules: string[] = []
  const forbiddenPatterns: string[] = []
  const moduleAndImportConventions: string[] = []
  const lintAndQualityRules: string[] = []
  const testingRules: string[] = []
  const observedToolchain: string[] = []
  const allowedExternalPackages: string[] = []
  let checkCommand: string | undefined
  let testCommand: string | undefined
  let requiresExplicitTypeOnlyImports: boolean | undefined
  let sawTsConfig = false
  const sourceConfigFiles = snapshot.files.map((f) => f.path)

  const addAllowedPkg = (raw: string) => {
    const clean = raw.trim().replace(/^['"]|['"]$/g, '')
    if (!clean) return
    allowedExternalPackages.push(clean)
  }

  for (const file of snapshot.files) {
    const lower = file.path.toLowerCase()

    if (/tsconfig(?:\.[^.]+)?\.json$/i.test(lower)) {
      sawTsConfig = true
      const parsed = parseJsoncObject(file.content)
      const opts =
        parsed?.compilerOptions && typeof parsed.compilerOptions === 'object'
          ? (parsed.compilerOptions as Record<string, unknown>)
          : null

      if (opts) {
        if (opts.verbatimModuleSyntax === true) {
          requiresExplicitTypeOnlyImports = true
          compilerAndLanguageRules.push(
            `Usa siempre \`import type { ... }\` para importaciones exclusivas de tipos (${file.path}: \`verbatimModuleSyntax: true\`).`,
          )
          forbiddenPatterns.push(
            `PROHIBIDO importar interfaces o tipos sin la palabra clave \`type\` (${file.path}: \`verbatimModuleSyntax: true\`).`,
          )
        }
        if (opts.erasableSyntaxOnly === true) {
          compilerAndLanguageRules.push(
            `Usa únicamente sintaxis TypeScript borrable: objetos \`as const\` + tipos unión en lugar de \`enum\`, y propiedades explícitas en clases (${file.path}: \`erasableSyntaxOnly: true\`).`,
          )
          forbiddenPatterns.push(
            `PROHIBIDO usar \`enum\`, \`namespace\` con código o propiedades de parámetro en constructores (\`constructor(private x: T)\`) (${file.path}: \`erasableSyntaxOnly: true\`).`,
          )
        }
        if (opts.strict === true) {
          compilerAndLanguageRules.push(
            `Tipado estricto activado: sin \`any\` implícito y manejo explícito de \`null\`/\`undefined\` (${file.path}: \`strict: true\`).`,
          )
        }
        if (opts.noUnusedLocals === true || opts.noUnusedParameters === true) {
          const flags = [
            opts.noUnusedLocals === true ? 'noUnusedLocals' : '',
            opts.noUnusedParameters === true ? 'noUnusedParameters' : '',
          ]
            .filter(Boolean)
            .join(', ')
          lintAndQualityRules.push(
            `No dejes imports, variables locales ni parámetros de función sin usar (${file.path}: \`${flags}\`).`,
          )
          forbiddenPatterns.push(
            `PROHIBIDO declarar imports, variables o parámetros sin usar (${file.path}: \`${flags}\`).`,
          )
        }
        if (opts.noFallthroughCasesInSwitch === true) {
          lintAndQualityRules.push(
            `Cierra cada rama \`case\` no vacía en \`switch\` con \`break\` o \`return\` (${file.path}: \`noFallthroughCasesInSwitch: true\`).`,
          )
        }
        if (typeof opts.target === 'string' || Array.isArray(opts.lib)) {
          const libs = Array.isArray(opts.lib) ? opts.lib.join(', ') : ''
          compilerAndLanguageRules.push(
            `Target/Libs de compilación: target=${String(opts.target || 'default')}${libs ? `, lib=[${libs}]` : ''} (${file.path}).`,
          )
        }
        if (typeof opts.moduleResolution === 'string' || opts.allowImportingTsExtensions === true) {
          moduleAndImportConventions.push(
            `Resolución de módulos \`${String(opts.moduleResolution || 'estándar')}\`${opts.module ? ` (module: ${String(opts.module)})` : ''}${opts.allowImportingTsExtensions === true ? ' con `allowImportingTsExtensions: true`' : ''}${opts.noEmit === true ? ' y `noEmit: true`' : ''} (${file.path}).`,
          )
        }
        if (typeof opts.jsx === 'string') {
          compilerAndLanguageRules.push(`Modo JSX configurado: \`jsx: "${opts.jsx}"\` (${file.path}).`)
        }
        if (Array.isArray(opts.types) && opts.types.length > 0) {
          const typesList = opts.types.map(String)
          if (typesList.some((t) => /vitest\/globals/i.test(t))) {
            testingRules.push(
              `Los helpers globales de Vitest (\`describe\`, \`it\`, \`expect\`, \`vi\`) están tipados globalmente (${file.path}: \`types: [${typesList.join(', ')}]\`).`,
            )
          }
          observedToolchain.push(`TS types: ${typesList.join(', ')}`)
        }
      }

      if (Array.isArray(parsed?.include)) {
        const inc = parsed.include.map(String)
        if (inc.some((p) => /test/i.test(p))) {
          testingRules.push(
            `El directorio de pruebas (${inc.filter((p) => /test/i.test(p)).join(', ')}) está incluido en \`${file.path}\`: los ficheros de test deben cumplir estrictamente las mismas reglas de compilador/tipado que \`src\`.`,
          )
        }
      }
      continue
    }

    if (lower === 'package.json') {
      const pkg = parseJsoncObject(file.content)
      if (pkg) {
        if (pkg.type === 'module') {
          moduleAndImportConventions.push(
            'El paquete usa ES Modules nativos (`"type": "module"` en `package.json`): usa sintaxis `import`/`export` ESM, no `require()`/`module.exports`.',
          )
        }
        const deps = Object.keys((pkg.dependencies as Record<string, unknown>) || {})
        const devDeps = Object.keys((pkg.devDependencies as Record<string, unknown>) || {})
        const peerDeps = Object.keys((pkg.peerDependencies as Record<string, unknown>) || {})
        for (const p of [...deps, ...devDeps, ...peerDeps]) {
          addAllowedPkg(p)
        }
        const notable = [...deps, ...devDeps].slice(0, 14)
        if (notable.length > 0) {
          observedToolchain.push(`package.json deps: ${notable.join(', ')}`)
        }
        const scripts =
          pkg.scripts && typeof pkg.scripts === 'object'
            ? (pkg.scripts as Record<string, unknown>)
            : null
        const pm = project.packageManager?.trim() || 'npm'
        const runPrefix = pm === 'npm' ? 'npm run' : `${pm} run`
        if (!checkCommand && scripts) {
          if (typeof scripts.typecheck === 'string') {
            checkCommand = `${runPrefix} typecheck`
          } else if (typeof scripts.check === 'string') {
            checkCommand = `${runPrefix} check`
          } else if (typeof scripts['type-check'] === 'string') {
            checkCommand = `${runPrefix} type-check`
          } else if (
            typeof scripts.build === 'string' &&
            /\btsc\b/i.test(scripts.build)
          ) {
            checkCommand = pm === 'pnpm' ? 'pnpm exec tsc --noEmit' : 'npx tsc --noEmit'
          }
        }
        if (!testCommand) {
          if (scripts && typeof scripts.test === 'string' && scripts.test.trim() && !/no test specified/i.test(scripts.test)) {
            testCommand = `${runPrefix} test`
          } else if (project.testCmd && project.testCmd.trim() && project.testCmd.trim() !== 'test') {
            testCommand = project.testCmd.trim()
          }
        }
      }
      continue
    }

    if (lower === 'go.mod') {
      if (requiresExplicitTypeOnlyImports === undefined) requiresExplicitTypeOnlyImports = false
      if (!checkCommand) checkCommand = 'go vet ./...'
      const modMatch = file.content.match(/^\s*module\s+(\S+)/m)
      const goMatch = file.content.match(/^\s*go\s+(\S+)/m)
      if (modMatch?.[1]) {
        moduleAndImportConventions.push(`Módulo Go base: \`${modMatch[1]}\` (usa este prefijo para imports internos del proyecto; fuente: \`go.mod\`).`)
      }
      if (goMatch?.[1]) {
        compilerAndLanguageRules.push(`Versión de Go declarada: \`go ${goMatch[1]}\` (\`go.mod\`).`)
      }
      // Extraer dependencias de `require (...)` y `require pkg ver`
      for (const reqBlock of file.content.matchAll(/require\s*\(([\s\S]*?)\)/g)) {
        for (const line of reqBlock[1].split(/\r?\n/)) {
          const cleanLine = line.replace(/\/\/.*$/, '').trim()
          const m = cleanLine.match(/^([^\s]+)\s+\S+/)
          if (m?.[1]) addAllowedPkg(m[1])
        }
      }
      for (const reqSingle of file.content.matchAll(/^\s*require\s+([^\s(]+)\s+\S+/gm)) {
        if (reqSingle[1]) addAllowedPkg(reqSingle[1])
      }
      continue
    }

    if (lower === 'cargo.toml') {
      if (requiresExplicitTypeOnlyImports === undefined) requiresExplicitTypeOnlyImports = false
      if (!checkCommand) checkCommand = 'cargo check'
      const editionMatch = file.content.match(/^\s*edition\s*=\s*"([^"]+)"/m)
      if (editionMatch?.[1]) {
        compilerAndLanguageRules.push(`Edición de Rust configurada: \`edition = "${editionMatch[1]}"\` (\`Cargo.toml\`).`)
      }
      let inDepsSection = false
      for (const line of file.content.split(/\r?\n/)) {
        const trimmed = line.replace(/#.*$/, '').trim()
        if (!trimmed) continue
        if (trimmed.startsWith('[')) {
          inDepsSection = /^\[(?:dev-|build-)?dependencies(?:\.[^\]]+)?\]$/i.test(trimmed)
          continue
        }
        if (inDepsSection) {
          const kv = trimmed.match(/^([A-Za-z0-9_-]+)\s*=/)
          if (kv?.[1]) addAllowedPkg(kv[1])
        }
      }
      continue
    }

    if (lower.endsWith('.csproj')) {
      if (requiresExplicitTypeOnlyImports === undefined) requiresExplicitTypeOnlyImports = false
      if (!checkCommand) checkCommand = 'dotnet build --no-restore'
      if (/<Nullable>\s*enable\s*<\/Nullable>/i.test(file.content)) {
        compilerAndLanguageRules.push(`Tipos anulables estrictos habilitados (\`<Nullable>enable</Nullable>\` en \`${file.path}\`).`)
      }
      if (/<ImplicitUsings>\s*enable\s*<\/ImplicitUsings>/i.test(file.content)) {
        moduleAndImportConventions.push(`\`ImplicitUsings\` habilitado en \`${file.path}\`.`)
      }
      for (const pkgRef of file.content.matchAll(/<PackageReference\s+[^>]*Include=["']([^"']+)["']/gi)) {
        if (pkgRef[1]) addAllowedPkg(pkgRef[1])
      }
      continue
    }

    if (lower === 'pyproject.toml') {
      if (requiresExplicitTypeOnlyImports === undefined) requiresExplicitTypeOnlyImports = false
      if (/\[tool\.ruff/i.test(file.content)) {
        lintAndQualityRules.push('Proyecto configurado con Ruff en `pyproject.toml`: respeta reglas de estilo e imports sin usar.')
      }
      if (/\[tool\.mypy/i.test(file.content)) {
        compilerAndLanguageRules.push('Chequeo estático de tipos Python configurado en `pyproject.toml`: añade anotaciones de tipo completas.')
        if (!checkCommand) checkCommand = 'mypy .'
      } else if (/\[tool\.pyright/i.test(file.content)) {
        compilerAndLanguageRules.push('Chequeo estático de tipos Python configurado en `pyproject.toml`: añade anotaciones de tipo completas.')
        if (!checkCommand) checkCommand = 'pyright'
      }
      if (/\[tool\.pytest/i.test(file.content)) {
        testingRules.push('Pruebas configuradas con `pytest` en `pyproject.toml`.')
        addAllowedPkg('pytest')
      }
      // Extraer dependencias de PEP 621 `dependencies = [...]` y optional-dependencies
      for (const arrMatch of file.content.matchAll(/^\s*(?:dependencies|dev|test)\s*=\s*\[([\s\S]*?)\]/gm)) {
        for (const strMatch of arrMatch[1].matchAll(/["']([^"']+)["']/g)) {
          const pkgName = strMatch[1].trim().split(/[<>=\[~!;@\s]/)[0]?.trim()
          if (pkgName) addAllowedPkg(pkgName)
        }
      }
      // Extraer dependencias de [tool.poetry.dependencies] / dev-dependencies
      let inPoetryDeps = false
      for (const line of file.content.split(/\r?\n/)) {
        const trimmed = line.replace(/#.*$/, '').trim()
        if (!trimmed) continue
        if (trimmed.startsWith('[')) {
          inPoetryDeps = /^\[tool\.poetry\.(?:group\.[^.]+\.)?(?:dev-)?dependencies\]$/i.test(trimmed)
          continue
        }
        if (inPoetryDeps) {
          const kv = trimmed.match(/^([A-Za-z0-9_.-]+)\s*=/)
          if (kv?.[1] && kv[1].toLowerCase() !== 'python') addAllowedPkg(kv[1])
        }
      }
      continue
    }

    if (lower === 'requirements.txt') {
      if (requiresExplicitTypeOnlyImports === undefined) requiresExplicitTypeOnlyImports = false
      for (const line of file.content.split(/\r?\n/)) {
        const clean = line.replace(/#.*$/, '').trim()
        if (!clean || clean.startsWith('-')) continue
        const pkgName = clean.split(/[<>=\[~!;@\s]/)[0]?.trim()
        if (pkgName) addAllowedPkg(pkgName)
      }
    }
  }

  if (!checkCommand && sawTsConfig) {
    const pm = project.packageManager?.trim() || 'npm'
    checkCommand = pm === 'pnpm' ? 'pnpm exec tsc --noEmit' : 'npx tsc --noEmit'
  }

  const dedupedCompiler = dedupeAndCap(compilerAndLanguageRules, 10)
  const dedupedForbidden = dedupeAndCap(forbiddenPatterns, 8)
  const dedupedModules = dedupeAndCap(moduleAndImportConventions, 8)
  const dedupedLint = dedupeAndCap(lintAndQualityRules, 8)
  const dedupedTesting = dedupeAndCap(testingRules, 8)
  const dedupedToolchain = dedupeAndCap(observedToolchain, 8)
  const dedupedAllowedPkgs = dedupeAndCap(allowedExternalPackages, 200)

  const totalRules =
    dedupedCompiler.length +
    dedupedForbidden.length +
    dedupedModules.length +
    dedupedLint.length +
    dedupedTesting.length

  const applicable = totalRules > 0

  return {
    projectId: project.projectId,
    projectName: project.name,
    projectRootDir: project.rootDir,
    stackTitle: project.frameworkTitle,
    analyzedAt: new Date().toISOString(),
    applicable,
    summary: applicable
      ? `Se extrajeron ${totalRules} regla(s) obligatoria(s) a partir de ${sourceConfigFiles.length} fichero(s) de configuración de ${project.frameworkTitle}.`
      : snapshot.files.length === 0
        ? `No se encontraron ficheros de configuración estrictos en "${project.rootDir}" para ${project.frameworkTitle}; no aplican reglas adicionales de compilador/linter.`
        : `Los ficheros inspeccionados en "${project.rootDir}" no imponen restricciones estrictas adicionales de compilador o linter.`,
    sourceConfigFiles,
    compilerAndLanguageRules: dedupedCompiler,
    forbiddenPatterns: dedupedForbidden,
    moduleAndImportConventions: dedupedModules,
    lintAndQualityRules: dedupedLint,
    testingRules: dedupedTesting,
    ...(dedupedToolchain.length > 0 ? { observedToolchain: dedupedToolchain } : {}),
    ...(dedupedAllowedPkgs.length > 0 || snapshot.files.length > 0
      ? { allowedExternalPackages: dedupedAllowedPkgs }
      : {}),
    ...(checkCommand ? { checkCommand } : {}),
    ...(testCommand ? { testCommand } : {}),
    ...(requiresExplicitTypeOnlyImports !== undefined ? { requiresExplicitTypeOnlyImports } : {}),
  }
}

function parseJsonObjectFromLlmResponse<T>(raw: string): T | null {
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

interface RawLlmCodingRulesResponse {
  applicable?: boolean
  summary?: string
  compilerAndLanguageRules?: string[]
  forbiddenPatterns?: string[]
  moduleAndImportConventions?: string[]
  lintAndQualityRules?: string[]
  testingRules?: string[]
  observedToolchain?: string[]
  allowedExternalPackages?: string[]
  checkCommand?: string | null
  testCommand?: string | null
  requiresExplicitTypeOnlyImports?: boolean
}

/**
 * Fusiona un perfil de reglas inferido por el LLM con el perfil determinista ya existente
 * para evitar que una respuesta válida del modelo omita flags reales presentes en los ficheros
 * de configuración. Si el stack no está contemplado por el extractor determinista, este aporta
 * listas vacías y no impone ninguna restricción adicional.
 */
export function mergeProjectCodingRulesProfiles(
  llmProfile: ProjectCodingRulesProfile,
  deterministicProfile: ProjectCodingRulesProfile,
): ProjectCodingRulesProfile {
  const compilerAndLanguageRules = dedupeAndCap(
    [
      ...deterministicProfile.compilerAndLanguageRules,
      ...(llmProfile.applicable ? llmProfile.compilerAndLanguageRules : []),
    ],
    12,
  )
  const forbiddenPatterns = dedupeAndCap(
    [
      ...deterministicProfile.forbiddenPatterns,
      ...(llmProfile.applicable ? llmProfile.forbiddenPatterns : []),
    ],
    10,
  )
  const moduleAndImportConventions = dedupeAndCap(
    [
      ...deterministicProfile.moduleAndImportConventions,
      ...(llmProfile.applicable ? llmProfile.moduleAndImportConventions : []),
    ],
    10,
  )
  const lintAndQualityRules = dedupeAndCap(
    [
      ...deterministicProfile.lintAndQualityRules,
      ...(llmProfile.applicable ? llmProfile.lintAndQualityRules : []),
    ],
    10,
  )
  const testingRules = dedupeAndCap(
    [
      ...deterministicProfile.testingRules,
      ...(llmProfile.applicable ? llmProfile.testingRules : []),
    ],
    10,
  )
  const observedToolchain = dedupeAndCap(
    [...(deterministicProfile.observedToolchain || []), ...(llmProfile.observedToolchain || [])],
    10,
  )
  const allowedExternalPackages = dedupeAndCap(
    [
      ...(deterministicProfile.allowedExternalPackages || []),
      ...(llmProfile.allowedExternalPackages || []),
    ],
    200,
  )
  const hasAllowedPkgsField =
    Array.isArray(deterministicProfile.allowedExternalPackages) ||
    Array.isArray(llmProfile.allowedExternalPackages)
  const checkCommand =
    (typeof llmProfile.checkCommand === 'string' && llmProfile.checkCommand.trim()) ||
    deterministicProfile.checkCommand ||
    undefined
  const testCommand =
    (typeof llmProfile.testCommand === 'string' && llmProfile.testCommand.trim()) ||
    deterministicProfile.testCommand ||
    undefined
  const requiresExplicitTypeOnlyImports =
    deterministicProfile.requiresExplicitTypeOnlyImports !== undefined
      ? deterministicProfile.requiresExplicitTypeOnlyImports
      : llmProfile.requiresExplicitTypeOnlyImports

  const hasAnyRule =
    compilerAndLanguageRules.length +
      forbiddenPatterns.length +
      moduleAndImportConventions.length +
      lintAndQualityRules.length +
      testingRules.length >
    0

  const applicable = (llmProfile.applicable || deterministicProfile.applicable) && hasAnyRule
  const summary =
    !llmProfile.applicable && deterministicProfile.applicable
      ? deterministicProfile.summary
      : llmProfile.summary?.trim() || deterministicProfile.summary

  return {
    ...llmProfile,
    applicable,
    summary,
    sourceConfigFiles:
      llmProfile.sourceConfigFiles.length > 0
        ? llmProfile.sourceConfigFiles
        : deterministicProfile.sourceConfigFiles,
    compilerAndLanguageRules: applicable ? compilerAndLanguageRules : [],
    forbiddenPatterns: applicable ? forbiddenPatterns : [],
    moduleAndImportConventions: applicable ? moduleAndImportConventions : [],
    lintAndQualityRules: applicable ? lintAndQualityRules : [],
    testingRules: applicable ? testingRules : [],
    ...(observedToolchain.length > 0 ? { observedToolchain } : {}),
    ...(hasAllowedPkgsField ? { allowedExternalPackages } : {}),
    ...(checkCommand ? { checkCommand } : {}),
    ...(testCommand ? { testCommand } : {}),
    ...(requiresExplicitTypeOnlyImports !== undefined ? { requiresExplicitTypeOnlyImports } : {}),
  }
}

/**
 * Analiza automáticamente mediante el LLM (`primary`) los ficheros reales generados por el scaffolder
 * en Fase 1.5 para obtener las reglas de codificación, compilación, linting y pruebas unitarias del proyecto.
 *
 * Es 100% agnóstico de tecnología: si en el stack del proyecto no aplican reglas restrictivas,
 * el LLM responde `applicable: false` sin inventar restricciones.
 * No modifica ni sobrescribe los comandos CLI ya establecidos en Fase 1.5.
 */
export async function extractProjectCodingRulesWithLlm(params: {
  project: ProjectWorkspaceSpec
  snapshot: CollectedProjectConfigSnapshot
}): Promise<ProjectCodingRulesProfile> {
  const { project, snapshot } = params
  const deterministicProfile = extractProjectCodingRulesDeterministic(project, snapshot)

  if (!snapshot.files || snapshot.files.length === 0) {
    return deterministicProfile
  }

  const filesBlock = snapshot.files
    .map((f) => `--- FILE: ${f.path} ---\n${f.content}`)
    .join('\n\n')

  const systemPrompt =
    'Eres un Analista Estático de Configuración de Proyectos (Fase 1.5 de LocalLoop). ' +
    'Inspeccionas los ficheros reales creados por el generador estándar del proyecto para extraer las REGLAS OBLIGATORIAS de codificación, compilación, tipado, módulos, linting y pruebas unitarias que el desarrollador (Fase 3) DEBE cumplir para que el build y los tests nunca fallen.\n\n' +
    'REGLAS ESTRICTAS:\n' +
    '1. Basa CADA regla exclusivamente en lo observado en los ficheros proporcionados, citando el fichero y el flag/opción exacta cuando exista (ej. `tsconfig.json: verbatimModuleSyntax: true`, `erasableSyntaxOnly: true`, `noUnusedLocals: true`, `include: ["src", "tests"]`, `types: ["vitest/globals"]`, `package.json: "type": "module"`, `Cargo.toml`, `pyproject.toml`, `*.csproj`, etc.).\n' +
    '2. Sé 100% agnóstico de tecnología. Si el proyecto no tiene ficheros de configuración restrictivos o en esta tecnología no aplican reglas estrictas de compilador/linter, devuelve `"applicable": false` con listas vacías y un `summary` claro. NUNCA inventes reglas ni supongas flags que no estén en los ficheros.\n' +
    '3. Incluye patrones explícitamente PROHIBIDOS en `forbiddenPatterns` cuando una opción del compilador/linter bloquee construcciones concretas, acompañando CADA prohibición con la alternativa idiomática válida en el lenguaje del proyecto (por ejemplo, cómo sustituir sintaxis bloqueada o cómo descartar/ignorar idiomáticamente un parámetro exigido por una firma/interfaz que no se lee en el cuerpo cuando el compilador prohíbe símbolos o parámetros sin usar).\n' +
    '4. Si los tests están incluidos en el chequeo de tipos/compilación o usan globals específicos (ej. `vitest/globals`, `jest`, `pytest`), indícalo explícitamente en `testingRules`.\n' +
    '5. Extrae SIEMPRE `allowedExternalPackages`: lista exhaustiva de los paquetes/módulos de terceros REALMENTE declarados/instalados en los manifiestos proporcionados (incluyendo dependencias de desarrollo/tests como el test runner), expresados con el identificador importable en el lenguaje del proyecto (sin incluir librerías estándar `stdlib`). Si no hay paquetes de terceros en los manifiestos, devuelve `[]`.\n' +
    '6. Extrae `checkCommand` (comando rápido de verificación estática o compilación ligera observado para este stack) y `testCommand` (comando de ejecución única sin modo watch para correr pruebas unitarias usando el script o test runner realmente instalado en los manifiestos del proyecto, o `null` si no existe ninguno). NO cambies los comandos de build/setup ya establecidos.\n' +
    '7. Indica `requiresExplicitTypeOnlyImports: true` únicamente si el compilador del proyecto exige diferenciar imports de solo-tipo (ej. `verbatimModuleSyntax: true`); en caso contrario devuelve `false`.\n' +
    '8. Reglas breves, imperativas y de alta señal (1 línea por regla, máx. 8 por categoría).\n' +
    '9. Responde ÚNICAMENTE con un objeto JSON válido con esta estructura:\n' +
    '{\n' +
    '  "applicable": true | false,\n' +
    '  "summary": "resumen conciso de 1-2 líneas",\n' +
    '  "compilerAndLanguageRules": ["..."],\n' +
    '  "forbiddenPatterns": ["..."],\n' +
    '  "moduleAndImportConventions": ["..."],\n' +
    '  "lintAndQualityRules": ["..."],\n' +
    '  "testingRules": ["..."],\n' +
    '  "observedToolchain": ["..."],\n' +
    '  "allowedExternalPackages": ["..."],\n' +
    '  "checkCommand": "comando rápido de verificación o null",\n' +
    '  "testCommand": "comando único de pruebas unitarias sin watch o null",\n' +
    '  "requiresExplicitTypeOnlyImports": true | false\n' +
    '}'

  const userPrompt =
    `Proyecto: ${project.name} (${project.projectId})\n` +
    `Carpeta raíz: ${project.rootDir}\n` +
    `Stack declarado: ${project.frameworkTitle} (runtime: ${project.runtime}, arquetipo: ${project.archetype})\n` +
    (snapshot.directoryTree
      ? `\nÁrbol resumido dentro de "${project.rootDir}":\n\`\`\`\n${snapshot.directoryTree.slice(0, 2000)}\n\`\`\`\n`
      : '') +
    `\nFicheros de configuración y manifiestos inspeccionados (${snapshot.files.length}):\n\n${filesBlock}`

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ]

  try {
    trace('phase1_5.coding_rules.llm_start', {
      projectId: project.projectId,
      filesCount: snapshot.files.length,
      source: snapshot.source,
    })

    const res = await streamChatCompletion({
      scopeId: `p15_coding_rules_${project.projectId}_${Date.now().toString(36)}`,
      modelProfile: 'primary',
      messages,
      tools: [],
      requestTimeoutMs: 35000,
    })

    const parsed = parseJsonObjectFromLlmResponse<RawLlmCodingRulesResponse>(res.contentBuffer)
    if (parsed && typeof parsed.applicable === 'boolean') {
      const compilerAndLanguageRules = dedupeAndCap(parsed.compilerAndLanguageRules, 10)
      const forbiddenPatterns = dedupeAndCap(parsed.forbiddenPatterns, 8)
      const moduleAndImportConventions = dedupeAndCap(parsed.moduleAndImportConventions, 8)
      const lintAndQualityRules = dedupeAndCap(parsed.lintAndQualityRules, 8)
      const testingRules = dedupeAndCap(parsed.testingRules, 8)
      const observedToolchain = dedupeAndCap(parsed.observedToolchain, 10)
      const allowedExternalPackages = Array.isArray(parsed.allowedExternalPackages)
        ? dedupeAndCap(parsed.allowedExternalPackages, 200)
        : undefined
      const checkCommand =
        typeof parsed.checkCommand === 'string' && parsed.checkCommand.trim()
          ? parsed.checkCommand.trim()
          : undefined
      const testCommand =
        typeof parsed.testCommand === 'string' && parsed.testCommand.trim()
          ? parsed.testCommand.trim()
          : undefined
      const requiresExplicitTypeOnlyImports =
        typeof parsed.requiresExplicitTypeOnlyImports === 'boolean'
          ? parsed.requiresExplicitTypeOnlyImports
          : undefined

      const hasAnyRule =
        compilerAndLanguageRules.length +
          forbiddenPatterns.length +
          moduleAndImportConventions.length +
          lintAndQualityRules.length +
          testingRules.length >
        0

      const applicable = parsed.applicable && hasAnyRule

      const llmProfile: ProjectCodingRulesProfile = {
        projectId: project.projectId,
        projectName: project.name,
        projectRootDir: project.rootDir,
        stackTitle: project.frameworkTitle,
        analyzedAt: new Date().toISOString(),
        applicable,
        summary:
          parsed.summary?.trim() ||
          (applicable
            ? `Reglas de codificación y pruebas extraídas para ${project.name} (${project.frameworkTitle}).`
            : `No aplican reglas restrictivas adicionales de compilador/linter para ${project.name} (${project.frameworkTitle}).`),
        sourceConfigFiles: snapshot.files.map((f) => f.path),
        compilerAndLanguageRules: applicable ? compilerAndLanguageRules : [],
        forbiddenPatterns: applicable ? forbiddenPatterns : [],
        moduleAndImportConventions: applicable ? moduleAndImportConventions : [],
        lintAndQualityRules: applicable ? lintAndQualityRules : [],
        testingRules: applicable ? testingRules : [],
        ...(observedToolchain.length > 0 ? { observedToolchain } : {}),
        ...(allowedExternalPackages !== undefined ? { allowedExternalPackages } : {}),
        ...(checkCommand ? { checkCommand } : {}),
        ...(testCommand ? { testCommand } : {}),
        ...(requiresExplicitTypeOnlyImports !== undefined
          ? { requiresExplicitTypeOnlyImports }
          : {}),
      }

      const profile = mergeProjectCodingRulesProfiles(llmProfile, deterministicProfile)

      trace('phase1_5.coding_rules.llm_complete', {
        projectId: project.projectId,
        applicable: profile.applicable,
        rulesCount:
          profile.compilerAndLanguageRules.length +
          profile.forbiddenPatterns.length +
          profile.moduleAndImportConventions.length +
          profile.lintAndQualityRules.length +
          profile.testingRules.length,
      })

      return profile
    }
  } catch (err) {
    trace('phase1_5.coding_rules.llm_fallback', {
      projectId: project.projectId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  return deterministicProfile
}

/**
 * Renderiza el documento revisable en Markdown `.localloop/[proyecto/]doc/fase-1-5-scaffolding/REGLAS_CODIFICACION.md`.
 */
export function renderProjectCodingRulesMarkdown(profile: ProjectCodingRulesProfile): string {
  const lines: string[] = [
    `# Fase 1.5: Reglas de Codificación y Pruebas — Proyecto \`${profile.projectName}\` (\`${profile.projectId}\`)`,
    '',
    `- **Carpeta de trabajo:** \`${profile.projectRootDir}\``,
    `- **Stack:** \`${profile.stackTitle}\``,
    `- **Fecha de análisis:** ${profile.analyzedAt}`,
    `- **¿Aplican reglas restrictivas?:** ${profile.applicable ? '✅ Sí (inyectadas en bloque fijo `[S5]` de Fase 3)' : 'ℹ️ No aplican restricciones adicionales en esta tecnología'}`,
    `- **Resumen:** ${profile.summary}`,
    `- **Ficheros inspeccionados (${profile.sourceConfigFiles.length}):** ${profile.sourceConfigFiles.length > 0 ? profile.sourceConfigFiles.map((f) => `\`${f}\``).join(', ') : '(ninguno)'}`,
  ]

  const appendList = (title: string, items: string[]) => {
    if (!items || items.length === 0) return
    lines.push('', `## ${title}`, '')
    for (const item of items) {
      lines.push(`- ${item}`)
    }
  }

  appendList('Reglas Obligatorias de Compilador y Lenguaje', profile.compilerAndLanguageRules)
  appendList('Patrones Prohibidos (Rompen Build/Compilación)', profile.forbiddenPatterns)
  appendList('Convenciones de Módulos e Imports', profile.moduleAndImportConventions)
  appendList('Reglas de Linter y Calidad Estática', profile.lintAndQualityRules)
  appendList('Reglas para Pruebas Unitarias', profile.testingRules)
  if (profile.observedToolchain && profile.observedToolchain.length > 0) {
    appendList('Toolchain Observado en Manifiestos', profile.observedToolchain)
  }
  if (Array.isArray(profile.allowedExternalPackages)) {
    lines.push(
      '',
      '## Paquetes Externos Permitidos (Fase 1.5)',
      '',
      profile.allowedExternalPackages.length > 0
        ? profile.allowedExternalPackages.map((p) => `- \`${p}\``).join('\n')
        : '- (Ningún paquete externo declarado en manifiestos)',
    )
  }
  if (profile.checkCommand) {
    lines.push('', '## Comando de Verificación Rápida (`checkCommand`)', '', `- \`${profile.checkCommand}\``)
  }
  if (profile.testCommand) {
    lines.push('', '## Comando de Pruebas Unitarias (`testCommand`)', '', `- \`${profile.testCommand}\``)
  }

  return lines.join('\n')
}
