import type {
  ComponentNode,
  PendingManualResolutionHitl,
  PendingPhase2BuildHitl,
  PendingPhase2GatekeeperHitl,
  SdlcActivityEntry,
  SdlcActivityKind,
  SdlcActivityStatus,
  SdlcPhase,
  SDLCStateType,
} from '../../sdlc-state'
import {
  collectSupportFilesForActivity,
  recordMasterTraceEntry,
  recordPhaseSupportSnapshot,
  resolveDefaultTraceProjectRoot,
} from './traceability-journal'

export interface TimelinePill {
  id: string
  executionOrder?: number
  label: string
  nodeName: string
  phase: SdlcPhase
  iteration: number
  kind: SdlcActivityKind
  status: SdlcActivityStatus
  componentId?: string
  dependsOn: string[]
  startedAt?: string
  endedAt?: string
  durationMs?: number
  leftPct: number
  widthPct: number
  attempt?: number
  verificationRoute?: 'js_sandbox' | 'browser_iframe_sandbox' | 'tether_cli' | 'assisted_hitl'
  summary?: string
  supportFiles?: string[]
  triggeredByActivityId?: string
}

export type TimelineStageGroup =
  | 'phase0'
  | 'phase1'
  | 'phase1_5'
  | 'phase2_1_design'
  | 'phase2_2_coordination'
  | 'phase2_3_build'
  | 'phase3_qa'
  | 'phase4_e2e'
  | 'phase5_rca'
  | 'phase6_docs'
  | 'legacy_components'

export interface TimelineLane {
  id: string
  executionOrder?: number
  dagOrderIndex?: number
  stageGroup?: TimelineStageGroup
  title: string
  subtitle?: string
  phase: SdlcPhase
  iteration: number
  laneType: 'phase' | 'component' | 'remediation_bridge'
  componentId?: string
  dependsOn: string[]
  status: SdlcActivityStatus
  startedAt?: string
  endedAt?: string
  durationMs?: number
  leftPct: number
  widthPct: number
  remediationCount: number
  hitlCount: number
  verificationRoute?: 'js_sandbox' | 'browser_iframe_sandbox' | 'tether_cli' | 'assisted_hitl'
  isActiveComponent: boolean
  isParallelOverlap: boolean
  summary?: string
  supportFiles?: string[]
  children: TimelinePill[]
}

export interface TimelineIterationGroup {
  iteration: number
  title: string
  triggerReason?: string
  startedAt?: string
  endedAt?: string
  durationMs?: number
  lanes: TimelineLane[]
}

export interface LiveSdlcTimelineSummary {
  totalPlannedActivities: number
  completedActivities: number
  runningActivities: number
  waitingActivities: number
  failedActivities: number
  remediationActivities: number
  hitlActivities: number
  iterationsCount: number
  componentsTotal: number
  componentsVerified: number
  totalDurationMs: number
  hasParallelOverlap: boolean
  isGenericSkeleton: boolean
}

export interface LiveSdlcTimelineModel {
  currentPhase: SdlcPhase
  activeComponentId: string | null
  nextNodes: string[]
  pendingPhase2GatekeeperHitl?: PendingPhase2GatekeeperHitl | null
  pendingPhase2BuildHitl?: PendingPhase2BuildHitl | null
  pendingManualResolutionHitl?: PendingManualResolutionHitl | null
  timelineStartMs: number
  timelineEndMs: number
  totalDurationMs: number
  iterations: TimelineIterationGroup[]
  allPillsById: Record<string, TimelinePill>
  summary: LiveSdlcTimelineSummary
}

const NODE_METADATA: Record<
  string,
  { label: string; phase: SdlcPhase; defaultKind: SdlcActivityKind; isComponentScoped?: boolean }
> = {
  phase0_assess: {
    label: 'Evaluación de Descubrimiento',
    phase: '0_DISCOVERY_RIGOR',
    defaultKind: 'planned',
  },
  phase0_ask_discovery: {
    label: 'Entrevista de Rigor (HITL)',
    phase: '0_DISCOVERY_RIGOR',
    defaultKind: 'hitl',
  },
  phase0_process_discovery: {
    label: 'Consolidación Fase 0',
    phase: '0_DISCOVERY_RIGOR',
    defaultKind: 'planned',
  },
  phase1_strategy_and_plan: {
    label: 'Plan WBS, DAG y Scaffolding',
    phase: '1_STRATEGY_AND_PLAN',
    defaultKind: 'planned',
  },
  phase1_confirm_framework: {
    label: 'Confirmación Marco y Scaffolding (HITL)',
    phase: '1_STRATEGY_AND_PLAN',
    defaultKind: 'hitl',
  },
  phase1_5_scaffolding: {
    label: 'Scaffolding por Proyecto (WBS y Build Base)',
    phase: '1_5_PROJECT_SCAFFOLDING',
    defaultKind: 'planned',
  },
  component_scheduler: {
    label: 'Planificador DAG Fin-Inicio',
    phase: '2_TECHNICAL_DESIGN_GATE',
    defaultKind: 'planned',
  },
  dual_pipeline_design_and_build: {
    label: 'Pipeline Dual (Diseño primary + Construcción coding)',
    phase: '3_COMPONENT_CONSTRUCTION',
    defaultKind: 'planned',
  },
  phase2_design_component: {
    label: 'Fase 2.1: Especificación Técnica (.spec.json)',
    phase: '2_TECHNICAL_DESIGN_GATE',
    defaultKind: 'planned',
    isComponentScoped: true,
  },
  phase2_coordinate_designs: {
    label: 'Fase 2.2: Coordinación y Certificación Global',
    phase: '2_TECHNICAL_DESIGN_GATE',
    defaultKind: 'planned',
  },
  phase2_coordination_hitl: {
    label: 'Fase 2.2: Resolución HITL de Diseño/Coordinación',
    phase: '2_TECHNICAL_DESIGN_GATE',
    defaultKind: 'hitl',
  },
  phase2_implement_component: {
    label: 'Fase 2.3: Construcción Determinista (coding)',
    phase: '2_TECHNICAL_DESIGN_GATE',
    defaultKind: 'planned',
    isComponentScoped: true,
  },
  phase2_build_hitl: {
    label: 'Fase 2.3: Resolución HITL de Construcción',
    phase: '2_TECHNICAL_DESIGN_GATE',
    defaultKind: 'hitl',
    isComponentScoped: true,
  },
  phase2_technical_design: {
    label: 'Fase 2: Implementación',
    phase: '2_TECHNICAL_DESIGN_GATE',
    defaultKind: 'planned',
    isComponentScoped: true,
  },
  phase2_gatekeeper: {
    label: 'Fase 2.2: Validación Gatekeeper',
    phase: '2_TECHNICAL_DESIGN_GATE',
    defaultKind: 'planned',
    isComponentScoped: true,
  },
  phase2_gatekeeper_hitl: {
    label: 'Fase 2.2: Decisión Gatekeeper (HITL)',
    phase: '2_TECHNICAL_DESIGN_GATE',
    defaultKind: 'hitl',
    isComponentScoped: true,
  },
  phase3_qa_builder: {
    label: 'Fase 3: QA Tester & Builder',
    phase: '3_COMPONENT_CONSTRUCTION',
    defaultKind: 'planned',
  },
  phase3_implement_component: {
    label: 'Construcción de Código',
    phase: '3_COMPONENT_CONSTRUCTION',
    defaultKind: 'planned',
    isComponentScoped: true,
  },
  phase3_unit_tests: {
    label: 'Pruebas Unitarias',
    phase: '3_COMPONENT_CONSTRUCTION',
    defaultKind: 'planned',
    isComponentScoped: true,
  },
  phase3_assisted_execution: {
    label: 'Ejecución Asistida / Tether (HITL)',
    phase: '3_COMPONENT_CONSTRUCTION',
    defaultKind: 'hitl',
    isComponentScoped: true,
  },
  phase4_e2e_runner: {
    label: 'Pruebas E2E y Compilación',
    phase: '4_E2E_BUSINESS_AUDIT',
    defaultKind: 'planned',
  },
  phase4_business_compile: {
    label: 'Evaluación QA & Auditoría E2E',
    phase: '4_E2E_BUSINESS_AUDIT',
    defaultKind: 'planned',
  },
  phase4_business_decision: {
    label: 'Aprobación Formal de Negocio (HITL)',
    phase: '4_E2E_BUSINESS_AUDIT',
    defaultKind: 'hitl',
  },
  phase4_manual_resolution_hitl: {
    label: 'Resolución Manual de Errores (HITL)',
    phase: '4_E2E_BUSINESS_AUDIT',
    defaultKind: 'hitl',
  },
  phase5_resilience: {
    label: 'Fase 5: RCA & Resolución de Errores',
    phase: '5_STRATEGIC_RESILIENCE',
    defaultKind: 'rca',
  },
  phase6_doc_projection: {
    label: 'Proyección Documental y Cierre',
    phase: '6_DOCUMENTATION_PROJECTION',
    defaultKind: 'planned',
  },
}

/**
 * Envuelve cualquier nodo del grafo LangGraph SDLC para capturar automáticamente
 * `startedAt`, `endedAt`, `durationMs`, ronda de iteración (`iterationNumber`),
 * clasificación (`planned` / `remediation` / `hitl` / `rca` / `routing`) y resumen.
 * No altera `MESSAGE 0` ni los prompts cacheados.
 */
export function withActivityTimeline<TState extends SDLCStateType>(
  nodeName: string,
  nodeFn: (state: TState) => Promise<Partial<SDLCStateType>>,
): (state: TState) => Promise<Partial<SDLCStateType>> {
  const meta = NODE_METADATA[nodeName] ?? {
    label: nodeName,
    phase: '0_DISCOVERY_RIGOR' as SdlcPhase,
    defaultKind: 'planned' as SdlcActivityKind,
  }

  return async (state: TState): Promise<Partial<SDLCStateType>> => {
    const startMs = Date.now()
    const startedAt = new Date(startMs).toISOString()
    const existingTimeline = Array.isArray(state.activityTimeline) ? state.activityTimeline : []
    const currentIteration =
      typeof state.iterationNumber === 'number' && state.iterationNumber >= 1
        ? state.iterationNumber
        : 1

    const compIdBefore = meta.isComponentScoped ? state.activeComponentId ?? undefined : undefined
    const priorSameNode = existingTimeline.filter(
      (e) =>
        e.nodeName === nodeName &&
        e.iteration === currentIteration &&
        (e.componentId ?? undefined) === compIdBefore,
    )
    const attempt = priorSameNode.length + 1
    const entryId = `${nodeName}::iter${currentIteration}${compIdBefore ? `::${compIdBefore}` : ''}::a${attempt}`

    const ephemeral = (state.phaseEphemeralContext || {}) as Record<string, unknown>
    const isUnitRemediation =
      nodeName === 'phase3_implement_component' &&
      (Boolean(ephemeral.unitFailureRemediation) ||
        (compIdBefore ? (state.componentRepairCounts?.[compIdBefore] ?? 0) > 0 : false) ||
        attempt > 1)

    let kind: SdlcActivityKind = meta.defaultKind
    if (isUnitRemediation) {
      kind = 'remediation'
    }

    const lastFailedOrRca = [...existingTimeline]
      .reverse()
      .find((e) => e.status === 'failed' || e.kind === 'rca' || e.kind === 'hitl')

    try {
      const result = await nodeFn(state)
      const endMs = Date.now()
      const endedAt = new Date(endMs).toISOString()
      const durationMs = Math.max(0, endMs - startMs)

      const effectiveCompId =
        compIdBefore ||
        (meta.isComponentScoped && typeof result.activeComponentId === 'string'
          ? result.activeComponentId
          : undefined)

      let status: SdlcActivityStatus = 'completed'
      let verificationRoute: SdlcActivityEntry['verificationRoute']
      let label = meta.label
      let summary = ''
      let entryPhase: SdlcPhase = meta.phase
      let skipRecording = false

      if (isUnitRemediation) {
        label = `Auto-reparación #${Math.max(1, attempt - 1)}`
      }

      if (nodeName === 'phase0_ask_discovery' && result.discoveryCompleted === false) {
        status = 'waiting'
        summary = 'Esperando respuesta de negocio y arquitectura en Fase 0 (HITL).'
      } else if (nodeName === 'phase1_strategy_and_plan') {
        const scaffoldAttempts = result.projectScaffold?.validationResult?.attempts ?? 1
        if (scaffoldAttempts > 1) {
          kind = 'remediation'
          summary = `Scaffolding validado tras ${scaffoldAttempts} intentos de auto-reparación.`
        } else {
          const compCount = Object.keys(result.componentsGraph || state.componentsGraph || {}).length
          summary = `Plan WBS generado con ${compCount} componente(s) en el DAG.`
        }
        if (result.phase1FrameworkAgreed === false) {
          status = 'waiting'
        }
      } else if (nodeName === 'phase1_confirm_framework') {
        status = result.phase1FrameworkAgreed ? 'completed' : 'waiting'
        summary = result.phase1FrameworkAgreed
          ? 'Marco de referencia y scaffolding aprobados por el usuario.'
          : 'Esperando confirmación del marco de referencia (HITL).'
      } else if (nodeName === 'phase3_unit_tests' && effectiveCompId) {
        const ev = result.unitEvidences?.[effectiveCompId] ?? state.unitEvidences?.[effectiveCompId]
        if (ev?.modo) {
          verificationRoute = ev.modo
        }
        if (result.pendingAssistedExecution) {
          kind = 'routing'
          status = 'waiting'
          verificationRoute = 'assisted_hitl'
          label = 'Reconducción → Asistencia HITL / Tether'
          summary = result.pendingAssistedExecution.reason
        } else if (ev && ev.exito === false) {
          status = 'failed'
          summary = ev.error || ev.resumen || 'Fallo en pruebas unitarias.'
        } else if (ev && ev.exito === true) {
          if (ev.modo === 'tether_cli' || ev.modo === 'assisted_hitl') {
            kind = 'routing'
            label =
              ev.modo === 'tether_cli'
                ? 'Pruebas Unitarias (Tether CLI)'
                : 'Pruebas Unitarias (HITL Manual)'
          }
          summary = ev.resumen || 'Pruebas unitarias verificadas.'
        }
      } else if (nodeName === 'phase3_qa_builder') {
        if (result.currentPhase === '2_TECHNICAL_DESIGN_GATE' && !result.qaBuildReport) {
          skipRecording = true
        } else if (result.pendingManualResolutionHitl) {
          verificationRoute = result.qaBuildReport?.usedTether ? 'tether_cli' : 'assisted_hitl'
          kind = 'hitl'
          status = 'waiting'
          summary = result.pendingManualResolutionHitl.reason
        } else if (result.qaBuildReport) {
          verificationRoute = result.qaBuildReport.usedTether ? 'tether_cli' : 'js_sandbox'
          status = result.qaBuildReport.passed ? 'completed' : 'failed'
          summary = result.qaBuildReport.passed
            ? `Ciclo #${result.qaBuildReport.cycleNumber}: build limpio y pruebas unitarias superadas.`
            : `Ciclo #${result.qaBuildReport.cycleNumber}: ${result.qaBuildReport.allErrors.length} error(es) detectado(s).`
        }
      } else if (nodeName === 'phase3_assisted_execution') {
        const isPhase1_5Assisted =
          result.currentPhase === '1_5_PROJECT_SCAFFOLDING' ||
          state.currentPhase === '1_5_PROJECT_SCAFFOLDING' ||
          state.pendingAssistedExecution?.phase === '1_5_PROJECT_SCAFFOLDING'
        if (isPhase1_5Assisted) {
          entryPhase = '1_5_PROJECT_SCAFFOLDING'
        }
        status = result.pendingAssistedExecution ? 'waiting' : 'completed'
        verificationRoute =
          state.assistedExecutionResponse?.mode === 'tether_connected' ? 'tether_cli' : 'assisted_hitl'
        summary = result.pendingAssistedExecution
          ? `Esperando conexión Tether o salida manual para ${isPhase1_5Assisted ? 'Fase 1.5 (Scaffolding)' : effectiveCompId || 'componente'}.`
          : `Respuesta asistida procesada (${state.assistedExecutionResponse?.mode || 'HITL'}${isPhase1_5Assisted ? ' · Fase 1.5' : ''}).`
      } else if (nodeName === 'phase4_e2e_runner') {
        const e2e = result.e2eEvidences
        summary = e2e?.allAssertionsPassed
          ? `E2E ejecutado (${(e2e.executedUseCases || []).length} caso(s) de uso).`
          : e2e?.error || 'Incidencias detectadas en E2E/compilación.'
      } else if (nodeName === 'phase4_business_compile') {
        if (result.currentPhase === '5_STRATEGIC_RESILIENCE') {
          status = 'failed'
          summary = 'Auditoría E2E derivó a Fase 5 (Resiliencia / RCA).'
        } else {
          status = 'waiting'
          summary = 'Evidencias E2E compiladas; esperando aprobación formal de negocio (HITL).'
        }
      } else if (nodeName === 'phase4_business_decision') {
        if (result.currentPhase === '5_STRATEGIC_RESILIENCE') {
          status = 'failed'
          summary = 'Entrega rechazada en auditoría de negocio → activando Fase 5 (RCA).'
        } else if (result.currentPhase === '4_E2E_BUSINESS_AUDIT') {
          status = 'waiting'
          summary = 'Esperando decisión formal de negocio.'
        } else {
          summary = 'Aprobación formal de negocio otorgada.'
        }
      } else if (nodeName === 'phase5_resilience') {
        kind = 'rca'
        summary = result.rcaDiagnosis?.failureSummary || 'Diagnóstico RCA y plan de remediación generados.'
      } else if (nodeName === 'phase2_gatekeeper' && effectiveCompId) {
        const decision = result.gatekeeperDecisions?.[effectiveCompId]
        if (result.pendingPhase2GatekeeperHitl) {
          kind = 'hitl'
          status = 'waiting'
          summary = result.pendingPhase2GatekeeperHitl.summary
        } else if (decision?.status === 'REJECTED_NEEDS_REDESIGN') {
          kind = 'remediation'
          status = 'failed'
          summary = `Ajuste requerido en Fase 2.1: ${decision.feedback}`
        } else {
          summary = decision
            ? `Dictamen ${decision.status} (${decision.chosenApproachName}).`
            : 'Validación de arquitectura completada.'
        }
      } else if (nodeName === 'phase2_gatekeeper_hitl' && effectiveCompId) {
        status = result.pendingPhase2GatekeeperHitl ? 'waiting' : 'completed'
        summary = result.pendingPhase2GatekeeperHitl
          ? `Esperando decisión humana sobre deuda técnica o instrucciones para ${effectiveCompId}.`
          : `Decisión HITL de Gatekeeper procesada para ${effectiveCompId}.`
      } else if (nodeName === 'phase2_design_component' && effectiveCompId) {
        if (result.pendingPhase2GatekeeperHitl) {
          kind = 'hitl'
          status = 'waiting'
          summary = result.pendingPhase2GatekeeperHitl.summary
        } else {
          summary = `Contrato .spec.json persistido en disco para ${effectiveCompId} (pendiente de certificación global en Fase 2.2).`
        }
      } else if (nodeName === 'phase2_coordinate_designs') {
        if (result.pendingPhase2GatekeeperHitl) {
          kind = 'hitl'
          status = 'waiting'
          summary = result.pendingPhase2GatekeeperHitl.summary
        } else if (result.phase2DesignApproved === false) {
          kind = 'remediation'
          status = 'completed'
          summary = 'Fase 2.2 detectó conflictos deterministas y devolvió solo los componentes afectados a Fase 2.1.'
        } else {
          summary = result.phase2CoordinationReportPath
            ? `Línea base de contratos certificada (${result.phase2CoordinationReportPath}).`
            : 'Coordinación y certificación global de diseños aprobada.'
        }
      } else if (nodeName === 'phase2_coordination_hitl') {
        status = result.pendingPhase2GatekeeperHitl ? 'waiting' : 'completed'
        summary = result.pendingPhase2GatekeeperHitl
          ? `Esperando resolución humana HITL sobre diseño/coordinación.`
          : `Decisión HITL de diseño/coordinación procesada.`
      } else if (nodeName === 'phase2_implement_component' && effectiveCompId) {
        const implComp = result.componentsGraph?.[effectiveCompId]
        if (result.pendingPhase2BuildHitl) {
          kind = 'hitl'
          status = 'waiting'
          summary = result.pendingPhase2BuildHitl.summary
        } else if (implComp?.status === 'FAILED') {
          status = 'failed'
          summary = `Construcción en Fase 2.3 fallida para ${effectiveCompId}.`
        } else {
          summary = `Construcción determinista (coding) completada y verificada para ${effectiveCompId}.`
        }
      } else if (nodeName === 'phase2_build_hitl') {
        status = result.pendingPhase2BuildHitl ? 'waiting' : 'completed'
        summary = result.pendingPhase2BuildHitl
          ? `Esperando decisión humana HITL de Fase 2.3 para ${effectiveCompId || 'componente'}.`
          : `Decisión HITL de Fase 2.3 procesada para ${effectiveCompId || 'componente'}.`
      } else if (nodeName === 'phase2_technical_design' && effectiveCompId) {
        if (attempt > 1) {
          kind = 'remediation'
          label = `Fase 2.1: Revisión Diseño #${attempt}`
        }
        summary =
          attempt > 1
            ? `Diseño técnico actualizado (#${attempt}) para ${effectiveCompId} tras realimentación del Gatekeeper.`
            : `Diseño técnico elaborado para ${effectiveCompId}.`
      } else if (nodeName === 'phase3_implement_component' && effectiveCompId) {
        summary = isUnitRemediation
          ? `Código fuente reparado en iteración de auto-remediación para ${effectiveCompId}.`
          : `Implementación generada para ${effectiveCompId}.`
      } else if (nodeName === 'phase6_doc_projection') {
        summary = 'Documentación sincronizada y ciclo SDLC completado.'
      }

      // Omitir el nodo técnico `component_scheduler` del timeline visual salvo que no haya otros registros,
      // para evitar ruido excesivo entre componentes.
      const shouldRecord = nodeName !== 'component_scheduler' && !skipRecording

      const nextIteration =
        nodeName === 'phase5_resilience' ? currentIteration + 1 : currentIteration

      if (!shouldRecord) {
        return result
      }

      const compDependsOn =
        effectiveCompId && (result.componentsGraph?.[effectiveCompId] || state.componentsGraph?.[effectiveCompId])
          ? [...((result.componentsGraph?.[effectiveCompId] || state.componentsGraph?.[effectiveCompId])?.dependsOn || [])]
          : undefined

      const executionOrder = existingTimeline.length + 1
      const supportFiles = collectSupportFilesForActivity({
        state,
        result,
        nodeName,
        phase: entryPhase,
        componentId: effectiveCompId,
      })

      const entry: SdlcActivityEntry = {
        id: entryId,
        executionOrder,
        nodeName,
        label,
        phase: entryPhase,
        iteration: currentIteration,
        kind,
        status,
        ...(effectiveCompId ? { componentId: effectiveCompId, parentId: `comp:${effectiveCompId}` } : {}),
        ...(compDependsOn && compDependsOn.length > 0 ? { dependsOn: compDependsOn } : {}),
        startedAt,
        endedAt,
        durationMs,
        attempt,
        ...(verificationRoute ? { verificationRoute } : {}),
        ...(summary ? { summary } : {}),
        ...(supportFiles.length > 0 ? { supportFiles } : {}),
        ...(kind === 'remediation' || kind === 'rca'
          ? { triggeredByActivityId: lastFailedOrRca?.id }
          : {}),
      }

      // Persistir la actividad en la Bitácora Maestra de Trazabilidad SDLC y su fichero de soporte por fase (no bloqueante)
      const traceProjectRoot = resolveDefaultTraceProjectRoot(
        { ...state, ...result },
        effectiveCompId
          ? (result.componentsGraph?.[effectiveCompId] || state.componentsGraph?.[effectiveCompId])
              ?.projectRootDir
          : undefined,
      )
      await recordPhaseSupportSnapshot({
        state,
        result,
        nodeName,
        entry,
      }).catch(() => {})
      await recordMasterTraceEntry({
        sessionId: state.sessionId,
        projectRootDir: traceProjectRoot,
        entry,
      }).catch(() => {})

      const resolvedPriorWaiting: SdlcActivityEntry[] = []
      const shouldResolvePhaseWaiting = (e: SdlcActivityEntry): boolean => {
        if (e.status !== 'waiting') return false
        if (nodeName === 'phase0_process_discovery' && e.phase === '0_DISCOVERY_RIGOR') {
          return true
        }
        if (
          nodeName === 'phase1_confirm_framework' &&
          Boolean(result.phase1FrameworkAgreed) &&
          e.phase === '1_STRATEGY_AND_PLAN' &&
          (e.iteration || 1) === currentIteration
        ) {
          return true
        }
        if (
          (nodeName === 'phase2_gatekeeper_hitl' || nodeName === 'phase2_coordination_hitl') &&
          !result.pendingPhase2GatekeeperHitl &&
          e.phase === '2_TECHNICAL_DESIGN_GATE' &&
          (e.iteration || 1) === currentIteration
        ) {
          return !effectiveCompId || e.componentId === effectiveCompId
        }
        if (
          nodeName === 'phase2_build_hitl' &&
          !result.pendingPhase2BuildHitl &&
          e.phase === '2_TECHNICAL_DESIGN_GATE' &&
          (e.iteration || 1) === currentIteration
        ) {
          return !effectiveCompId || e.componentId === effectiveCompId
        }
        if (
          nodeName === 'phase3_assisted_execution' &&
          !result.pendingAssistedExecution &&
          (e.iteration || 1) === currentIteration
        ) {
          if (effectiveCompId) {
            return e.componentId === effectiveCompId
          }
          return e.phase === '1_5_PROJECT_SCAFFOLDING' || e.phase === '3_COMPONENT_CONSTRUCTION'
        }
        if (
          nodeName === 'phase4_business_decision' &&
          result.currentPhase !== '4_E2E_BUSINESS_AUDIT' &&
          e.phase === '4_E2E_BUSINESS_AUDIT' &&
          (e.iteration || 1) === currentIteration
        ) {
          return true
        }
        return false
      }

      for (const prev of existingTimeline) {
        if (shouldResolvePhaseWaiting(prev)) {
          resolvedPriorWaiting.push({
            ...prev,
            status: 'completed',
          })
        }
      }

      const extraEntries = Array.isArray(result.activityTimeline) ? result.activityTimeline : []
      return {
        ...result,
        ...(nextIteration > currentIteration ? { iterationNumber: nextIteration } : {}),
        activityTimeline: [...resolvedPriorWaiting, ...extraEntries, entry],
      }
    } catch (err) {
      // No interferimos con el manejo de errores del grafo, pero dejamos traza temporal limpia si se re-lanza
      throw err
    }
  }
}

function parseIsoMs(iso?: string): number | undefined {
  if (!iso) return undefined
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : undefined
}

function mapComponentStatusToActivityStatus(status: ComponentNode['status']): SdlcActivityStatus {
  switch (status) {
    case 'VERIFIED':
      return 'completed'
    case 'FAILED':
      return 'failed'
    case 'IN_DESIGN':
    case 'DESIGN_APPROVED':
    case 'IN_BUILD':
    case 'UNIT_TESTING':
      return 'running'
    case 'DESIGN_PENDING_APPROVAL':
      return 'waiting'
    default:
      return 'planned'
  }
}

function computeBarGeometry(
  startMs: number | undefined,
  endMs: number | undefined,
  timelineStartMs: number,
  totalDurationMs: number,
  fallbackIndex: number,
  totalSlots: number,
  executedHorizonPct = 0,
): { leftPct: number; widthPct: number } {
  if (startMs !== undefined && totalDurationMs > 0) {
    const clampedStart = Math.max(timelineStartMs, startMs)
    const effectiveEnd = Math.max(clampedStart, endMs ?? clampedStart)
    const leftPct = Math.min(96, Math.max(0, ((clampedStart - timelineStartMs) / totalDurationMs) * 100))
    const rawWidth = ((effectiveEnd - clampedStart) / totalDurationMs) * 100
    const widthPct = Math.min(100 - leftPct, Math.max(3, rawWidth))
    return {
      leftPct: Number(leftPct.toFixed(2)),
      widthPct: Number(widthPct.toFixed(2)),
    }
  }

  // Actividades futuras planificadas sin timestamp: se escalonan secuencialmente de izquierda
  // a derecha a partir del horizonte ejecutado (sin solaparse con fases pasadas).
  const safeTotal = Math.max(1, totalSlots)
  const startBase = executedHorizonPct > 0 ? Math.min(72, Math.max(18, executedHorizonPct + 2)) : 4
  const availableSpan = Math.max(20, 96 - startBase)
  const slotWidth = Math.max(4, Math.min(14, availableSpan / safeTotal))
  const step = safeTotal > 1 ? (availableSpan - slotWidth) / (safeTotal - 1) : 0
  const leftPct = Math.min(96 - slotWidth, startBase + fallbackIndex * step)
  return {
    leftPct: Number(leftPct.toFixed(2)),
    widthPct: Number(slotWidth.toFixed(2)),
  }
}

/**
 * Ordena los componentes respetando estrictamente la topología Fin-Inicio del DAG.
 * Para componentes al mismo nivel topológico, desempata por su primer timestamp real
 * de ejecución (`startedAt`) y luego por el orden original de definición.
 */
function topologicalSortComponents(
  components: ComponentNode[],
  entries: SdlcActivityEntry[],
): ComponentNode[] {
  if (components.length <= 1) return [...components]

  const byId = new Map<string, ComponentNode>()
  const byLowerId = new Map<string, ComponentNode>()
  const originalIndex = new Map<string, number>()
  components.forEach((c, idx) => {
    byId.set(c.id, c)
    byLowerId.set(c.id.toLowerCase(), c)
    originalIndex.set(c.id, idx)
  })

  const resolveDepId = (raw: string): string | undefined => {
    const clean = raw.trim().replace(/^[`'"]+|[`'"]+$/g, '')
    if (!clean) return undefined
    if (byId.has(clean)) return clean
    return byLowerId.get(clean.toLowerCase())?.id
  }

  const firstExecMs = new Map<string, number>()
  for (const e of entries) {
    if (!e.componentId) continue
    const ms = parseIsoMs(e.startedAt)
    if (ms === undefined) continue
    const prev = firstExecMs.get(e.componentId)
    if (prev === undefined || ms < prev) firstExecMs.set(e.componentId, ms)
  }

  const inDegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const c of components) {
    inDegree.set(c.id, 0)
    dependents.set(c.id, [])
  }

  for (const c of components) {
    const seenDeps = new Set<string>()
    for (const rawDep of c.dependsOn || []) {
      const depId = resolveDepId(rawDep)
      if (!depId || depId === c.id || seenDeps.has(depId)) continue
      seenDeps.add(depId)
      inDegree.set(c.id, (inDegree.get(c.id) || 0) + 1)
      dependents.get(depId)!.push(c.id)
    }
  }

  const compareTie = (aId: string, bId: string): number => {
    const aMs = firstExecMs.get(aId)
    const bMs = firstExecMs.get(bId)
    if (aMs !== undefined && bMs !== undefined && aMs !== bMs) return aMs - bMs
    if (aMs !== undefined && bMs === undefined) return -1
    if (aMs === undefined && bMs !== undefined) return 1
    return (originalIndex.get(aId) ?? 0) - (originalIndex.get(bId) ?? 0)
  }

  const ready: string[] = []
  for (const c of components) {
    if ((inDegree.get(c.id) || 0) === 0) ready.push(c.id)
  }
  ready.sort(compareTie)

  const ordered: ComponentNode[] = []
  const visited = new Set<string>()
  while (ready.length > 0) {
    const id = ready.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    ordered.push(byId.get(id)!)
    for (const nextId of dependents.get(id) || []) {
      const nextDeg = (inDegree.get(nextId) || 1) - 1
      inDegree.set(nextId, nextDeg)
      if (nextDeg === 0) {
        ready.push(nextId)
        ready.sort(compareTie)
      }
    }
  }

  // Si hubiese un ciclo residual, añadir el resto preservando orden de definición
  for (const c of components) {
    if (!visited.has(c.id)) ordered.push(c)
  }
  return ordered
}

function detectParallelOverlap(lanes: TimelineLane[]): boolean {
  const timed = lanes
    .map((l) => ({
      lane: l,
      start: parseIsoMs(l.startedAt),
      end: parseIsoMs(l.endedAt),
    }))
    .filter((x): x is { lane: TimelineLane; start: number; end: number } => x.start !== undefined && x.end !== undefined)

  let anyOverlap = false
  for (let i = 0; i < timed.length; i++) {
    for (let j = i + 1; j < timed.length; j++) {
      const a = timed[i]
      const b = timed[j]
      if (a.start < b.end && b.start < a.end) {
        a.lane.isParallelOverlap = true
        b.lane.isParallelOverlap = true
        anyOverlap = true
      }
    }
  }
  return anyOverlap
}

/**
 * Proyector determinista del Mapa Vivo y Timeline SDLC.
 * Combina:
 *  - Los eventos temporales reales capturados en `state.activityTimeline`,
 *  - La expansión progresiva del DAG `state.componentsGraph` (y borrador de Fase 0 si aún no hubo Fase 1),
 *  - Las actividades futuras planificadas todavía no ejecutadas,
 *  - Y las rondas multi-fase generadas por auto-remediación / Fase 5 RCA.
 */
export function buildLiveSdlcTimeline(
  state: Partial<SDLCStateType> | null | undefined,
  nextNodes: string[] = [],
  options?: { nowMs?: number; sessionCreatedAt?: string },
): LiveSdlcTimelineModel {
  const safeState = (state || {}) as Partial<SDLCStateType>
  const currentPhase: SdlcPhase = safeState.currentPhase || '0_DISCOVERY_RIGOR'
  const activeComponentId = safeState.activeComponentId ?? null
  const nowMs = options?.nowMs ?? Date.now()
  const rawEntries: SdlcActivityEntry[] = Array.isArray(safeState.activityTimeline)
    ? [...safeState.activityTimeline]
    : []

  // Compatibilidad retroactiva: si una sesión antigua no tiene `activityTimeline`, sintetizar desde `progressEvents` y `rcaHistory`
  if (rawEntries.length === 0) {
    const events = Array.isArray(safeState.progressEvents) ? safeState.progressEvents : []
    let synthIter = 1
    events.forEach((ev, idx) => {
      const isFail = ev.type === 'UNIT_TEST_FAIL' || ev.type === 'E2E_AUDIT_FAIL'
      const isWait = ev.type === 'UNIT_TEST_ASSISTED_WAIT'
      const isE2e = ev.type === 'E2E_AUDIT_PASS' || ev.type === 'E2E_AUDIT_FAIL' || ev.type === 'E2E_SIMULATION'
      if (ev.type === 'BACKLOG_UPDATED') synthIter++
      rawEntries.push({
        id: `legacy_${ev.id || idx}`,
        nodeName: isE2e ? 'phase4_e2e_runner' : isWait ? 'phase3_assisted_execution' : 'phase3_unit_tests',
        label: isE2e
          ? 'Pruebas E2E'
          : isWait
            ? 'Asistencia HITL / Tether'
            : isFail
              ? 'Fallo en Test Unitario'
              : 'Verificación Unitaria',
        phase: isE2e ? '4_E2E_BUSINESS_AUDIT' : '3_COMPONENT_CONSTRUCTION',
        iteration: synthIter,
        kind: isWait ? 'hitl' : isFail ? 'remediation' : 'planned',
        status: isWait ? 'waiting' : isFail ? 'failed' : 'completed',
        componentId: ev.componentId,
        parentId: ev.componentId ? `comp:${ev.componentId}` : undefined,
        startedAt: ev.timestamp,
        endedAt: ev.timestamp,
        durationMs: 0,
        summary: ev.evidenceSummary,
      })
    })
  }

  const maxIterFromRaw = rawEntries.reduce((acc, e) => Math.max(acc, e.iteration || 1), 1)
  const effectiveMaxIter = Math.max(maxIterFromRaw, safeState.iterationNumber || 1)

  // Normalizar entradas HITL históricas que quedaron con status 'waiting' cuando ya fueron respondidas
  // o cuando el flujo ya avanzó a una actividad/fase/iteración posterior.
  const isWaitingEntryResolved = (entry: SdlcActivityEntry, idx: number): boolean => {
    if (entry.status !== 'waiting') return false
    const entryIter = entry.iteration || 1
    if (entryIter < effectiveMaxIter) return true

    if (entry.phase === '0_DISCOVERY_RIGOR') {
      if (safeState.discoveryCompleted || currentPhase !== '0_DISCOVERY_RIGOR') return true
      return rawEntries.slice(idx + 1).some((later) => later.status !== 'waiting')
    }

    if (entry.phase === '1_STRATEGY_AND_PLAN') {
      if (
        safeState.phase1FrameworkAgreed ||
        (currentPhase !== '0_DISCOVERY_RIGOR' && currentPhase !== '1_STRATEGY_AND_PLAN')
      ) {
        return true
      }
      return rawEntries
        .slice(idx + 1)
        .some((later) => (later.iteration || 1) === entryIter && later.status !== 'waiting')
    }

    if (entry.phase === '2_TECHNICAL_DESIGN_GATE') {
      if (
        currentPhase === '3_COMPONENT_CONSTRUCTION' ||
        currentPhase === '4_E2E_BUSINESS_AUDIT' ||
        currentPhase === '5_STRATEGIC_RESILIENCE' ||
        currentPhase === '6_DOCUMENTATION_PROJECTION' ||
        currentPhase === 'COMPLETED'
      ) {
        return true
      }
      if (entry.componentId) {
        const compStatus = safeState.componentsGraph?.[entry.componentId]?.status
        if (compStatus === 'VERIFIED') return true
        if (
          (entry.nodeName === 'phase2_build_hitl' || entry.nodeName === 'phase2_implement_component') &&
          safeState.pendingPhase2BuildHitl?.componentId === entry.componentId
        ) {
          return false
        }
        if (compStatus === 'DESIGN_APPROVED' && entry.nodeName !== 'phase2_build_hitl') return true
        const isStillPending =
          safeState.pendingPhase2GatekeeperHitl?.componentId === entry.componentId ||
          safeState.pendingPhase2BuildHitl?.componentId === entry.componentId ||
          (nextNodes.includes('phase2_gatekeeper_hitl') && activeComponentId === entry.componentId) ||
          (nextNodes.includes('phase2_coordination_hitl') && activeComponentId === entry.componentId) ||
          (nextNodes.includes('phase2_build_hitl') && activeComponentId === entry.componentId)
        return !isStillPending
      }
      return (
        !safeState.pendingPhase2GatekeeperHitl &&
        !safeState.pendingPhase2BuildHitl &&
        !nextNodes.includes('phase2_gatekeeper_hitl') &&
        !nextNodes.includes('phase2_coordination_hitl') &&
        !nextNodes.includes('phase2_build_hitl')
      )
    }

    if (entry.phase === '1_5_PROJECT_SCAFFOLDING' || entry.phase === '3_COMPONENT_CONSTRUCTION') {
      if (
        (entry.phase === '1_5_PROJECT_SCAFFOLDING' && currentPhase === '2_TECHNICAL_DESIGN_GATE') ||
        currentPhase === '4_E2E_BUSINESS_AUDIT' ||
        currentPhase === '5_STRATEGIC_RESILIENCE' ||
        currentPhase === '6_DOCUMENTATION_PROJECTION' ||
        currentPhase === 'COMPLETED'
      ) {
        return true
      }
      if (entry.componentId) {
        if (safeState.componentsGraph?.[entry.componentId]?.status === 'VERIFIED') return true
        const hasLaterForComp = rawEntries
          .slice(idx + 1)
          .some((later) => later.componentId === entry.componentId && later.status !== 'waiting')
        if (hasLaterForComp) return true
        const isStillPendingForComp =
          safeState.pendingAssistedExecution?.componentId === entry.componentId ||
          (nextNodes.includes('phase3_assisted_execution') && activeComponentId === entry.componentId)
        return !isStillPendingForComp
      }
      if (safeState.phase1_5ScaffoldingCompleted) return true
      const hasLater = rawEntries.slice(idx + 1).some((later) => later.status !== 'waiting')
      if (hasLater) return true
      return !safeState.pendingAssistedExecution && !nextNodes.includes('phase3_assisted_execution')
    }

    if (entry.phase === '4_E2E_BUSINESS_AUDIT') {
      if (
        Boolean(safeState.businessApproval) ||
        currentPhase === '5_STRATEGIC_RESILIENCE' ||
        currentPhase === '6_DOCUMENTATION_PROJECTION' ||
        currentPhase === 'COMPLETED'
      ) {
        return true
      }
      return rawEntries
        .slice(idx + 1)
        .some((later) => (later.iteration || 1) === entryIter && later.status !== 'waiting')
    }

    return rawEntries.slice(idx + 1).some((later) => later.status !== 'waiting')
  }

  for (let i = 0; i < rawEntries.length; i++) {
    if (isWaitingEntryResolved(rawEntries[i], i)) {
      rawEntries[i] = { ...rawEntries[i], status: 'completed' }
    }
  }

  // Determinar componentes planificados (DAG real de Fase 1 o borrador de Paso 3 de Fase 0)
  const realComponents = Object.values(safeState.componentsGraph || {})
  const phase0DraftComponents: ComponentNode[] =
    realComponents.length === 0 && safeState.phase0Data?.step3?.featureComponentMappings?.length
      ? safeState.phase0Data.step3.featureComponentMappings.map((m) => ({
          id: m.componentId,
          name: m.name,
          description: m.description,
          dependsOn: [...(m.dependsOn || [])],
          status: 'BLOCKED',
          targetState: m.targetState,
        }))
      : []

  const effectiveComponents = realComponents.length > 0 ? realComponents : phase0DraftComponents
  const isGenericSkeleton = effectiveComponents.length === 0

  // Calcular ventana temporal global
  const allTimestamps: number[] = []
  for (const e of rawEntries) {
    const s = parseIsoMs(e.startedAt)
    const en = parseIsoMs(e.endedAt)
    if (s !== undefined) allTimestamps.push(s)
    if (en !== undefined) allTimestamps.push(en)
  }
  const sessionStartMs = parseIsoMs(options?.sessionCreatedAt)
  if (allTimestamps.length === 0 && sessionStartMs !== undefined) {
    allTimestamps.push(sessionStartMs)
  }

  const timelineStartMs = allTimestamps.length > 0 ? Math.min(...allTimestamps) : nowMs
  const rawMaxMs = allTimestamps.length > 0 ? Math.max(...allTimestamps) : nowMs
  const hasRunningNode = rawEntries.some((e) => e.status === 'running')
  const timelineEndMs = Math.max(rawMaxMs, hasRunningNode ? nowMs : rawMaxMs)
  const totalDurationMs = Math.max(1000, timelineEndMs - timelineStartMs)

  // Agrupar rondas/iteraciones
  const maxIterFromEntries = rawEntries.reduce((acc, e) => Math.max(acc, e.iteration || 1), 1)
  const maxIter = Math.max(maxIterFromEntries, safeState.iterationNumber || 1)
  const rcaHistory = Array.isArray(safeState.rcaHistory) ? safeState.rcaHistory : []

  const allPillsById: Record<string, TimelinePill> = {}
  const iterations: TimelineIterationGroup[] = []

  const registerPill = (pill: TimelinePill): TimelinePill => {
    allPillsById[pill.id] = pill
    return pill
  }

  const buildPillFromEntry = (entry: SdlcActivityEntry, idx: number, total: number): TimelinePill => {
    const sMs = parseIsoMs(entry.startedAt)
    const eMs = parseIsoMs(entry.endedAt) ?? (entry.status === 'running' ? nowMs : sMs)
    const geom = computeBarGeometry(sMs, eMs, timelineStartMs, totalDurationMs, idx, total)
    return registerPill({
      id: entry.id,
      executionOrder: entry.executionOrder,
      label: entry.label,
      nodeName: entry.nodeName,
      phase: entry.phase,
      iteration: entry.iteration,
      kind: entry.kind,
      status: entry.status,
      componentId: entry.componentId,
      dependsOn: entry.dependsOn ? [...entry.dependsOn] : [],
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      durationMs: entry.durationMs ?? (sMs !== undefined && eMs !== undefined ? Math.max(0, eMs - sMs) : undefined),
      leftPct: geom.leftPct,
      widthPct: geom.widthPct,
      attempt: entry.attempt,
      verificationRoute: entry.verificationRoute,
      summary: entry.summary,
      supportFiles: entry.supportFiles ? [...entry.supportFiles] : undefined,
      triggeredByActivityId: entry.triggeredByActivityId,
    })
  }

  for (let iter = 1; iter <= maxIter; iter++) {
    const iterEntries = rawEntries.filter((e) => (e.iteration || 1) === iter)
    const lanes: TimelineLane[] = []

    const executedEnds = iterEntries
      .map((e) => parseIsoMs(e.endedAt) ?? parseIsoMs(e.startedAt))
      .filter((x): x is number => x !== undefined)
    const executedHorizonPct =
      executedEnds.length > 0 && totalDurationMs > 0
        ? Math.min(82, Math.max(0, ((Math.max(...executedEnds) - timelineStartMs) / totalDurationMs) * 100))
        : 0

    let nextPlannedSlotIdx = 0
    const compsCountEstimate = Math.max(1, effectiveComponents.length)
    const totalPlannedSlotsEstimate = 7 + compsCountEstimate * 2

    const addPhaseLane = (
      laneId: string,
      title: string,
      subtitle: string,
      phase: SdlcPhase,
      entries: SdlcActivityEntry[],
      plannedFallbackStatus: SdlcActivityStatus,
      fallbackIdx?: number,
      totalSlots?: number,
      stageGroup?: TimelineStageGroup,
    ) => {
      const slotIdx = fallbackIdx ?? nextPlannedSlotIdx++
      const effTotalSlots = totalSlots ?? totalPlannedSlotsEstimate
      const children = entries.map((e, i) => buildPillFromEntry(e, i, Math.max(1, entries.length)))
      const starts = entries.map((e) => parseIsoMs(e.startedAt)).filter((x): x is number => x !== undefined)
      const ends = entries
        .map((e) => parseIsoMs(e.endedAt) ?? parseIsoMs(e.startedAt))
        .filter((x): x is number => x !== undefined)
      const laneStartMs = starts.length > 0 ? Math.min(...starts) : undefined
      const laneEndMs = ends.length > 0 ? Math.max(...ends) : undefined
      const geom = computeBarGeometry(
        laneStartMs,
        laneEndMs,
        timelineStartMs,
        totalDurationMs,
        slotIdx,
        effTotalSlots,
        executedHorizonPct,
      )

      const derivedStatus: SdlcActivityStatus =
        entries.length === 0
          ? plannedFallbackStatus
          : entries.some((e) => e.status === 'running')
            ? 'running'
            : entries[entries.length - 1]?.status === 'waiting'
              ? 'waiting'
              : entries.some((e) => e.status === 'failed') &&
                  entries[entries.length - 1]?.status === 'failed'
                ? 'failed'
                : 'completed'

      const laneSupportFiles = Array.from(
        new Set(entries.flatMap((e) => e.supportFiles || [])),
      )

      const parentPillId = `${laneId}:summary`
      if (children.length === 0) {
        children.push(
          registerPill({
            id: parentPillId,
            label: title,
            nodeName: laneId,
            phase,
            iteration: iter,
            kind: 'planned',
            status: derivedStatus,
            dependsOn: [],
            leftPct: geom.leftPct,
            widthPct: geom.widthPct,
            summary: subtitle,
            ...(laneSupportFiles.length > 0 ? { supportFiles: laneSupportFiles } : {}),
          }),
        )
      }

      lanes.push({
        id: laneId,
        executionOrder: entries[0]?.executionOrder,
        stageGroup,
        title,
        subtitle,
        phase,
        iteration: iter,
        laneType: 'phase',
        dependsOn: [],
        status: derivedStatus,
        startedAt: laneStartMs !== undefined ? new Date(laneStartMs).toISOString() : undefined,
        endedAt: laneEndMs !== undefined ? new Date(laneEndMs).toISOString() : undefined,
        durationMs:
          laneStartMs !== undefined && laneEndMs !== undefined ? Math.max(0, laneEndMs - laneStartMs) : undefined,
        leftPct: geom.leftPct,
        widthPct: geom.widthPct,
        remediationCount: entries.filter((e) => e.kind === 'remediation' || e.kind === 'rca').length,
        hitlCount: entries.filter((e) => e.kind === 'hitl').length,
        isActiveComponent: false,
        isParallelOverlap: false,
        summary: entries[entries.length - 1]?.summary || subtitle,
        ...(laneSupportFiles.length > 0 ? { supportFiles: laneSupportFiles } : {}),
        children,
      })
    }

    if (iter === 1) {
      // Fase 0: Descubrimiento
      const p0Entries = iterEntries.filter((e) => e.phase === '0_DISCOVERY_RIGOR')
      const p0Status: SdlcActivityStatus = safeState.discoveryCompleted
        ? 'completed'
        : currentPhase === '0_DISCOVERY_RIGOR'
          ? nextNodes.includes('phase0_process_discovery')
            ? 'waiting'
            : 'running'
          : 'planned'
      addPhaseLane(
        `iter${iter}:phase0`,
        'Fase 0 · Descubrimiento & Rigor',
        safeState.phase0Data?.step1?.featureTitle || 'Definición de negocio, arquitectura y alcance',
        '0_DISCOVERY_RIGOR',
        p0Entries,
        p0Status,
        undefined,
        undefined,
        'phase0',
      )

      // Fase 1: Planificación y Scaffolding
      const p1Entries = iterEntries.filter((e) => e.phase === '1_STRATEGY_AND_PLAN')
      const p1Status: SdlcActivityStatus = safeState.phase1FrameworkAgreed
        ? 'completed'
        : currentPhase === '1_STRATEGY_AND_PLAN'
          ? nextNodes.includes('phase1_confirm_framework')
            ? 'waiting'
            : 'running'
          : 'planned'
      addPhaseLane(
        `iter${iter}:phase1`,
        'Fase 1 · Estrategia, DAG & Arquitectura',
        safeState.projectScaffold?.frameworkTitle
          ? `Stack: ${safeState.projectScaffold.frameworkTitle}`
          : 'Plan WBS, dependencias Fin-Inicio y arquitectura de solución',
        '1_STRATEGY_AND_PLAN',
        p1Entries,
        p1Status,
        undefined,
        undefined,
        'phase1',
      )

      // Fase 1.5: Scaffolding por Proyecto (entre Fase 1 y Fase 2)
      // Re-clasifica también entradas históricas de `phase3_assisted_execution` sin componente ejecutadas durante Fase 1.5
      const firstPhase2StartMs = iterEntries
        .filter((e) => e.phase === '2_TECHNICAL_DESIGN_GATE' || Boolean(e.componentId))
        .map((e) => parseIsoMs(e.startedAt))
        .filter((x): x is number => x !== undefined)
        .reduce<number | undefined>((min, v) => (min === undefined ? v : Math.min(min, v)), undefined)
      const isLegacyPhase1_5Assisted = (e: SdlcActivityEntry): boolean => {
        if (e.nodeName !== 'phase3_assisted_execution' || e.componentId) return false
        if (e.phase === '1_5_PROJECT_SCAFFOLDING') return true
        if (e.summary && /fase\s*1\.5|scaffolding/i.test(e.summary)) return true
        const sMs = parseIsoMs(e.startedAt)
        return firstPhase2StartMs !== undefined && sMs !== undefined && sMs <= firstPhase2StartMs
      }
      const p15Entries = iterEntries.filter(
        (e) => e.phase === '1_5_PROJECT_SCAFFOLDING' || isLegacyPhase1_5Assisted(e),
      )
      if (
        p15Entries.length > 0 ||
        currentPhase === '1_5_PROJECT_SCAFFOLDING' ||
        safeState.phase1_5ScaffoldingCompleted
      ) {
        const p15Status: SdlcActivityStatus = safeState.phase1_5ScaffoldingCompleted
          ? 'completed'
          : currentPhase === '1_5_PROJECT_SCAFFOLDING'
            ? safeState.pendingAssistedExecution || nextNodes.includes('phase3_assisted_execution')
              ? 'waiting'
              : 'running'
            : 'planned'
        addPhaseLane(
          `iter${iter}:phase1_5`,
          'Fase 1.5 · Scaffolding por Proyecto (WBS y Build Base)',
          safeState.projects && safeState.projects.length > 0
            ? `${safeState.projects.length} proyecto(s): generador automático, carpetas WBS y build básico`
            : 'Generador automático, estructura WBS por CLI y verificación de build base',
          '1_5_PROJECT_SCAFFOLDING',
          p15Entries,
          p15Status,
          undefined,
          undefined,
          'phase1_5',
        )
      }
    } else {
      // Iteración >= 2: Pastilla puente de origen RCA
      const triggerRca = rcaHistory[iter - 2] ?? safeState.rcaDiagnosis
      const bridgeEntries = iterEntries.filter((e) => e.phase === '5_STRATEGIC_RESILIENCE')
      const bridgeStarts = bridgeEntries.map((e) => parseIsoMs(e.startedAt)).filter((x): x is number => x !== undefined)
      const bridgeStart = bridgeStarts.length > 0 ? Math.min(...bridgeStarts) : undefined
      const bridgeGeom = computeBarGeometry(bridgeStart, bridgeStart, timelineStartMs, totalDurationMs, 0, 4)
      const bridgePill = registerPill({
        id: `iter${iter}:rca-bridge`,
        label: `Origen Iteración #${iter} (RCA)`,
        nodeName: 'phase5_resilience',
        phase: '5_STRATEGIC_RESILIENCE',
        iteration: iter,
        kind: 'rca',
        status: 'completed',
        dependsOn: [],
        startedAt: bridgeStart ? new Date(bridgeStart).toISOString() : undefined,
        endedAt: bridgeStart ? new Date(bridgeStart).toISOString() : undefined,
        leftPct: bridgeGeom.leftPct,
        widthPct: Math.max(8, bridgeGeom.widthPct),
        summary:
          triggerRca?.failureSummary ||
          'Ciclo multi-fase re-planificado tras análisis de causa raíz (Fase 5).',
      })
      lanes.push({
        id: `iter${iter}:bridge`,
        title: `↺ Puente de Remediación Multi-Fase (Iteración #${iter})`,
        subtitle: triggerRca?.remedyRecommendation || triggerRca?.failureSummary || 'Re-planificación tras RCA',
        phase: '5_STRATEGIC_RESILIENCE',
        iteration: iter,
        laneType: 'remediation_bridge',
        dependsOn: [],
        status: 'completed',
        leftPct: bridgeGeom.leftPct,
        widthPct: Math.max(10, bridgeGeom.widthPct),
        remediationCount: 1,
        hitlCount: 0,
        isActiveComponent: false,
        isParallelOverlap: false,
        summary: triggerRca?.failureSummary,
        children: [bridgePill],
      })
    }

    // Fase 2 en orden cronológico real de ejecución:
    //   1) Fase 2.1 · Diseño Técnico (.spec.json) — orden topológico DAG
    //   2) Fase 2.2 · Coordinación y Certificación Global de Contratos (barrera entre 2.1 y 2.3)
    //   3) Fase 2.3 · Construcción Determinista en `coding` — orden topológico DAG
    if (isGenericSkeleton && iter === 1) {
      addPhaseLane(
        `iter${iter}:components-placeholder`,
        'Fase 2 · Diseño, Certificación y Construcción (por planificar)',
        'Se expandirá automáticamente en orden DAG (2.1 → 2.2 → 2.3) al completar Fase 1',
        '2_TECHNICAL_DESIGN_GATE',
        [],
        'planned',
        undefined,
        undefined,
        'phase2_1_design',
      )
    } else {
      const unsortedCompsForIteration =
        iter === 1
          ? effectiveComponents
          : effectiveComponents.filter(
              (c) =>
                iterEntries.some((e) => e.componentId === c.id) ||
                (iter === maxIter &&
                  (c.status === 'READY' ||
                    c.status === 'IN_DESIGN' ||
                    c.status === 'DESIGN_PENDING_APPROVAL' ||
                    c.status === 'DESIGN_APPROVED' ||
                    c.status === 'IN_BUILD' ||
                    c.status === 'UNIT_TESTING' ||
                    c.status === 'FAILED')),
            )
      const compsForIteration = topologicalSortComponents(unsortedCompsForIteration, iterEntries)
      const hasLegacyCompTracesInIter = iterEntries.some(
        (e) =>
          e.nodeName === 'phase2_gatekeeper' ||
          e.nodeName === 'phase3_implement_component' ||
          e.nodeName === 'phase3_unit_tests',
      )

      if (hasLegacyCompTracesInIter) {
        // Retrocompatibilidad estricta con sesiones históricas basadas en el pipeline antiguo de 4 pasos por componente
        compsForIteration.forEach((comp, compIdx) => {
          const compEntries = iterEntries.filter((e) => e.componentId === comp.id)
          const children: TimelinePill[] = compEntries.map((e, i) =>
            buildPillFromEntry(e, i, Math.max(1, compEntries.length)),
          )
          const legacySteps: Array<{ nodeName: string; label: string; phase: SdlcPhase }> = [
            { nodeName: 'phase2_technical_design', label: 'F2 · Diseño Técnico', phase: '2_TECHNICAL_DESIGN_GATE' },
            { nodeName: 'phase2_gatekeeper', label: 'F2 · Gatekeeper Arquitectura', phase: '2_TECHNICAL_DESIGN_GATE' },
            { nodeName: 'phase3_implement_component', label: 'F3 · Construcción de Código', phase: '3_COMPONENT_CONSTRUCTION' },
            { nodeName: 'phase3_unit_tests', label: 'F3 · Pruebas Unitarias', phase: '3_COMPONENT_CONSTRUCTION' },
          ]
          legacySteps.forEach((step, sIdx) => {
            const alreadyRecorded = compEntries.some((e) => e.nodeName === step.nodeName)
            if (!alreadyRecorded) {
              const isVerifiedFallback = comp.status === 'VERIFIED'
              const geom = computeBarGeometry(
                undefined,
                undefined,
                timelineStartMs,
                totalDurationMs,
                nextPlannedSlotIdx++,
                totalPlannedSlotsEstimate,
                executedHorizonPct,
              )
              children.push(
                registerPill({
                  id: `planned::iter${iter}::${comp.id}::${step.nodeName}`,
                  label: step.label,
                  nodeName: step.nodeName,
                  phase: step.phase,
                  iteration: iter,
                  kind: 'planned',
                  status: isVerifiedFallback ? 'completed' : 'planned',
                  componentId: comp.id,
                  dependsOn: sIdx === 0 ? [...(comp.dependsOn || [])] : [],
                  leftPct: geom.leftPct,
                  widthPct: geom.widthPct,
                  summary: 'Actividad planificada en el DAG (sesión legacy).',
                }),
              )
            }
          })
          const starts = compEntries.map((e) => parseIsoMs(e.startedAt)).filter((x): x is number => x !== undefined)
          const ends = compEntries
            .map((e) => parseIsoMs(e.endedAt) ?? parseIsoMs(e.startedAt))
            .filter((x): x is number => x !== undefined)
          const cStart = starts.length > 0 ? Math.min(...starts) : undefined
          const cEnd = ends.length > 0 ? Math.max(...ends) : undefined
          const geom = computeBarGeometry(
            cStart,
            cEnd,
            timelineStartMs,
            totalDurationMs,
            nextPlannedSlotIdx++,
            totalPlannedSlotsEstimate,
            executedHorizonPct,
          )
          const ev = safeState.unitEvidences?.[comp.id]
          const isWaitingAssisted =
            comp.status !== 'VERIFIED' &&
            (Boolean(safeState.pendingAssistedExecution?.componentId === comp.id) ||
              compEntries[compEntries.length - 1]?.status === 'waiting')
          lanes.push({
            id: `iter${iter}:comp:${comp.id}`,
            dagOrderIndex: compIdx + 1,
            stageGroup: 'legacy_components',
            title: `${comp.id} · ${comp.name}`,
            subtitle: comp.targetPath || comp.description,
            phase:
              comp.status === 'IN_DESIGN' || comp.status === 'DESIGN_APPROVED'
                ? '2_TECHNICAL_DESIGN_GATE'
                : '3_COMPONENT_CONSTRUCTION',
            iteration: iter,
            laneType: 'component',
            componentId: comp.id,
            dependsOn: [...(comp.dependsOn || [])],
            status: isWaitingAssisted ? 'waiting' : mapComponentStatusToActivityStatus(comp.status),
            startedAt: cStart !== undefined ? new Date(cStart).toISOString() : undefined,
            endedAt: cEnd !== undefined ? new Date(cEnd).toISOString() : undefined,
            durationMs: cStart !== undefined && cEnd !== undefined ? Math.max(0, cEnd - cStart) : undefined,
            leftPct: geom.leftPct,
            widthPct: geom.widthPct,
            remediationCount: Math.max(
              safeState.componentRepairCounts?.[comp.id] ?? 0,
              compEntries.filter((e) => e.kind === 'remediation').length,
            ),
            hitlCount: compEntries.filter((e) => e.kind === 'hitl').length + (isWaitingAssisted ? 1 : 0),
            verificationRoute: ev?.modo || (isWaitingAssisted ? 'assisted_hitl' : undefined),
            isActiveComponent: activeComponentId === comp.id && iter === maxIter,
            isParallelOverlap: false,
            summary: ev?.resumen || compEntries[compEntries.length - 1]?.summary || comp.description,
            children,
          })
        })
      } else {
        // -------------------------------------------------------------------
        // BLOQUE 1 — FASE 2.1: Diseño Técnico (.spec.json) en orden DAG exacto
        // -------------------------------------------------------------------
        compsForIteration.forEach((comp, compIdx) => {
          const designEntries = iterEntries.filter(
            (e) =>
              e.componentId === comp.id &&
              (e.nodeName === 'phase2_design_component' || e.nodeName === 'phase2_technical_design'),
          )
          const isDesignDone =
            comp.status === 'DESIGN_PENDING_APPROVAL' ||
            comp.status === 'DESIGN_APPROVED' ||
            comp.status === 'IN_BUILD' ||
            comp.status === 'UNIT_TESTING' ||
            comp.status === 'VERIFIED' ||
            comp.status === 'FAILED'
          const isDesignWaitingHitl =
            iter === maxIter &&
            safeState.pendingPhase2GatekeeperHitl?.componentId === comp.id &&
            safeState.pendingPhase2GatekeeperHitl?.origin === 'phase2_1_design'
          const isDesignRunning =
            iter === maxIter &&
            !isDesignWaitingHitl &&
            activeComponentId === comp.id &&
            comp.status === 'IN_DESIGN'

          const designStatus: SdlcActivityStatus = isDesignWaitingHitl
            ? 'waiting'
            : isDesignRunning
              ? 'running'
              : designEntries.length > 0
                ? designEntries[designEntries.length - 1].status
                : isDesignDone
                  ? 'completed'
                  : 'planned'

          const starts = designEntries.map((e) => parseIsoMs(e.startedAt)).filter((x): x is number => x !== undefined)
          const ends = designEntries
            .map((e) => parseIsoMs(e.endedAt) ?? parseIsoMs(e.startedAt))
            .filter((x): x is number => x !== undefined)
          const dStart = starts.length > 0 ? Math.min(...starts) : undefined
          const dEnd = ends.length > 0 ? Math.max(...ends) : undefined
          const slotIdx = nextPlannedSlotIdx++
          const geom = computeBarGeometry(
            dStart,
            dEnd,
            timelineStartMs,
            totalDurationMs,
            slotIdx,
            totalPlannedSlotsEstimate,
            executedHorizonPct,
          )
          const designSupportFiles = Array.from(
            new Set([
              ...designEntries.flatMap((e) => e.supportFiles || []),
              ...(comp.specFilePath ? [comp.specFilePath] : []),
            ]),
          )
          const children: TimelinePill[] =
            designEntries.length > 0
              ? designEntries.map((e, i) => buildPillFromEntry(e, i, Math.max(1, designEntries.length)))
              : [
                  registerPill({
                    id: `planned::iter${iter}::${comp.id}::phase2_design_component`,
                    label: `F2.1 · Diseño (${comp.id})`,
                    nodeName: 'phase2_design_component',
                    phase: '2_TECHNICAL_DESIGN_GATE',
                    iteration: iter,
                    kind: isDesignWaitingHitl ? 'hitl' : 'planned',
                    status: designStatus,
                    componentId: comp.id,
                    dependsOn: [...(comp.dependsOn || [])],
                    leftPct: geom.leftPct,
                    widthPct: geom.widthPct,
                    summary: isDesignDone
                      ? `Contrato .spec.json generado para ${comp.id}.`
                      : isDesignRunning
                        ? `Diseñando contrato técnico .spec.json para ${comp.id}...`
                        : `Diseño técnico planificado (orden DAG #${compIdx + 1}).`,
                    ...(designSupportFiles.length > 0 ? { supportFiles: designSupportFiles } : {}),
                  }),
                ]

          lanes.push({
            id: `iter${iter}:comp21:${comp.id}`,
            executionOrder: designEntries[0]?.executionOrder,
            dagOrderIndex: compIdx + 1,
            stageGroup: 'phase2_1_design',
            title: `#${compIdx + 1} · ${comp.id} · ${comp.name}`,
            subtitle: comp.specFilePath || comp.description,
            phase: '2_TECHNICAL_DESIGN_GATE',
            iteration: iter,
            laneType: 'component',
            componentId: comp.id,
            dependsOn: [...(comp.dependsOn || [])],
            status: designStatus,
            startedAt: dStart !== undefined ? new Date(dStart).toISOString() : undefined,
            endedAt: dEnd !== undefined ? new Date(dEnd).toISOString() : undefined,
            durationMs: dStart !== undefined && dEnd !== undefined ? Math.max(0, dEnd - dStart) : undefined,
            leftPct: geom.leftPct,
            widthPct: geom.widthPct,
            remediationCount: designEntries.filter((e) => e.kind === 'remediation').length,
            hitlCount: designEntries.filter((e) => e.kind === 'hitl').length + (isDesignWaitingHitl ? 1 : 0),
            isActiveComponent: isDesignRunning || isDesignWaitingHitl,
            isParallelOverlap: false,
            summary: designEntries[designEntries.length - 1]?.summary || comp.description,
            ...(designSupportFiles.length > 0 ? { supportFiles: designSupportFiles } : {}),
            children,
          })
        })

        // -------------------------------------------------------------------
        // BLOQUE 2 — FASE 2.2: Coordinación y Certificación Global (ENTRE 2.1 y 2.3)
        // -------------------------------------------------------------------
        const coordEntries = iterEntries.filter(
          (e) => e.nodeName === 'phase2_coordinate_designs' || e.nodeName === 'phase2_coordination_hitl',
        )
        const anyPendingApproval = compsForIteration.some((c) => c.status === 'DESIGN_PENDING_APPROVAL')
        const isCoordWaitingHitl =
          iter === maxIter &&
          Boolean(safeState.pendingPhase2GatekeeperHitl) &&
          safeState.pendingPhase2GatekeeperHitl?.origin !== 'phase2_1_design'
        const coordStatus: SdlcActivityStatus = isCoordWaitingHitl
          ? 'waiting'
          : safeState.phase2CoordinationPending && iter === maxIter
            ? 'running'
            : coordEntries.length > 0
              ? coordEntries[coordEntries.length - 1].status
              : safeState.phase2DesignApproved && !anyPendingApproval
                ? 'completed'
                : 'planned'
        addPhaseLane(
          `iter${iter}:phase2_coordination`,
          'Fase 2.2 · Coordinación y Certificación Global de Contratos',
          safeState.phase2CoordinationReportPath
            ? `Línea base certificada · Acta: ${safeState.phase2CoordinationReportPath}`
            : 'Certificación determinista de contratos .spec.json (0 errores) antes de traducir a código en Fase 2.3',
          '2_TECHNICAL_DESIGN_GATE',
          coordEntries,
          coordStatus,
          undefined,
          undefined,
          'phase2_2_coordination',
        )

        // -------------------------------------------------------------------
        // BLOQUE 3 — FASE 2.3: Construcción Determinista (coding) en orden DAG exacto
        // -------------------------------------------------------------------
        compsForIteration.forEach((comp, compIdx) => {
          const buildEntries = iterEntries.filter(
            (e) =>
              e.componentId === comp.id &&
              (e.nodeName === 'phase2_implement_component' || e.nodeName === 'phase2_build_hitl'),
          )
          const isBuildWaitingHitl =
            iter === maxIter && safeState.pendingPhase2BuildHitl?.componentId === comp.id
          const isBuildRunning =
            iter === maxIter &&
            !isBuildWaitingHitl &&
            activeComponentId === comp.id &&
            (comp.status === 'IN_BUILD' || comp.status === 'DESIGN_APPROVED')

          const buildStatus: SdlcActivityStatus = isBuildWaitingHitl
            ? 'waiting'
            : comp.status === 'VERIFIED'
              ? 'completed'
              : comp.status === 'FAILED'
                ? 'failed'
                : isBuildRunning
                  ? 'running'
                  : buildEntries.length > 0
                    ? buildEntries[buildEntries.length - 1].status
                    : 'planned'

          const starts = buildEntries.map((e) => parseIsoMs(e.startedAt)).filter((x): x is number => x !== undefined)
          const ends = buildEntries
            .map((e) => parseIsoMs(e.endedAt) ?? parseIsoMs(e.startedAt))
            .filter((x): x is number => x !== undefined)
          const bStart = starts.length > 0 ? Math.min(...starts) : undefined
          const bEnd = ends.length > 0 ? Math.max(...ends) : undefined
          const slotIdx = nextPlannedSlotIdx++
          const geom = computeBarGeometry(
            bStart,
            bEnd,
            timelineStartMs,
            totalDurationMs,
            slotIdx,
            totalPlannedSlotsEstimate,
            executedHorizonPct,
          )
          const buildSupportFiles = Array.from(
            new Set([
              ...buildEntries.flatMap((e) => e.supportFiles || []),
              ...(safeState.technicalSpecArtifacts?.[comp.id]?.executionLogPaths || []).slice(0, 4),
            ]),
          )
          const children: TimelinePill[] =
            buildEntries.length > 0
              ? buildEntries.map((e, i) => buildPillFromEntry(e, i, Math.max(1, buildEntries.length)))
              : [
                  registerPill({
                    id: `planned::iter${iter}::${comp.id}::phase2_implement_component`,
                    label: `F2.3 · Construcción (${comp.id})`,
                    nodeName: 'phase2_implement_component',
                    phase: '2_TECHNICAL_DESIGN_GATE',
                    iteration: iter,
                    kind: isBuildWaitingHitl ? 'hitl' : 'planned',
                    status: buildStatus,
                    componentId: comp.id,
                    dependsOn: [...(comp.dependsOn || [])],
                    leftPct: geom.leftPct,
                    widthPct: geom.widthPct,
                    summary:
                      comp.status === 'VERIFIED'
                        ? `Código y tests traducidos y verificados para ${comp.id}.`
                        : isBuildWaitingHitl
                          ? safeState.pendingPhase2BuildHitl?.summary || `En pausa HITL de Fase 2.3 para ${comp.id}.`
                          : isBuildRunning
                            ? `Traduciendo contrato .spec.json a código en perfil coding para ${comp.id}...`
                            : `Construcción planificada (orden DAG #${compIdx + 1}, tras Fase 2.2).`,
                    ...(buildSupportFiles.length > 0 ? { supportFiles: buildSupportFiles } : {}),
                  }),
                ]

          lanes.push({
            id: `iter${iter}:comp23:${comp.id}`,
            executionOrder: buildEntries[0]?.executionOrder,
            dagOrderIndex: compIdx + 1,
            stageGroup: 'phase2_3_build',
            title: `#${compIdx + 1} · ${comp.id} · ${comp.name}`,
            subtitle: comp.targetPath || comp.description,
            phase: '2_TECHNICAL_DESIGN_GATE',
            iteration: iter,
            laneType: 'component',
            componentId: comp.id,
            dependsOn: [...(comp.dependsOn || [])],
            status: buildStatus,
            startedAt: bStart !== undefined ? new Date(bStart).toISOString() : undefined,
            endedAt: bEnd !== undefined ? new Date(bEnd).toISOString() : undefined,
            durationMs: bStart !== undefined && bEnd !== undefined ? Math.max(0, bEnd - bStart) : undefined,
            leftPct: geom.leftPct,
            widthPct: geom.widthPct,
            remediationCount: buildEntries.filter((e) => e.kind === 'remediation').length,
            hitlCount: buildEntries.filter((e) => e.kind === 'hitl').length + (isBuildWaitingHitl ? 1 : 0),
            isActiveComponent: isBuildRunning || isBuildWaitingHitl,
            isParallelOverlap: false,
            summary: buildEntries[buildEntries.length - 1]?.summary || comp.description,
            ...(buildSupportFiles.length > 0 ? { supportFiles: buildSupportFiles } : {}),
            children,
          })
        })
      }
    }

    // Fase 3: QA Tester & Builder (global, posterior a todas las implementaciones de Fase 2)
    const hasUnimplementedComponents =
      effectiveComponents.length > 0 && effectiveComponents.some((c) => c.status !== 'VERIFIED')
    const iterFirstPhase2StartMs = iterEntries
      .filter((e) => e.phase === '2_TECHNICAL_DESIGN_GATE' || Boolean(e.componentId))
      .map((e) => parseIsoMs(e.startedAt))
      .filter((x): x is number => x !== undefined)
      .reduce<number | undefined>((min, v) => (min === undefined ? v : Math.min(min, v)), undefined)
    const isPhase1_5AssistedHitl = (e: SdlcActivityEntry): boolean => {
      if (e.nodeName !== 'phase3_assisted_execution' || e.componentId) return false
      if (e.phase === '1_5_PROJECT_SCAFFOLDING') return true
      if (e.summary && /fase\s*1\.5|scaffolding/i.test(e.summary)) return true
      const sMs = parseIsoMs(e.startedAt)
      return iterFirstPhase2StartMs !== undefined && sMs !== undefined && sMs <= iterFirstPhase2StartMs
    }
    const rawP3QaEntries = iterEntries.filter(
      (e) =>
        e.nodeName === 'phase3_qa_builder' ||
        (e.nodeName === 'phase3_assisted_execution' &&
          !e.componentId &&
          !isPhase1_5AssistedHitl(e) &&
          !hasUnimplementedComponents),
    )
    const qaReport = safeState.qaBuildReport
    const p3QaEntries =
      iter === maxIter && qaReport && !qaReport.passed && rawP3QaEntries.length > 0
        ? rawP3QaEntries.map((entry, idx) =>
            idx === rawP3QaEntries.length - 1 && entry.status === 'completed'
              ? { ...entry, status: 'failed' as SdlcActivityStatus }
              : entry,
          )
        : rawP3QaEntries
    if (iter === maxIter || p3QaEntries.length > 0) {
      const p3Status: SdlcActivityStatus =
        (safeState.pendingAssistedExecution || safeState.pendingManualResolutionHitl) &&
        currentPhase === '3_COMPONENT_CONSTRUCTION' &&
        !hasUnimplementedComponents
          ? 'waiting'
          : hasUnimplementedComponents
            ? qaReport && !qaReport.passed
              ? 'failed'
              : 'planned'
            : currentPhase === '3_COMPONENT_CONSTRUCTION' && !activeComponentId
              ? 'running'
              : qaReport
                ? qaReport.passed
                  ? 'completed'
                  : 'failed'
                : currentPhase === '4_E2E_BUSINESS_AUDIT' ||
                    currentPhase === '5_STRATEGIC_RESILIENCE' ||
                    currentPhase === '6_DOCUMENTATION_PROJECTION' ||
                    currentPhase === 'COMPLETED'
                  ? 'completed'
                  : 'planned'
      const p3Subtitle = hasUnimplementedComponents
        ? `Pendiente: faltan ${effectiveComponents.filter((c) => c.status !== 'VERIFIED').length} componente(s) por implementar en Fase 2`
        : qaReport
          ? qaReport.passed
            ? `Ciclo #${qaReport.cycleNumber}: build limpio y todas las pruebas unitarias superadas`
            : `Ciclo #${qaReport.cycleNumber}: ${qaReport.allErrors.length} error(es) reportados a Fase 4`
          : 'Resolución de dependencias en manifiestos vía Tether, build limpio global y suite completa de pruebas unitarias'
      addPhaseLane(
        `iter${iter}:phase3-qa`,
        'Fase 3 · QA Tester & Builder',
        p3Subtitle,
        '3_COMPONENT_CONSTRUCTION',
        hasUnimplementedComponents ? [] : p3QaEntries,
        p3Status,
        undefined,
        undefined,
        'phase3_qa',
      )
    }

    // Fase 4: Evaluación QA, E2E y Decisión HITL (cierre formal / reconducción Fase 5 / HITL resolución manual)
    const p4Entries = iterEntries.filter((e) => e.phase === '4_E2E_BUSINESS_AUDIT')
    if (iter === maxIter || p4Entries.length > 0) {
      const p4Status: SdlcActivityStatus =
        currentPhase === 'COMPLETED' || currentPhase === '6_DOCUMENTATION_PROJECTION'
          ? 'completed'
          : currentPhase === '4_E2E_BUSINESS_AUDIT'
            ? nextNodes.includes('phase4_business_decision') ||
              nextNodes.includes('phase4_manual_resolution_hitl') ||
              Boolean(safeState.pendingManualResolutionHitl) ||
              !safeState.businessApproval
              ? 'waiting'
              : 'running'
            : 'planned'
      addPhaseLane(
        `iter${iter}:phase4`,
        'Fase 4 · Evaluación QA, E2E & Decisión HITL',
        safeState.pendingManualResolutionHitl
          ? `Resolución manual requerida (HITL) tras ${safeState.pendingManualResolutionHitl.cyclesExhausted}/${safeState.pendingManualResolutionHitl.maxCycles} ciclos RCA`
          : `Evaluación del informe de Fase 3 + ${(safeState.useCases || []).length} caso(s) de uso E2E y aprobación HITL`,
        '4_E2E_BUSINESS_AUDIT',
        p4Entries,
        p4Status,
        undefined,
        undefined,
        'phase4_e2e',
      )
    }

    // Fase 5: RCA & Resolución de Errores (simétrica a Fase 2, hasta 2 ciclos -> Fase 3)
    const p5Entries = iterEntries.filter((e) => e.phase === '5_STRATEGIC_RESILIENCE')
    if (p5Entries.length > 0 || iter === maxIter) {
      const p5Status: SdlcActivityStatus =
        currentPhase === '5_STRATEGIC_RESILIENCE'
          ? 'running'
          : p5Entries.length > 0
            ? 'completed'
            : 'skipped'
      addPhaseLane(
        `iter${iter}:phase5`,
        'Fase 5 · RCA de Cobertura de Negocio (Post-Fase 4)',
        p5Entries.length > 0 || currentPhase === '5_STRATEGIC_RESILIENCE'
          ? safeState.rcaDiagnosis?.failureSummary || 'Análisis de requisitos de negocio y nueva línea base de diseño'
          : 'Condicional (solo desde Fase 4): ante déficit de cobertura de negocio determina componentes afectados y nueva línea base (2.1 → 2.2 → Clean Slate → 2.3)',
        '5_STRATEGIC_RESILIENCE',
        p5Entries,
        p5Status,
        undefined,
        undefined,
        'phase5_rca',
      )
    }

    // Fase 6: Proyección Documental y Cierre (en la última iteración)
    if (iter === maxIter) {
      const p6Entries = iterEntries.filter(
        (e) => e.phase === '6_DOCUMENTATION_PROJECTION' || e.phase === 'COMPLETED',
      )
      const p6Status: SdlcActivityStatus =
        currentPhase === 'COMPLETED'
          ? 'completed'
          : currentPhase === '6_DOCUMENTATION_PROJECTION'
            ? 'running'
            : 'planned'
      addPhaseLane(
        `iter${iter}:phase6`,
        'Fase 6 · Documentación & Cierre',
        'Proyección documental y consolidación final de evidencias',
        '6_DOCUMENTATION_PROJECTION',
        p6Entries,
        p6Status,
        undefined,
        undefined,
        'phase6_docs',
      )
    }

    detectParallelOverlap(lanes)

    const iterStarts = lanes.map((l) => parseIsoMs(l.startedAt)).filter((x): x is number => x !== undefined)
    const iterEnds = lanes.map((l) => parseIsoMs(l.endedAt)).filter((x): x is number => x !== undefined)
    const iStart = iterStarts.length > 0 ? Math.min(...iterStarts) : undefined
    const iEnd = iterEnds.length > 0 ? Math.max(...iterEnds) : undefined
    const triggerRca = iter > 1 ? rcaHistory[iter - 2] ?? safeState.rcaDiagnosis : undefined

    iterations.push({
      iteration: iter,
      title:
        iter === 1
          ? 'Iteración #1 · Plan Base y Construcción'
          : `Iteración #${iter} · Remediación Multi-Fase (RCA)`,
      triggerReason: triggerRca?.failureSummary,
      startedAt: iStart !== undefined ? new Date(iStart).toISOString() : undefined,
      endedAt: iEnd !== undefined ? new Date(iEnd).toISOString() : undefined,
      durationMs: iStart !== undefined && iEnd !== undefined ? Math.max(0, iEnd - iStart) : undefined,
      lanes,
    })
  }

  const allPills = Object.values(allPillsById)
  const hasParallelOverlap = iterations.some((g) => g.lanes.some((l) => l.isParallelOverlap))

  const summary: LiveSdlcTimelineSummary = {
    totalPlannedActivities: allPills.length,
    completedActivities: allPills.filter((p) => p.status === 'completed').length,
    runningActivities: allPills.filter((p) => p.status === 'running').length,
    waitingActivities: allPills.filter((p) => p.status === 'waiting').length,
    failedActivities: allPills.filter((p) => p.status === 'failed').length,
    remediationActivities: allPills.filter((p) => p.kind === 'remediation' || p.kind === 'rca').length,
    hitlActivities: allPills.filter((p) => p.kind === 'hitl').length,
    iterationsCount: iterations.length,
    componentsTotal: effectiveComponents.length,
    componentsVerified: effectiveComponents.filter((c) => c.status === 'VERIFIED').length,
    totalDurationMs: allTimestamps.length >= 2 ? Math.max(0, timelineEndMs - timelineStartMs) : 0,
    hasParallelOverlap,
    isGenericSkeleton,
  }

  return {
    currentPhase,
    activeComponentId,
    nextNodes,
    pendingPhase2GatekeeperHitl: safeState.pendingPhase2GatekeeperHitl ?? null,
    pendingPhase2BuildHitl: safeState.pendingPhase2BuildHitl ?? null,
    pendingManualResolutionHitl: safeState.pendingManualResolutionHitl ?? null,
    timelineStartMs,
    timelineEndMs,
    totalDurationMs,
    iterations,
    allPillsById,
    summary,
  }
}
