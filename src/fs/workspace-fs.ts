import { trace } from '../diagnostics'
import {
  isAbsoluteOsPath,
  writeFileViaTetherMcp,
  type TetherDiskWriteResult,
} from '../mcp/mcp-client'
import {
  getSavedWorkspaceHandle,
  listFileProposals,
  saveWorkspaceHandle,
} from '../memory/app-db'

export interface WorkspaceFileEntry {
  path: string
  name: string
  extension: string
  size?: number
}

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.vite',
  '.next',
  'coverage',
])

const BINARY_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'woff',
  'woff2',
  'ttf',
  'eot',
  'otf',
  'pdf',
  'zip',
  'tar',
  'gz',
  'exe',
  'dll',
  'so',
  'dylib',
  'wasm',
])

let activeDirectoryHandle: FileSystemDirectoryHandle | undefined
let activeWorkspacePath: string | undefined
const virtualFileSystem = new Map<string, string>()

type TetherDiskWriterFn = (
  relativePath: string,
  content: string,
  workspacePath: string,
) => Promise<TetherDiskWriteResult>

let customTetherDiskWriterForTests: TetherDiskWriterFn | null = null

export function setTetherDiskWriteFallbackForTests(writer: TetherDiskWriterFn | null): void {
  customTetherDiskWriterForTests = writer
}

export function setWorkspaceDirectoryHandle(
  handle: FileSystemDirectoryHandle | undefined,
  path?: string,
): void {
  activeDirectoryHandle = handle
  if (path && isAbsoluteOsPath(path)) {
    activeWorkspacePath = path.trim().replace(/\\/g, '/')
  }
}

export function getWorkspaceDirectoryHandle(): FileSystemDirectoryHandle | undefined {
  return activeDirectoryHandle
}

export function setActiveWorkspacePath(path: string | undefined): void {
  if (path && isAbsoluteOsPath(path)) {
    activeWorkspacePath = path.trim().replace(/\\/g, '/')
  } else if (!path) {
    activeWorkspacePath = undefined
  }
}

export function getActiveWorkspacePath(): string | undefined {
  return activeWorkspacePath
}

export function getActiveWorkspaceName(): string {
  return (
    activeDirectoryHandle?.name ||
    (activeWorkspacePath ? activeWorkspacePath.split('/').pop() || '' : '') ||
    'Workspace local'
  )
}

export function sanitizeWorkspacePath(rawPath: unknown): string {
  let candidate = ''
  if (typeof rawPath === 'string') {
    candidate = rawPath
  } else if (rawPath && typeof rawPath === 'object') {
    const obj = rawPath as Record<string, unknown>
    if (typeof obj.path === 'string') {
      candidate = obj.path
    } else if (typeof obj.filePath === 'string') {
      candidate = obj.filePath
    } else if (typeof obj.targetPath === 'string') {
      candidate = obj.targetPath
    }
  } else if (typeof rawPath === 'number' && Number.isFinite(rawPath)) {
    return ''
  } else {
    candidate = String(rawPath ?? '')
  }

  candidate = candidate.trim().replace(/^["'`]+|["'`]+$/g, '').trim()
  if (!candidate || candidate === 'undefined' || candidate === 'null' || candidate === '[object Object]' || candidate === '-1') {
    return ''
  }

  // Normalizar separadores a '/'
  candidate = candidate.replace(/\\/g, '/')

  // Si el LLM pasó una ruta absoluta del anfitrión que empieza por activeWorkspacePath, convertirla a relativa al workspace
  if (activeWorkspacePath) {
    const normWs = activeWorkspacePath.replace(/\\/g, '/').replace(/\/+$/, '')
    if (normWs && candidate.toLowerCase().startsWith(`${normWs.toLowerCase()}/`)) {
      candidate = candidate.slice(normWs.length + 1)
    } else if (normWs && candidate.toLowerCase() === normWs.toLowerCase()) {
      return ''
    }
  }

  // Si aún conserva prefijo de unidad Windows (ej. C:/...), eliminar la unidad para evitar getDirectoryHandle('C:')
  candidate = candidate.replace(/^[a-zA-Z]:\/+/, '')
  candidate = candidate.replace(/^\/+/, '')

  // Resolver segmentos '.', '..' y barras duplicadas (evita getDirectoryHandle('.') -> TypeError Name is not allowed en Chromium)
  const rawSegments = candidate.split('/')
  const cleanSegments: string[] = []
  for (const seg of rawSegments) {
    const trimmedSeg = seg.trim()
    if (!trimmedSeg || trimmedSeg === '.') continue
    if (trimmedSeg === '..') {
      if (cleanSegments.length > 0) cleanSegments.pop()
      continue
    }
    // Filtrar caracteres inválidos para File System Access API en Windows/Chromium
    if (/[<>:"|?*\x00-\x1f]/.test(trimmedSeg)) {
      return ''
    }
    cleanSegments.push(trimmedSeg)
  }

  return cleanSegments.join('/')
}

export function setVirtualFile(path: unknown, content: unknown): void {
  const normalized = sanitizeWorkspacePath(path)
  if (!normalized) return
  const stringContent =
    typeof content === 'string'
      ? content
      : typeof content === 'object' && content !== null
        ? JSON.stringify(content, null, 2)
        : String(content ?? '')
  virtualFileSystem.set(normalized, stringContent)
}

export function getVirtualFile(path: unknown): string | undefined {
  const normalized = sanitizeWorkspacePath(path)
  if (!normalized) return undefined
  return virtualFileSystem.get(normalized)
}

export function clearVirtualFiles(): void {
  virtualFileSystem.clear()
}

/**
 * Resuelve o solicita al usuario la ruta física absoluta en el anfitrión para la carpeta vinculada.
 */
export async function resolveOrPromptWorkspacePath(folderName: string): Promise<string | undefined> {
  const saved = await getSavedWorkspaceHandle().catch(() => null)
  let suggested = saved?.path || activeWorkspacePath || ''

  // Si no hay suggested, comprobar si recordamos el directorio padre previo en localStorage
  if (!suggested && typeof window !== 'undefined' && window.localStorage) {
    try {
      const parentDir = localStorage.getItem('localloop_workspace_parent_dir')
      if (parentDir && isAbsoluteOsPath(parentDir) && !parentDir.includes('...')) {
        suggested = `${parentDir.replace(/\\/g, '/').replace(/\/+$/, '')}/${folderName}`
      }
    } catch {
      // ignore
    }
  }

  // Si la ruta sugerida termina con otra carpeta distinta a folderName,
  // adaptamos el último segmento con folderName
  if (suggested && isAbsoluteOsPath(suggested) && !suggested.includes('...')) {
    const normalized = suggested.replace(/\\/g, '/').replace(/\/+$/, '')
    const parts = normalized.split('/')
    if (parts.length > 1 && parts[parts.length - 1] !== folderName) {
      parts[parts.length - 1] = folderName
      suggested = parts.join('/')
    }
  } else {
    suggested = ''
  }

  if (typeof window !== 'undefined' && typeof window.prompt === 'function') {
    const entered = window.prompt(
      `Has seleccionado la carpeta local "${folderName}".\n\n` +
      `Por favor, confirma o introduce la ruta física absoluta en tu sistema operativo ` +
      `(requerida para Tether MCP y compilación CLI en el anfitrión):`,
      suggested,
    )
    if (entered) {
      const trimmed = entered.trim()
      if (isAbsoluteOsPath(trimmed) && !trimmed.includes('...')) {
        const normalized = trimmed.replace(/\\/g, '/')
        const lastSlash = normalized.lastIndexOf('/')
        if (lastSlash > 2 && typeof window !== 'undefined' && window.localStorage) {
          try {
            localStorage.setItem('localloop_workspace_parent_dir', normalized.slice(0, lastSlash))
          } catch {
            // ignore
          }
        }
        return normalized
      }
    }
  }

  if (suggested && isAbsoluteOsPath(suggested) && !suggested.includes('...')) {
    const normalized = suggested.replace(/\\/g, '/')
    const lastSlash = normalized.lastIndexOf('/')
    if (lastSlash > 2 && typeof window !== 'undefined' && window.localStorage) {
      try {
        localStorage.setItem('localloop_workspace_parent_dir', normalized.slice(0, lastSlash))
      } catch {
        // ignore
      }
    }
    return normalized
  }

  return undefined
}

/**
 * Requests interactive access to a local folder using File System Access API (`window.showDirectoryPicker`).
 */
export async function pickWorkspaceDirectory(options?: {
  explicitPath?: string
  promptForHostPath?: boolean
}): Promise<FileSystemDirectoryHandle | undefined> {
  if (typeof window === 'undefined' || !('showDirectoryPicker' in window)) {
    throw new Error('Tu navegador no soporta File System Access API (window.showDirectoryPicker).')
  }
  const picker = (
    window as unknown as {
      showDirectoryPicker: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>
    }
  ).showDirectoryPicker
  const handle = await picker({ mode: 'readwrite' })
  activeDirectoryHandle = handle

  let resolvedPath = options?.explicitPath?.trim()
  if (!resolvedPath && options?.promptForHostPath !== false) {
    resolvedPath = await resolveOrPromptWorkspacePath(handle.name)
  }

  if (resolvedPath && isAbsoluteOsPath(resolvedPath)) {
    activeWorkspacePath = resolvedPath.replace(/\\/g, '/')
  }

  if (activeWorkspacePath) {
    ;(handle as any).path = activeWorkspacePath
  }

  await saveWorkspaceHandle(handle, 'active-workspace', activeWorkspacePath)
  trace('fs.workspace.picked', { name: handle.name, path: activeWorkspacePath })
  return handle
}

/**
 * Restores a previously saved `FileSystemDirectoryHandle` from IndexedDB if permissions are granted.
 */
export async function restoreSavedWorkspaceDirectory(): Promise<FileSystemDirectoryHandle | undefined> {
  const saved = await getSavedWorkspaceHandle().catch(() => null)
  if (saved?.path && isAbsoluteOsPath(saved.path) && !activeWorkspacePath) {
    activeWorkspacePath = saved.path.trim().replace(/\\/g, '/')
  }
  if (activeDirectoryHandle) return activeDirectoryHandle
  if (!saved?.handle) return undefined
  try {
    const permHandle = saved.handle as unknown as {
      queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
      requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
    }
    if (typeof permHandle.queryPermission === 'function') {
      const state = await permHandle.queryPermission({ mode: 'readwrite' })
      if (state === 'granted') {
        activeDirectoryHandle = saved.handle
        if (activeWorkspacePath) {
          ;(saved.handle as any).path = activeWorkspacePath
        }
        return saved.handle
      }
    } else {
      activeDirectoryHandle = saved.handle
      if (activeWorkspacePath) {
        ;(saved.handle as any).path = activeWorkspacePath
      }
      return saved.handle
    }
  } catch {
    // Permission not yet re-granted
  }
  return undefined
}

/**
 * Debe invocarse dentro de un gesto de usuario en el hilo principal (p. ej. pulsar "Reanudar",
 * enviar un mensaje de chat o confirmar un HITL). Si el `FileSystemDirectoryHandle` guardado en
 * IndexedDB perdió el permiso `granted` tras recargar o reabrir el navegador (estado `prompt`),
 * solicita explícitamente `requestPermission({ mode: 'readwrite' })` para recuperar la escritura
 * directa a disco antes de reanudar el Web Worker.
 */
export async function ensureWorkspaceDirectoryPermission(): Promise<FileSystemDirectoryHandle | undefined> {
  const existing = activeDirectoryHandle
  if (existing) {
    const permHandle = existing as unknown as {
      queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
      requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
    }
    try {
      if (typeof permHandle.queryPermission === 'function') {
        const st = await permHandle.queryPermission({ mode: 'readwrite' })
        if (st === 'granted') return existing
        if (typeof permHandle.requestPermission === 'function') {
          const req = await permHandle.requestPermission({ mode: 'readwrite' })
          if (req === 'granted') return existing
        }
      } else {
        return existing
      }
    } catch {
      // Fallback a recuperar desde IndexedDB
    }
  }

  const saved = await getSavedWorkspaceHandle().catch(() => null)
  if (saved?.path && isAbsoluteOsPath(saved.path) && !activeWorkspacePath) {
    activeWorkspacePath = saved.path.trim().replace(/\\/g, '/')
  }
  if (!saved?.handle) return undefined

  const permHandle = saved.handle as unknown as {
    queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
    requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
  }

  try {
    let state: PermissionState = 'granted'
    if (typeof permHandle.queryPermission === 'function') {
      state = await permHandle.queryPermission({ mode: 'readwrite' })
    }
    if (state !== 'granted' && typeof permHandle.requestPermission === 'function') {
      state = await permHandle.requestPermission({ mode: 'readwrite' })
    }
    if (state === 'granted') {
      activeDirectoryHandle = saved.handle
      if (activeWorkspacePath) {
        ;(saved.handle as any).path = activeWorkspacePath
      }
      trace('fs.workspace.permission_restored', {
        name: saved.handle.name,
        path: activeWorkspacePath,
      })
      return saved.handle
    }
  } catch (err) {
    trace('fs.workspace.permission_restore_failed', {
      error: err instanceof Error ? err.message : String(err),
    })
  }
  return undefined
}

export interface WorkspaceDiskCheckResult {
  exists: boolean
  path?: string
  reason?: string
}

/**
 * Valida si `getActiveWorkspacePath()` corresponde a una ruta absoluta válida y existente
 * en el sistema de archivos local (verificando el acceso real mediante el `FileSystemDirectoryHandle`).
 */
export async function verifyActiveWorkspaceExistsOnDisk(): Promise<WorkspaceDiskCheckResult> {
  if (!activeDirectoryHandle) {
    await restoreSavedWorkspaceDirectory().catch(() => undefined)
  }

  const wsPath = getActiveWorkspacePath()?.trim()
  if (!wsPath || !isAbsoluteOsPath(wsPath)) {
    return { exists: false, reason: 'no_active_workspace_path' }
  }

  const handle = activeDirectoryHandle
  if (!handle) {
    return { exists: false, path: wsPath, reason: 'no_directory_handle' }
  }

  try {
    const iterableHandle = handle as unknown as {
      queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
      values?: () => AsyncIterableIterator<FileSystemHandle>
    }
    if (typeof iterableHandle.queryPermission === 'function') {
      const perm = await iterableHandle.queryPermission({ mode: 'read' })
      if (perm !== 'granted') {
        return { exists: false, path: wsPath, reason: `permission_${perm}` }
      }
    }
    if (typeof iterableHandle.values === 'function') {
      const iter = iterableHandle.values()
      await iter.next()
    }
    return { exists: true, path: wsPath }
  } catch (err) {
    return {
      exists: false,
      path: wsPath,
      reason: err instanceof Error ? err.name || err.message : String(err),
    }
  }
}

export async function listWorkspaceFiles(maxFiles = 200): Promise<WorkspaceFileEntry[]> {
  const handle = activeDirectoryHandle
  if (!handle) {
    const fileMap = new Map<string, number>()
    for (const [path, content] of virtualFileSystem.entries()) {
      fileMap.set(path, content.length)
    }
    try {
      const proposals = await listFileProposals()
      for (const p of proposals) {
        if (!fileMap.has(p.path)) {
          fileMap.set(p.path, p.proposedContent.length)
        }
      }
    } catch {
      // ignore
    }
    return [...fileMap.entries()].map(([path, size]) => ({
      path,
      name: path.split('/').pop() ?? path,
      extension: path.split('.').pop()?.toLowerCase() ?? 'txt',
      size,
    }))
  }

  const results: WorkspaceFileEntry[] = []

  async function walk(dir: FileSystemDirectoryHandle, prefix: string): Promise<void> {
    if (results.length >= maxFiles) return
    const entriesIter = (
      dir as unknown as {
        values: () => AsyncIterable<FileSystemHandle>
      }
    ).values()

    for await (const entry of entriesIter) {
      if (results.length >= maxFiles) break
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.kind === 'directory') {
        if (IGNORED_DIRS.has(entry.name)) continue
        await walk(entry as FileSystemDirectoryHandle, relPath)
      } else if (entry.kind === 'file') {
        const ext = entry.name.includes('.') ? entry.name.split('.').pop()!.toLowerCase() : 'txt'
        if (BINARY_EXTENSIONS.has(ext)) continue
        results.push({
          path: relPath,
          name: entry.name,
          extension: ext,
        })
      }
    }
  }

  await walk(handle, '')
  return results.sort((a, b) => a.path.localeCompare(b.path))
}

async function resolveFileHandle(
  root: FileSystemDirectoryHandle,
  filePath: unknown,
  create = false,
): Promise<FileSystemFileHandle> {
  const normalized = sanitizeWorkspacePath(filePath)
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length === 0) throw new Error('Ruta de archivo vacía o inválida.')

  let currentDir = root
  for (let i = 0; i < parts.length - 1; i += 1) {
    currentDir = await currentDir.getDirectoryHandle(parts[i], { create })
  }
  return currentDir.getFileHandle(parts[parts.length - 1], { create })
}

export async function readWorkspaceFile(
  filePath: unknown,
  lineStart?: number,
  lineEnd?: number,
): Promise<{ content: string; numberedContent: string; totalLines: number; startLine: number; endLine: number }> {
  const normalized = sanitizeWorkspacePath(filePath)
  if (!normalized) {
    throw new Error('Ruta de archivo vacía o inválida.')
  }
  let rawText = ''

  if (activeDirectoryHandle) {
    try {
      const fileHandle = await resolveFileHandle(activeDirectoryHandle, normalized, false)
      const file = await fileHandle.getFile()
      rawText = await file.text()
    } catch (err: unknown) {
      if (virtualFileSystem.has(normalized)) {
        rawText = virtualFileSystem.get(normalized)!
      } else {
        try {
          const companionHandle = await resolveFileHandle(activeDirectoryHandle, `${normalized}.txt`, false)
          const compFile = await companionHandle.getFile()
          rawText = await compFile.text()
        } catch {
          try {
            const proposals = await listFileProposals()
            const match = [...proposals].reverse().find((p) => p.path === normalized)
            if (match) {
              rawText = match.proposedContent
            } else {
              throw err
            }
          } catch {
            throw new Error(`El archivo "${normalized}" no existe en el workspace actual.`)
          }
        }
      }
    }
  } else if (virtualFileSystem.has(normalized)) {
    rawText = virtualFileSystem.get(normalized)!
  } else {
    try {
      const proposals = await listFileProposals()
      const match = [...proposals].reverse().find((p) => p.path === normalized)
      if (match) {
        rawText = match.proposedContent
      } else {
        throw new Error(`El archivo "${normalized}" no existe en el workspace actual.`)
      }
    } catch {
      throw new Error(`El archivo "${normalized}" no existe en el workspace actual.`)
    }
  }

  const allLines = rawText.split('\n')
  const totalLines = allLines.length
  const start = lineStart && lineStart >= 1 ? Math.min(lineStart, totalLines) : 1
  const end = lineEnd && lineEnd >= start ? Math.min(lineEnd, totalLines) : totalLines
  const sliced = allLines.slice(start - 1, end)
  const numberedContent = sliced.map((l, idx) => `L${start + idx}: ${l}`).join('\n')

  return {
    content: sliced.join('\n'),
    numberedContent,
    totalLines,
    startLine: start,
    endLine: end,
  }
}

const BROWSER_RESTRICTED_SCRIPT_EXT_RE = /\.(cmd|bat|sh|exe|dll|msi|vbs|ps1|scr|com|pif)$/i

export type WorkspaceWriteTarget = 'disk' | 'tether' | 'virtual_only'

const lastWritePersistenceByPath = new Map<string, WorkspaceWriteTarget>()
let serializedDiskWriteTail: Promise<void> = Promise.resolve()

function enqueueSerializedDiskWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = serializedDiskWriteTail.then(task, task)
  serializedDiskWriteTail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

/**
 * Devuelve dónde se persistió la última escritura de `filePath` (`disk`, `tether` o `virtual_only`).
 * Útil para verificar si un sub-agente escribió realmente a disco o solo en memoria RAM.
 */
export function getLastWorkspaceWriteTarget(filePath: unknown): WorkspaceWriteTarget | undefined {
  const normalized = sanitizeWorkspacePath(filePath)
  if (!normalized) return undefined
  return lastWritePersistenceByPath.get(normalized)
}

const TRANSIENT_FS_LOCK_ERROR_NAMES = new Set([
  'NoModificationAllowedError',
  'InvalidModificationError',
  'InvalidStateError',
  'AbortError',
])

export async function writeWorkspaceFileDirect(filePath: unknown, content: unknown): Promise<void> {
  const normalized = sanitizeWorkspacePath(filePath)
  if (!normalized) {
    throw new Error('Ruta de archivo vacía o inválida.')
  }
  const stringContent =
    typeof content === 'string'
      ? content
      : typeof content === 'object' && content !== null
        ? JSON.stringify(content, null, 2)
        : String(content ?? '')

  virtualFileSystem.set(normalized, stringContent)

  await enqueueSerializedDiskWrite(async () => {
    // Recuperación perezosa del handle guardado en IndexedDB si aún no está cargado en este contexto (p. ej. Web Worker)
    if (!activeDirectoryHandle) {
      await restoreSavedWorkspaceDirectory().catch(() => undefined)
    }

    if (activeDirectoryHandle) {
      const writeOnce = async () => {
        const fileHandle = await resolveFileHandle(activeDirectoryHandle!, normalized, true)
        const writable = await fileHandle.createWritable()
        await writable.write(stringContent)
        await writable.close()
        lastWritePersistenceByPath.set(normalized, 'disk')
        trace('fs.file.written_to_disk', { path: normalized, bytes: stringContent.length })
      }

      const retryDelaysMs = [60, 140, 260]
      let lastErr: unknown
      for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
        try {
          await writeOnce()
          return
        } catch (err: unknown) {
          lastErr = err
          const errName = err instanceof Error ? err.name : ''
          const errMsg = err instanceof Error ? err.message : String(err)
          const isTransientLock =
            TRANSIENT_FS_LOCK_ERROR_NAMES.has(errName) ||
            /could not be modified|lock|being used by another process/i.test(errMsg)
          if (isTransientLock && attempt < retryDelaysMs.length) {
            await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]))
            continue
          }
          break
        }
      }

      const err = lastErr
      const errMsg = err instanceof Error ? err.message : String(err)
      const errName = err instanceof Error ? err.name : ''

      // El navegador (Chromium/Edge) bloquea la creación directa en disco de extensiones ejecutables o de script
      // (.cmd, .bat, .sh, .exe, etc.) mediante File System Access API arrojando "Name is not allowed" o SecurityError.
      const isRestrictedScript =
        BROWSER_RESTRICTED_SCRIPT_EXT_RE.test(normalized) &&
        (errMsg.includes('Name is not allowed') ||
          errMsg.includes('not allowed') ||
          errMsg.includes('SecurityError') ||
          errName === 'TypeError' ||
          errName === 'SecurityError')

      if (isRestrictedScript) {
        lastWritePersistenceByPath.set(normalized, 'virtual_only')
        trace('fs.file.disk_restricted_by_browser', {
          path: normalized,
          reason:
            'El navegador restringe la escritura en disco de este archivo por motivos de seguridad (File System Access API). El archivo se preserva en el sistema virtual.',
          error: errMsg,
        })

        // Guardar archivo complementario legible en disco con sufijo .txt para inspección directa por parte del usuario
        try {
          const companionPath = `${normalized}.txt`
          const compHandle = await resolveFileHandle(activeDirectoryHandle, companionPath, true)
          const compWritable = await compHandle.createWritable()
          await compWritable.write(stringContent)
          await compWritable.close()
          trace('fs.file.written_companion_to_disk', { path: companionPath, bytes: stringContent.length })
        } catch {
          // Si el archivo complementario tampoco puede escribirse, continuar sin bloquear
        }
        return
      }

      trace('fs.file.disk_write_error', {
        path: normalized,
        errorName: errName,
        error: errMsg,
      })
      throw err
    } else {
      // Fallback de persistencia real a disco vía Tether MCP si el navegador perdió el permiso del handle
      // (p. ej. al reanudar tras recargar la pestaña o reiniciar el navegador) pero conocemos `activeWorkspacePath`.
      if (activeWorkspacePath) {
        const writer = customTetherDiskWriterForTests ?? writeFileViaTetherMcp
        const tetherRes = await writer(normalized, stringContent, activeWorkspacePath).catch(
          (err): TetherDiskWriteResult => ({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        )
        if (tetherRes.ok) {
          lastWritePersistenceByPath.set(normalized, 'tether')
          trace('fs.file.written_to_disk_via_tether_fallback', {
            path: normalized,
            bytes: stringContent.length,
            method: tetherRes.method || 'tether_cli',
          })
          return
        }
        lastWritePersistenceByPath.set(normalized, 'virtual_only')
        trace('fs.file.written_to_virtual', {
          path: normalized,
          bytes: stringContent.length,
          tetherFallbackAttempted: true,
          tetherFallbackError: tetherRes.error,
        })
        return
      }
      lastWritePersistenceByPath.set(normalized, 'virtual_only')
      trace('fs.file.written_to_virtual', { path: normalized, bytes: stringContent.length })
    }
  })
}

/**
 * Elimina un archivo del sistema virtual y del directorio físico vinculado (si existe).
 * Útil para limpiar archivos de scaffolding obsoletos cuando el usuario cambia de stack en el HITL de Fase 1.
 */
export async function deleteWorkspaceFileDirect(filePath: unknown): Promise<boolean> {
  const normalized = sanitizeWorkspacePath(filePath)
  if (!normalized) return false

  let deleted = virtualFileSystem.delete(normalized)

  if (activeDirectoryHandle) {
    try {
      const parts = normalized.split('/').filter(Boolean)
      if (parts.length > 0) {
        let currentDir = activeDirectoryHandle
        for (let i = 0; i < parts.length - 1; i += 1) {
          currentDir = await currentDir.getDirectoryHandle(parts[i], { create: false })
        }
        await currentDir.removeEntry(parts[parts.length - 1])
        deleted = true
        trace('fs.file.deleted_from_disk', { path: normalized })
      }
    } catch {
      // Si el archivo no existía en disco o tiene extensión restringida, intentar limpiar el .txt acompañante
      try {
        const companionParts = `${normalized}.txt`.split('/').filter(Boolean)
        let currentDir = activeDirectoryHandle
        for (let i = 0; i < companionParts.length - 1; i += 1) {
          currentDir = await currentDir.getDirectoryHandle(companionParts[i], { create: false })
        }
        await currentDir.removeEntry(companionParts[companionParts.length - 1])
      } catch {
        // ignore
      }
    }
  }

  return deleted
}
