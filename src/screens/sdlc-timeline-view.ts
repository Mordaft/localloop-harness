import type { SdlcActivityKind, SdlcActivityStatus } from '../agent/sdlc-state'
import type {
  LiveSdlcTimelineModel,
  TimelineLane,
  TimelinePill,
} from '../agent/sdlc/timeline/live-timeline-projector'

export interface SdlcTimelineUiState {
  expandedLaneIds: Set<string>
  manuallyCollapsedLaneIds: Set<string>
  selectedPillId: string | null
  filterMode: 'all' | 'issues_only'
}

export function createDefaultTimelineUiState(): SdlcTimelineUiState {
  return {
    expandedLaneIds: new Set<string>(),
    manuallyCollapsedLaneIds: new Set<string>(),
    selectedPillId: null,
    filterMode: 'all',
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function formatDurationCompact(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const totalSeconds = Math.floor(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes === 0) return `${seconds}s`
  const hours = Math.floor(minutes / 60)
  const remMin = minutes % 60
  if (hours === 0) return `${minutes}m ${seconds}s`
  return `${hours}h ${remMin}m`
}

function formatTimeShort(isoOrMs?: string | number): string {
  if (isoOrMs === undefined) return '—'
  const d = typeof isoOrMs === 'number' ? new Date(isoOrMs) : new Date(isoOrMs)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatDateTimeFull(iso?: string): string {
  if (!iso) return 'Pendiente / Sin registrar'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('es-ES', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function statusPillStyles(status: SdlcActivityStatus, kind?: SdlcActivityKind): {
  barBg: string
  badgeClass: string
  dotClass: string
  label: string
} {
  if (kind === 'rca') {
    return {
      barBg: 'bg-rose-500/80 border-rose-400 text-white',
      badgeClass: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
      dotClass: 'bg-rose-500',
      label: 'RCA',
    }
  }
  if (kind === 'remediation' && status !== 'failed') {
    return {
      barBg:
        status === 'running'
          ? 'bg-orange-500/85 border-orange-400 text-white animate-pulse'
          : 'bg-orange-500/75 border-orange-400 text-white',
      badgeClass: 'bg-orange-500/15 text-orange-400 border-orange-500/30',
      dotClass: 'bg-orange-400',
      label: status === 'running' ? 'Reparando' : 'Reparado',
    }
  }

  switch (status) {
    case 'completed':
      return {
        barBg: 'bg-emerald-500/75 border-emerald-400 text-white',
        badgeClass: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
        dotClass: 'bg-emerald-400',
        label: 'Completado',
      }
    case 'running':
      return {
        barBg: 'bg-primary/85 border-primary text-white animate-pulse',
        badgeClass: 'bg-primary/15 text-primary border-primary/35',
        dotClass: 'bg-primary animate-ping',
        label: 'En curso',
      }
    case 'waiting':
      return {
        barBg: 'bg-amber-500/80 border-amber-400 text-slate-950',
        badgeClass: 'bg-amber-500/15 text-amber-400 border-amber-500/35',
        dotClass: 'bg-amber-400',
        label: 'Esperando HITL',
      }
    case 'failed':
      return {
        barBg: 'bg-red-500/80 border-red-400 text-white',
        badgeClass: 'bg-red-500/15 text-red-400 border-red-500/35',
        dotClass: 'bg-red-500',
        label: 'Fallido',
      }
    case 'skipped':
      return {
        barBg: 'bg-bg-app/60 border-border-default border-dashed text-text-muted',
        badgeClass: 'bg-bg-app text-text-muted border-border-default',
        dotClass: 'bg-text-muted/40',
        label: 'Condicional',
      }
    default:
      return {
        barBg: 'bg-bg-elevated border-border-default border-dashed text-text-muted',
        badgeClass: 'bg-bg-app text-text-muted border-border-default',
        dotClass: 'bg-text-muted/50',
        label: 'Planificado',
      }
  }
}

function kindBadgeLabel(kind: SdlcActivityKind): string {
  switch (kind) {
    case 'remediation':
      return 'Auto-remediación'
    case 'rca':
      return 'RCA Fase 5'
    case 'hitl':
      return 'HITL Humano'
    case 'routing':
      return 'Reconducción'
    default:
      return 'Planificada'
  }
}

function verificationRouteBadge(route?: TimelinePill['verificationRoute']): string {
  switch (route) {
    case 'tether_cli':
      return '<span class="rounded border border-primary/35 bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">⚡ Tether</span>'
    case 'assisted_hitl':
      return '<span class="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">✋ HITL</span>'
    case 'browser_iframe_sandbox':
      return '<span class="rounded border border-border-default bg-bg-app px-1.5 py-0.5 text-[10px] text-text-muted">🌐 Browser</span>'
    case 'js_sandbox':
      return '<span class="rounded border border-border-default bg-bg-app px-1.5 py-0.5 text-[10px] text-text-muted">🧪 JS</span>'
    default:
      return ''
  }
}

function isLaneExpanded(lane: TimelineLane, uiState: SdlcTimelineUiState): boolean {
  if (uiState.expandedLaneIds.has(lane.id)) return true
  if (uiState.manuallyCollapsedLaneIds.has(lane.id)) return false
  // Por defecto: todas las pastillas de componentes colapsadas, expandiendo únicamente el componente actualmente en ejecución
  return lane.laneType === 'component' && lane.isActiveComponent
}

function renderTimeRuler(model: LiveSdlcTimelineModel): string {
  const ticks = [0, 0.25, 0.5, 0.75, 1]
  return `
    <div class="grid grid-cols-[minmax(220px,300px)_1fr] items-center border-b border-border-default bg-bg-card/70 px-4 py-2 text-[10px] font-mono text-text-muted">
      <div class="font-sans font-semibold uppercase tracking-wider text-text-secondary">
        Actividad / Componente (DAG Fin-Inicio)
      </div>
      <div class="relative flex items-center justify-between px-1">
        ${ticks
          .map((t) => {
            const ms = model.timelineStartMs + Math.round(model.totalDurationMs * t)
            const rel = Math.round(model.totalDurationMs * t)
            return `
              <div class="flex flex-col items-center">
                <span class="text-text-secondary">${escapeHtml(formatTimeShort(ms))}</span>
                <span class="text-[9px] text-text-muted">+${escapeHtml(formatDurationCompact(rel))}</span>
              </div>
            `
          })
          .join('')}
      </div>
    </div>
  `
}

function renderSubPillRow(pill: TimelinePill, isSelected: boolean): string {
  const st = statusPillStyles(pill.status, pill.kind)
  const dur = formatDurationCompact(pill.durationMs)
  const timeRange =
    pill.startedAt && pill.endedAt
      ? `${formatTimeShort(pill.startedAt)} → ${formatTimeShort(pill.endedAt)}`
      : pill.startedAt
        ? `Inicio ${formatTimeShort(pill.startedAt)}`
        : 'Pendiente'

  return `
    <div class="grid grid-cols-[minmax(220px,300px)_1fr] items-center border-t border-border-subtle/60 bg-bg-app/50 hover:bg-bg-elevated/40 transition px-4 py-1.5">
      <button
        type="button"
        data-timeline-pill="${escapeHtml(pill.id)}"
        class="flex items-center gap-2 pl-6 pr-2 text-left min-w-0 rounded-md py-0.5 ${isSelected ? 'ring-1 ring-primary bg-primary/10' : ''}"
      >
        <span class="h-1.5 w-1.5 rounded-full shrink-0 ${st.dotClass}"></span>
        <span class="truncate text-[11px] text-text-secondary font-medium">${escapeHtml(pill.label)}</span>
        ${pill.kind !== 'planned' ? `<span class="shrink-0 rounded border px-1 py-0.2 text-[9px] font-semibold ${st.badgeClass}">${escapeHtml(kindBadgeLabel(pill.kind))}</span>` : ''}
        ${verificationRouteBadge(pill.verificationRoute)}
      </button>
      <div class="relative h-6 flex items-center">
        <div class="pointer-events-none absolute inset-0 grid grid-cols-4 border-x border-border-subtle/40">
          <div class="border-r border-border-subtle/30"></div>
          <div class="border-r border-border-subtle/30"></div>
          <div class="border-r border-border-subtle/30"></div>
          <div></div>
        </div>
        <button
          type="button"
          data-timeline-pill="${escapeHtml(pill.id)}"
          title="${escapeHtml(`${pill.label} · ${timeRange} (${dur})`)}"
          style="left: ${pill.leftPct}%; width: ${pill.widthPct}%;"
          class="absolute h-5 overflow-hidden rounded-full border px-2 flex items-center justify-between gap-1 text-[10px] font-mono shadow-sm transition hover:brightness-110 ${st.barBg} ${isSelected ? 'ring-2 ring-primary ring-offset-1 ring-offset-bg-app' : ''}"
        >
          <span class="truncate font-sans font-semibold text-[10px]">${escapeHtml(pill.label)}</span>
          <span class="shrink-0 opacity-90">${escapeHtml(dur)}</span>
        </button>
      </div>
    </div>
  `
}

function renderComponentMiniPipeline(lane: TimelineLane): string {
  if (lane.laneType !== 'component') return ''
  if (lane.stageGroup === 'phase2_1_design') {
    const st = lane.status
    const cls =
      st === 'completed'
        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
        : st === 'running'
          ? 'border-primary/50 bg-primary/15 text-primary font-bold'
          : st === 'waiting'
            ? 'border-amber-500/40 bg-amber-500/15 text-amber-400'
            : st === 'failed'
              ? 'border-red-500/40 bg-red-500/15 text-red-400'
              : 'border-border-default border-dashed bg-bg-app text-text-muted'
    return `<div class="flex flex-wrap items-center gap-1 pt-0.5"><span class="rounded border px-1 py-0.2 text-[9px] ${cls}">F2.1 · .spec.json</span></div>`
  }
  if (lane.stageGroup === 'phase2_3_build') {
    const st = lane.status
    const cls =
      st === 'completed'
        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
        : st === 'running'
          ? 'border-primary/50 bg-primary/15 text-primary font-bold'
          : st === 'waiting'
            ? 'border-amber-500/40 bg-amber-500/15 text-amber-400'
            : st === 'failed'
              ? 'border-red-500/40 bg-red-500/15 text-red-400'
              : 'border-border-default border-dashed bg-bg-app text-text-muted'
    return `<div class="flex flex-wrap items-center gap-1 pt-0.5"><span class="rounded border px-1 py-0.2 text-[9px] ${cls}">F2.3 · Código (coding)</span></div>`
  }
  const hasLegacyStages = lane.children.some(
    (c) =>
      c.nodeName === 'phase2_gatekeeper' ||
      c.nodeName === 'phase3_implement_component' ||
      c.nodeName === 'phase3_unit_tests',
  )
  const stages: Array<{ nodeName: string; short: string }> = hasLegacyStages
    ? [
        { nodeName: 'phase2_technical_design', short: 'F2 Diseño' },
        { nodeName: 'phase2_gatekeeper', short: 'F2 Gate' },
        { nodeName: 'phase3_implement_component', short: 'F3 Código' },
        { nodeName: 'phase3_unit_tests', short: 'F3 Test' },
      ]
    : [{ nodeName: 'phase2_implement_component', short: 'F2.3 Código' }]
  const chips = stages.map((stage) => {
    const matches = lane.children.filter(
      (c) =>
        c.nodeName === stage.nodeName ||
        (stage.nodeName === 'phase2_implement_component' && c.nodeName === 'phase2_technical_design'),
    )
    const latest = matches[matches.length - 1]
    const st = latest?.status ?? 'planned'
    const cls =
      st === 'completed'
        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
        : st === 'running'
          ? 'border-primary/50 bg-primary/15 text-primary font-bold'
          : st === 'waiting'
            ? 'border-amber-500/40 bg-amber-500/15 text-amber-400'
            : st === 'failed'
              ? 'border-red-500/40 bg-red-500/15 text-red-400'
              : 'border-border-default border-dashed bg-bg-app text-text-muted'
    return `<span class="rounded border px-1 py-0.2 text-[9px] ${cls}">${stage.short}</span>`
  })
  return `<div class="flex flex-wrap items-center gap-1 pt-0.5">${chips.join('<span class="text-[8px] text-text-muted">→</span>')}</div>`
}

function renderLane(lane: TimelineLane, uiState: SdlcTimelineUiState): string {
  const st = statusPillStyles(lane.status, lane.laneType === 'remediation_bridge' ? 'rca' : undefined)
  const expanded = isLaneExpanded(lane, uiState)
  const hasChildren = lane.children.length > 0
  const primaryPillId = lane.children[lane.children.length - 1]?.id || lane.id
  const dur = formatDurationCompact(lane.durationMs)
  const depBadge =
    lane.dependsOn.length > 0
      ? `<span class="rounded border border-border-default bg-bg-app px-1.5 py-0.2 font-mono text-[9px] text-text-muted" title="Dependencias Fin-Inicio">← ${escapeHtml(lane.dependsOn.join(', '))}</span>`
      : ''

  return `
    <div class="border-b border-border-default/70 ${lane.isActiveComponent ? 'bg-primary/[0.04]' : ''}">
      <div class="grid grid-cols-[minmax(220px,300px)_1fr] items-center px-4 py-2.5 hover:bg-bg-elevated/30 transition">
        <div class="flex items-start gap-2 pr-3 min-w-0">
          ${
            hasChildren
              ? `<button
                   type="button"
                   data-toggle-lane="${escapeHtml(lane.id)}"
                   aria-expanded="${expanded ? 'true' : 'false'}"
                   class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border border-border-default bg-bg-app text-[10px] text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition"
                   title="${expanded ? 'Colapsar detalle' : 'Expandir sub-actividades'}"
                 >${expanded ? '▾' : '▸'}</button>`
              : `<span class="mt-0.5 h-5 w-5 shrink-0"></span>`
          }
          <div class="min-w-0 flex-1 space-y-1">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="h-2 w-2 rounded-full shrink-0 ${st.dotClass}"></span>
              <button
                type="button"
                data-timeline-pill="${escapeHtml(primaryPillId)}"
                class="truncate text-left text-xs font-semibold text-text-primary hover:text-primary transition"
                title="${escapeHtml(lane.title)}"
              >${escapeHtml(lane.title)}</button>
            </div>
            <div class="flex flex-wrap items-center gap-1">
              <span class="rounded border px-1.5 py-0.2 text-[9px] font-semibold ${st.badgeClass}">${escapeHtml(st.label)}</span>
              ${depBadge}
              ${
                lane.remediationCount > 0
                  ? `<span class="rounded border border-orange-500/35 bg-orange-500/15 px-1.5 py-0.2 text-[9px] font-semibold text-orange-400">↻ ${lane.remediationCount}</span>`
                  : ''
              }
              ${
                lane.isParallelOverlap
                  ? `<span class="rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.2 text-[9px] font-semibold text-sky-400" title="Ejecución concurrente detectada">∥ Paralelo</span>`
                  : ''
              }
              ${verificationRouteBadge(lane.verificationRoute)}
            </div>
            ${renderComponentMiniPipeline(lane)}
          </div>
        </div>

        <div class="relative h-8 flex items-center">
          <div class="pointer-events-none absolute inset-0 grid grid-cols-4 border-x border-border-subtle/40">
            <div class="border-r border-border-subtle/30"></div>
            <div class="border-r border-border-subtle/30"></div>
            <div class="border-r border-border-subtle/30"></div>
            <div></div>
          </div>
          <button
            type="button"
            data-toggle-lane="${escapeHtml(lane.id)}"
            data-timeline-pill="${escapeHtml(primaryPillId)}"
            title="${escapeHtml(`${lane.title} · ${dur} (${lane.children.length} actividad(es))`)}"
            style="left: ${lane.leftPct}%; width: ${lane.widthPct}%;"
            class="absolute h-6 overflow-hidden rounded-full border px-2.5 flex items-center justify-between gap-1.5 text-[10px] font-mono shadow-sm transition hover:brightness-110 ${st.barBg}"
          >
            <span class="truncate font-sans font-semibold">${escapeHtml(lane.componentId || lane.title)}</span>
            <span class="shrink-0 opacity-90">${escapeHtml(dur)}</span>
          </button>
        </div>
      </div>

      ${
        expanded && hasChildren
          ? `<div class="bg-bg-app/40">
               ${lane.children
                 .map((child) => renderSubPillRow(child, uiState.selectedPillId === child.id))
                 .join('')}
             </div>`
          : ''
      }
    </div>
  `
}

function renderSelectedPillDetail(model: LiveSdlcTimelineModel, selectedId: string | null): string {
  if (!selectedId) return ''
  const pill = model.allPillsById[selectedId]
  if (!pill) return ''
  const st = statusPillStyles(pill.status, pill.kind)

  return `
    <div id="timeline-pill-detail-panel" class="rounded-2xl border border-primary/35 bg-bg-card p-4 shadow-sm space-y-3">
      <div class="flex items-start justify-between gap-3">
        <div class="space-y-1 min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span class="rounded border px-2 py-0.5 text-[10px] font-bold ${st.badgeClass}">${escapeHtml(st.label)}</span>
            <span class="rounded border border-border-default bg-bg-app px-2 py-0.5 text-[10px] font-semibold text-text-secondary">${escapeHtml(kindBadgeLabel(pill.kind))}</span>
            <span class="rounded border border-border-default bg-bg-app px-2 py-0.5 font-mono text-[10px] text-text-muted">Iteración #${pill.iteration}</span>
            ${pill.componentId ? `<span class="rounded border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-[10px] text-primary">${escapeHtml(pill.componentId)}</span>` : ''}
            ${verificationRouteBadge(pill.verificationRoute)}
          </div>
          <h4 class="font-display text-sm font-bold text-text-primary">${escapeHtml(pill.label)}</h4>
        </div>
        <button id="timeline-close-detail-btn" type="button" class="rounded-lg border border-border-default bg-bg-app px-2.5 py-1 text-[11px] font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
          Cerrar
        </button>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-border-default bg-bg-app p-3 text-[11px]">
        <div>
          <span class="block text-[10px] uppercase tracking-wider text-text-muted">Inicio</span>
          <span class="font-mono text-text-primary">${escapeHtml(formatDateTimeFull(pill.startedAt))}</span>
        </div>
        <div>
          <span class="block text-[10px] uppercase tracking-wider text-text-muted">Fin</span>
          <span class="font-mono text-text-primary">${escapeHtml(formatDateTimeFull(pill.endedAt))}</span>
        </div>
        <div>
          <span class="block text-[10px] uppercase tracking-wider text-text-muted">Duración</span>
          <span class="font-mono font-bold text-primary">${escapeHtml(formatDurationCompact(pill.durationMs))}</span>
        </div>
        <div>
          <span class="block text-[10px] uppercase tracking-wider text-text-muted">Dependencias Fin-Inicio</span>
          <span class="font-mono text-text-primary">${pill.dependsOn.length > 0 ? escapeHtml(pill.dependsOn.join(', ')) : 'Ninguna'}</span>
        </div>
      </div>

      ${
        pill.summary
          ? `<div class="rounded-xl border border-border-subtle bg-bg-app/70 px-3 py-2 text-xs text-text-secondary leading-relaxed">
               <strong class="text-text-primary">Resumen / Evidencia:</strong> ${escapeHtml(pill.summary)}
             </div>`
          : ''
      }

      ${
        pill.supportFiles && pill.supportFiles.length > 0
          ? `<div class="rounded-xl border border-border-subtle bg-bg-app/70 px-3 py-2 text-xs text-text-secondary space-y-1">
               <strong class="text-text-primary block text-[11px]">📂 Ficheros de soporte y trazabilidad:</strong>
               <ul class="list-disc pl-4 space-y-0.5 font-mono text-[10px] text-primary">
                 ${pill.supportFiles.map((sf) => `<li>${escapeHtml(sf)}</li>`).join('')}
               </ul>
             </div>`
          : ''
      }
    </div>
  `
}

export function renderSdlcTimelineView(
  model: LiveSdlcTimelineModel,
  uiState: SdlcTimelineUiState,
): string {
  const { summary } = model
  const pct =
    summary.totalPlannedActivities > 0
      ? Math.round((summary.completedActivities / summary.totalPlannedActivities) * 100)
      : 0

  return `
    <div id="sdlc-timeline-root" class="flex-1 overflow-y-auto px-6 sm:px-8 py-6 space-y-5">
      <!-- Cabecera de métricas y controles -->
      <div class="rounded-2xl border border-border-default bg-bg-card p-4 shadow-sm space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="font-display text-sm font-bold text-text-primary flex items-center gap-2">
              <span>🗺️ Mapa Vivo & Timeline SDLC</span>
              ${
                summary.isGenericSkeleton
                  ? '<span class="rounded-md border border-border-default bg-bg-app px-2 py-0.5 text-[10px] font-medium text-text-muted">Esqueleto Inicial (se expande en Fase 1)</span>'
                  : `<span class="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-primary">${summary.componentsVerified}/${summary.componentsTotal} componentes verificados</span>`
              }
            </h2>
            <p class="text-[11px] text-text-muted mt-0.5">
              Vista cronológica por fases, componentes expandibles, tiempos reales e iteraciones de auto-remediación.
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <div class="inline-flex rounded-lg border border-border-default bg-bg-app p-0.5 text-[11px]">
              <button
                type="button"
                data-timeline-filter="all"
                class="rounded-md px-2.5 py-1 font-semibold transition ${uiState.filterMode === 'all' ? 'bg-primary text-white' : 'text-text-secondary hover:text-text-primary'}"
              >Todas</button>
              <button
                type="button"
                data-timeline-filter="issues_only"
                class="rounded-md px-2.5 py-1 font-semibold transition ${uiState.filterMode === 'issues_only' ? 'bg-orange-500 text-white' : 'text-text-secondary hover:text-text-primary'}"
              >Incidencias / Remediación (${summary.remediationActivities + summary.failedActivities + summary.hitlActivities})</button>
            </div>
            <button id="timeline-expand-all-btn" type="button" class="rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-[11px] font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
              Expandir todo
            </button>
            <button id="timeline-collapse-all-btn" type="button" class="rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-[11px] font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
              Colapsar todo
            </button>
          </div>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
          <div class="rounded-xl border border-border-subtle bg-bg-app px-3 py-2">
            <span class="block text-[10px] text-text-muted">Progreso</span>
            <span class="font-mono font-bold text-text-primary">${summary.completedActivities}/${summary.totalPlannedActivities} (${pct}%)</span>
          </div>
          <div class="rounded-xl border border-border-subtle bg-bg-app px-3 py-2">
            <span class="block text-[10px] text-text-muted">Duración acumulada</span>
            <span class="font-mono font-bold text-primary">${escapeHtml(formatDurationCompact(summary.totalDurationMs))}</span>
          </div>
          <div class="rounded-xl border border-border-subtle bg-bg-app px-3 py-2">
            <span class="block text-[10px] text-text-muted">Iteraciones</span>
            <span class="font-mono font-bold text-text-primary">${summary.iterationsCount}</span>
          </div>
          <div class="rounded-xl border border-border-subtle bg-bg-app px-3 py-2">
            <span class="block text-[10px] text-text-muted">Auto-remediaciones / RCA</span>
            <span class="font-mono font-bold ${summary.remediationActivities > 0 ? 'text-orange-400' : 'text-text-primary'}">${summary.remediationActivities}</span>
          </div>
          <div class="rounded-xl border border-border-subtle bg-bg-app px-3 py-2">
            <span class="block text-[10px] text-text-muted">Pausas HITL</span>
            <span class="font-mono font-bold ${summary.hitlActivities > 0 ? 'text-amber-400' : 'text-text-primary'}">${summary.hitlActivities}</span>
          </div>
        </div>
      </div>

      <!-- Grupos por Iteración (Multi-fase) -->
      ${model.iterations
        .map((group) => {
          const visibleLanes =
            uiState.filterMode === 'issues_only'
              ? group.lanes.filter(
                  (l) =>
                    l.laneType === 'remediation_bridge' ||
                    l.remediationCount > 0 ||
                    l.hitlCount > 0 ||
                    l.status === 'failed' ||
                    l.status === 'waiting',
                )
              : group.lanes

          return `
            <section class="rounded-2xl border border-border-default bg-bg-card overflow-hidden shadow-sm">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border-default bg-bg-elevated/40 px-4 py-2.5">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="rounded-md px-2 py-0.5 font-mono text-[10px] font-bold ${group.iteration > 1 ? 'bg-orange-500/15 text-orange-400 border border-orange-500/30' : 'bg-primary/15 text-primary border border-primary/30'}">
                    Ronda #${group.iteration}
                  </span>
                  <h3 class="truncate text-xs font-bold text-text-primary">${escapeHtml(group.title)}</h3>
                  ${
                    group.triggerReason
                      ? `<span class="hidden md:inline truncate text-[11px] text-orange-400">— ${escapeHtml(group.triggerReason)}</span>`
                      : ''
                  }
                </div>
                <div class="flex items-center gap-3 font-mono text-[10px] text-text-muted shrink-0">
                  <span>Inicio: ${escapeHtml(formatTimeShort(group.startedAt))}</span>
                  <span>Fin: ${escapeHtml(formatTimeShort(group.endedAt))}</span>
                  <span class="font-bold text-text-secondary">${escapeHtml(formatDurationCompact(group.durationMs))}</span>
                </div>
              </div>

              ${renderTimeRuler(model)}

              <div class="divide-y divide-border-subtle/40">
                ${
                  visibleLanes.length > 0
                    ? (() => {
                        const renderedGroupHeaders = new Set<string>()
                        return visibleLanes
                          .map((lane) => {
                            let prefix = ''
                            if (lane.stageGroup === 'phase2_1_design' && lane.laneType === 'component' && !renderedGroupHeaders.has('phase2_1_design')) {
                              renderedGroupHeaders.add('phase2_1_design')
                              const count = visibleLanes.filter((l) => l.stageGroup === 'phase2_1_design' && l.laneType === 'component').length
                              prefix = `
                                <div class="flex flex-wrap items-center justify-between gap-2 bg-bg-elevated/30 px-4 py-1.5 border-y border-border-default/60 text-[10px]">
                                  <span class="font-bold uppercase tracking-wider text-primary">
                                    Oleada 1 · Fase 2.1 — Diseño Técnico por Componente en Orden DAG (${count} componente${count === 1 ? '' : 's'})
                                  </span>
                                  <span class="text-text-muted">
                                    Cada componente genera y valida su contrato .spec.json antes de pasar a la barrera de certificación global (Fase 2.2)
                                  </span>
                                </div>
                              `
                            } else if (lane.stageGroup === 'phase2_3_build' && lane.laneType === 'component' && !renderedGroupHeaders.has('phase2_3_build')) {
                              renderedGroupHeaders.add('phase2_3_build')
                              const count = visibleLanes.filter((l) => l.stageGroup === 'phase2_3_build' && l.laneType === 'component').length
                              prefix = `
                                <div class="flex flex-wrap items-center justify-between gap-2 bg-bg-elevated/30 px-4 py-1.5 border-y border-border-default/60 text-[10px]">
                                  <span class="font-bold uppercase tracking-wider text-emerald-400">
                                    Oleada 2 · Fase 2.3 — Traducción Determinista a Código en Orden DAG (${count} componente${count === 1 ? '' : 's'})
                                  </span>
                                  <span class="text-text-muted">
                                    Traduce los contratos certificados de Fase 2.2 en perfil coding; al completar todos avanza a Fase 3 (QA Tester & Builder)
                                  </span>
                                </div>
                              `
                            } else if (lane.stageGroup === 'legacy_components' && lane.laneType === 'component' && !renderedGroupHeaders.has('legacy_components')) {
                              renderedGroupHeaders.add('legacy_components')
                              const count = visibleLanes.filter((l) => l.stageGroup === 'legacy_components' && l.laneType === 'component').length
                              prefix = `
                                <div class="flex flex-wrap items-center justify-between gap-2 bg-bg-elevated/30 px-4 py-1.5 border-y border-border-default/60 text-[10px]">
                                  <span class="font-bold uppercase tracking-wider text-primary">
                                    Fases 2 y 3 · Diseño Técnico, Gatekeeper, Construcción y Pruebas Unitarias (${count} componente${count === 1 ? '' : 's'})
                                  </span>
                                  <span class="text-text-muted">
                                    Haz clic en ▸ en cualquier componente para desplegar sus tiempos por sub-fase
                                  </span>
                                </div>
                              `
                            }
                            return prefix + renderLane(lane, uiState)
                          })
                          .join('')
                      })()
                    : `<div class="px-4 py-6 text-center text-xs text-text-muted">No hay incidencias ni remediaciones registradas en esta ronda.</div>`
                }
              </div>
            </section>
          `
        })
        .join('')}

      ${renderSelectedPillDetail(model, uiState.selectedPillId)}
    </div>
  `
}

export function attachSdlcTimelineListeners(
  container: ParentNode,
  model: LiveSdlcTimelineModel,
  uiState: SdlcTimelineUiState,
  onRerender: () => void,
): void {
  container.querySelectorAll<HTMLButtonElement>('[data-toggle-lane]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      const laneId = btn.dataset.toggleLane
      if (!laneId) return
      const targetLane = model.iterations.flatMap((g) => g.lanes).find((l) => l.id === laneId)
      const currentlyExpanded = targetLane ? isLaneExpanded(targetLane, uiState) : uiState.expandedLaneIds.has(laneId)
      if (currentlyExpanded) {
        uiState.expandedLaneIds.delete(laneId)
        uiState.manuallyCollapsedLaneIds.add(laneId)
      } else {
        uiState.expandedLaneIds.add(laneId)
        uiState.manuallyCollapsedLaneIds.delete(laneId)
      }
      if (btn.dataset.timelinePill) {
        uiState.selectedPillId = btn.dataset.timelinePill
      }
      onRerender()
    })
  })

  container.querySelectorAll<HTMLButtonElement>('[data-timeline-pill]').forEach((btn) => {
    if (btn.dataset.toggleLane) return
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      const pillId = btn.dataset.timelinePill
      if (!pillId) return
      uiState.selectedPillId = uiState.selectedPillId === pillId ? null : pillId
      onRerender()
    })
  })

  container.querySelectorAll<HTMLButtonElement>('[data-timeline-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.timelineFilter as 'all' | 'issues_only'
      if (mode === 'all' || mode === 'issues_only') {
        uiState.filterMode = mode
        onRerender()
      }
    })
  })

  container.querySelector<HTMLButtonElement>('#timeline-expand-all-btn')?.addEventListener('click', () => {
    uiState.manuallyCollapsedLaneIds.clear()
    for (const g of model.iterations) {
      for (const l of g.lanes) {
        uiState.expandedLaneIds.add(l.id)
      }
    }
    onRerender()
  })

  container.querySelector<HTMLButtonElement>('#timeline-collapse-all-btn')?.addEventListener('click', () => {
    uiState.expandedLaneIds.clear()
    for (const g of model.iterations) {
      for (const l of g.lanes) {
        uiState.manuallyCollapsedLaneIds.add(l.id)
      }
    }
    onRerender()
  })

  container.querySelector<HTMLButtonElement>('#timeline-close-detail-btn')?.addEventListener('click', () => {
    uiState.selectedPillId = null
    onRerender()
  })
}
