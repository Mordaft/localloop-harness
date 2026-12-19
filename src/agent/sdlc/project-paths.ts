import type { ComponentNode, ProjectWorkspaceSpec, SDLCStateType } from '../sdlc-state'

export interface ComponentProjectContext {
  ownerProject?: ProjectWorkspaceSpec
  projectRootDir: string
  sourceDir: string
  testDir: string
}

const EXTENSIONLESS_ALLOWED_BASENAMES = new Set([
  'dockerfile',
  'makefile',
  'procfile',
  'license',
  'licence',
  'readme',
  'gemfile',
  'rakefile',
  'vagrantfile',
  'brewfile',
  'caddyfile',
  'justfile',
  'taskfile',
  'codeowners',
  'cmakelists',
  'jenkinsfile',
])

export function normalizePosixDir(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return ''
  const cleaned = raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+|\/+$/g, '')
  return cleaned === '.' ? '' : cleaned
}

/**
 * Colapsa segmentos `.` y `..` de una ruta POSIX. Devuelve `null` si intenta escalar
 * por encima de la raíz del workspace.
 */
export function collapsePosixSegments(rawPath: string): string | null {
  const parts = rawPath.replace(/\\/g, '/').split('/')
  const stack: string[] = []
  for (const seg of parts) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (stack.length === 0) return null
      stack.pop()
      continue
    }
    stack.push(seg)
  }
  return stack.join('/')
}

/**
 * Resuelve una referencia relativa POSIX (`./...`, `../...`, `.`, `..` o ruta relativa al directorio
 * del fichero origen) tomando como base el directorio padre de `fromFilePath`.
 * Devuelve `null` si la referencia intenta escalar fuera de la raíz del workspace.
 */
export function resolvePosixRelativePath(fromFilePath: string, relativeRef: string): string | null {
  const cleanFrom = normalizePosixDir(fromFilePath)
  const rawRef = String(relativeRef || '').trim().replace(/\\/g, '/')
  if (!rawRef) return null

  const baseParts = cleanFrom ? cleanFrom.split('/').filter(Boolean) : []
  if (baseParts.length > 0) {
    baseParts.pop() // eliminar nombre del fichero origen
  }

  const combined = [...baseParts, ...rawRef.split('/')]
  const stack: string[] = []
  for (const seg of combined) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (stack.length === 0) return null
      stack.pop()
      continue
    }
    stack.push(seg)
  }
  return stack.length > 0 ? stack.join('/') : null
}

export function isExplicitRelativeImport(rawRef: string): boolean {
  const trimmed = String(rawRef || '').trim().replace(/\\/g, '/')
  return (
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  )
}

/**
 * Resuelve de forma 100% agnóstica de lenguaje una ruta de referencia interna del contrato
 * estándar (`imports[].from`, `dependsOnFiles[]`, `pairedTestPath`, `sutPath`, `uiComponents[].filePath`)
 * contra un índice de rutas canónicas normalizadas en minúsculas (`normKey -> entry`).
 *
 * Opera exclusivamente mediante geometría de rutas POSIX y el propio contrato declarado en `lookup`:
 *  - Rutas canónicas relativas al workspace (ej. `proyecto/modulo/archivo.ext`)
 *  - Rutas relativas explícitas (`./...`, `../...`, `.`, `..`) respecto a `fromFilePath`
 *  - Rutas relativas a `projectRootDir` (ej. `modulo/archivo.ext` dentro de `projectRootDir`)
 *  - Rutas hermanas / relativas al directorio padre de `fromFilePath` sin prefijo `./`
 *  - Coincidencia estructural sin extensión final contra un fichero declarado en `lookup` (`<ruta>.<ext>`)
 *  - Coincidencia estructural de directorio contra un único fichero marcado como `barrel` en el contrato
 *    (o único fichero directo en ese directorio), sin asumir nombres ni extensiones de ningún lenguaje.
 */
export function resolveInternalSpecPath<T>(params: {
  rawTarget: string
  fromFilePath?: string
  fromFileKind?: string
  sutPath?: string
  projectRootDir?: string
  sourceDir?: string
  lookup: Map<string, T>
  isBarrel?: (entry: T) => boolean
  isTestEntry?: (entry: T) => boolean
}): { key: string; entry: T; autoCorrected?: boolean } | null {
  const {
    rawTarget,
    fromFilePath,
    fromFileKind,
    sutPath,
    projectRootDir,
    sourceDir,
    lookup,
    isBarrel,
    isTestEntry,
  } = params
  if (!rawTarget || typeof rawTarget !== 'string' || lookup.size === 0) return null
  const raw = rawTarget.trim().replace(/\\/g, '/')
  if (!raw) return null

  const cleanRoot = normalizePosixDir(projectRootDir)
  const cleanSourceDir = sourceDir ? scopePathToProjectRoot(sourceDir, cleanRoot) : ''
  const relSourceDir = cleanSourceDir ? toProjectRelativePath(cleanSourceDir, cleanRoot) : ''
  const fromClean = normalizePosixDir(fromFilePath)
  const fromBase = fromClean.split('/').pop() || ''
  const fromExtMatch = fromBase.match(/(\.[a-zA-Z0-9][a-zA-Z0-9_-]*)$/)
  const preferredExt = fromExtMatch ? fromExtMatch[1].toLowerCase() : ''

  const tryLookup = (candidatePath: string | null): { key: string; entry: T } | null => {
    if (!candidatePath) return null
    const collapsed =
      candidatePath.includes('..') || candidatePath.includes('/./')
        ? collapsePosixSegments(candidatePath)
        : normalizePosixDir(candidatePath)
    if (!collapsed) return null
    const clean = normalizePosixDir(collapsed)
    if (!clean) return null

    // 1. Coincidencia exacta por ruta normalizada
    const exactKey = clean.toLowerCase()
    if (lookup.has(exactKey)) {
      return { key: exactKey, entry: lookup.get(exactKey)! }
    }

    // 2. Coincidencia estructural sin extensión final (`<clean>.<ext>`) contra el índice del contrato
    //    (soporta cualquier lenguaje y nombres compuestos como `order.service` -> `order.service.cs`).
    const stemPrefix = `${exactKey}.`
    const stemMatches: Array<{ key: string; entry: T }> = []
    for (const [k, entry] of lookup.entries()) {
      if (!k.startsWith(stemPrefix)) continue
      const tail = k.slice(stemPrefix.length)
      if (!tail || tail.includes('/') || tail.includes('.')) continue
      stemMatches.push({ key: k, entry })
    }
    if (stemMatches.length === 1) {
      return stemMatches[0]
    }
    if (stemMatches.length > 1 && preferredExt) {
      const sameExt = stemMatches.filter((m) => m.key === `${exactKey}${preferredExt}`)
      if (sameExt.length === 1) return sameExt[0]
    }

    // 3. Coincidencia estructural de directorio/paquete contra el contrato (`kind === 'barrel'`
    //    o único fichero directo dentro del directorio `<clean>/`).
    const dirPrefix = `${exactKey}/`
    const directChildren: Array<{ key: string; entry: T }> = []
    for (const [k, entry] of lookup.entries()) {
      if (!k.startsWith(dirPrefix)) continue
      const rest = k.slice(dirPrefix.length)
      if (!rest || rest.includes('/')) continue
      directChildren.push({ key: k, entry })
    }
    if (isBarrel) {
      const barrelChildren = directChildren.filter((c) => isBarrel(c.entry))
      if (barrelChildren.length === 1) return barrelChildren[0]
    }
    if (directChildren.length === 1) {
      return directChildren[0]
    }

    return null
  }

  // 1. Rutas relativas explícitas (./, ../, ., ..): resolver estrictamente contra fromFilePath.
  if (isExplicitRelativeImport(raw)) {
    if (!fromClean) return null
    const literal = tryLookup(resolvePosixRelativePath(fromClean, raw))
    if (literal) return literal

    // Autocorrección agnóstica de lenguaje exclusiva para rutas test -> código con error de
    // profundidad `../` (ej. `../src/mod/a.ext` cuando se requería `../../src/mod/a.ext`).
    // Se basa únicamente en el contrato (`fromFileKind === 'test'`, `sutPath`) y las rutas raíz
    // del proyecto (`projectRootDir`, `sourceDir`), nunca en heurísticas de lenguaje.
    if (fromFileKind === 'test' && raw.startsWith('../')) {
      const strippedTail = raw.replace(/^(?:\.\.?\/)+/, '')
      if (strippedTail) {
        const acceptCodeTarget = (
          hit: { key: string; entry: T } | null,
        ): { key: string; entry: T; autoCorrected: true } | null => {
          if (!hit) return null
          if (isTestEntry && isTestEntry(hit.entry)) return null
          return { ...hit, autoCorrected: true }
        }

        const tailLower = strippedTail.toLowerCase()
        // 1a. Cola comienza por `sourceDir` relativo al proyecto (ej. `src/...`, `pkg/...`, `MyApp.Domain/...`)
        if (relSourceDir && tailLower.startsWith(`${relSourceDir.toLowerCase()}/`)) {
          const hit = acceptCodeTarget(tryLookup(scopePathToProjectRoot(strippedTail, cleanRoot)))
          if (hit) return hit
        }
        // 1b. Cola relativa directamente dentro de `sourceDir` (ej. `../utils/ids.py` con `sourceDir="inventory/src"`)
        if (cleanSourceDir) {
          const hit = acceptCodeTarget(tryLookup(`${cleanSourceDir}/${strippedTail}`))
          if (hit) return hit
        }
        // 1c. Cola acotada a `projectRootDir` o raíz del workspace
        if (cleanRoot) {
          const hit = acceptCodeTarget(tryLookup(scopePathToProjectRoot(strippedTail, cleanRoot)))
          if (hit) return hit
        }
        const directTailHit = acceptCodeTarget(tryLookup(strippedTail))
        if (directTailHit) return directTailHit

        // 1d. Coincidencia directa con el `sutPath` declarado por el propio fichero de test
        if (sutPath) {
          const sutRaw = sutPath.trim().replace(/\\/g, '/')
          const sutCandidate = isExplicitRelativeImport(sutRaw)
            ? resolvePosixRelativePath(fromClean, sutRaw)
            : sutRaw
          const sutHit =
            tryLookup(sutCandidate) ||
            (cleanRoot && !isExplicitRelativeImport(sutRaw)
              ? tryLookup(scopePathToProjectRoot(sutRaw, cleanRoot))
              : null)
          if (sutHit && (!isTestEntry || !isTestEntry(sutHit.entry))) {
            const sutMatchesTail =
              sutHit.key === tailLower ||
              sutHit.key.endsWith(`/${tailLower}`) ||
              (sutHit.key.includes(`/${tailLower}.`) &&
                !sutHit.key.slice(sutHit.key.lastIndexOf(`/${tailLower}.`) + tailLower.length + 2).includes('/') &&
                !sutHit.key.slice(sutHit.key.lastIndexOf(`/${tailLower}.`) + tailLower.length + 2).includes('.'))
            if (sutMatchesTail) {
              return { ...sutHit, autoCorrected: true }
            }
          }
        }
      }
    }

    return null
  }

  // 2a. Ruta canónica relativa al workspace
  const direct = tryLookup(raw)
  if (direct) return direct

  // 2b. Ruta relativa a projectRootDir
  if (cleanRoot) {
    const scoped = scopePathToProjectRoot(raw, cleanRoot)
    if (scoped.toLowerCase() !== normalizePosixDir(raw).toLowerCase()) {
      const scopedMatch = tryLookup(scoped)
      if (scopedMatch) return scopedMatch
    }
  }

  // 2c. Ruta hermana o relativa al directorio de fromFilePath sin prefijo "./"
  if (fromClean) {
    const siblingResolved = resolvePosixRelativePath(fromClean, raw)
    if (siblingResolved && siblingResolved.toLowerCase() !== normalizePosixDir(raw).toLowerCase()) {
      const siblingMatch = tryLookup(siblingResolved)
      if (siblingMatch) return siblingMatch
    }
  }

  return null
}

/**
 * Acota una ruta relativa (carpeta o fichero) dentro de `projectRootDir` sin duplicar prefijos.
 */
export function scopePathToProjectRoot(rawPath: string, projectRootDir?: string | null): string {
  const cleanPath = normalizePosixDir(rawPath)
  const cleanRoot = normalizePosixDir(projectRootDir)
  if (!cleanPath) return cleanRoot
  if (!cleanRoot) return cleanPath
  if (cleanPath === cleanRoot || cleanPath.startsWith(`${cleanRoot}/`)) {
    return cleanPath
  }
  return `${cleanRoot}/${cleanPath}`
}

/**
 * Convierte una ruta de archivo del workspace a una ruta relativa a `projectRootDir`
 * para ejecutar comandos CLI dentro de la carpeta del proyecto.
 */
export function toProjectRelativePath(filePath: string, projectRootDir?: string | null): string {
  const cleanFile = normalizePosixDir(filePath)
  const cleanRoot = normalizePosixDir(projectRootDir)
  if (!cleanRoot) return cleanFile
  if (cleanFile.startsWith(`${cleanRoot}/`)) {
    return cleanFile.slice(cleanRoot.length + 1)
  }
  return cleanFile
}

/**
 * Determina si una ruta tiene extensión explícita de archivo (o corresponde a un fichero
 * estándar sin extensión como Dockerfile, Makefile o dotfiles de configuración).
 */
export function hasExplicitFileExtension(filePath: string): boolean {
  const clean = normalizePosixDir(filePath)
  if (!clean) return false
  const base = clean.split('/').pop() || ''
  if (!base) return false
  if (base.startsWith('.')) return true
  if (EXTENSIONLESS_ALLOWED_BASENAMES.has(base.toLowerCase())) return true
  return /\.[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(base)
}

/**
 * Detecta de forma agnóstica de tecnología y multi-proyecto si una ruta corresponde a un archivo de pruebas.
 */
export function isTestFilePath(filePath: string, scopedTestDir?: string | null): boolean {
  const clean = normalizePosixDir(filePath)
  if (!clean) return false
  const lower = clean.toLowerCase()
  const normTestDir = normalizePosixDir(scopedTestDir).toLowerCase()

  if (normTestDir && (lower === normTestDir || lower.startsWith(`${normTestDir}/`))) {
    return true
  }
  if (
    lower.startsWith('tests/') ||
    lower.startsWith('test/') ||
    lower.startsWith('__tests__/') ||
    lower.includes('/tests/') ||
    lower.includes('/test/') ||
    lower.includes('/__tests__/')
  ) {
    return true
  }

  const base = clean.split('/').pop() || ''
  return (
    /\.(?:test|spec)\.[a-z0-9]+$/i.test(base) ||
    /^test_[^/]+\.[a-z0-9]+$/i.test(base) ||
    /_test\.[a-z0-9]+$/i.test(base) ||
    /(?:Tests?|Spec)\.[a-z0-9]+$/.test(base)
  )
}

/**
 * Resuelve el proyecto propietario de un componente y sus directorios acotados de código fuente
 * y pruebas unitarias, soportando soluciones multi-proyecto con múltiples directorios independientes.
 */
export function resolveComponentProjectContext(
  comp: Pick<ComponentNode, 'id' | 'projectId' | 'projectRootDir'> | undefined,
  state: Pick<SDLCStateType, 'projects' | 'projectScaffold'>,
): ComponentProjectContext {
  const projects = state.projects || []
  const ownerProject = comp
    ? projects.find((p) => p.projectId === comp.projectId) ||
      projects.find((p) => p.componentIds?.includes(comp.id))
    : projects[0]

  const projectRootDir = normalizePosixDir(
    comp?.projectRootDir || ownerProject?.rootDir || state.projectScaffold?.projectRootDir || '',
  )

  const otherProjectRoots = projects
    .map((p) => normalizePosixDir(p.rootDir))
    .filter((r) => r && r !== projectRootDir)

  const isOwnedByAnotherProject = (dir: string): boolean => {
    const clean = normalizePosixDir(dir)
    if (!clean) return false
    return otherProjectRoots.some((other) => clean === other || clean.startsWith(`${other}/`))
  }

  // Directorio de código fuente del proyecto propietario
  const scaffoldCompDir = normalizePosixDir(state.projectScaffold?.componentDirectory)
  let rawSourceDir = normalizePosixDir(ownerProject?.sourceDirectory)
  if (!rawSourceDir) {
    if (scaffoldCompDir && !isOwnedByAnotherProject(scaffoldCompDir)) {
      rawSourceDir = scaffoldCompDir
    } else {
      rawSourceDir = projectRootDir ? 'src' : 'src/components'
    }
  }
  const sourceDir = scopePathToProjectRoot(rawSourceDir, projectRootDir)

  // Directorio de pruebas unitarias del proyecto propietario
  const scaffoldTestDir = normalizePosixDir(
    state.projectScaffold?.testing?.unitTestDir || state.projectScaffold?.testDirectory,
  )
  let rawTestDir = normalizePosixDir(ownerProject?.testDirectory)
  if (!rawTestDir) {
    // Inferir de wbsDirectories del proyecto propietario si existe una carpeta de tests explícita
    const wbsTestDir = (ownerProject?.wbsDirectories || [])
      .map((d) => normalizePosixDir(d))
      .find((d) => /(?:^|\/)(?:tests?|__tests__)$/i.test(d))
    if (wbsTestDir) {
      rawTestDir = wbsTestDir
    } else if (scaffoldTestDir && !isOwnedByAnotherProject(scaffoldTestDir)) {
      rawTestDir = scaffoldTestDir
    } else {
      rawTestDir = 'tests'
    }
  }
  const testDir = scopePathToProjectRoot(rawTestDir, projectRootDir)

  return {
    ownerProject,
    projectRootDir,
    sourceDir,
    testDir,
  }
}
