import { trace } from '../../../diagnostics'
import { getPersistentEngram, saveSdlcPhaseArtifact } from '../../../memory/engram-memory'
import {
  MAX_PHASE5_RCA_CYCLES,
  type ComponentInterfaceDigest,
  type GeneratedComponentFile,
  type ProjectProgressEvent,
  type RcaDiagnosis,
  type SDLCStateType,
} from '../../sdlc-state'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import {
  assemblePhaseContext,
  formatE2eInterfaceAtlasMarkdown,
} from '../../context/context-assembler'
import { extractComponentInterfaceDigest } from '../../context/interface-digest-extractor'
import { recordAndPersistLearnedGuardrail } from '../../context/error-learning'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { getSubAgentToolSpecs } from '../execution/subagent-file-worker'
import { messageContentToString } from '../../../llm/llm-client'
import { emitSDLCProgress } from '../execution/progress-emitter'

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

  const stakeholderFeedback = isAutomatedPhase4GateFailure
    ? state.businessApproval?.stakeholderComments?.trim() || ''
    : state.businessApproval?.stakeholderComments?.trim() ||
      messageContentToString([...state.messages].reverse().find((m) => m.role === 'user')?.content).trim() ||
      ''

  const failedUnits = Object.entries(state.unitEvidences || {}).filter(
    ([_, ev]) => ev && ev.exito === false,
  )
  const failedCompNodes = Object.values(state.componentsGraph || {}).filter(
    (c) => c.status === 'FAILED' || failedUnits.some(([id]) => id === c.id),
  )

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
    const firstErr =
      failedUnits[0]?.[1]?.error ||
      (failedGateStages.length > 0 ? failedGateStages.join(' | ') : undefined) ||
      e2eError ||
      (isCompilationOrBuildDefect ? stakeholderFeedback : 'Aserción técnica no superada')
    failureSummary =
      failedCompNodes.length > 0
        ? `Defecto técnico detectado en componente(s): ${failedNames.join(', ')}. Error: ${firstErr}`
        : isAutomatedPhase4GateFailure
          ? `Fallo en Gate de Calidad para Producción (Fase 4): ${firstErr}`
          : `Defecto de compilación o ejecución detectado en la aplicación: "${firstErr}"`
    detail = isAutomatedPhase4GateFailure
      ? `Bloqueo automático en Fase 4 (${productionGate.usedTether ? 'Tether CLI' : 'Auditoría Estática de Integración'}). ${
          failedGateStages.length > 0 ? `Etapas fallidas: ${failedGateStages.join(' ; ')}. ` : ''
        }Diagnóstico: ${String(productionGate.diagnosticOutput || e2eError || '').slice(0, 1200)}`
      : `Evidencia de fallo en ejecución/build: ${
          failedUnits[0]?.[1]?.logs?.slice(-2).join(' | ') || firstErr
        }. Feedback stakeholder: "${stakeholderFeedback || 'Rechazado por fallo técnico'}"`
    remedyRecommendation = `Subsanar el defecto de integración/implementación en ${
      failedNames.join(', ') ||
      (Array.isArray(productionGate?.implicatedPaths) && productionGate.implicatedPaths.length > 0
        ? productionGate.implicatedPaths.join(', ')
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
    const allFiles = [
      comp.targetPath,
      ...(comp.targetPaths || []),
      ...(comp.files?.map((f) => f.path) || []),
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

  const stakeholderFeedback =
    qaReport?.passed === false || productionGate?.passed === false
      ? state.businessApproval?.stakeholderComments?.trim() || ''
      : state.businessApproval?.stakeholderComments?.trim() ||
        messageContentToString([...state.messages].reverse().find((m) => m.role === 'user')?.content).trim() ||
        ''

  const isTechnicalFixMode =
    qaReport?.passed === false ||
    productionGate?.passed === false ||
    derivedRca.rootCauseCategory === 'TECH_DEFECT'

  const implicatedPaths = Array.from(
    new Set<string>([
      ...(qaReport?.allImplicatedPaths || []),
      ...(Array.isArray(productionGate?.implicatedPaths) ? productionGate.implicatedPaths : []),
    ]),
  ).filter(Boolean)

  const targetCompId = identifyTargetComponentForRemediation(state, stakeholderFeedback)
  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'RootCause_Analyzer',
  })

  const subagentToolSpecs = getSubAgentToolSpecs()
  const phase5Tools = [...resolvedSkill.tools]
  if (isTechnicalFixMode) {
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
  const codingRulesMap = state.projectCodingRules || {}
  const defaultCodingRules =
    (state.projects?.[0]?.projectId ? codingRulesMap[state.projects[0].projectId] : undefined) ||
    Object.values(codingRulesMap)[0]
  const defaultProjectRoot =
    state.projects?.length === 1 && state.projects[0].rootDir !== '.' ? state.projects[0].rootDir : undefined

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
    roleAddendum: isTechnicalFixMode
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
- Ficheros implicados detectados: ${implicatedPaths.length > 0 ? implicatedPaths.join(', ') : '(analizar salida completa abajo)'}
${qaReportEvidenceMd ? `\n[INFORME QA TESTER & BUILD — FASE 3]\n${qaReportEvidenceMd}\n` : ''}${productionGateEvidenceMd ? `\n${productionGateEvidenceMd}\n` : ''}
${
  isTechnicalFixMode
    ? `Diseña la resolución de los errores, invoca \`sub_agent\` (\`mode: "fix"\`) por cada fichero que deba corregirse y sincroniza con \`sub_agent_working\` hasta \`pending === 0\`.`
    : `Redacta el informe formal de RCA en Markdown explicando la causa raíz de negocio y la acción correctiva para Fase 1.`
}`,
  })

  const llmResilience = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: isTechnicalFixMode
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
    maxToolIterations: 8,
    unlimitedSubagentIterations: isTechnicalFixMode,
    requireSubagentExecution: isTechnicalFixMode,
    subagentEnrichment: isTechnicalFixMode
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

  const allUpdatedComponents = Object.values(updatedGraph)
  const hasUnimplementedComponents =
    allUpdatedComponents.length > 0 && allUpdatedComponents.some((c) => c.status !== 'VERIFIED')
  const nextTechnicalPhase: SDLCStateType['currentPhase'] = isTechnicalFixMode
    ? hasUnimplementedComponents
      ? '2_TECHNICAL_DESIGN_GATE'
      : '3_COMPONENT_CONSTRUCTION'
    : '1_STRATEGY_AND_PLAN'
  const nextTechnicalSkill = isTechnicalFixMode
    ? hasUnimplementedComponents
      ? 'ComponentTechnical_Designer'
      : 'QA_Tester_Builder'
    : 'GovernanceProject_Planner'

  const fixSummaryLines = llmResilience.subagentSummaryLines || []
  const fixSummaryBlock =
    fixSummaryLines.length > 0
      ? `\n\n---\n### 🛠️ Correcciones Aplicadas (Sub-Agentes)\n${fixSummaryLines.map((l) => `- ${l}`).join('\n')}`
      : ''

  const resilienceMsg = {
    role: 'assistant' as const,
    content: `${llmResilience.content}${fixSummaryBlock}`,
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
    pendingManualResolutionHitl: null,
    progressEvents: [...(state.progressEvents || []), progressEvent],
    phaseEphemeralContext: {},
    messages: [...state.messages, resilienceMsg],
    currentPhase: nextTechnicalPhase,
    activeComponentId: null,
    activeSkill: nextTechnicalSkill,
  }
}
