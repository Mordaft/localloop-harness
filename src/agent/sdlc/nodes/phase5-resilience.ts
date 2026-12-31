import { trace } from '../../../diagnostics'
import { readWorkspaceFile, writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import { getPersistentEngram, saveSdlcPhaseArtifact } from '../../../memory/engram-memory'
import { topologicalSortSpecFiles } from '../contracts'
import { resolveLocalloopDocPath } from '../guardrails/role-policy'
import {
  MAX_PHASE5_RCA_CYCLES,
  type ComponentInterfaceDigest,
  type ComponentNode,
  type GeneratedComponentFile,
  type PendingManualResolutionHitl,
  type Phase5ComponentRemediationTask,
  type Phase5RemediationPlan,
  type ProjectProgressEvent,
  type RcaDiagnosis,
  type SDLCStateType,
} from '../../sdlc-state'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import {
  assemblePhaseContext,
  formatE2eInterfaceAtlasMarkdown,
  resolveProjectCodingRulesMap,
} from '../../context/context-assembler'
import { extractComponentInterfaceDigest } from '../../context/interface-digest-extractor'
import { recordAndPersistLearnedGuardrail } from '../../context/error-learning'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { getSubAgentToolSpecs } from '../execution/subagent-file-worker'
import { messageContentToString } from '../../../llm/llm-client'
import { emitSDLCProgress } from '../execution/progress-emitter'

/** Umbral de componentes afectados a partir del cual Fase 5 replanifica ordenadamente en Fase 2 -> Fase 3. */
export const PHASE5_REPLAN_COMPONENT_THRESHOLD = 2
/** Umbral de ficheros implicados o defectos distintos a partir del cual Fase 5 delega la reparación masiva a Fase 3 (o Fase 2 -> Fase 3). */
export const PHASE5_REPLAN_DEFECT_THRESHOLD = 3

export interface Phase5DefectScopeAnalysis {
  affectedComponentIds: string[]
  affectedFilePaths: string[]
  fileDefectsByPath: Record<string, string[]>
  componentFilesMap: Record<string, string[]>
  totalDefectsDetected: number
}

function normalizePosixPath(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/')
}

/**
 * Analiza todas las fuentes de defectos disponibles en Fase 5 (QaBuildReport, Gate de Fase 4,
 * unitEvidences, feedback del stakeholder y diagnóstico del LLM) para mapear con precisión
 * qué ficheros y qué componentes del DAG están afectados y cuántos defectos distintos existen.
 */
export function analyzePhase5DefectsScope(params: {
  state: SDLCStateType
  derivedRca: RcaDiagnosis
  stakeholderFeedback: string
  llmDiagnosisText?: string
}): Phase5DefectScopeAnalysis {
  const { state, derivedRca, stakeholderFeedback, llmDiagnosisText } = params
  const graph = state.componentsGraph || {}
  const dagOrder = Object.keys(graph)
  const qaReport = state.qaBuildReport
  const productionGate = (state.e2eEvidences as any)?.productionReadinessGate

function getComponentRealFilePaths(comp: ComponentNode | undefined, state: SDLCStateType): string[] {
  if (!comp) return []
  const specFiles = state.technicalSpecArtifacts?.[comp.id]?.specJson?.files || []
  const specNonTestPaths = specFiles
    .filter((f) => f.kind !== 'test')
    .map((f) => normalizePosixPath(f.path))
    .filter(Boolean)
  const specAllPaths = specFiles.map((f) => normalizePosixPath(f.path)).filter(Boolean)
  const inventoryPaths = (comp.fileInventory || [])
    .map((f) => normalizePosixPath(f.path))
    .filter(Boolean)
  const generatedPaths = (comp.files || [])
    .map((f) => normalizePosixPath(f.path))
    .filter(Boolean)
  const targetPaths = (comp.targetPaths || [])
    .map((p) => normalizePosixPath(p))
    .filter(Boolean)

  // Priorizar ficheros reales generados o aprobados en el contrato .spec.json antes que el
  // placeholder sintético `comp.targetPath` de Fase 1 (ej. `src/<ComponentId>.ts`).
  const authoritative = Array.from(
    new Set([
      ...generatedPaths,
      ...specNonTestPaths,
      ...specAllPaths,
      ...inventoryPaths,
      ...targetPaths,
    ]),
  )
  if (authoritative.length > 0) return authoritative
  const fallback = normalizePosixPath(comp.targetPath || '')
  return fallback ? [fallback] : []
}

  // 1. Índice de ficheros conocidos del proyecto -> componente propietario
  const knownFiles: Array<{ canonicalPath: string; lowerPath: string; componentId: string }> = []
  const seenKnown = new Set<string>()
  const registerKnownFile = (rawPath: string | undefined, componentId: string) => {
    const norm = normalizePosixPath(rawPath || '')
    if (!norm) return
    const key = norm.toLowerCase()
    if (seenKnown.has(key)) return
    seenKnown.add(key)
    knownFiles.push({ canonicalPath: norm, lowerPath: key, componentId })
  }

  for (const cid of dagOrder) {
    const comp = graph[cid]
    if (!comp) continue
    for (const p of getComponentRealFilePaths(comp, state)) registerKnownFile(p, cid)
    // Registrar targetPath solo si no existían rutas reales del .spec.json o disco
    if (!state.technicalSpecArtifacts?.[cid]?.specJson?.files?.length) {
      registerKnownFile(comp.targetPath, cid)
    }
  }
  for (const [specPath, spec] of Object.entries(state.fileTaskSpecsByPath || {})) {
    if (spec?.id_componente) {
      registerKnownFile(specPath, spec.id_componente)
      registerKnownFile(spec.ruta_codigo, spec.id_componente)
      registerKnownFile(spec.ruta_test, spec.id_componente)
    }
  }

  const resolveKnownFile = (
    rawPath: string,
  ): { canonicalPath: string; componentId?: string } | null => {
    const norm = normalizePosixPath(rawPath)
    if (!norm || /^https?:\/\//i.test(norm) || norm.startsWith('.localloop/')) return null
    const lower = norm.toLowerCase()
    const exact = knownFiles.find((k) => k.lowerPath === lower)
    if (exact) return { canonicalPath: exact.canonicalPath, componentId: exact.componentId }
    const suffix = knownFiles.find(
      (k) => k.lowerPath.endsWith(`/${lower}`) || lower.endsWith(`/${k.lowerPath}`),
    )
    if (suffix) return { canonicalPath: suffix.canonicalPath, componentId: suffix.componentId }
    if (/\.[a-z0-9]{1,8}$/i.test(norm) && norm.includes('/')) {
      return { canonicalPath: norm }
    }
    return null
  }

  const fileDefectsByPath: Record<string, string[]> = {}
  const affectedComponentSet = new Set<string>()
  const distinctDefectKeys = new Set<string>()

  const addFileDefect = (rawPath: string, defect: string) => {
    const resolved = resolveKnownFile(rawPath)
    if (!resolved) return
    const cleanDefect = defect.trim().slice(0, 600)
    if (!cleanDefect) return
    const list = fileDefectsByPath[resolved.canonicalPath] || []
    if (!list.some((existing) => existing.toLowerCase() === cleanDefect.toLowerCase())) {
      list.push(cleanDefect)
    }
    fileDefectsByPath[resolved.canonicalPath] = list
    if (resolved.componentId) {
      affectedComponentSet.add(resolved.componentId)
    }
    distinctDefectKeys.add(`${resolved.canonicalPath.toLowerCase()}::${cleanDefect.slice(0, 120).toLowerCase()}`)
  }

  // 2. Errores estructurados del QaBuildReport de Fase 3
  for (const proj of qaReport?.projects || []) {
    if (proj.errorsByFile && Object.keys(proj.errorsByFile).length > 0) {
      for (const [fp, errs] of Object.entries(proj.errorsByFile)) {
        for (const err of errs || []) {
          addFileDefect(fp, err)
        }
      }
    }
    for (const imp of proj.implicatedPaths || []) {
      const fallbackErr = proj.errors?.[0] || derivedRca.failureSummary
      if (!fileDefectsByPath[normalizePosixPath(imp)]) {
        addFileDefect(imp, fallbackErr)
      }
    }
  }
  for (const err of qaReport?.allErrors || []) {
    if (err.trim()) distinctDefectKeys.add(`qa::${err.trim().slice(0, 120).toLowerCase()}`)
  }

  // 3. Errores del Gate de Calidad de Producción de Fase 4
  const gateFailedStageSummaries: string[] = Array.isArray(productionGate?.stages)
    ? productionGate.stages
        .filter((s: any) => !s.ok && !s.skipped)
        .map((s: any) => `${s.stage}: ${String(s.outputSummary || '').trim().slice(0, 260)}`)
    : []
  for (const st of gateFailedStageSummaries) {
    distinctDefectKeys.add(`gate::${st.slice(0, 120).toLowerCase()}`)
  }
  if (Array.isArray(productionGate?.implicatedPaths)) {
    const gateErr = gateFailedStageSummaries[0] || String(state.e2eEvidences?.error || derivedRca.failureSummary)
    for (const imp of productionGate.implicatedPaths) {
      addFileDefect(imp, gateErr)
    }
  }

  // 4. Componentes FAILED o con pruebas unitarias fallidas
  for (const [cid, ev] of Object.entries(state.unitEvidences || {})) {
    if (ev && ev.exito === false && graph[cid]) {
      affectedComponentSet.add(cid)
      const errText = ev.error || `Fallo en pruebas unitarias del componente ${cid}`
      distinctDefectKeys.add(`unit::${cid}::${errText.slice(0, 100).toLowerCase()}`)
      const comp = graph[cid]
      const primary = getComponentRealFilePaths(comp, state)[0]
      if (primary) addFileDefect(primary, errText)
    }
  }
  for (const cid of dagOrder) {
    const comp = graph[cid]
    if (comp?.status === 'FAILED') {
      affectedComponentSet.add(cid)
      distinctDefectKeys.add(`comp_failed::${cid}`)
      const buildErrorsEntries = Object.entries(comp.lastBuildErrorsByFile || {})
      if (buildErrorsEntries.length > 0) {
        for (const [fp, errs] of buildErrorsEntries) {
          for (const err of errs || []) {
            addFileDefect(fp, err)
          }
        }
      } else {
        const primary = getComponentRealFilePaths(comp, state)[0]
        const realReason =
          comp.lastBuildFailureReasons && comp.lastBuildFailureReasons.length > 0
            ? comp.lastBuildFailureReasons.join(' | ')
            : derivedRca.failureSummary
        if (primary) addFileDefect(primary, realReason)
      }
    }
  }

  // 5. Rutas y defectos mencionados en diagnóstico técnico, feedback del stakeholder o informe LLM de Fase 5
  const textSources: Array<{ text: string; isStakeholderOrLlm: boolean }> = [
    { text: String(productionGate?.diagnosticOutput || ''), isStakeholderOrLlm: false },
    { text: String(state.e2eEvidences?.error || ''), isStakeholderOrLlm: false },
    { text: stakeholderFeedback || '', isStakeholderOrLlm: true },
    { text: llmDiagnosisText || '', isStakeholderOrLlm: true },
  ]
  const pathTokenRe =
    /(?:^|[\s(`'"\[])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|cs|java|kt|vue|svelte|html|css|scss|json))(?=[:(\s`'"\],;]|$)/gm

  for (const src of textSources) {
    if (!src.text.trim()) continue
    const lines = src.text.split(/\r?\n/)
    for (const line of lines) {
      const trimmedLine = line.trim()
      if (!trimmedLine) continue
      pathTokenRe.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = pathTokenRe.exec(trimmedLine)) !== null) {
        const candidate = m[1]
        if (!candidate) continue
        const resolved = resolveKnownFile(candidate)
        if (!resolved) continue
        // Para textos de prosa (stakeholder / LLM), solo enlazar si es un fichero conocido del proyecto o si es stakeholder explícito
        if (src.isStakeholderOrLlm && !resolved.componentId && !stakeholderFeedback.includes(candidate)) {
          continue
        }
        addFileDefect(resolved.canonicalPath, trimmedLine.replace(/^[-*\d.)\s]+/, '').trim() || derivedRca.failureSummary)
      }
    }
  }

  // Contar viñetas de defectos múltiples en feedback del stakeholder
  if (stakeholderFeedback.trim()) {
    const lowerFb = stakeholderFeedback.toLowerCase()
    const bulletDefects = stakeholderFeedback
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^(?:[-*]|\d+[.)])\s+\S/.test(l))
    for (const bd of bulletDefects) {
      distinctDefectKeys.add(`fb::${bd.slice(0, 120).toLowerCase()}`)
    }
    for (const cid of dagOrder) {
      const comp = graph[cid]
      if (!comp) continue
      const mentionsId = lowerFb.includes(cid.toLowerCase())
      const mentionsName = comp.name && comp.name.length >= 4 && lowerFb.includes(comp.name.toLowerCase())
      if (mentionsId || mentionsName) {
        affectedComponentSet.add(cid)
        const compFiles = getComponentRealFilePaths(comp, state)
        const hasAnyFileAlready = compFiles.some((p) => Boolean(fileDefectsByPath[normalizePosixPath(p)]))
        if (!hasAnyFileAlready && compFiles[0]) {
          addFileDefect(compFiles[0], stakeholderFeedback.slice(0, 400))
        }
      }
    }
  }

  // Ordenar componentes afectados respetando el orden topológico del DAG
  const affectedComponentIds = dagOrder.filter((cid) => affectedComponentSet.has(cid))
  const affectedFilePaths = Object.keys(fileDefectsByPath)

  const componentFilesMap: Record<string, string[]> = {}
  for (const cid of affectedComponentIds) {
    const ownedPaths = affectedFilePaths.filter((fp) => {
      const res = resolveKnownFile(fp)
      return res?.componentId === cid
    })
    if (ownedPaths.length > 0) {
      componentFilesMap[cid] = ownedPaths
    } else {
      const comp = graph[cid]
      componentFilesMap[cid] = getComponentRealFilePaths(comp, state)
    }
  }

  const totalDefectsDetected = Math.max(distinctDefectKeys.size, affectedFilePaths.length)

  return {
    affectedComponentIds,
    affectedFilePaths,
    fileDefectsByPath,
    componentFilesMap,
    totalDefectsDetected,
  }
}

function buildPhase5RemediationPlan(params: {
  state: SDLCStateType
  scope: Phase5DefectScopeAnalysis
  strategy: Phase5RemediationPlan['strategy']
  cycleNumber: number
  reason: string
  derivedRca: RcaDiagnosis
  llmDiagnosisExcerpt?: string
  businessRequirementGap?: string
  requiresCleanSlateRebuild?: boolean
}): Phase5RemediationPlan {
  const {
    state,
    scope,
    strategy,
    cycleNumber,
    reason,
    derivedRca,
    llmDiagnosisExcerpt,
    businessRequirementGap,
    requiresCleanSlateRebuild = false,
  } = params
  const graph = state.componentsGraph || {}
  const componentTasks: Record<string, Phase5ComponentRemediationTask> = {}

  for (const cid of scope.affectedComponentIds) {
    const comp = graph[cid]
    const targetFiles = scope.componentFilesMap[cid] || []
    const perFileLines = targetFiles
      .map((fp) => {
        const errs = scope.fileDefectsByPath[fp] || []
        return errs.length > 0 ? `- \`${fp}\`: ${errs.join(' | ')}` : `- \`${fp}\`: ${derivedRca.failureSummary}`
      })
      .join('\n')

    const preferFixMode = requiresCleanSlateRebuild
      ? false
      : Boolean(
          (comp?.files && comp.files.length > 0) ||
            targetFiles.some((fp) => Boolean(state.fileTaskSpecsByPath?.[fp])),
        )

    const requiredCapabilities = businessRequirementGap
      ? `Cubrir en \`${cid}\` el requisito de negocio pendiente: ${businessRequirementGap}`
      : derivedRca.remedyRecommendation
    const howToDeliver = requiresCleanSlateRebuild
      ? `Actualizar el diseño en Fase 2.1 (acotada a \`${cid}\`), certificar su encaje global en Fase 2.2 (nueva línea base), purgar todos los ficheros anteriores (clean slate) y recodificar el componente completo en Fase 2.3.`
      : `Corregir los ficheros implicados en modo fix preservando el diseño cerrado (.spec.json).`

    componentTasks[cid] = {
      componentId: cid,
      targetFiles,
      defectsSummary: perFileLines || derivedRca.failureSummary,
      requiredCapabilities,
      howToDeliver,
      remediationInstructions:
        `Plan de remediación Fase 5 (Ciclo #${cycleNumber}) para componente \`${cid}\`:\n` +
        (businessRequirementGap ? `Requisito de negocio no cubierto: ${businessRequirementGap}\n` : '') +
        `Causa raíz: ${derivedRca.failureSummary}\n` +
        `Qué debe proporcionar: ${requiredCapabilities}\n` +
        `Cómo entregarlo: ${howToDeliver}\n` +
        `Ficheros y hallazgos asignados:\n${perFileLines || `- ${derivedRca.detail}`}\n` +
        (llmDiagnosisExcerpt ? `\n[DIAGNÓSTICO RCA FASE 5]\n${llmDiagnosisExcerpt.slice(0, 1400)}\n` : ''),
      preferFixMode,
      requiresCleanSlateRebuild,
    }
  }

  return {
    cycleNumber,
    strategy,
    reason,
    ...(businessRequirementGap ? { businessRequirementGap } : {}),
    totalDefectsDetected: scope.totalDefectsDetected,
    affectedComponentIds: scope.affectedComponentIds,
    affectedFilePaths: scope.affectedFilePaths,
    componentTasks,
    fileDefectsByPath:
      Object.keys(scope.fileDefectsByPath).length > 0 ? scope.fileDefectsByPath : undefined,
    createdAt: new Date().toISOString(),
  }
}

/**
 * Formatea la evidencia estructurada del Gate de Calidad para Producción (Fase 4)
 * para su inyección determinista en el contexto [U4] de Fase 5 (RCA) y Fase 3 (Remediación).
 */
export function formatProductionGateEvidenceForContext(e2eEvidences: any): string {
  const gate = e2eEvidences?.productionReadinessGate
  if (!gate || gate.passed !== false) return ''
  const lines: string[] = [
    `[EVIDENCIA DEL GATE DE CALIDAD PARA PRODUCCIÓN (FASE 4 — BLOQUEO AUTOMÁTICO)]`,
    `- Modo de validación: ${gate.usedTether ? `Tether CLI en host real (${gate.command || 'comandos declarados del proyecto'})` : 'Auditoría Estática de Integración entre Componentes'}`,
  ]
  if (Array.isArray(gate.implicatedPaths) && gate.implicatedPaths.length > 0) {
    lines.push(`- Archivos implicados detectados: ${gate.implicatedPaths.join(', ')}`)
  }
  if (Array.isArray(gate.stages) && gate.stages.length > 0) {
    lines.push('- Resultado por etapa del Gate:')
    for (const st of gate.stages) {
      const badge = st.skipped ? 'OMITIDA' : st.ok ? 'PASS' : 'FAIL'
      lines.push(
        `  * ${st.stage}${st.command ? ` (\`${st.command}\`)` : ''}: ${badge} — ${String(st.outputSummary || '').slice(0, 600)}`,
      )
    }
  }
  const diag = String(gate.diagnosticOutput || e2eEvidences?.error || '').trim()
  if (diag) {
    lines.push(`- Salida técnica de diagnóstico:\n\`\`\`\n${diag.slice(0, 2400)}\n\`\`\``)
  }
  return lines.join('\n')
}

/**
 * Deriva el diagnóstico RCA de las evidencias existentes en el estado del SDLC
 * (comentarios del stakeholder, errores de pruebas unitarias, fallos del Gate de Fase 4, E2E, simulaciones y deuda técnica).
 */
export function deriveRcaFromEvidence(state: SDLCStateType): RcaDiagnosis {
  const qaReport = state.qaBuildReport
  const isQaReportFailure = qaReport?.passed === false
  const productionGate = (state.e2eEvidences as any)?.productionReadinessGate
  const isAutomatedPhase4GateFailure = isQaReportFailure || productionGate?.passed === false

  const failedUnits = Object.entries(state.unitEvidences || {}).filter(
    ([_, ev]) => ev && ev.exito === false,
  )
  const failedCompNodes = Object.values(state.componentsGraph || {}).filter(
    (c) => c.status === 'FAILED' || failedUnits.some(([id]) => id === c.id),
  )
  const isAutomatedPhase23OrGateFailure =
    isAutomatedPhase4GateFailure || failedCompNodes.length > 0

  const stakeholderFeedback = isAutomatedPhase23OrGateFailure
    ? state.businessApproval?.stakeholderComments?.trim() || ''
    : state.businessApproval?.stakeholderComments?.trim() ||
      messageContentToString([...state.messages].reverse().find((m) => m.role === 'user')?.content).trim() ||
      ''

  const e2eError = state.e2eEvidences?.error
  const e2eFailed = state.e2eEvidences && state.e2eEvidences.allAssertionsPassed === false
  const e2eSimulation = state.e2eEvidences?.isSimulation === true
  const isCompilationOrBuildDefect =
    isAutomatedPhase4GateFailure ||
    Boolean(state.technicalDebtList?.some((d) => d.id === 'td-compilation-failure')) ||
    /\b(build|compila|transpila|error|falla|fallo|bug|fichero|archivo|sintaxis|syntax|typeerror|cannot find module|exception)\b/i.test(
      stakeholderFeedback,
    )
  const hasTechDefects = failedUnits.length > 0 || failedCompNodes.length > 0 || Boolean(e2eError) || isCompilationOrBuildDefect

  let failureSummary = ''
  let rootCauseCategory: RcaDiagnosis['rootCauseCategory'] = 'BUSINESS_ASSUMPTION'
  let detail = ''
  let remedyRecommendation = ''
  let remedyTitle = ''

  if (hasTechDefects) {
    rootCauseCategory = 'TECH_DEFECT'
    const failedNames = failedCompNodes.map((c) => `${c.name} (${c.id})`)
    const failedGateStages: string[] = Array.isArray(productionGate?.stages)
      ? productionGate.stages
          .filter((s: any) => !s.ok && !s.skipped)
          .map((s: any) => `${s.stage}${s.command ? ` (${s.command})` : ''}: ${String(s.outputSummary || '').slice(0, 300)}`)
      : []
    const phase23FailureSummaries = failedCompNodes.flatMap((c) => {
      const fileErrs = Object.entries(c.lastBuildErrorsByFile || {}).flatMap(([fp, errs]) =>
        (errs || []).map((e) => `${fp}: ${e}`),
      )
      if (fileErrs.length > 0) return fileErrs.slice(0, 6)
      return (c.lastBuildFailureReasons || []).slice(0, 4)
    })
    const firstErr =
      failedUnits[0]?.[1]?.error ||
      qaReport?.allErrors?.[0] ||
      (failedGateStages.length > 0 ? failedGateStages.join(' | ') : undefined) ||
      phase23FailureSummaries[0] ||
      e2eError ||
      (isCompilationOrBuildDefect ? stakeholderFeedback : 'Aserción técnica no superada')
    failureSummary =
      failedCompNodes.length > 0
        ? `Defecto técnico detectado en componente(s): ${failedNames.join(', ')}. Error: ${firstErr}`
        : isQaReportFailure && !productionGate
          ? `Fallo en QA Tester & Builder (Fase 3): ${firstErr}`
          : isAutomatedPhase4GateFailure
            ? `Fallo en Gate de Calidad para Producción (Fase 4): ${firstErr}`
            : `Defecto de compilación o ejecución detectado en la aplicación: "${firstErr}"`
    detail = isAutomatedPhase4GateFailure
      ? `Bloqueo automático (${(productionGate?.usedTether ?? qaReport?.usedTether) ? 'Tether CLI' : 'Auditoría Estática de Integración'}). ${
          failedGateStages.length > 0 ? `Etapas fallidas: ${failedGateStages.join(' ; ')}. ` : ''
        }Diagnóstico: ${String(productionGate?.diagnosticOutput || qaReport?.summaryMarkdown || e2eError || firstErr || '').slice(0, 1200)}`
      : phase23FailureSummaries.length > 0
        ? `Fallos reales registrados en Fase 2.3: ${phase23FailureSummaries.slice(0, 8).join(' | ').slice(0, 1600)}`
        : `Evidencia de fallo en ejecución/build: ${
            failedUnits[0]?.[1]?.logs?.slice(-2).join(' | ') || firstErr
          }. Feedback stakeholder: "${stakeholderFeedback || 'Rechazado por fallo técnico'}"`
    remedyRecommendation = `Subsanar el defecto de integración/implementación en ${
      failedNames.join(', ') ||
      (Array.isArray(productionGate?.implicatedPaths) && productionGate.implicatedPaths.length > 0
        ? productionGate.implicatedPaths.join(', ')
        : qaReport?.allImplicatedPaths && qaReport.allImplicatedPaths.length > 0
          ? qaReport.allImplicatedPaths.join(', ')
          : 'los módulos afectados')
    } y revalidar las pruebas y el Gate de Producción de Fase 4.`
    remedyTitle = `Corrección de defecto técnico: ${failedCompNodes[0]?.name || 'Integración / Gate de Producción'}`
  } else if (
    state.technicalDebtList &&
    state.technicalDebtList.length > 0 &&
    /deuda|arquitectura|acoplamiento|contrato/i.test(stakeholderFeedback)
  ) {
    rootCauseCategory = 'ARCH_LIMITATION'
    const primaryDebt = state.technicalDebtList[0]
    failureSummary = `Limitación arquitectónica identificada: ${primaryDebt.title} (${primaryDebt.componentId})`
    detail = `Deuda técnica registrada con nivel de riesgo ${primaryDebt.riskLevel}: ${primaryDebt.description}. Feedback stakeholder: "${stakeholderFeedback}"`
    remedyRecommendation = `Aplicar el plan de mitigación arquitectónico: ${primaryDebt.mitigationPlan}`
    remedyTitle = `Mitigación arquitectónica: ${primaryDebt.title}`
  } else if (stakeholderFeedback) {
    rootCauseCategory = 'BUSINESS_ASSUMPTION'
    failureSummary = `Discrepancia con requisitos de negocio: "${stakeholderFeedback}"`
    detail = `El comportamiento observado no satisface el criterio del stakeholder. Comentarios registrados: "${stakeholderFeedback}". ${
      e2eSimulation ? 'Nota: La integración E2E se ejecutó en modo simulación.' : ''
    }`
    remedyRecommendation = `Re-especificar las reglas de negocio y criterios de aceptación conforme al feedback: "${stakeholderFeedback}".`
    remedyTitle = `Refinamiento de negocio: ${stakeholderFeedback.slice(0, 45)}`
  } else if (e2eFailed || e2eSimulation) {
    rootCauseCategory = e2eFailed ? 'TECH_DEFECT' : 'BUSINESS_ASSUMPTION'
    failureSummary = e2eFailed
      ? `Fallo en pruebas automatizadas de integración E2E (${state.e2eEvidences?.traceLog?.slice(-1)[0] || 'Aserciones fallidas'})`
      : 'Integración E2E completada como simulación sin confirmación observable en vivo de criterios de negocio.'
    detail = `Trazabilidad E2E: ${(state.e2eEvidences?.traceLog || []).slice(-3).join(' ➔ ') || 'Sin traza'}`
    remedyRecommendation = 'Implementar comprobaciones observables en vivo contra los criterios de aceptación en entorno de ejecución.'
    remedyTitle = 'Remediación de integración E2E y criterios observables'
  } else {
    rootCauseCategory = 'BUSINESS_ASSUMPTION'
    failureSummary = 'La entrega no cumplió las expectativas de negocio validadas en la auditoría formal.'
    detail = 'Se requiere revisión de los casos de uso y criterios de aceptación definidos en Fase 0.'
    remedyRecommendation = 'Revisar y re-especificar los casos de uso para la siguiente iteración de desarrollo.'
    remedyTitle = 'Re-especificación de casos de uso tras auditoría'
  }

  return {
    failureSummary,
    rootCauseCategory,
    detail,
    remedyRecommendation,
    newBacklogItem: {
      id: `BL-REMEDY-${Date.now()}`,
      title: remedyTitle,
      spec: `Remediación basada en evidencias: ${failureSummary}. ${detail}`,
      priority: 1,
      acceptanceCriteria: `Given el fallo identificado [${failureSummary.slice(0, 80)}], When se implemente la corrección, Then debe verificarse con evidencias observables y superar la auditoría de negocio.`,
    },
  }
}

/**
 * Identifica el componente objetivo sobre el que se debe aplicar la remediación
 * analizando el feedback del usuario, las rutas de archivos mencionadas, las pruebas fallidas y la deuda técnica.
 */
export function identifyTargetComponentForRemediation(
  state: SDLCStateType,
  stakeholderFeedback: string,
): string | null {
  const graph = state.componentsGraph || {}
  const compIds = Object.keys(graph)
  if (compIds.length === 0) return null

  const lowerFeedback = (stakeholderFeedback || '').toLowerCase()

  // 1. Si el feedback menciona explícitamente un component ID
  for (const id of compIds) {
    if (lowerFeedback.includes(id.toLowerCase())) {
      return id
    }
  }

  // 2. Si el feedback menciona el nombre del componente
  for (const comp of Object.values(graph)) {
    if (comp.name && lowerFeedback.includes(comp.name.toLowerCase())) {
      return comp.id
    }
  }

  // 3. Si el feedback, la deuda técnica o el Gate de Producción de Fase 4 mencionan una ruta o nombre de archivo de algún componente
  const productionGate = (state.e2eEvidences as any)?.productionReadinessGate
  const gateStageTexts = Array.isArray(productionGate?.stages)
    ? productionGate.stages.map((st: any) => String(st.outputSummary || '').toLowerCase())
    : []
  const gateImplicatedPaths = Array.isArray(productionGate?.implicatedPaths)
    ? productionGate.implicatedPaths.map((p: string) => p.toLowerCase())
    : []
  const allTextsToSearch = [
    lowerFeedback,
    String(state.e2eEvidences?.error || '').toLowerCase(),
    String(productionGate?.diagnosticOutput || '').toLowerCase(),
    ...gateImplicatedPaths,
    ...gateStageTexts,
    ...(state.technicalDebtList || []).map((d) => (d.description || '').toLowerCase()),
    ...(state.e2eEvidences?.traceLog || []).map((t: string) => t.toLowerCase()),
  ].join(' ')

  for (const comp of Object.values(graph)) {
    const specPaths = (state.technicalSpecArtifacts?.[comp.id]?.specJson?.files || []).map((f) => f.path)
    const allFiles = [
      ...(comp.files?.map((f) => f.path) || []),
      ...specPaths,
      ...(comp.fileInventory?.map((f) => f.path) || []),
      ...(comp.targetPaths || []),
      ...(specPaths.length === 0 && comp.targetPath ? [comp.targetPath] : []),
    ].filter(Boolean) as string[]

    for (const f of allFiles) {
      const basename = f.split('/').pop()?.toLowerCase()
      if (
        allTextsToSearch.includes(f.toLowerCase()) ||
        (basename && basename.length > 3 && allTextsToSearch.includes(basename))
      ) {
        return comp.id
      }
    }
  }

  // 4. Si hay algún componente con estado FAILED en graph o en unitEvidences
  const failedUnitId = Object.entries(state.unitEvidences || {}).find(([_, ev]) => ev && !ev.exito)?.[0]
  if (failedUnitId && graph[failedUnitId]) return failedUnitId

  const failedCompId = Object.values(graph).find((c) => c.status === 'FAILED')?.id
  if (failedCompId) return failedCompId

  // 5. Si hay deuda técnica de compilación que especifique componente
  const compDebt = state.technicalDebtList?.find((d) => d.id === 'td-compilation-failure')
  if (compDebt?.componentId && graph[compDebt.componentId]) {
    return compDebt.componentId
  }

  // 6. Por defecto: el componente de interfaz/visual, o el último componente construido en el DAG
  const uiComp = Object.values(graph).find((c) =>
    /\b(ui|view|visual|pwa|frontend|interfaz|client|engine)\b/i.test(`${c.id} ${c.name} ${c.description}`),
  )
  if (uiComp) return uiComp.id

  return compIds[compIds.length - 1]
}

/**
 * NODO 5: Resiliencia Estratégica — RCA & Resolución de Errores (Equivalente a Fase 2 en modo `fix`)
 * - Cuando proviene de fallos técnicos del Informe QA & Build de Fase 3 / Gate de Fase 4:
 *   analiza la causa raíz, diseña la resolución indicando qué arreglar en cada fichero con error
 *   e invoca obligatoriamente `sub_agent` (`mode: "fix"`) + `sub_agent_working` (timeout 30s),
 *   actualizando el grafo/digests y retornando directamente a Fase 3 (QA Tester & Builder).
 * - Cuando proviene de un rechazo puro de requisitos de negocio (sin defecto técnico):
 *   genera el RCA e ítem de backlog y retorna a Fase 1 para re-planificar.
 */
export async function node_phase5_resilience(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  trace('[SDLCGraph] Activando Fase 5 (RCA & Resolución de Errores)...')
  const engram = await getPersistentEngram()

  const derivedRca = deriveRcaFromEvidence(state)
  const qaReport = state.qaBuildReport
  const productionGate = (state.e2eEvidences as any)?.productionReadinessGate
  const productionGateEvidenceMd = formatProductionGateEvidenceForContext(state.e2eEvidences)
  const qaReportEvidenceMd = qaReport?.summaryMarkdown || ''

  const hasFailedComponents = Object.values(state.componentsGraph || {}).some(
    (c) => c.status === 'FAILED',
  )
  const stakeholderFeedback =
    qaReport?.passed === false || productionGate?.passed === false || hasFailedComponents
      ? state.businessApproval?.stakeholderComments?.trim() || ''
      : state.businessApproval?.stakeholderComments?.trim() ||
        messageContentToString([...state.messages].reverse().find((m) => m.role === 'user')?.content).trim() ||
        ''

  const isTechnicalFixMode =
    qaReport?.passed === false ||
    productionGate?.passed === false ||
    derivedRca.rootCauseCategory === 'TECH_DEFECT'

  const initialDefectScope = analyzePhase5DefectsScope({
    state,
    derivedRca,
    stakeholderFeedback,
  })

  const triggerSource:
    | 'PHASE_3_QA_BUILD_FAILURE'
    | 'PHASE_4_PRODUCTION_GATE_FAILURE'
    | 'PHASE_2_3_FAILED_COMPONENTS'
    | 'PHASE_4_STAKEHOLDER_OR_E2E' =
    qaReport?.passed === false
      ? 'PHASE_3_QA_BUILD_FAILURE'
      : productionGate?.passed === false
        ? 'PHASE_4_PRODUCTION_GATE_FAILURE'
        : Object.values(state.componentsGraph || {}).some((c) => c.status === 'FAILED')
          ? 'PHASE_2_3_FAILED_COMPONENTS'
          : 'PHASE_4_STAKEHOLDER_OR_E2E'

  // REGLA DE ORO DEL SDLC:
  // Un diseño cerrado y certificado en Fase 2.1/2.2 es INMUTABLE ante errores de implementación o
  // compilación (Fase 2.3, Fase 3, fallos técnicos de build/imports del Gate de Producción o
  // reportes de build/sintaxis). El ÚNICO motivo legítimo que autoriza a modificar un diseño
  // cerrado es un déficit de cobertura de requisitos de negocio identificado en Fase 4.
  const isPhase4StakeholderRejection =
    Boolean(state.businessApproval && state.businessApproval.approved === false) ||
    (triggerSource === 'PHASE_4_STAKEHOLDER_OR_E2E' && stakeholderFeedback.trim().length > 0)

  const isPhase4BusinessOrE2eOrigin =
    isPhase4StakeholderRejection ||
    (triggerSource === 'PHASE_4_STAKEHOLDER_OR_E2E' &&
      (derivedRca.rootCauseCategory === 'BUSINESS_ASSUMPTION' ||
        derivedRca.rootCauseCategory === 'ARCH_LIMITATION'))

  const isPureBuildOrSyntaxComplaint =
    qaReport?.passed === false ||
    (Boolean(stakeholderFeedback.trim()) &&
      /\b(pnpm\s+build|npm\s+run\s+build|tsc\b|compila|transpila|sintaxis|syntax|typeerror|cannot\s+find\s+module)\b/i.test(
        stakeholderFeedback,
      ) &&
      !/\b(requisito|negocio|funcionalidad|caso\s+de\s+uso|cobertura|criterio|aceptaci[oó]n|arquitectura)\b/i.test(
        stakeholderFeedback,
      ))

  const isDesignChangeAuthorizedFromPhase4 =
    isPhase4BusinessOrE2eOrigin && !isPureBuildOrSyntaxComplaint

  const businessRequirementGap =
    stakeholderFeedback.trim() ||
    (isDesignChangeAuthorizedFromPhase4 ? derivedRca.failureSummary : '')

  const collectMissingApprovedSpecFiles = async (
    componentIds: string[],
  ): Promise<Array<{ componentId: string; filePath: string }>> => {
    const missing: Array<{ componentId: string; filePath: string }> = []
    const seen = new Set<string>()
    for (const cid of componentIds) {
      const specJson = state.technicalSpecArtifacts?.[cid]?.specJson
      if (!specJson?.files?.length) continue
      const comp = state.componentsGraph?.[cid]
      const materializedLower = new Set(
        (comp?.files || [])
          .filter((f) => typeof f.content === 'string' && f.content.trim().length > 0)
          .map((f) => normalizePosixPath(f.path).toLowerCase()),
      )
      const orderedSpecFiles = topologicalSortSpecFiles(specJson.files)
      for (const sf of orderedSpecFiles) {
        const normPath = normalizePosixPath(sf.path)
        const key = normPath.toLowerCase()
        if (!normPath || seen.has(key) || materializedLower.has(key)) continue
        const diskFile = await readWorkspaceFile(normPath).catch(() => null)
        if (diskFile && typeof diskFile.content === 'string' && diskFile.content.trim().length > 0) {
          continue
        }
        seen.add(key)
        missing.push({ componentId: cid, filePath: normPath })
      }
    }
    return missing
  }

  // Solo autoriza remediación de diseño (Fase 2.1 acotada -> Fase 2.2 -> Clean Slate -> Fase 2.3)
  // cuando proviene de Fase 4 por déficit de cobertura de negocio/E2E (no mero fallo de build/sintaxis)
  // y afecta a >= 1 componente existente.
  const shouldPreemptivelyReplanDesignFromPhase4 =
    isDesignChangeAuthorizedFromPhase4 && initialDefectScope.affectedComponentIds.length > 0

  // Si llegase un fallo puramente técnico (código/tests) sin déficit de negocio de Fase 4,
  // JAMÁS se reabre diseño de Fase 2.1: solo se delega reparación de código a Fase 3.
  const shouldPreemptivelyReplanPhase3 =
    !shouldPreemptivelyReplanDesignFromPhase4 &&
    isTechnicalFixMode &&
    (initialDefectScope.affectedFilePaths.length > 0 ||
      initialDefectScope.totalDefectsDetected > 0)

  const isPreemptiveReplanMode =
    shouldPreemptivelyReplanDesignFromPhase4 || shouldPreemptivelyReplanPhase3

  const implicatedPaths = Array.from(
    new Set<string>([
      ...(qaReport?.allImplicatedPaths || []),
      ...(Array.isArray(productionGate?.implicatedPaths) ? productionGate.implicatedPaths : []),
      ...initialDefectScope.affectedFilePaths,
    ]),
  ).filter(Boolean)

  const targetCompId = identifyTargetComponentForRemediation(state, stakeholderFeedback)
  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'RootCause_Analyzer',
  })

  const subagentToolSpecs = getSubAgentToolSpecs()
  const phase5Tools = [...resolvedSkill.tools]
  if (isTechnicalFixMode && !isPreemptiveReplanMode) {
    for (const spec of subagentToolSpecs) {
      if (!phase5Tools.some((t) => t.function.name === spec.function.name)) {
        phase5Tools.push(spec)
      }
    }
  }

  const learnedFromRca = await recordAndPersistLearnedGuardrail({
    sessionId: state.sessionId,
    scopeHint: 'rca',
    componentId: targetCompId || undefined,
    errorText: derivedRca.detail,
    rca: derivedRca,
  })

  const rcaAtlasMarkdown = formatE2eInterfaceAtlasMarkdown({
    digests: state.componentInterfaceDigests || {},
    dagOrder: Object.keys(state.componentsGraph || {}),
    maxTokenBudget: 2400,
  })
  const priorRcaSummary =
    state.rcaHistory && state.rcaHistory.length > 0
      ? `\n\n[HISTORIAL DE RCAs PREVIOS EN ESTA SESIÓN (${state.rcaHistory.length})]\n${state.rcaHistory
          .map((r, i) => `- RCA #${i + 1} [${r.rootCauseCategory}]: ${r.failureSummary} -> ${r.remedyRecommendation}`)
          .join('\n')}`
      : ''

  const nextCycleCount = isTechnicalFixMode ? (state.phase5RcaCycles ?? 0) + 1 : state.phase5RcaCycles ?? 0
  const codingRulesMap = resolveProjectCodingRulesMap(state)
  const defaultCodingRules =
    (state.projects?.[0]?.projectId ? codingRulesMap[state.projects[0].projectId] : undefined) ||
    Object.values(codingRulesMap)[0]
  const defaultProjectRoot =
    state.projects?.length === 1 && state.projects[0].rootDir !== '.' ? state.projects[0].rootDir : undefined

  // Trazabilidad en vivo en disco para la entrada y decisiones de enrutado de Fase 5
  const phase5DebugDirRel = 'doc/fase-5-resiliencia/debug'
  const phase5DebugMdPath = resolveLocalloopDocPath(
    `${phase5DebugDirRel}/remediacion-fase-5.debug.md`,
    defaultProjectRoot,
  )
  const phase5CycleJsonPath = resolveLocalloopDocPath(
    `${phase5DebugDirRel}/fase-5-ciclo-${nextCycleCount}.json`,
    defaultProjectRoot,
  )
  const graphStatusBefore: Record<string, string> = {}
  const statusCountsBefore: Record<string, number> = {}
  for (const [cid, cNode] of Object.entries(state.componentsGraph || {})) {
    graphStatusBefore[cid] = cNode.status
    statusCountsBefore[cNode.status] = (statusCountsBefore[cNode.status] || 0) + 1
  }

  let phase5DebugMdBuffer = ''
  try {
    const existingPhase5Debug = await readWorkspaceFile(phase5DebugMdPath)
    if (existingPhase5Debug?.content?.trim()) {
      phase5DebugMdBuffer = existingPhase5Debug.content.trim()
    }
  } catch {
    phase5DebugMdBuffer = ''
  }
  if (!phase5DebugMdBuffer) {
    phase5DebugMdBuffer = [
      `# Diagnóstico en Vivo Fase 5 — Entrada, RCA y Decisiones de Enrutado`,
      '',
      `- **Límite de ciclos RCA:** ${MAX_PHASE5_RCA_CYCLES}`,
      `- **Umbrales de replanificación:** componentes >= ${PHASE5_REPLAN_COMPONENT_THRESHOLD} · defectos/ficheros >= ${PHASE5_REPLAN_DEFECT_THRESHOLD}`,
    ].join('\n')
  }
  const phase5DebugRecord: Record<string, unknown> = {
    enteredAt: new Date().toISOString(),
    cycleNumber: nextCycleCount,
    previousCycles: state.phase5RcaCycles ?? 0,
    maxCycles: MAX_PHASE5_RCA_CYCLES,
    triggerSource,
    isTechnicalFixMode,
    qaReportPassed: qaReport ? qaReport.passed : null,
    productionGatePassed: productionGate ? productionGate.passed : null,
    hasStakeholderFeedback: stakeholderFeedback.trim().length > 0,
    statusCountsBefore,
    graphStatusBefore,
    derivedRca,
    initialDefectScope: {
      affectedComponentIds: initialDefectScope.affectedComponentIds,
      affectedFilePaths: initialDefectScope.affectedFilePaths,
      totalDefectsDetected: initialDefectScope.totalDefectsDetected,
    },
    initialRoutingGates: {
      isPhase4BusinessOrE2eOrigin,
      isPureBuildOrSyntaxComplaint,
      designChangeAuthorized: isDesignChangeAuthorizedFromPhase4,
      shouldPreemptivelyReplanDesignFromPhase4,
      shouldPreemptivelyReplanPhase3,
      isPreemptiveReplanMode,
    },
  }
  const appendPhase5DebugSection = async (heading: string, lines: string[]): Promise<void> => {
    const timestamp = new Date().toISOString()
    const block = [`\n\n## [Ciclo #${nextCycleCount}] ${heading} (${timestamp})`, '', ...lines].join('\n')
    phase5DebugMdBuffer = `${phase5DebugMdBuffer}${block}`
    try {
      await writeWorkspaceFileDirect(phase5DebugMdPath, `${phase5DebugMdBuffer}\n`)
    } catch {
      // Debug dump must never block execution
    }
    try {
      await writeWorkspaceFileDirect(phase5CycleJsonPath, JSON.stringify(phase5DebugRecord, null, 2))
    } catch {
      // Debug dump must never block execution
    }
  }

  await appendPhase5DebugSection(`Entrada a Fase 5 — Origen: ${triggerSource}`, [
    `- **Motivo de entrada (\`triggerSource\`):** \`${triggerSource}\``,
    `- **Ciclo RCA:** ${state.phase5RcaCycles ?? 0} -> **#${nextCycleCount}/${MAX_PHASE5_RCA_CYCLES}**`,
    `- **Estado del grafo al entrar:** ${Object.entries(statusCountsBefore).map(([st, n]) => `\`${st}\`=${n}`).join(' · ') || 'vacío'}`,
    ...Object.entries(state.componentsGraph || {}).map(
      ([cid, cNode]) =>
        `  - \`${cid}\`: \`${cNode.status}\` · ficheros=${cNode.files?.length ?? 0} · specJsonEnEstado=${Boolean(state.technicalSpecArtifacts?.[cid]?.specJson?.files?.length) ? 'sí' : 'no'}`,
    ),
    `- **Evaluación de compuertas iniciales (Inmutabilidad de Diseño):**`,
    `  - \`isPhase4BusinessOrE2eOrigin\`: \`${isPhase4BusinessOrE2eOrigin}\` (único motivo autorizado para modificar diseño cerrado)`,
    `  - \`isTechnicalFixMode\`: \`${isTechnicalFixMode}\``,
    `  - \`qaReport?.passed\`: \`${qaReport ? String(qaReport.passed) : 'null'}\``,
    `  - \`productionGate?.passed\`: \`${productionGate ? String(productionGate.passed) : 'null'}\``,
    `  - \`stakeholderFeedback\`: \`${stakeholderFeedback.trim().length > 0 ? 'presente' : 'vacío'}\``,
    `  - \`shouldPreemptivelyReplanDesignFromPhase4\`: \`${shouldPreemptivelyReplanDesignFromPhase4}\``,
    `  - \`shouldPreemptivelyReplanPhase3\`: \`${shouldPreemptivelyReplanPhase3}\``,
    `- **Diagnóstico derivado (\`derivedRca\`):** [${derivedRca.rootCauseCategory}] ${derivedRca.failureSummary}`,
    `- **Componentes afectados (${initialDefectScope.affectedComponentIds.length}):** ${initialDefectScope.affectedComponentIds.length > 0 ? initialDefectScope.affectedComponentIds.map((c) => `\`${c}\``).join(', ') : 'ninguno'}`,
    `- **Ficheros implicados (${implicatedPaths.length}):** ${implicatedPaths.length > 0 ? implicatedPaths.map((p) => `\`${p}\``).join(', ') : 'ninguno'}`,
    `- **Snapshot JSON del ciclo:** \`${phase5CycleJsonPath}\``,
  ])

  const fallbackResilience = () => ({
    content:
      `### 🔄 Fase 5: RCA & Resolución de Errores${isTechnicalFixMode ? ` (Ciclo #${nextCycleCount})` : ''}\n\n` +
      `* **Diagnóstico RCA Derivado:** ${derivedRca.failureSummary}\n` +
      `* **Causa Raíz:** \`${derivedRca.rootCauseCategory}\` — ${derivedRca.detail}\n` +
      `* **Plan de Resolución:** ${derivedRca.remedyRecommendation}\n` +
      (implicatedPaths.length > 0
        ? `* **Ficheros con error identificados:** ${implicatedPaths.map((p) => `\`${p}\``).join(', ')}\n`
        : '') +
      `\n> 🔁 **Siguiente paso:** ${
        isTechnicalFixMode
          ? 'Tras aplicar las correcciones mediante `sub_agent` (modo `fix`), se retorna a **Fase 3 (QA Tester & Builder)** para revalidar el build y todas las pruebas unitarias.'
          : 'El ciclo retorna a Fase 1 para re-planificar el alcance de negocio.'
      }`,
    thought: `Analizando causa raíz y diseñando resolución de errores (ciclo #${nextCycleCount})...`,
  })

  const phase5Assembled = assemblePhaseContext({
    state,
    sdlcPhase: '5_STRATEGIC_RESILIENCE',
    roleId: 'RootCause_Analyzer',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: isPreemptiveReplanMode
      ? shouldPreemptivelyReplanDesignFromPhase4
        ? `MODO FASE 5 RCA DE COBERTURA DE NEGOCIO (FASE 4 -> NUEVA LÍNEA BASE FASE 2.1/2.2 -> CLEAN SLATE -> FASE 2.3):
1. En Fase 4 se ha identificado que no se ha proporcionado cobertura completa a un requisito de negocio en ${initialDefectScope.affectedComponentIds.length} componente(s): ${initialDefectScope.affectedComponentIds.join(', ')}.
2. Analiza y especifica de forma explícita y estructurada:
   - Qué requisito de negocio no quedó cubierto.
   - Para CADA componente afectado: qué capacidad o comportamiento debe proporcionar y cómo debe integrarse con el resto del proyecto.
3. El orquestador planificará automáticamente una remediación acotada de diseño (Fase 2.1 acotada -> Fase 2.2 para certificar el encaje global y sellar una nueva línea base de diseño), purgará todo el código previo de los componentes afectados (*clean slate*) y los recodificará desde cero en Fase 2.3.
4. NO pegues bloques de código fuente en la conversación.`
        : `MODO FASE 5 REPARACIÓN DE CÓDIGO SIN TOCAR DISEÑO (FASE 3):
1. El diseño certificado de Fase 2.1/2.2 es INMUTABLE ante errores de implementación/compilación.
2. El orquestador delegará la lista de ficheros con defectos a Fase 3 para reparar el código contra el contrato \`.spec.json\` congelado.
3. Redacta un diagnóstico RCA claro indicando, por cada fichero implicado, qué corrección de código requiere para cumplir el diseño cerrado.
4. NO pegues bloques de código fuente en la conversación.`
      : `Tu función es analizar el déficit de cobertura de requisitos de negocio reportado en Fase 4: determina exactamente qué componentes del proyecto están afectados (o si se requiere re-planificación en Fase 1), qué debe proporcionar cada uno y cómo, para plantear la nueva línea base de diseño. NO pegues bloques de código fuente.`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: phase5Tools.map((t) => t.function.name),
    componentId: targetCompId || undefined,
    engramSliceMarkdown: `${rcaAtlasMarkdown}${priorRcaSummary}`.trim(),
    ephemeralTaskPrompt: `Evidencias existentes:
- Resumen de fallo derivado: ${derivedRca.failureSummary}
- Categoría causa raíz: ${derivedRca.rootCauseCategory}
- Detalle de evidencia: ${derivedRca.detail}
- Acción correctiva propuesta: ${derivedRca.remedyRecommendation}
- Componentes afectados detectados (${initialDefectScope.affectedComponentIds.length}): ${initialDefectScope.affectedComponentIds.length > 0 ? initialDefectScope.affectedComponentIds.join(', ') : '(analizar salida abajo)'}
- Ficheros implicados detectados (${implicatedPaths.length}): ${implicatedPaths.length > 0 ? implicatedPaths.join(', ') : '(analizar salida completa abajo)'}
${qaReportEvidenceMd ? `\n[INFORME QA TESTER & BUILD — FASE 3]\n${qaReportEvidenceMd}\n` : ''}${productionGateEvidenceMd ? `\n${productionGateEvidenceMd}\n` : ''}
${
  isPreemptiveReplanMode
    ? `Redacta el diagnóstico RCA y el plan concreto indicando qué componentes están afectados, qué deben proporcionar y cómo (${shouldPreemptivelyReplanDesignFromPhase4 ? 'remediación acotada Fase 2.1 → Fase 2.2 nueva línea base → Clean Slate → Fase 2.3' : 'reparación de código en Fase 3 contra diseño cerrado'}).`
    : `Redacta el informe formal de RCA en Markdown determinando qué componentes están afectados, qué deben proporcionar y cómo para cubrir el requisito de negocio (o si exige volver a Fase 1).`
}`,
  })

  const llmResilience = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: isPreemptiveReplanMode
      ? `Fase 5: RCA & Replanificación de Remediación (Ciclo #${nextCycleCount})`
      : isTechnicalFixMode
        ? `Fase 5: RCA & Resolución de Errores (Ciclo #${nextCycleCount})`
        : `Fase 5: Análisis de Causa Raíz (RCA) — [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '5_STRATEGIC_RESILIENCE',
    roleId: 'RootCause_Analyzer',
    modelProfile: 'primary',
    projectRootDir: defaultProjectRoot,
    assembledContext: phase5Assembled,
    systemPrompt: phase5Assembled.systemPrompt,
    userPrompt: phase5Assembled.userPrompt,
    tools: phase5Tools,
    maxToolIterations: isPreemptiveReplanMode ? 3 : 8,
    unlimitedSubagentIterations: isTechnicalFixMode && !isPreemptiveReplanMode,
    requireSubagentExecution: isTechnicalFixMode && !isPreemptiveReplanMode,
    subagentEnrichment:
      isTechnicalFixMode && !isPreemptiveReplanMode
        ? {
            sessionId: state.sessionId,
            projectRootDir: defaultProjectRoot,
            sourceDir:
              state.projects?.length === 1 && state.projects[0]?.sourceDirectory
                ? `${defaultProjectRoot ? `${defaultProjectRoot}/` : ''}${state.projects[0].sourceDirectory}`.replace(/\/+/g, '/')
                : undefined,
            testDir:
              state.projects?.length === 1 && state.projects[0]?.testDirectory
                ? `${defaultProjectRoot ? `${defaultProjectRoot}/` : ''}${state.projects[0].testDirectory}`.replace(/\/+/g, '/')
                : undefined,
            knownProjectRoots: (state.projects || []).map((p) => p.rootDir).filter(Boolean),
            codingRules: defaultCodingRules,
            learnedGuardrails: [
              ...(state.learnedGuardrails || []),
              ...(learnedFromRca ? [learnedFromRca] : []),
            ],
            persistedFileTaskSpecs: state.fileTaskSpecsByPath,
            projectFiles: Object.values(state.componentsGraph || {}).flatMap((c) => c.files || []),
            defaultMode: 'fix',
          }
        : undefined,
    defaultFallback: fallbackResilience,
  })

  // Sincronizar los ficheros corregidos por `sub_agent` en `componentsGraph` y refrescar sus digests de interfaz
  const fixedFiles: GeneratedComponentFile[] = llmResilience.subagentFiles || []
  const updatedGraph = { ...state.componentsGraph }
  const updatedDigests: Record<string, ComponentInterfaceDigest> = {
    ...(state.componentInterfaceDigests || {}),
  }

  if (fixedFiles.length > 0) {
    const touchedCompIds = new Set<string>()
    for (const fixedFile of fixedFiles) {
      let matchedOwner = false
      for (const [cid, cNode] of Object.entries(updatedGraph)) {
        const existingFiles = cNode.files || []
        const idx = existingFiles.findIndex((f) => f.path === fixedFile.path)
        if (idx >= 0) {
          const nextFiles = [...existingFiles]
          nextFiles[idx] = fixedFile
          updatedGraph[cid] = { ...cNode, files: nextFiles, status: 'VERIFIED' }
          touchedCompIds.add(cid)
          matchedOwner = true
          break
        }
        if (cNode.targetPath === fixedFile.path || cNode.targetPaths?.includes(fixedFile.path)) {
          updatedGraph[cid] = {
            ...cNode,
            files: [...existingFiles, fixedFile],
            status: 'VERIFIED',
          }
          touchedCompIds.add(cid)
          matchedOwner = true
          break
        }
      }
      if (!matchedOwner && targetCompId && updatedGraph[targetCompId]) {
        const owner = updatedGraph[targetCompId]
        updatedGraph[targetCompId] = {
          ...owner,
          files: [...(owner.files || []), fixedFile],
          targetPaths: Array.from(new Set([...(owner.targetPaths || []), fixedFile.path])),
          status: 'VERIFIED',
        }
        touchedCompIds.add(targetCompId)
      }
    }

    for (const cid of touchedCompIds) {
      const cNode = updatedGraph[cid]
      if (cNode) {
        updatedDigests[cid] = extractComponentInterfaceDigest({
          component: cNode,
          approvedDesign: state.technicalDesigns?.[cid]?.[0],
        })
      }
    }
  }

  // Re-evaluar el alcance de defectos incorporando lo diagnosticado por el LLM en Fase 5
  const postDefectScope = analyzePhase5DefectsScope({
    state,
    derivedRca,
    stakeholderFeedback,
    llmDiagnosisText: llmResilience.usedFallback ? undefined : llmResilience.content,
  })
  const llmDiagnosisExcerpt = llmResilience.usedFallback ? undefined : llmResilience.content.trim()

  let phase5RemediationPlan: Phase5RemediationPlan | null = null
  let pendingManualHitlFromPhase5: PendingManualResolutionHitl | null = null

  const fixedPathsLower = new Set(fixedFiles.map((f) => normalizePosixPath(f.path).toLowerCase()))
  const missingApprovedSpecFiles = await collectMissingApprovedSpecFiles(
    postDefectScope.affectedComponentIds,
  )
  const remainingFileDefects: Record<string, string[]> = {}
  for (const miss of missingApprovedSpecFiles) {
    if (fixedPathsLower.has(miss.filePath.toLowerCase())) continue
    const existingErrs = postDefectScope.fileDefectsByPath[miss.filePath] || []
    remainingFileDefects[miss.filePath] = Array.from(
      new Set([
        `Fichero declarado en el contrato aprobado (.spec.json) de "${miss.componentId}" aún no materializado en disco; generarlo cumpliendo íntegramente el contrato.`,
        ...existingErrs,
      ]),
    )
  }
  for (const [fp, errs] of Object.entries(postDefectScope.fileDefectsByPath)) {
    if (!fixedPathsLower.has(normalizePosixPath(fp).toLowerCase())) {
      remainingFileDefects[fp] = Array.from(new Set([...(remainingFileDefects[fp] || []), ...errs]))
    }
  }
  const remainingAffectedFiles = Object.keys(remainingFileDefects)

  // DECISIÓN DE ENRUTADO DE FASE 5 (INMUTABILIDAD DE DISEÑO):
  // 1. ÚNICO motivo autorizado para reabrir Fase 2.1/2.2: déficit de cobertura de negocio / E2E
  //    identificado en Fase 4 (no un mero error de build/sintaxis) que afecta a >= 1 componente existente del DAG.
  //    -> Fase 2.1 acotada -> Fase 2.2 (nueva línea base certificada + Clean Slate) -> Fase 2.3 recodificación limpia -> Fase 3.
  if (isDesignChangeAuthorizedFromPhase4 && postDefectScope.affectedComponentIds.length > 0 && fixedFiles.length === 0) {
    phase5RemediationPlan = buildPhase5RemediationPlan({
      state,
      scope: {
        ...postDefectScope,
        affectedFilePaths:
          remainingAffectedFiles.length > 0 ? remainingAffectedFiles : postDefectScope.affectedFilePaths,
        fileDefectsByPath:
          Object.keys(remainingFileDefects).length > 0
            ? remainingFileDefects
            : postDefectScope.fileDefectsByPath,
      },
      strategy: 'replan_phase2_then_phase3',
      cycleNumber: nextCycleCount,
      reason: `Déficit de cobertura de requisito de negocio detectado en Fase 4 sobre ${postDefectScope.affectedComponentIds.length} componente(s) (${postDefectScope.affectedComponentIds.join(', ')}). Planificando nueva línea base de diseño (Fase 2.1 acotada -> Fase 2.2 certificación global -> Clean Slate en disco -> Fase 2.3 recodificación limpia completa).`,
      derivedRca,
      llmDiagnosisExcerpt,
      businessRequirementGap,
      requiresCleanSlateRebuild: true,
    })
    for (const cid of postDefectScope.affectedComponentIds) {
      const cNode = updatedGraph[cid]
      if (cNode) {
        updatedGraph[cid] = { ...cNode, status: 'READY' }
      }
    }
    trace('[SDLCGraph] Fase 5 autorizó nueva línea base de diseño acotada por déficit de negocio (Fase 4 -> 2.1 -> 2.2 -> Clean Slate -> 2.3)', {
      affectedComponentIds: postDefectScope.affectedComponentIds,
      businessRequirementGap,
    })
  } else if (isDesignChangeAuthorizedFromPhase4 && postDefectScope.affectedComponentIds.length === 0 && fixedFiles.length === 0) {
    // Cambio macro de negocio/alcance sin mapeo a componentes existentes -> Fase 1
    phase5RemediationPlan = buildPhase5RemediationPlan({
      state,
      scope: postDefectScope,
      strategy: 'replan_phase1_business',
      cycleNumber: nextCycleCount,
      reason: `Requisito de negocio de Fase 4 requiere re-planificación macro de arquitectura/componentes en Fase 1.`,
      derivedRca,
      llmDiagnosisExcerpt,
      businessRequirementGap,
      requiresCleanSlateRebuild: false,
    })
  } else if (isTechnicalFixMode) {
    // Fallback defensivo si Fase 5 fuese invocada por un fallo puramente técnico (no negocio Fase 4):
    // NUNCA reabre Fase 2.1 ni muta diseño cerrado. Solo delega reparación de código a Fase 3 o escala a HITL manual.
    if (remainingAffectedFiles.length > 0) {
      const remainingScope: Phase5DefectScopeAnalysis = {
        ...postDefectScope,
        affectedFilePaths: remainingAffectedFiles,
        fileDefectsByPath: remainingFileDefects,
      }
      phase5RemediationPlan = buildPhase5RemediationPlan({
        state,
        scope: remainingScope,
        strategy: 'direct_phase3_subagent_repair',
        cycleNumber: nextCycleCount,
        reason: `Fallo técnico sin déficit de negocio de Fase 4: el diseño certificado (.spec.json) es INMUTABLE. Delegando reparación estricta de código sobre ${remainingAffectedFiles.length} fichero(s) a Fase 3.`,
        derivedRca,
        llmDiagnosisExcerpt,
        requiresCleanSlateRebuild: false,
      })
    } else if (fixedFiles.length === 0) {
      pendingManualHitlFromPhase5 = {
        reason: `No se aislaron ficheros reparables ni existe déficit de negocio de Fase 4 que autorice cambiar el diseño cerrado. Se requiere intervención manual.`,
        cyclesExhausted: nextCycleCount,
        maxCycles: MAX_PHASE5_RCA_CYCLES,
        reportSummary: (llmDiagnosisExcerpt || derivedRca.detail).slice(0, 2400),
        implicatedPaths,
        errors: [derivedRca.failureSummary],
        createdAt: new Date().toISOString(),
        sourcePhase: '5_STRATEGIC_RESILIENCE',
      }
    }
  }

  const allUpdatedComponents = Object.values(updatedGraph)
  const isDesignReplanActive = phase5RemediationPlan?.strategy === 'replan_phase2_then_phase3'
  const isPhase1ReplanActive = phase5RemediationPlan?.strategy === 'replan_phase1_business'
  const nextTechnicalPhase: SDLCStateType['currentPhase'] = pendingManualHitlFromPhase5
    ? '4_E2E_BUSINESS_AUDIT'
    : isDesignReplanActive
      ? '2_TECHNICAL_DESIGN_GATE'
      : isPhase1ReplanActive || !isTechnicalFixMode
        ? '1_STRATEGY_AND_PLAN'
        : '3_COMPONENT_CONSTRUCTION'
  const nextTechnicalSkill = pendingManualHitlFromPhase5
    ? 'BusinessOutcome_Auditor'
    : isDesignReplanActive
      ? 'ComponentTechnical_Designer'
      : nextTechnicalPhase === '3_COMPONENT_CONSTRUCTION'
        ? 'QA_Tester_Builder'
        : 'GovernanceProject_Planner'

  const graphStatusChanges: string[] = []
  for (const [cid, cNode] of Object.entries(updatedGraph)) {
    const prevSt = graphStatusBefore[cid]
    if (prevSt && prevSt !== cNode.status) {
      graphStatusChanges.push(`\`${cid}\`: \`${prevSt}\` -> \`${cNode.status}\``)
    }
  }
  const chosenStrategyLabel = pendingManualHitlFromPhase5
    ? 'manual_hitl'
    : phase5RemediationPlan?.strategy
      ? phase5RemediationPlan.strategy
      : isTechnicalFixMode
        ? 'direct_phase5_fix'
        : 'replan_phase1_business'
  const expectedGraphNextNode = pendingManualHitlFromPhase5
    ? 'phase4_manual_resolution_hitl'
    : nextTechnicalPhase === '2_TECHNICAL_DESIGN_GATE'
      ? 'component_scheduler (Fase 2.1 acotada -> 2.2 nueva línea base -> Clean Slate -> 2.3)'
      : nextTechnicalPhase === '3_COMPONENT_CONSTRUCTION'
        ? 'phase3_qa_builder'
        : 'phase1_strategy_and_plan'

  phase5DebugRecord.decidedAt = new Date().toISOString()
  phase5DebugRecord.postRoutingGates = {
    isPhase4BusinessOrE2eOrigin,
    designChangeAuthorized: isDesignReplanActive,
    fixedFilesCount: fixedFiles.length,
    missingApprovedSpecFiles,
    remainingAffectedFiles,
    affectedComponentIds: postDefectScope.affectedComponentIds,
  }
  phase5DebugRecord.decision = {
    strategy: chosenStrategyLabel,
    reason: phase5RemediationPlan?.reason || pendingManualHitlFromPhase5?.reason || derivedRca.remedyRecommendation,
    businessRequirementGap: businessRequirementGap || undefined,
    nextTechnicalPhase,
    expectedGraphNextNode,
    graphStatusChanges,
  }

  await appendPhase5DebugSection(`Decisión y Enrutado — Estrategia: \`${chosenStrategyLabel}\``, [
    `- **Estrategia decidida:** \`${chosenStrategyLabel}\``,
    `- **Autorización cambio de diseño (solo Fase 4 negocio):** \`${isDesignReplanActive}\``,
    ...(businessRequirementGap ? [`- **Requisito de negocio no cubierto:** ${businessRequirementGap}`] : []),
    `- **Siguiente fase / nodo del grafo:** \`${nextTechnicalPhase}\` -> \`${expectedGraphNextNode}\``,
    `- **Ficheros del \`.spec.json\` ausentes en disco (${missingApprovedSpecFiles.length}):** ${missingApprovedSpecFiles.length > 0 ? missingApprovedSpecFiles.map((m) => `\`${m.filePath}\``).join(', ') : 'ninguno'}`,
    `- **Ficheros reparados dentro de Fase 5:** ${fixedFiles.length}`,
    `- **Cambios de estado en \`componentsGraph\`:** ${graphStatusChanges.length > 0 ? graphStatusChanges.join(' · ') : 'ninguno'}`,
    `- **Motivo de la decisión:** ${phase5RemediationPlan?.reason || pendingManualHitlFromPhase5?.reason || derivedRca.remedyRecommendation}`,
  ])

  const hasUnimplementedComponents =
    isDesignReplanActive &&
    allUpdatedComponents.length > 0 &&
    allUpdatedComponents.some((c) => c.status !== 'VERIFIED')

  const fixSummaryLines = llmResilience.subagentSummaryLines || []
  const fixSummaryBlock =
    fixSummaryLines.length > 0
      ? `\n\n---\n### 🛠️ Correcciones Aplicadas (Sub-Agentes)\n${fixSummaryLines.map((l) => `- ${l}`).join('\n')}`
      : ''
  const replanSummaryBlock = phase5RemediationPlan
    ? `\n\n---\n### 🔁 Replanificación Automática de Remediación\n` +
      `- **Estrategia:** \`${
        phase5RemediationPlan.strategy === 'replan_phase2_then_phase3'
          ? 'Fase 2 (orden DAG, modo fix) → Fase 3 (QA + auto-reparación)'
          : phase5RemediationPlan.strategy === 'direct_phase2_3_rebuild'
            ? 'Fase 2.3 directa (DESIGN_APPROVED sin reabrir Fase 2.1/2.2)'
            : 'Fase 3 (oleada determinista de sub-agentes por fichero + bucle iterativo)'
      }\`\n` +
      `- **Motivo:** ${phase5RemediationPlan.reason}\n` +
      (phase5RemediationPlan.affectedComponentIds.length > 0
        ? `- **Componentes planificados:** ${phase5RemediationPlan.affectedComponentIds.map((c) => `\`${c}\``).join(', ')}\n`
        : '') +
      (phase5RemediationPlan.affectedFilePaths.length > 0
        ? `- **Ficheros objetivo:** ${phase5RemediationPlan.affectedFilePaths.map((p) => `\`${p}\``).join(', ')}\n`
        : '')
    : ''

  const resilienceMsg = {
    role: 'assistant' as const,
    content: `${llmResilience.content}${fixSummaryBlock}${replanSummaryBlock}`,
    thought: llmResilience.thought,
  }

  await engram.save({
    title: 'Informe de Análisis de Causa Raíz y Resolución (RCA)',
    type: 'strategic_resilience',
    project: 'localloop',
    tags: ['strategic_resilience', 'rca_findings', 'backlog'],
    records: [
      {
        title: 'rca_diagnosis',
        content: JSON.stringify(
          { ...derivedRca, cycle: nextCycleCount, fixedFiles: fixedFiles.map((f) => f.path) },
          null,
          2,
        ),
      },
    ],
  })

  const updatedBacklog = [
    ...(state.projectPlan?.backlog || []),
    {
      id: derivedRca.newBacklogItem!.id,
      title: derivedRca.newBacklogItem!.title,
      priority: derivedRca.newBacklogItem!.priority,
      status: isTechnicalFixMode ? 'FIXED_PENDING_QA' : 'PLANNED_REMEDY',
    },
  ]

  const progressEvent: ProjectProgressEvent = {
    id: `EV-RESILIENCE-${Date.now()}`,
    timestamp: new Date().toISOString(),
    type: 'BACKLOG_UPDATED',
    evidenceSummary: isTechnicalFixMode
      ? hasUnimplementedComponents
        ? `Fase 5 RCA (ciclo #${nextCycleCount}): corregidos ${fixedFiles.length} fichero(s); retornando a Fase 2 para completar los componentes pendientes antes de Fase 3.`
        : `Fase 5 RCA (ciclo #${nextCycleCount}): corregidos ${fixedFiles.length} fichero(s); retornando a Fase 3 QA & Builder.`
      : `Nueva historia de remediación agregada al backlog tras RCA: ${derivedRca.newBacklogItem!.title}`,
  }

  await emitSDLCProgress(
    state.sessionId,
    resilienceMsg,
    isTechnicalFixMode
      ? hasUnimplementedComponents
        ? `Fase 5 RCA (ciclo #${nextCycleCount}): retornando a Fase 2 para implementar componentes pendientes...`
        : `Fase 5 RCA (ciclo #${nextCycleCount}): ${fixedFiles.length} fichero(s) corregido(s), revalidando en Fase 3...`
      : 'Ejecutando bucle de resiliencia RCA hacia Fase 1...',
    '5_STRATEGIC_RESILIENCE',
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '5_STRATEGIC_RESILIENCE',
        artifactTitle: `RCA & Resolución de Errores — Ciclo #${nextCycleCount}`,
        artifactType: 'strategic_resilience',
        payload: {
          rcaDiagnosis: derivedRca,
          cycleNumber: nextCycleCount,
          fixedFiles: fixedFiles.map((f) => f.path),
          newBacklogItem: derivedRca.newBacklogItem,
        },
        tags: ['resilience', 'rca', derivedRca.rootCauseCategory.toLowerCase()],
      })
    } catch {
      // ignore
    }
  }

  return {
    rcaDiagnosis: derivedRca,
    rcaHistory: [derivedRca],
    phase5RcaCycles: nextCycleCount,
    phase5RemediationPlan,
    ...(learnedFromRca ? { learnedGuardrails: [learnedFromRca] } : {}),
    projectPlan: {
      milestones: state.projectPlan?.milestones || [],
      backlog: updatedBacklog,
    },
    componentsGraph: updatedGraph,
    componentInterfaceDigests: updatedDigests,
    qaBuildReport: null,
    businessApproval: null,
    e2eEvidences: null,
    pendingManualResolutionHitl: pendingManualHitlFromPhase5,
    progressEvents: [...(state.progressEvents || []), progressEvent],
    phaseEphemeralContext: {},
    messages: [...state.messages, resilienceMsg],
    currentPhase: nextTechnicalPhase,
    ...(hasUnimplementedComponents
      ? {
          phase2CoordinationPending: false,
          phase2DesignApproved: phase5RemediationPlan?.strategy === 'direct_phase2_3_rebuild',
        }
      : {}),
    activeComponentId: null,
    activeSkill: nextTechnicalSkill,
  }
}
