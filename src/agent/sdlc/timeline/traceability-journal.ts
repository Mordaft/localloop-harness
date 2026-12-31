import { readWorkspaceFile, writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import type { SdlcActivityEntry, SdlcPhase, SDLCStateType } from '../../sdlc-state'
import { resolveLocalloopDocPath } from '../guardrails/role-policy'
import { normalizePosixDir } from '../project-paths'

export interface PhaseDebugEntryParams {
  phaseDir: string
  baseFileName: string
  documentTitle: string
  documentMetaLines?: string[]
  sectionHeading: string
  lines: string[]
  projectRootDir?: string
  jsonFileName?: string
  jsonPayload?: Record<string, unknown>
  resetDocument?: boolean
}

export interface PhaseDebugWriteResult {
  debugMdPath: string
  jsonPath?: string
}

export interface MasterTraceRecord {
  id: string
  executionOrder: number
  iteration: number
  phase: SdlcPhase
  nodeName: string
  label: string
  componentId?: string
  kind: SdlcActivityEntry['kind']
  status: SdlcActivityEntry['status']
  startedAt: string
  endedAt?: string
  durationMs?: number
  attempt?: number
  summary?: string
  supportFiles: string[]
}

interface MasterTraceLedgerJson {
  schemaVersion: '1.0'
  sessionId?: number
  updatedAt: string
  entries: MasterTraceRecord[]
}

const PHASE_DEBUG_DIR_MAP: Record<SdlcPhase, string> = {
  '0_DISCOVERY_RIGOR': 'doc/fase-0-descubrimiento/debug',
  '1_STRATEGY_AND_PLAN': 'doc/fase-1-planificacion/debug',
  '1_5_PROJECT_SCAFFOLDING': 'doc/fase-1-5-scaffolding/debug',
  '2_TECHNICAL_DESIGN_GATE': 'doc/fase-2-diseno-tecnico/debug',
  '3_COMPONENT_CONSTRUCTION': 'doc/fase-3-qa-build/debug',
  '4_E2E_BUSINESS_AUDIT': 'doc/fase-4-auditoria-e2e/debug',
  '5_STRATEGIC_RESILIENCE': 'doc/fase-5-resiliencia/debug',
  '6_DOCUMENTATION_PROJECTION': 'doc/fase-6-cierre/debug',
  COMPLETED: 'doc/fase-6-cierre/debug',
}

export function resolveDefaultTraceProjectRoot(
  state: Partial<SDLCStateType> | null | undefined,
  explicitProjectRoot?: string,
): string | undefined {
  const cleanExplicit = normalizePosixDir(explicitProjectRoot || '')
  if (cleanExplicit && cleanExplicit !== '.') return cleanExplicit

  const projects = state?.projects || []
  if (projects.length === 1) {
    const r = normalizePosixDir(projects[0]?.rootDir || '')
    if (r && r !== '.') return r
  }
  const activeId = state?.activeComponentId
  if (activeId && state?.componentsGraph?.[activeId]) {
    const compRoot = normalizePosixDir(state.componentsGraph[activeId].projectRootDir || '')
    if (compRoot && compRoot !== '.') return compRoot
  }
  return undefined
}

export function getPhaseDebugDir(phase: SdlcPhase): string {
  return PHASE_DEBUG_DIR_MAP[phase] || 'doc/trazabilidad/debug'
}

export function resolveMasterTracePaths(projectRootDir?: string): {
  mdPath: string
  jsonPath: string
} {
  return {
    mdPath: resolveLocalloopDocPath('doc/trazabilidad/sdlc-execution-trace.md', projectRootDir),
    jsonPath: resolveLocalloopDocPath('doc/trazabilidad/sdlc-execution-trace.json', projectRootDir),
  }
}

async function readFileTextSafe(path: string): Promise<string> {
  try {
    const res = await readWorkspaceFile(path)
    return (res?.content || '').trim()
  } catch {
    return ''
  }
}

/**
 * Escribe de forma incremental y no bloqueante un registro de trazabilidad `.debug.md`
 * (y opcionalmente su snapshot estructurado `.json`) para cualquier fase del SDLC.
 */
export async function appendPhaseDebugEntry(
  params: PhaseDebugEntryParams,
): Promise<PhaseDebugWriteResult> {
  const debugMdPath = resolveLocalloopDocPath(
    `${params.phaseDir}/${params.baseFileName}.debug.md`,
    params.projectRootDir,
  )
  const jsonPath = params.jsonFileName
    ? resolveLocalloopDocPath(`${params.phaseDir}/${params.jsonFileName}`, params.projectRootDir)
    : undefined

  let buffer = params.resetDocument ? '' : await readFileTextSafe(debugMdPath)
  if (!buffer) {
    buffer = [
      `# ${params.documentTitle}`,
      '',
      ...(params.documentMetaLines || []),
    ]
      .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
      .join('\n')
  }

  const timestamp = new Date().toISOString()
  const block = [`\n\n## ${params.sectionHeading} (${timestamp})`, '', ...params.lines].join('\n')
  buffer = `${buffer}${block}`

  try {
    await writeWorkspaceFileDirect(debugMdPath, `${buffer}\n`)
  } catch {
    // La trazabilidad nunca debe bloquear el flujo del grafo SDLC
  }

  if (jsonPath && params.jsonPayload) {
    try {
      await writeWorkspaceFileDirect(jsonPath, JSON.stringify(params.jsonPayload, null, 2))
    } catch {
      // Non-blocking
    }
  }

  return { debugMdPath, jsonPath }
}

function renderMasterTraceMarkdown(ledger: MasterTraceLedgerJson): string {
  const lines: string[] = [
    '# Bitácora Maestra de Ejecución y Trazabilidad SDLC',
    '',
    `- **Sesión:** ${ledger.sessionId ?? 'N/A'}`,
    `- **Última actualización:** ${ledger.updatedAt}`,
    `- **Total de actividades registradas:** ${ledger.entries.length}`,
    '',
    '| # | Ronda | Fase | Actividad / Nodo | Componente | Estado | Duración | Ficheros de soporte |',
    '|---:|:---:|:---|:---|:---|:---|---:|:---|',
  ]

  for (const e of ledger.entries) {
    const dur = typeof e.durationMs === 'number' ? `${Math.round(e.durationMs)}ms` : '—'
    const filesCell =
      e.supportFiles.length > 0
        ? e.supportFiles.map((f) => `\`${f}\``).join('<br>')
        : '—'
    const compCell = e.componentId ? `\`${e.componentId}\`` : '—'
    lines.push(
      `| ${e.executionOrder} | #${e.iteration} | \`${e.phase}\` | ${e.label} (\`${e.nodeName}\`) | ${compCell} | \`${e.status}\` | ${dur} | ${filesCell} |`,
    )
  }

  lines.push('', '## Detalle Cronológico de Actividades')
  for (const e of ledger.entries) {
    lines.push(
      '',
      `### ${e.executionOrder}. [Ronda #${e.iteration}] ${e.label}${e.componentId ? ` — \`${e.componentId}\`` : ''}`,
      `- **Nodo:** \`${e.nodeName}\` · **Fase:** \`${e.phase}\` · **Estado:** \`${e.status}\` · **Tipo:** \`${e.kind}\``,
      `- **Ventana:** ${e.startedAt}${e.endedAt ? ` → ${e.endedAt}` : ''}${typeof e.durationMs === 'number' ? ` (${Math.round(e.durationMs)}ms)` : ''}`,
      ...(e.summary ? [`- **Resumen / Justificación:** ${e.summary}`] : []),
      ...(e.supportFiles.length > 0
        ? ['- **Ficheros de soporte:**', ...e.supportFiles.map((f) => `  - \`${f}\``)]
        : []),
    )
  }

  return `${lines.join('\n')}\n`
}

/**
 * Deduce automáticamente las rutas canónicas de ficheros de soporte para una actividad del grafo.
 */
export function collectSupportFilesForActivity(params: {
  state: Partial<SDLCStateType>
  result: Partial<SDLCStateType>
  nodeName: string
  phase: SdlcPhase
  componentId?: string
  explicitSupportFiles?: string[]
}): string[] {
  const { state, result, nodeName, phase, componentId, explicitSupportFiles } = params
  const mergedState = { ...state, ...result }
  const projectRoot = resolveDefaultTraceProjectRoot(
    mergedState,
    componentId ? mergedState.componentsGraph?.[componentId]?.projectRootDir : undefined,
  )
  const files = new Set<string>(
    (explicitSupportFiles || []).map((f) => normalizePosixDir(f)).filter(Boolean),
  )

  const safeComp = componentId ? componentId.replace(/[^a-zA-Z0-9._-]/g, '_') : ''
  const cycleNum = (mergedState.phase5RcaCycles ?? 0) || 1

  if (phase === '0_DISCOVERY_RIGOR') {
    files.add(resolveLocalloopDocPath('doc/fase-0-descubrimiento/debug/fase-0-descubrimiento.debug.md', projectRoot))
    files.add(resolveLocalloopDocPath('doc/fase-0-descubrimiento/debug/fase-0-descubrimiento.json', projectRoot))
  } else if (phase === '1_STRATEGY_AND_PLAN') {
    files.add(resolveLocalloopDocPath('doc/fase-1-planificacion/debug/fase-1-planificacion.debug.md', projectRoot))
    files.add(resolveLocalloopDocPath('doc/fase-1-planificacion/debug/fase-1-planificacion.json', projectRoot))
    files.add(resolveLocalloopDocPath('doc/fase-1-planificacion/plan-solucion.json'))
  } else if (phase === '1_5_PROJECT_SCAFFOLDING') {
    files.add(resolveLocalloopDocPath('doc/fase-1-5-scaffolding/debug/fase-1-5-scaffolding.debug.md', projectRoot))
    files.add(resolveLocalloopDocPath('doc/fase-1-5-scaffolding/debug/fase-1-5-scaffolding.json', projectRoot))
  } else if (nodeName === 'phase2_design_component' && componentId) {
    const specPath =
      mergedState.technicalSpecArtifacts?.[componentId]?.specFilePath ||
      mergedState.componentsGraph?.[componentId]?.specFilePath
    if (specPath) files.add(specPath)
    const fixSpecPath = mergedState.technicalSpecArtifacts?.[componentId]?.fixSpecFilePath
    if (fixSpecPath) files.add(fixSpecPath)
    files.add(resolveLocalloopDocPath(`doc/fase-2-diseno-tecnico/debug/${safeComp}.debug.md`, projectRoot))
  } else if (nodeName === 'phase2_coordinate_designs' || nodeName === 'phase2_coordination_hitl') {
    if (mergedState.phase2CoordinationReportPath) {
      files.add(mergedState.phase2CoordinationReportPath)
    }
    files.add(resolveLocalloopDocPath('doc/fase-2-diseno-tecnico/debug/coordinacion-fase-2-2.debug.md', projectRoot))
  } else if (nodeName === 'phase2_implement_component' || nodeName === 'phase2_build_hitl') {
    files.add(resolveLocalloopDocPath('doc/fase-2-diseno-tecnico/debug/construccion-fase-2-3.debug.md', projectRoot))
    if (componentId) {
      files.add(resolveLocalloopDocPath(`doc/fase-2-diseno-tecnico/debug/fase-2-3-${safeComp}.json`, projectRoot))
      const art = mergedState.technicalSpecArtifacts?.[componentId]
      if (art?.specFilePath) files.add(art.specFilePath)
      for (const lp of (art?.executionLogPaths || []).slice(0, 6)) {
        files.add(lp)
      }
    }
  } else if (phase === '3_COMPONENT_CONSTRUCTION') {
    if (mergedState.qaBuildReport?.reportFilePath) {
      files.add(mergedState.qaBuildReport.reportFilePath)
    }
    files.add(resolveLocalloopDocPath('doc/fase-3-qa-build/debug/qa-builder-fase-3.debug.md', projectRoot))
    files.add(
      resolveLocalloopDocPath(
        `doc/fase-3-qa-build/debug/fase-3-ciclo-${mergedState.qaBuildReport?.cycleNumber ?? 1}.json`,
        projectRoot,
      ),
    )
  } else if (phase === '4_E2E_BUSINESS_AUDIT') {
    files.add(resolveLocalloopDocPath('doc/fase-4-auditoria-e2e/debug/auditoria-e2e-fase-4.debug.md', projectRoot))
    files.add(resolveLocalloopDocPath(`doc/fase-4-auditoria-e2e/debug/fase-4-ciclo-${cycleNum}.json`, projectRoot))
  } else if (phase === '5_STRATEGIC_RESILIENCE') {
    files.add(resolveLocalloopDocPath('doc/fase-5-resiliencia/debug/remediacion-fase-5.debug.md', projectRoot))
    files.add(resolveLocalloopDocPath(`doc/fase-5-resiliencia/debug/fase-5-ciclo-${cycleNum}.json`, projectRoot))
  } else if (phase === '6_DOCUMENTATION_PROJECTION' || phase === 'COMPLETED') {
    files.add(resolveLocalloopDocPath('doc/fase-6-cierre/debug/cierre-documental-fase-6.debug.md', projectRoot))
    files.add(resolveLocalloopDocPath('doc/fase-6-cierre/debug/cierre-documental-fase-6.json', projectRoot))
  }

  return Array.from(files)
}

/**
 * Registra o actualiza una entrada en la Bitácora Maestra de Ejecución SDLC
 * (`.localloop/[proj/]doc/trazabilidad/sdlc-execution-trace.{md,json}`).
 */
export async function recordMasterTraceEntry(params: {
  sessionId?: number
  projectRootDir?: string
  entry: SdlcActivityEntry
}): Promise<{ mdPath: string; jsonPath: string }> {
  const paths = resolveMasterTracePaths(params.projectRootDir)
  let ledger: MasterTraceLedgerJson = {
    schemaVersion: '1.0',
    sessionId: params.sessionId,
    updatedAt: new Date().toISOString(),
    entries: [],
  }

  const existingRaw = await readFileTextSafe(paths.jsonPath)
  if (existingRaw) {
    try {
      const parsed = JSON.parse(existingRaw) as Partial<MasterTraceLedgerJson>
      if (Array.isArray(parsed.entries)) {
        ledger.entries = parsed.entries
      }
      if (typeof parsed.sessionId === 'number') {
        ledger.sessionId = params.sessionId ?? parsed.sessionId
      }
    } catch {
      // Regenerar limpio si estaba corrupto
    }
  }

  const nextRecord: MasterTraceRecord = {
    id: params.entry.id,
    executionOrder: params.entry.executionOrder ?? ledger.entries.length + 1,
    iteration: params.entry.iteration || 1,
    phase: params.entry.phase,
    nodeName: params.entry.nodeName,
    label: params.entry.label,
    ...(params.entry.componentId ? { componentId: params.entry.componentId } : {}),
    kind: params.entry.kind,
    status: params.entry.status,
    startedAt: params.entry.startedAt,
    ...(params.entry.endedAt ? { endedAt: params.entry.endedAt } : {}),
    ...(typeof params.entry.durationMs === 'number' ? { durationMs: params.entry.durationMs } : {}),
    ...(typeof params.entry.attempt === 'number' ? { attempt: params.entry.attempt } : {}),
    ...(params.entry.summary ? { summary: params.entry.summary } : {}),
    supportFiles: Array.from(new Set(params.entry.supportFiles || [])),
  }

  const idx = ledger.entries.findIndex((e) => e.id === nextRecord.id)
  if (idx >= 0) {
    ledger.entries[idx] = {
      ...ledger.entries[idx],
      ...nextRecord,
      executionOrder: ledger.entries[idx].executionOrder,
      supportFiles: Array.from(
        new Set([...(ledger.entries[idx].supportFiles || []), ...nextRecord.supportFiles]),
      ),
    }
  } else {
    ledger.entries.push(nextRecord)
  }

  ledger.updatedAt = new Date().toISOString()

  try {
    await writeWorkspaceFileDirect(paths.jsonPath, JSON.stringify(ledger, null, 2))
    await writeWorkspaceFileDirect(paths.mdPath, renderMasterTraceMarkdown(ledger))
  } catch {
    // Non-blocking
  }

  return paths
}

/**
 * Generaliza la generación de ficheros de soporte (`.debug.md` + `.json`) para las fases que
 * no mantienen ya un writer interno granular (Fase 0, Fase 1, Fase 1.5, Fase 4 y Fase 6),
 * garantizando trazabilidad homogénea de punta a punta de todo el SDLC.
 */
export async function recordPhaseSupportSnapshot(params: {
  state: Partial<SDLCStateType>
  result: Partial<SDLCStateType>
  nodeName: string
  entry: SdlcActivityEntry
}): Promise<PhaseDebugWriteResult | null> {
  const { state, result, nodeName, entry } = params
  const merged = { ...state, ...result }
  const projectRoot = resolveDefaultTraceProjectRoot(
    merged,
    entry.componentId ? merged.componentsGraph?.[entry.componentId]?.projectRootDir : undefined,
  )
  const baseLines: string[] = [
    `- **Nodo ejecutado:** \`${nodeName}\` (Orden #${entry.executionOrder ?? '?'}, Ronda #${entry.iteration})`,
    `- **Estado:** \`${entry.status}\` · **Tipo:** \`${entry.kind}\` · **Duración:** ${typeof entry.durationMs === 'number' ? `${Math.round(entry.durationMs)}ms` : '—'}`,
    ...(entry.summary ? [`- **Resumen:** ${entry.summary}`] : []),
  ]

  if (entry.phase === '0_DISCOVERY_RIGOR') {
    const useCases = merged.useCases || []
    const p0Mappings = merged.phase0Data?.step3?.featureComponentMappings || []
    return appendPhaseDebugEntry({
      phaseDir: 'doc/fase-0-descubrimiento/debug',
      baseFileName: 'fase-0-descubrimiento',
      documentTitle: 'Trazabilidad en Vivo Fase 0 — Descubrimiento y Calibración de Rigor',
      documentMetaLines: [
        `- **Iniciativa:** ${merged.phase0Data?.step1?.featureTitle || 'En descubrimiento'}`,
        `- **Estándar arquitectura:** \`${merged.marketArchStandard || 'N/A'}\``,
      ],
      sectionHeading: `${entry.label} (\`${nodeName}\`)`,
      lines: [
        ...baseLines,
        `- **Input válido:** \`${Boolean(merged.discoveryInputValid)}\` · **Completada:** \`${Boolean(merged.discoveryCompleted)}\``,
        `- **Casos de uso (${useCases.length}):** ${useCases.map((u) => `\`${u.id}\` (${u.title})`).join(', ') || 'pendiente'}`,
        `- **Componentes iniciales mapeados (${p0Mappings.length}):** ${p0Mappings.map((m) => `\`${m.componentId}\``).join(', ') || 'pendiente'}`,
      ],
      projectRootDir: projectRoot,
      jsonFileName: 'fase-0-descubrimiento.json',
      jsonPayload: {
        updatedAt: new Date().toISOString(),
        nodeName,
        status: entry.status,
        discoveryInputValid: Boolean(merged.discoveryInputValid),
        discoveryCompleted: Boolean(merged.discoveryCompleted),
        marketArchStandard: merged.marketArchStandard,
        featureTitle: merged.phase0Data?.step1?.featureTitle,
        useCasesCount: useCases.length,
        useCaseIds: useCases.map((u) => u.id),
        mappedComponents: p0Mappings.map((m) => m.componentId),
      },
    })
  }

  if (entry.phase === '1_STRATEGY_AND_PLAN') {
    const comps = Object.values(merged.componentsGraph || {})
    const projects = merged.projects || []
    return appendPhaseDebugEntry({
      phaseDir: 'doc/fase-1-planificacion/debug',
      baseFileName: 'fase-1-planificacion',
      documentTitle: 'Trazabilidad en Vivo Fase 1 — Estrategia, WBS y DAG',
      documentMetaLines: [
        `- **Framework / Stack:** \`${merged.frameworkConfig?.framework || merged.projectScaffold?.frameworkTitle || 'Por confirmar'}\``,
      ],
      sectionHeading: `${entry.label} (\`${nodeName}\`)`,
      lines: [
        ...baseLines,
        `- **Marco confirmado (HITL):** \`${Boolean(merged.phase1FrameworkAgreed)}\``,
        `- **Proyectos (${projects.length}):** ${projects.map((p) => `\`${p.projectId}\` (${p.rootDir})`).join(', ') || 'default'}`,
        `- **Componentes en DAG (${comps.length}):** ${comps.map((c) => `\`${c.id}\`${c.dependsOn.length ? ` ← [${c.dependsOn.join(', ')}]` : ''}`).join(' · ') || 'ninguno'}`,
      ],
      projectRootDir: projectRoot,
      jsonFileName: 'fase-1-planificacion.json',
      jsonPayload: {
        updatedAt: new Date().toISOString(),
        nodeName,
        status: entry.status,
        phase1FrameworkAgreed: Boolean(merged.phase1FrameworkAgreed),
        framework: merged.frameworkConfig?.framework || merged.projectScaffold?.frameworkTitle,
        projects: projects.map((p) => ({ projectId: p.projectId, rootDir: p.rootDir, runtime: p.runtime })),
        components: comps.map((c) => ({ id: c.id, name: c.name, dependsOn: c.dependsOn, status: c.status })),
      },
    })
  }

  if (entry.phase === '1_5_PROJECT_SCAFFOLDING') {
    const projects = merged.projects || []
    const cursor = merged.scaffoldingCursor
    return appendPhaseDebugEntry({
      phaseDir: 'doc/fase-1-5-scaffolding/debug',
      baseFileName: 'fase-1-5-scaffolding',
      documentTitle: 'Trazabilidad en Vivo Fase 1.5 — Scaffolding por Proyecto y Build Base',
      documentMetaLines: [
        `- **Proyectos (${projects.length}):** ${projects.map((p) => `\`${p.projectId}\` (\`${p.rootDir}\`)`).join(', ') || 'default'}`,
      ],
      sectionHeading: `${entry.label} (\`${nodeName}\`)`,
      lines: [
        ...baseLines,
        `- **Scaffolding completado:** \`${Boolean(merged.phase1_5ScaffoldingCompleted)}\``,
        ...(cursor
          ? [
              `- **Cursor actual:** proyecto #${cursor.projectIndex} · paso \`${cursor.step}\`${cursor.lastAttemptedCommand ? ` · último cmd: \`${cursor.lastAttemptedCommand}\`` : ''}`,
            ]
          : []),
        ...projects.map(
          (p) =>
            `- **Proyecto \`${p.projectId}\`:** base=${p.baseScaffoldValidated ? '✅' : '⏳'} · dirs=${p.extraDirsValidated ? '✅' : '⏳'} · build=${p.initialBuildValidated ? '✅' : '⏳'} · reglas=${p.codingRulesValidated ? '✅' : '⏳'}`,
        ),
      ],
      projectRootDir: projectRoot,
      jsonFileName: 'fase-1-5-scaffolding.json',
      jsonPayload: {
        updatedAt: new Date().toISOString(),
        nodeName,
        status: entry.status,
        phase1_5ScaffoldingCompleted: Boolean(merged.phase1_5ScaffoldingCompleted),
        scaffoldingCursor: cursor,
        pendingAssistedExecution: merged.pendingAssistedExecution ?? null,
        projects: projects.map((p) => ({
          projectId: p.projectId,
          rootDir: p.rootDir,
          baseScaffoldValidated: Boolean(p.baseScaffoldValidated),
          extraDirsValidated: Boolean(p.extraDirsValidated),
          initialBuildValidated: Boolean(p.initialBuildValidated),
          codingRulesValidated: Boolean(p.codingRulesValidated),
          evidences: p.scaffoldingEvidences,
        })),
      },
    })
  }

  if (entry.phase === '4_E2E_BUSINESS_AUDIT') {
    const cycleNum = (merged.phase5RcaCycles ?? 0) + 1
    const e2e = merged.e2eEvidences
    const approval = merged.businessApproval
    return appendPhaseDebugEntry({
      phaseDir: 'doc/fase-4-auditoria-e2e/debug',
      baseFileName: 'auditoria-e2e-fase-4',
      documentTitle: 'Trazabilidad en Vivo Fase 4 — Auditoría E2E y Aprobación Formal de Negocio',
      documentMetaLines: [
        `- **Casos de uso a auditar:** ${(merged.useCases || []).length}`,
      ],
      sectionHeading: `[Ciclo #${cycleNum}] ${entry.label} (\`${nodeName}\`)`,
      lines: [
        ...baseLines,
        ...(e2e
          ? [
              `- **E2E Aserciones:** \`${Boolean(e2e.allAssertionsPassed)}\`${e2e.isSimulation ? ' (simulación)' : ''}${e2e.error ? ` · error: ${String(e2e.error).slice(0, 240)}` : ''}`,
            ]
          : []),
        ...(approval
          ? [
              `- **Decisión de negocio:** \`${approval.approved ? 'APPROVED' : 'REJECTED'}\`${approval.stakeholderComments ? ` — "${approval.stakeholderComments.slice(0, 300)}"` : ''}`,
            ]
          : []),
        ...(merged.pendingManualResolutionHitl
          ? [`- **HITL resolución manual activo:** ${merged.pendingManualResolutionHitl.reason}`]
          : []),
      ],
      projectRootDir: projectRoot,
      jsonFileName: `fase-4-ciclo-${cycleNum}.json`,
      jsonPayload: {
        updatedAt: new Date().toISOString(),
        cycleNumber: cycleNum,
        nodeName,
        status: entry.status,
        e2eEvidences: e2e ?? null,
        businessApproval: approval ?? null,
        pendingManualResolutionHitl: merged.pendingManualResolutionHitl ?? null,
      },
    })
  }

  if (entry.phase === '6_DOCUMENTATION_PROJECTION' || entry.phase === 'COMPLETED') {
    const comps = Object.values(merged.componentsGraph || {})
    const masterPaths = resolveMasterTracePaths(projectRoot)
    return appendPhaseDebugEntry({
      phaseDir: 'doc/fase-6-cierre/debug',
      baseFileName: 'cierre-documental-fase-6',
      documentTitle: 'Trazabilidad Fase 6 — Proyección Documental y Cierre SDLC',
      documentMetaLines: [
        `- **Bitácora Maestra:** \`${masterPaths.mdPath}\``,
      ],
      sectionHeading: `${entry.label} (\`${nodeName}\`)`,
      lines: [
        ...baseLines,
        `- **Componentes verificados:** ${comps.filter((c) => c.status === 'VERIFIED').length}/${comps.length}`,
        `- **Deuda técnica registrada:** ${(merged.technicalDebtList || []).length} ítem(s)`,
        `- **Iteraciones totales:** ${merged.iterationNumber ?? 1}`,
        `- **Bitácora Maestra de Trazabilidad:** \`${masterPaths.mdPath}\` y \`${masterPaths.jsonPath}\``,
      ],
      projectRootDir: projectRoot,
      jsonFileName: 'cierre-documental-fase-6.json',
      jsonPayload: {
        updatedAt: new Date().toISOString(),
        nodeName,
        status: entry.status,
        iterations: merged.iterationNumber ?? 1,
        componentsTotal: comps.length,
        componentsVerified: comps.filter((c) => c.status === 'VERIFIED').length,
        technicalDebtCount: (merged.technicalDebtList || []).length,
        masterTracePaths: masterPaths,
      },
    })
  }

  return null
}
