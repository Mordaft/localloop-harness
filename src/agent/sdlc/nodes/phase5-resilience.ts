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
import {
  getSubAgentToolSpecs,
  hasSubagentRunnerOverride,
} from '../execution/subagent-file-worker'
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
}): Phase5RemediationPlan {
  const { state, scope, strategy, cycleNumber, reason, derivedRca, llmDiagnosisExcerpt } = params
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

    const preferFixMode = Boolean(
      (comp?.files && comp.files.length > 0) ||
        targetFiles.some((fp) => Boolean(state.fileTaskSpecsByPath?.[fp])),
    )

    componentTasks[cid] = {
      componentId: cid,
      targetFiles,
      defectsSummary: perFileLines || derivedRca.failureSummary,
      remediationInstructions:
        `Plan de remediación Fase 5 (Ciclo #${cycleNumber}) para componente \`${cid}\`:\n` +
        `Causa raíz: ${derivedRca.failureSummary}\n` +
        `Acción recomendada: ${derivedRca.remedyRecommendation}\n` +
        `Ficheros y defectos asignados:\n${perFileLines || `- ${derivedRca.detail}`}\n` +
        (llmDiagnosisExcerpt ? `\n[DIAGNÓSTICO RCA FASE 5]\n${llmDiagnosisExcerpt.slice(0, 1200)}\n` : '') +
        `OBLIGATORIO: corrige todos los ficheros implicados usando \`sub_agent\` en modo \`fix\` preservando los contratos originales y todos los símbolos consumidos por otros componentes.`,
      preferFixMode,
    }
  }

  return {
    cycleNumber,
    strategy,
    reason,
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

  const evaluateDirectPhase23RebuildBypass = (
    scope: Phase5DefectScopeAnalysis,
  ): { allowed: boolean; reasons: string[] } => {
    const reasons: string[] = []
    if (!isTechnicalFixMode) reasons.push('isTechnicalFixMode=false')
    if (triggerSource !== 'PHASE_2_3_FAILED_COMPONENTS') {
      reasons.push(`triggerSource=${triggerSource} (no proviene de Fase 2.3)`)
    }
    if (qaReport?.passed === false) reasons.push('qaReport.passed=false (fallo de Fase 3)')
    if (productionGate?.passed === false) reasons.push('productionGate.passed=false (fallo de Fase 4)')
    if (stakeholderFeedback.trim().length > 0) reasons.push('stakeholderFeedback presente')
    // En Ciclo #1 reconstruimos/reparamos directamente en Fase 2.3 sin reabrir Fase 2.1/2.2
    // si todos los componentes FAILED ya cuentan con `.spec.json` aprobado. En Ciclo #2+ sí
    // escalamos a Fase 2.1/2.2 (`replan_phase2_then_phase3`).
    if ((state.phase5RcaCycles ?? 0) > 0) {
      reasons.push(`phase5RcaCycles=${state.phase5RcaCycles} (> 0, escalado Ciclo #2+)`)
    }
    if (scope.affectedComponentIds.length === 0) reasons.push('affectedComponentIds vacío')
    const missingSpecComps = scope.affectedComponentIds.filter(
      (cid) => !state.technicalSpecArtifacts?.[cid]?.specJson?.files?.length,
    )
    if (missingSpecComps.length > 0) {
      reasons.push(`sin .spec.json aprobado en estado: [${missingSpecComps.join(', ')}]`)
    }
    return { allowed: reasons.length === 0, reasons }
  }

  const evaluateCodeOnlyPhase3Bypass = (
    scope: Phase5DefectScopeAnalysis,
  ): { allowed: boolean; reasons: string[] } => {
    const reasons: string[] = []
    if (!isTechnicalFixMode) reasons.push('isTechnicalFixMode=false')
    if (qaReport?.passed !== false) {
      reasons.push(
        `qaReport?.passed=${qaReport ? String(qaReport.passed) : 'null (no proviene de Fase 3 QA)'}`,
      )
    }
    if (productionGate?.passed === false) reasons.push('productionGate.passed=false (fallo de Fase 4)')
    if (stakeholderFeedback.trim().length > 0) reasons.push('stakeholderFeedback presente')
    // En Ciclo #1 reparamos código directamente sin reabrir Fase 2.1/2.2 si todos los
    // componentes afectados ya cuentan con su contrato `.spec.json` aprobado. Si tras esa
    // oleada directa persiste un fallo multi-componente (Ciclo #2+), escalamos a Fase 2.
    if ((state.phase5RcaCycles ?? 0) > 0) {
      reasons.push(`phase5RcaCycles=${state.phase5RcaCycles} (> 0, escalado Ciclo #2+)`)
    }
    if (scope.affectedComponentIds.length === 0) reasons.push('affectedComponentIds vacío')
    const missingSpecComps = scope.affectedComponentIds.filter(
      (cid) => !state.technicalSpecArtifacts?.[cid]?.specJson?.files?.length,
    )
    if (missingSpecComps.length > 0) {
      reasons.push(`sin .spec.json aprobado en estado: [${missingSpecComps.join(', ')}]`)
    }
    return { allowed: reasons.length === 0, reasons }
  }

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

  const initialPhase23BypassEval = evaluateDirectPhase23RebuildBypass(initialDefectScope)
  const initialDirectPhase23Rebuild = initialPhase23BypassEval.allowed
  const initialBypassEval = evaluateCodeOnlyPhase3Bypass(initialDefectScope)
  const initialCodeOnlyPhase3WithApprovedSpecs = initialBypassEval.allowed

  const shouldPreemptivelyReplanMultiComponent =
    isTechnicalFixMode &&
    !initialDirectPhase23Rebuild &&
    !initialCodeOnlyPhase3WithApprovedSpecs &&
    initialDefectScope.affectedComponentIds.length >= PHASE5_REPLAN_COMPONENT_THRESHOLD
  const shouldPreemptivelyReplanPhase3 =
    isTechnicalFixMode &&
    !initialDirectPhase23Rebuild &&
    !shouldPreemptivelyReplanMultiComponent &&
    (initialCodeOnlyPhase3WithApprovedSpecs ||
      initialDefectScope.affectedFilePaths.length >= PHASE5_REPLAN_DEFECT_THRESHOLD ||
      initialDefectScope.totalDefectsDetected >= PHASE5_REPLAN_DEFECT_THRESHOLD)
  const isPreemptiveReplanMode =
    initialDirectPhase23Rebuild ||
    shouldPreemptivelyReplanMultiComponent ||
    shouldPreemptivelyReplanPhase3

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
      directPhase23RebuildAllowed: initialPhase23BypassEval.allowed,
      directPhase23RebuildBlockReasons: initialPhase23BypassEval.reasons,
      codeOnlyPhase3BypassAllowed: initialBypassEval.allowed,
      codeOnlyPhase3BypassBlockReasons: initialBypassEval.reasons,
      shouldPreemptivelyReplanMultiComponent,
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
    `- **Evaluación de compuertas iniciales:**`,
    `  - \`isTechnicalFixMode\`: \`${isTechnicalFixMode}\``,
    `  - \`qaReport?.passed\`: \`${qaReport ? String(qaReport.passed) : 'null'}\``,
    `  - \`productionGate?.passed\`: \`${productionGate ? String(productionGate.passed) : 'null'}\``,
    `  - \`stakeholderFeedback\`: \`${stakeholderFeedback.trim().length > 0 ? 'presente' : 'vacío'}\``,
    `  - \`evaluateDirectPhase23RebuildBypass\`: \`${initialPhase23BypassEval.allowed}\`${initialPhase23BypassEval.reasons.length > 0 ? ` — bloqueado por: ${initialPhase23BypassEval.reasons.join(' ; ')}` : ''}`,
    `  - \`isCodeOnlyPhase3FailureWithApprovedSpecs\`: \`${initialBypassEval.allowed}\`${initialBypassEval.reasons.length > 0 ? ` — bloqueado por: ${initialBypassEval.reasons.join(' ; ')}` : ''}`,
    `  - \`shouldPreemptivelyReplanMultiComponent\`: \`${shouldPreemptivelyReplanMultiComponent}\` (afectados=${initialDefectScope.affectedComponentIds.length} vs umbral=${PHASE5_REPLAN_COMPONENT_THRESHOLD})`,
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
      ? initialDirectPhase23Rebuild
        ? `MODO FASE 5 RCA & RECONSTRUCCIÓN DIRECTA EN FASE 2.3 (SIN REABRIR DISEÑOS .spec.json):
1. Los contratos \`.spec.json\` de los componente(s) afectados (${initialDefectScope.affectedComponentIds.join(', ')}) YA fueron aprobados en Fase 2.2 con 0 errores; el fallo ocurrió exclusivamente durante la materialización/compilación de código en Fase 2.3.
2. NO reabras el diseño ni propongas nuevos símbolos contractuales ni \`.fix.spec.json\`. El orquestador devolverá estos componentes directamente a Fase 2.3 (\`DESIGN_APPROVED\`) para materializar los ficheros faltantes (\`create\`) y reparar únicamente los ficheros fallidos (\`fix\`) preservando intactos los contratos aprobados.
3. Redacta un diagnóstico RCA breve y fiel a los errores reales de Fase 2.3 indicando qué corregir en cada fichero fallido.
4. NO pegues bloques de código fuente en la conversación.`
        : shouldPreemptivelyReplanMultiComponent
        ? `MODO FASE 5 RCA & REPLANIFICACIÓN MULTI-COMPONENTE (FASE 2 -> FASE 3):
1. Se han detectado ${initialDefectScope.totalDefectsDetected} defecto(s) repartidos en ${initialDefectScope.affectedComponentIds.length} componentes (${initialDefectScope.affectedComponentIds.join(', ')}).
2. NO intentes corregir todos los ficheros en este único turno. El orquestador replanificará automáticamente SOLO los componentes afectados en orden DAG en Fase 2 (modo \`fix\`) y luego ejecutará la verificación y auto-reparación iterativa en Fase 3.
3. Redacta un diagnóstico RCA conciso y accionable detallando, para CADA componente y fichero afectado, cuál es la causa raíz exacta y qué corrección concreta debe aplicarse preservando los contratos y símbolos consumidos.
4. NO pegues bloques de código fuente en la conversación.`
        : `MODO FASE 5 RCA & REPLANIFICACIÓN DIRECTA A FASE 3 (OLEADA DE SUB-AGENTES POR FICHERO):
1. Se han detectado ${initialDefectScope.totalDefectsDetected} defecto(s) en ${initialDefectScope.affectedFilePaths.length} fichero(s).
2. NO intentes parchear todo en un único turno de Fase 5. El orquestador enviará el plan de defectos fichero a fichero a Fase 3 para lanzar 1 sub-agente de programación (\`mode: "fix"\`) en paralelo por cada fichero afectado con su contrato original de Fase 2 y ejecutar el bucle iterativo de convergencia.
3. Redacta un diagnóstico RCA claro indicando, por cada fichero implicado, la causa raíz y el cambio exacto requerido.
4. NO pegues bloques de código fuente en la conversación.`
      : isTechnicalFixMode
        ? `MODO FASE 5 RCA & RESOLUCIÓN (EQUIVALENTE A FASE 2 PARA CORRECCIÓN DE ERRORES):
1. Analiza estrictamente los errores del Informe QA & Build de Fase 3 y diseña la resolución concreta indicando qué arreglar en CADA fichero con error.
2. INVOCACIÓN OBLIGATORIA DE \`sub_agent\` (\`mode: "fix"\`): por CADA fichero (código y/o test) que requiera corrección, invoca la herramienta asíncrona \`sub_agent\` con \`mode: "fix"\`, indicando \`id_componente\`, \`ruta_codigo\` / \`ruta_test\`, \`errores_a_corregir\` e \`instrucciones_reparacion\` exactas (el harness inyecta automáticamente el contenido actual del fichero desde disco, las reglas [S5] y las lecciones aprendidas). Puedes invocarla tantas veces como necesites sin límite.
3. SINCRONIZACIÓN OBLIGATORIA: llama a \`sub_agent_working({ id_componente: "__all__" })\` hasta que \`pending === 0\` y verifica que todos los ficheros implicados han sido corregidos.
4. NO pegues bloques de código fuente en la conversación.`
        : `Tu función es diagnosticar las razones exactas del rechazo de negocio analizando estrictamente las evidencias existentes y proponer la re-especificación para Fase 1.`,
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
    ? `Redacta el diagnóstico RCA y el plan concreto de corrección por componente/fichero para que la replanificación automática (${shouldPreemptivelyReplanMultiComponent ? 'Fase 2 en orden DAG → Fase 3' : 'oleada de sub-agentes por fichero en Fase 3'}) ejecute las modificaciones de código de forma determinista.`
    : isTechnicalFixMode
      ? `Diseña la resolución de los errores, invoca \`sub_agent\` (\`mode: "fix"\`) por cada fichero que deba corregirse y sincroniza con \`sub_agent_working\` hasta \`pending === 0\`.`
      : `Redacta el informe formal de RCA en Markdown explicando la causa raíz de negocio y la acción correctiva para Fase 1.`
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
  } else if (isTechnicalFixMode && nextCycleCount <= MAX_PHASE5_RCA_CYCLES) {
    // Si Fase 5 fue invocada desde Fase 2 por un componente FAILED y los sub-agentes no escribieron ficheros,
    // devolver los componentes FAILED a READY para que el scheduler reintente su implementación en Fase 2
    // con la nueva lección aprendida, evitando saltar prematuramente a Fase 3 con componentes sin implementar.
    for (const [cid, cNode] of Object.entries(updatedGraph)) {
      if (cNode.status === 'FAILED') {
        updatedGraph[cid] = { ...cNode, status: 'READY' }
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
  const missingApprovedSpecFiles = isTechnicalFixMode
    ? await collectMissingApprovedSpecFiles(postDefectScope.affectedComponentIds)
    : []
  const remainingFileDefects: Record<string, string[]> = {}
  // Incluir primero (en orden topológico) cualquier fichero del `.spec.json` aprobado que falte en disco
  // para que la oleada de reparación materialice primero los módulos faltantes antes de reparar consumidores.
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
  const postPhase23BypassEval = evaluateDirectPhase23RebuildBypass(postDefectScope)
  const postDirectPhase23Rebuild = postPhase23BypassEval.allowed
  const postBypassEval = evaluateCodeOnlyPhase3Bypass(postDefectScope)
  const postCodeOnlyPhase3WithApprovedSpecs = postBypassEval.allowed

  if (isTechnicalFixMode) {
    // 0. Reconstrucción/Reparación Directa en Fase 2.3 (Ciclo #1 desde Fase 2.3 con `.spec.json` aprobados):
    //    Evita reabrir Fase 2.1/2.2 cuando los diseños ya estaban cerrados con 0 errores y el fallo
    //    ocurrió solo al sintetizar/compilar ficheros en Fase 2.3. Devuelve los componentes afectados
    //    directamente a `DESIGN_APPROVED` (no `READY`) para que `component_scheduler` los re-ejecute en Fase 2.3.
    if (postDirectPhase23Rebuild && fixedFiles.length === 0) {
      const rebuildScope: Phase5DefectScopeAnalysis = {
        ...postDefectScope,
        affectedFilePaths:
          remainingAffectedFiles.length > 0 ? remainingAffectedFiles : postDefectScope.affectedFilePaths,
        fileDefectsByPath:
          Object.keys(remainingFileDefects).length > 0
            ? remainingFileDefects
            : postDefectScope.fileDefectsByPath,
        componentFilesMap: Object.fromEntries(
          postDefectScope.affectedComponentIds.map((cid) => {
            const existingForComp = postDefectScope.componentFilesMap[cid] || []
            const missingForComp = missingApprovedSpecFiles
              .filter((m) => m.componentId === cid)
              .map((m) => m.filePath)
            const mergedTargets = Array.from(new Set([...missingForComp, ...existingForComp]))
            return [cid, mergedTargets]
          }),
        ),
      }
      phase5RemediationPlan = buildPhase5RemediationPlan({
        state,
        scope: rebuildScope,
        strategy: 'direct_phase2_3_rebuild',
        cycleNumber: nextCycleCount,
        reason: `Fase 5 aisló fallos de materialización/compilación de Fase 2.3 en ${postDefectScope.affectedComponentIds.length} componente(s) (${postDefectScope.affectedComponentIds.join(', ')}) con contratos .spec.json ya aprobados (${missingApprovedSpecFiles.length} fichero(s) ausentes en disco). Re-ejecutando únicamente Fase 2.3 (DESIGN_APPROVED) sin reabrir Fase 2.1 ni Fase 2.2.`,
        derivedRca,
        llmDiagnosisExcerpt,
      })
      for (const cid of postDefectScope.affectedComponentIds) {
        const cNode = updatedGraph[cid]
        if (cNode) {
          updatedGraph[cid] = { ...cNode, status: 'DESIGN_APPROVED' }
        }
      }
      trace('[SDLCGraph] Fase 5 activó reconstrucción directa en Fase 2.3 sin reabrir Fase 2.1/2.2', {
        strategy: phase5RemediationPlan.strategy,
        affectedComponentIds: postDefectScope.affectedComponentIds,
        missingApprovedSpecFilesCount: missingApprovedSpecFiles.length,
        affectedFilePaths: phase5RemediationPlan.affectedFilePaths,
      })
    } else if (
      // 1. Replanificación Multi-Componente (Fase 2 en orden DAG -> Fase 3):
      //    Solo cuando hay >= 2 componentes afectados Y el fallo requiere reabrir diseño/contratos
      //    (fallo de Fase 4 E2E / feedback del stakeholder / ausencia de `.spec.json` aprobado /
      //    o escalado en Ciclo #2+ tras una reparación directa previa en Fase 2.3 o Fase 3).
      !postCodeOnlyPhase3WithApprovedSpecs &&
      fixedFiles.length === 0 &&
      postDefectScope.affectedComponentIds.length >= PHASE5_REPLAN_COMPONENT_THRESHOLD
    ) {
      phase5RemediationPlan = buildPhase5RemediationPlan({
        state,
        scope: {
          ...postDefectScope,
          affectedFilePaths: remainingAffectedFiles.length > 0 ? remainingAffectedFiles : postDefectScope.affectedFilePaths,
          fileDefectsByPath:
            Object.keys(remainingFileDefects).length > 0 ? remainingFileDefects : postDefectScope.fileDefectsByPath,
        },
        strategy: 'replan_phase2_then_phase3',
        cycleNumber: nextCycleCount,
        reason: `Fase 5 detectó ${postDefectScope.totalDefectsDetected} defecto(s) distribuidos en ${postDefectScope.affectedComponentIds.length} componentes (${postDefectScope.affectedComponentIds.join(', ')}). Replanificando su corrección en Fase 2 (orden DAG, modo fix) seguida de validación y auto-reparación en Fase 3.`,
        derivedRca,
        llmDiagnosisExcerpt,
      })
      for (const cid of postDefectScope.affectedComponentIds) {
        const cNode = updatedGraph[cid]
        if (cNode) {
          updatedGraph[cid] = { ...cNode, status: 'READY' }
        }
      }
      trace('[SDLCGraph] Fase 5 activó replanificación multi-componente hacia Fase 2 -> Fase 3', {
        affectedComponentIds: postDefectScope.affectedComponentIds,
        affectedFilePaths: phase5RemediationPlan.affectedFilePaths,
        totalDefectsDetected: postDefectScope.totalDefectsDetected,
      })
    } else if (
      // 2. Replanificación Directa a Fase 3 (oleada determinista de sub-agentes por fichero):
      //    a) Fallo de código/tests de Fase 3 sobre componentes con `.spec.json` ya aprobados
      //       (evita reabrir Fase 2.1/2.2 innecesariamente y materializa ficheros faltantes), O
      //    b) Múltiples ficheros/defectos (>= umbral) en un mismo componente, O
      //    c) Red de seguridad anti-bucle cuando Fase 5 no modificó ficheros o dejó pendientes.
      remainingAffectedFiles.length > 0 &&
      (postCodeOnlyPhase3WithApprovedSpecs ||
        shouldPreemptivelyReplanPhase3 ||
        remainingAffectedFiles.length >= PHASE5_REPLAN_DEFECT_THRESHOLD ||
        postDefectScope.totalDefectsDetected >= PHASE5_REPLAN_DEFECT_THRESHOLD ||
        !llmResilience.usedFallback ||
        hasSubagentRunnerOverride() ||
        fixedFiles.length > 0)
    ) {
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
        reason: postCodeOnlyPhase3WithApprovedSpecs
          ? `Fase 5 aisló ${postDefectScope.totalDefectsDetected} fallo(s) de implementación/tests en ${postDefectScope.affectedComponentIds.length} componente(s) con contratos .spec.json ya aprobados (${missingApprovedSpecFiles.length} fichero(s) faltantes en disco). Reparando y materializando código directamente en Fase 3 sin reabrir ni mutar los contratos de Fase 2.`
          : fixedFiles.length === 0
            ? `Fase 5 identificó ${postDefectScope.totalDefectsDetected} defecto(s) en ${remainingAffectedFiles.length} fichero(s) sin aplicar cambios directos; delegando oleada determinista de sub-agentes (modo fix) a Fase 3 para garantizar la modificación de ficheros y convergencia.`
            : `Fase 5 corrigió ${fixedFiles.length} fichero(s), pero restan ${remainingAffectedFiles.length} fichero(s) implicados; delegando su reparación dirigida a Fase 3.`,
        derivedRca,
        llmDiagnosisExcerpt,
      })
      trace('[SDLCGraph] Fase 5 delegó cola determinista de reparación por fichero hacia Fase 3', {
        strategy: phase5RemediationPlan.strategy,
        codeOnlyBypassPhase2: postCodeOnlyPhase3WithApprovedSpecs,
        missingApprovedSpecFilesCount: missingApprovedSpecFiles.length,
        remainingAffectedFiles,
        totalDefectsDetected: postDefectScope.totalDefectsDetected,
      })
    } else if (
      // 3. Guardrail anti-bucle infinito: si el LLM en vivo no modificó ningún fichero ni identificó
      //    ficheros/componentes reparables y agotó los ciclos RCA, escalar directamente a HITL.
      fixedFiles.length === 0 &&
      !llmResilience.usedFallback &&
      postDefectScope.affectedFilePaths.length === 0 &&
      postDefectScope.affectedComponentIds.length === 0 &&
      nextCycleCount >= MAX_PHASE5_RCA_CYCLES
    ) {
      pendingManualHitlFromPhase5 = {
        reason: `Fase 5 completó ${nextCycleCount}/${MAX_PHASE5_RCA_CYCLES} ciclos sin poder modificar ni aislar ficheros reparables automáticamente.`,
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
  const hasUnimplementedComponents =
    phase5RemediationPlan?.strategy !== 'direct_phase3_subagent_repair' &&
    allUpdatedComponents.length > 0 &&
    allUpdatedComponents.some((c) => c.status !== 'VERIFIED')
  const nextTechnicalPhase: SDLCStateType['currentPhase'] = pendingManualHitlFromPhase5
    ? '4_E2E_BUSINESS_AUDIT'
    : isTechnicalFixMode
      ? hasUnimplementedComponents
        ? '2_TECHNICAL_DESIGN_GATE'
        : '3_COMPONENT_CONSTRUCTION'
      : '1_STRATEGY_AND_PLAN'
  const nextTechnicalSkill = pendingManualHitlFromPhase5
    ? 'BusinessOutcome_Auditor'
    : isTechnicalFixMode
      ? hasUnimplementedComponents
        ? 'ComponentTechnical_Designer'
        : 'QA_Tester_Builder'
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
      ? 'component_scheduler (Fase 2)'
      : nextTechnicalPhase === '3_COMPONENT_CONSTRUCTION'
        ? allUpdatedComponents.some((c) => c.status !== 'VERIFIED')
          ? 'component_scheduler (hay componentes != VERIFIED)'
          : 'phase3_qa_builder'
        : 'phase1_strategy_and_plan'

  phase5DebugRecord.decidedAt = new Date().toISOString()
  phase5DebugRecord.postRoutingGates = {
    directPhase23RebuildAllowed: postPhase23BypassEval.allowed,
    directPhase23RebuildBlockReasons: postPhase23BypassEval.reasons,
    codeOnlyPhase3BypassAllowed: postBypassEval.allowed,
    codeOnlyPhase3BypassBlockReasons: postBypassEval.reasons,
    fixedFilesCount: fixedFiles.length,
    missingApprovedSpecFiles,
    remainingAffectedFiles,
    hasUnimplementedComponents,
  }
  phase5DebugRecord.decision = {
    strategy: chosenStrategyLabel,
    reason: phase5RemediationPlan?.reason || pendingManualHitlFromPhase5?.reason || derivedRca.remedyRecommendation,
    nextTechnicalPhase,
    expectedGraphNextNode,
    graphStatusChanges,
  }

  await appendPhase5DebugSection(`Decisión y Enrutado — Estrategia: \`${chosenStrategyLabel}\``, [
    `- **Estrategia decidida:** \`${chosenStrategyLabel}\``,
    `- **Siguiente fase / nodo del grafo:** \`${nextTechnicalPhase}\` -> \`${expectedGraphNextNode}\``,
    `- **Compuerta reconstrucción directa Fase 2.3 (post-turno):** \`${postPhase23BypassEval.allowed}\`${postPhase23BypassEval.reasons.length > 0 ? ` — bloqueado por: ${postPhase23BypassEval.reasons.join(' ; ')}` : ''}`,
    `- **Compuerta bypass Fase 2 desde Fase 3 (post-turno):** \`${postBypassEval.allowed}\`${postBypassEval.reasons.length > 0 ? ` — bloqueado por: ${postBypassEval.reasons.join(' ; ')}` : ''}`,
    `- **Ficheros del \`.spec.json\` ausentes en disco (${missingApprovedSpecFiles.length}):** ${missingApprovedSpecFiles.length > 0 ? missingApprovedSpecFiles.map((m) => `\`${m.filePath}\``).join(', ') : 'ninguno'}`,
    `- **Ficheros reparados dentro de Fase 5:** ${fixedFiles.length}`,
    `- **Cambios de estado en \`componentsGraph\`:** ${graphStatusChanges.length > 0 ? graphStatusChanges.join(' · ') : 'ninguno'}`,
    `- **Motivo de la decisión:** ${phase5RemediationPlan?.reason || pendingManualHitlFromPhase5?.reason || derivedRca.remedyRecommendation}`,
  ])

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
