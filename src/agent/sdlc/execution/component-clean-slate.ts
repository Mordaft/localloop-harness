import { trace } from '../../../diagnostics'
import { deleteWorkspaceFileDirect } from '../../../fs/workspace-fs'
import type {
  ComponentInterfaceDigest,
  ComponentNode,
  PersistedFileBuildSpec,
  SDLCStateType,
  TechnicalSpecArtifactRef,
} from '../../sdlc-state'
import { normalizePosixDir, resolveComponentProjectContext } from '../project-paths'
import { buildPhase2FileSpecDocPath } from './subagent-file-worker'

export interface ComponentCleanSlateResult {
  componentId: string
  reason: string
  candidatePaths: string[]
  deletedPaths: string[]
  protectedOtherComponentPaths: string[]
  cleanedComponent: ComponentNode
  fileTaskSpecsPatch: Record<string, PersistedFileBuildSpec | undefined>
  digestsPatch: Record<string, ComponentInterfaceDigest | undefined>
  cleanedArtifactRef?: TechnicalSpecArtifactRef
}

function isProtectedDesignOrTraceDoc(normPath: string): boolean {
  const lower = normPath.toLowerCase()
  if (lower.endsWith('.spec.json') && !lower.endsWith('.partial.spec.json')) return true
  if (lower.endsWith('.spec.md') && !lower.endsWith('.partial.spec.md')) return true
  if (lower.endsWith('.fix.spec.json') || lower.endsWith('.fix.spec.md')) return true
  if (lower.includes('/debug/') || lower.endsWith('.debug.md')) return true
  if (lower.includes('/trazabilidad/')) return true
  return false
}

/**
 * Recopila TODAS las rutas generadas pertenecientes exclusivamente a un componente
 * (código fuente, pruebas unitarias, especificaciones parciales y logs de ejecución por fichero),
 * protegiendo siempre los contratos cerrados (`.spec.json`, `.fix.spec.json`), los logs `debug/`
 * y cualquier fichero propiedad de otros componentes del grafo.
 */
export function collectComponentArtifactPathsToPurge(
  componentId: string,
  state: SDLCStateType,
  extraPreviousPaths: string[] = [],
): { candidatePaths: string[]; protectedOtherComponentPaths: string[] } {
  const comp = state.componentsGraph?.[componentId]
  if (!comp) {
    return { candidatePaths: [], protectedOtherComponentPaths: [] }
  }

  const projectCtx = resolveComponentProjectContext(comp, state)
  const scopedRoot = projectCtx.projectRootDir || comp.projectRootDir || undefined
  const artifact = state.technicalSpecArtifacts?.[componentId]

  // Construir índice de rutas propiedad de OTROS componentes para no borrar jamás código ajeno
  const otherCompOwnedLower = new Set<string>()
  for (const [otherId, otherComp] of Object.entries(state.componentsGraph || {})) {
    if (otherId === componentId) continue
    for (const f of otherComp.files || []) {
      const n = normalizePosixDir(f.path).toLowerCase()
      if (n) otherCompOwnedLower.add(n)
    }
    for (const sf of state.technicalSpecArtifacts?.[otherId]?.specJson?.files || []) {
      const n = normalizePosixDir(sf.path).toLowerCase()
      if (n) otherCompOwnedLower.add(n)
    }
    for (const inv of otherComp.fileInventory || []) {
      const n = normalizePosixDir(inv.path).toLowerCase()
      if (n) otherCompOwnedLower.add(n)
    }
  }

  const codeAndTestPaths = new Set<string>()
  const addCodeOrTest = (raw?: string) => {
    const norm = normalizePosixDir(raw || '')
    if (!norm) return
    if (isProtectedDesignOrTraceDoc(norm)) return
    codeAndTestPaths.add(norm)
  }

  for (const f of comp.files || []) addCodeOrTest(f.path)
  for (const tp of comp.targetPaths || []) addCodeOrTest(tp)
  for (const inv of comp.fileInventory || []) addCodeOrTest(inv.path)
  for (const sf of artifact?.specJson?.files || []) addCodeOrTest(sf.path)
  for (const ep of extraPreviousPaths) addCodeOrTest(ep)

  // También incluir ficheros registrados en `fileTaskSpecsByPath` para este componente
  for (const [fp, spec] of Object.entries(state.fileTaskSpecsByPath || {})) {
    if (spec?.id_componente === componentId) {
      addCodeOrTest(fp)
      if (spec.ruta_codigo) addCodeOrTest(spec.ruta_codigo)
      if (spec.ruta_test) addCodeOrTest(spec.ruta_test)
    }
  }

  const candidateSet = new Set<string>()
  const protectedOther = new Set<string>()

  for (const p of codeAndTestPaths) {
    if (otherCompOwnedLower.has(p.toLowerCase())) {
      protectedOther.add(p)
      continue
    }
    candidateSet.add(p)
    // Añadir especificaciones parciales y logs de ejecución asociados a este fichero
    candidateSet.add(normalizePosixDir(buildPhase2FileSpecDocPath(p, 'partial.spec.json', scopedRoot)))
    candidateSet.add(normalizePosixDir(buildPhase2FileSpecDocPath(p, 'partial.spec.md', scopedRoot)))
    candidateSet.add(normalizePosixDir(buildPhase2FileSpecDocPath(p, 'execution.logs.md', scopedRoot)))
  }

  for (const pp of artifact?.partialSpecPaths || []) {
    const n = normalizePosixDir(pp)
    if (n && !isProtectedDesignOrTraceDoc(n)) candidateSet.add(n)
  }
  for (const lp of artifact?.executionLogPaths || []) {
    const n = normalizePosixDir(lp)
    if (n && !isProtectedDesignOrTraceDoc(n)) candidateSet.add(n)
  }

  return {
    candidatePaths: Array.from(candidateSet),
    protectedOtherComponentPaths: Array.from(protectedOther),
  }
}

/**
 * Purga por completo (*clean slate*) todos los ficheros generados en disco y referencias en estado
 * de un componente antes de re-implementarlo desde cero (tras HITL de Fase 2.3 o tras nueva línea
 * base certificada en Fase 2.2 por remediación de negocio de Fase 5).
 *
 * Nunca borra `.spec.json`, `.fix.spec.json` ni los logs de trazabilidad (`debug/*.debug.md`).
 */
export async function purgeComponentGeneratedArtifacts(params: {
  componentId: string
  state: SDLCStateType
  reason: string
  extraPreviousPaths?: string[]
}): Promise<ComponentCleanSlateResult> {
  const { componentId, state, reason, extraPreviousPaths } = params
  const comp = state.componentsGraph?.[componentId]
  if (!comp) {
    throw new Error(`purgeComponentGeneratedArtifacts: componente "${componentId}" no encontrado en componentsGraph`)
  }

  const { candidatePaths, protectedOtherComponentPaths } = collectComponentArtifactPathsToPurge(
    componentId,
    state,
    extraPreviousPaths,
  )

  const deletedPaths: string[] = []
  for (const targetPath of candidatePaths) {
    try {
      const removed = await deleteWorkspaceFileDirect(targetPath)
      if (removed) {
        deletedPaths.push(targetPath)
      }
    } catch (err) {
      trace('sdlc.clean_slate.delete_warning', {
        componentId,
        targetPath,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const fileTaskSpecsPatch: Record<string, PersistedFileBuildSpec | undefined> = {}
  const candidateLower = new Set(candidatePaths.map((p) => p.toLowerCase()))
  for (const [fp, spec] of Object.entries(state.fileTaskSpecsByPath || {})) {
    if (spec?.id_componente === componentId || candidateLower.has(normalizePosixDir(fp).toLowerCase())) {
      fileTaskSpecsPatch[fp] = undefined
    }
  }

  const digestsPatch: Record<string, ComponentInterfaceDigest | undefined> = {
    [componentId]: undefined,
  }

  const prevArtifact = state.technicalSpecArtifacts?.[componentId]
  const cleanedArtifactRef: TechnicalSpecArtifactRef | undefined = prevArtifact
    ? {
        ...prevArtifact,
        partialSpecPaths: [],
        executionLogPaths: [],
        updatedAt: new Date().toISOString(),
      }
    : undefined

  const cleanedComponent: ComponentNode = {
    ...comp,
    files: [],
    targetPaths: [],
    lastBuildFailureReasons: undefined,
    lastBuildErrorsByFile: undefined,
  }

  trace('sdlc.clean_slate.completed', {
    componentId,
    reason,
    candidatesCount: candidatePaths.length,
    deletedCount: deletedPaths.length,
    protectedOtherCount: protectedOtherComponentPaths.length,
    deletedPaths,
  })

  return {
    componentId,
    reason,
    candidatePaths,
    deletedPaths,
    protectedOtherComponentPaths,
    cleanedComponent,
    fileTaskSpecsPatch,
    digestsPatch,
    cleanedArtifactRef,
  }
}
