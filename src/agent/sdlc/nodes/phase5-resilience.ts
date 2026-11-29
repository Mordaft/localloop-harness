import { trace } from '../../../diagnostics'
import { getPersistentEngram, saveSdlcPhaseArtifact } from '../../../memory/engram-memory'
import type { ProjectProgressEvent, RcaDiagnosis, SDLCStateType } from '../../sdlc-state'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import {
  assemblePhaseContext,
  formatE2eInterfaceAtlasMarkdown,
} from '../../context/context-assembler'
import { recordAndPersistLearnedGuardrail } from '../../context/error-learning'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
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
  const productionGate = (state.e2eEvidences as any)?.productionReadinessGate
  const isAutomatedPhase4GateFailure = productionGate?.passed === false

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
 * NODO 5: Bucle de Resiliencia Estratégica (RCA -> Re-especificación -> Backlog)
 * Deriva el resultado de evidencias existentes (no de textos o diagnósticos prefijados).
 */
export async function node_phase5_resilience(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  trace('[SDLCGraph] Activando bucle de resiliencia: derivando RCA de evidencias existentes...')
  const engram = await getPersistentEngram()

  // Derivar diagnóstico RCA real a partir de las evidencias acumuladas
  const derivedRca = deriveRcaFromEvidence(state)

  const productionGate = (state.e2eEvidences as any)?.productionReadinessGate
  const productionGateEvidenceMd = formatProductionGateEvidenceForContext(state.e2eEvidences)
  const stakeholderFeedback =
    productionGate?.passed === false
      ? state.businessApproval?.stakeholderComments?.trim() || ''
      : state.businessApproval?.stakeholderComments?.trim() ||
        messageContentToString([...state.messages].reverse().find((m) => m.role === 'user')?.content).trim() ||
        ''

  // Determinar estrategia de remediación:
  // - Modo 2 (Iteración transversal Fase 2 + Fase 3): cuando el bloqueo proviene del Gate de Calidad de Fase 4,
  //   los errores suelen cruzar múltiples componentes ya VERIFIED. En lugar de resetear el DAG en cascada,
  //   creamos una tarea transversal dedicada (remediationScope: 'cross_component_integration') que recorre
  //   Fase 2 (diseño quirúrgico multi-archivo) -> Fase 3 (corrección coordinada + validación global) -> Fase 4.
  // - Modo 1 (Remediación localizada): para fallos de un único componente / rechazo manual acotado.
  const isCrossComponentPhase4Remediation = productionGate?.passed === false
  const updatedGraph = { ...state.componentsGraph }
  const updatedUnitEvidences = { ...state.unitEvidences }
  let targetCompId: string | null = null

  if (isCrossComponentPhase4Remediation) {
    const existingCrossRemedyCount = Object.values(updatedGraph).filter(
      (c) => c.remediationScope === 'cross_component_integration',
    ).length
    const iterNum = Math.max((state.iterationNumber || 1) + 1, existingCrossRemedyCount + 2)
    const remedyId = `integration_remedy_iter_${iterNum}`
    const implicatedPaths: string[] = Array.isArray(productionGate?.implicatedPaths)
      ? productionGate.implicatedPaths.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
      : []

    updatedGraph[remedyId] = {
      id: remedyId,
      name: `Remediación Transversal de Integración (Iter. ${iterNum})`,
      description:
        derivedRca.remedyRecommendation ||
        'Resolver de forma coordinada los errores de integración, contratos y regresión detectados en el Gate de Producción de Fase 4 sin alterar el alcance de los componentes ya verificados.',
      dependsOn: [],
      status: 'READY',
      remediationScope: 'cross_component_integration',
      targetPath: implicatedPaths[0],
      targetPaths: implicatedPaths,
    }
    targetCompId = remedyId
  } else {
    targetCompId = identifyTargetComponentForRemediation(state, stakeholderFeedback)
    if (targetCompId && updatedGraph[targetCompId]) {
      updatedGraph[targetCompId] = {
        ...updatedGraph[targetCompId],
        status: 'READY',
      }
      delete updatedUnitEvidences[targetCompId]

      // Bloquear componentes dependientes para que se re-evalúen en el DAG
      for (const other of Object.values(updatedGraph)) {
        if (other.dependsOn?.includes(targetCompId) && other.status === 'VERIFIED') {
          other.status = 'BLOCKED'
          delete updatedUnitEvidences[other.id]
        }
      }
    } else if (!targetCompId && Object.keys(updatedGraph).length > 0) {
      const remedyId = `comp_remedy_${Date.now().toString(36)}`
      updatedGraph[remedyId] = {
        id: remedyId,
        name: derivedRca.newBacklogItem?.title || 'Remediación de Defectos',
        description: derivedRca.remedyRecommendation || 'Corregir defectos de compilación y validar en pruebas.',
        dependsOn: [],
        status: 'READY',
        targetPath: 'src/components/remedy.ts',
      }
      targetCompId = remedyId
    }
  }

  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'RootCause_Analyzer',
  })

  const fallbackResilience = () => ({
    content:
      `### 🔄 Fase 5: Bucle de Resiliencia Estratégica (RCA)\n\n` +
      `Se ha analizado la evidencia acumulada tras el dictamen de negocio y las pruebas:\n\n` +
      `* **Diagnóstico RCA Derivado:** ${derivedRca.failureSummary}\n` +
      `* **Causa Raíz:** \`${derivedRca.rootCauseCategory}\` — ${derivedRca.detail}\n` +
      `* **Acción Correctiva:** ${derivedRca.remedyRecommendation}\n` +
      `* **Nuevo Ítem de Backlog:** \`${derivedRca.newBacklogItem?.title}\`\n\n` +
      `> 🔁 **Realimentación:** El ciclo retorna a la Fase 1 para re-planificar el sprint con las nuevas especificaciones derivadas de la evidencia.`,
    thought: `Analizando causa raíz a partir de evidencias reales... Categoría: ${derivedRca.rootCauseCategory}`,
  })

  // Destilar y persistir lección aprendida (alcance global o componente) antes de re-entrar a Fase 3/Fase 1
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

  const phase5Assembled = assemblePhaseContext({
    state,
    sdlcPhase: '5_STRATEGIC_RESILIENCE',
    roleId: 'RootCause_Analyzer',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: `Tu función es diagnosticar las razones exactas del rechazo o fallo analizando estrictamente las evidencias existentes del proyecto, sin inventar causas ni usar textos prefijados.`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: resolvedSkill.tools.map((t) => t.function.name),
    componentId: targetCompId || undefined,
    engramSliceMarkdown: `${rcaAtlasMarkdown}${priorRcaSummary}`.trim(),
    ephemeralTaskPrompt: `Evidencias existentes:
- Resumen de fallo derivado: ${derivedRca.failureSummary}
- Categoría causa raíz: ${derivedRca.rootCauseCategory}
- Detalle de evidencia: ${derivedRca.detail}
- Acción correctiva propuesta: ${derivedRca.remedyRecommendation}
- Componente objetivo de remediación: ${targetCompId || 'Re-planificación global'}
- Nuevo ítem backlog: ${derivedRca.newBacklogItem?.title}
${productionGateEvidenceMd ? `\n${productionGateEvidenceMd}\n` : ''}
Redacta el informe formal de RCA en Markdown explicando la causa raíz derivada de las evidencias y la acción correctiva.`,
  })

  const llmResilience = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: `Fase 5: Análisis de Causa Raíz (RCA) — [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '5_STRATEGIC_RESILIENCE',
    roleId: 'RootCause_Analyzer',
    assembledContext: phase5Assembled,
    systemPrompt: phase5Assembled.systemPrompt,
    userPrompt: phase5Assembled.userPrompt,
    tools: resolvedSkill.tools,
    defaultFallback: fallbackResilience,
  })

  const resilienceMsg = {
    role: 'assistant' as const,
    content: llmResilience.content,
    thought: llmResilience.thought,
  }

  await engram.save({
    title: 'Informe de Análisis de Causa Raíz (RCA)',
    type: 'strategic_resilience',
    project: 'localloop',
    tags: ['strategic_resilience', 'rca_findings', 'backlog'],
    records: [
      {
        title: 'rca_diagnosis',
        content: JSON.stringify(derivedRca, null, 2),
      },
    ],
  })

  // Inyectar el nuevo ítem al plan de proyecto
  const updatedBacklog = [
    ...(state.projectPlan?.backlog || []),
    {
      id: derivedRca.newBacklogItem!.id,
      title: derivedRca.newBacklogItem!.title,
      priority: derivedRca.newBacklogItem!.priority,
      status: 'PLANNED_REMEDY',
    },
  ]

  const progressEvent: ProjectProgressEvent = {
    id: `EV-RESILIENCE-${Date.now()}`,
    timestamp: new Date().toISOString(),
    type: 'BACKLOG_UPDATED',
    evidenceSummary: `Nueva historia de remediación agregada al backlog tras RCA: ${derivedRca.newBacklogItem!.title}`,
  }

  await emitSDLCProgress(
    state.sessionId,
    resilienceMsg,
    'Ejecutando bucle de resiliencia RCA con evidencias reales...',
    '5_STRATEGIC_RESILIENCE',
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '5_STRATEGIC_RESILIENCE',
        artifactTitle: 'Diagnóstico RCA y Realimentación de Resiliencia',
        artifactType: 'strategic_resilience',
        payload: {
          rcaDiagnosis: derivedRca,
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
    ...(learnedFromRca ? { learnedGuardrails: [learnedFromRca] } : {}),
    projectPlan: {
      milestones: state.projectPlan?.milestones || [],
      backlog: updatedBacklog,
    },
    componentsGraph: updatedGraph,
    unitEvidences: updatedUnitEvidences,
    businessApproval: null, // Resetear la aprobación pendiente para que no se auto-rechace en la siguiente iteración
    e2eEvidences: null,
    progressEvents: [...(state.progressEvents || []), progressEvent],
    phaseEphemeralContext:
      productionGate?.passed === false
        ? {
            phase4GateRemediation: {
              crossComponentMode: true,
              targetComponentId: targetCompId || undefined,
              usedTether: Boolean(productionGate.usedTether),
              command: productionGate.command || '',
              implicatedPaths: Array.isArray(productionGate.implicatedPaths)
                ? productionGate.implicatedPaths
                : [],
              stages: Array.isArray(productionGate.stages) ? productionGate.stages : [],
              diagnosticOutput: String(
                productionGate.diagnosticOutput || state.e2eEvidences?.error || '',
              ).slice(0, 2600),
              formattedEvidenceMarkdown: productionGateEvidenceMd,
            },
          }
        : {},
    messages: [...state.messages, resilienceMsg],
    currentPhase: isCrossComponentPhase4Remediation
      ? '2_TECHNICAL_DESIGN_GATE'
      : targetCompId
        ? '3_COMPONENT_CONSTRUCTION'
        : '1_STRATEGY_AND_PLAN',
    activeComponentId: targetCompId,
    activeSkill: isCrossComponentPhase4Remediation
      ? 'ComponentTechnical_Designer'
      : targetCompId
        ? 'Component_Implementer'
        : 'GovernanceProject_Planner',
  }
}
