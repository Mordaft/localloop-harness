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
