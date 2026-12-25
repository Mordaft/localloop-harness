const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./session-runner-C0ubeYVK.js","./sdlc-execution-Cyd_5jq5.js","./core-mcp-llm-BSoCQCZ0.js","./vendor-dexie-4gYTbcxE.js","./rolldown-runtime-WkwZ5CU-.js","./vendor-engram-IX8wEriF.js","./vendor-langchain-core-BBZCO89f.js","./vendor-langsmith-rQ6nYhMg.js","./vendor-zod-DKEuh8qQ.js","./vendor-langgraph-D6rASmae.js","./sdlc-nodes-gVDV7z7N.js","./index-AGrtaw3b.js","./index-XsU51WsD.css"])))=>i.map(i=>d[i]);
import{a as e,c as t,g as n,i as r,l as i,n as a,o,r as s,s as c,t as l,v as u,y as d}from"./index-AGrtaw3b.js";import{C as f,D as p,E as m,Lt as h,Nt as g,T as _,W as ee,b as v,dt as y,ft as b,it as te,k as ne,ot as re,qt as x,w as ie,y as ae}from"./core-mcp-llm-BSoCQCZ0.js";import{a as S,i as oe,n as se,o as ce,r as le,t as ue}from"./shared-DTc2QYUH.js";import{$t as de,Gt as fe,Ht as pe,Jt as me,Kt as C,Rt as he,Ut as ge,Wt as _e,Xt as ve,Yt as w,Zt as T,qt as ye,tn as be}from"./sdlc-execution-Cyd_5jq5.js";function xe(){return{expandedLaneIds:new Set,manuallyCollapsedLaneIds:new Set,selectedPillId:null,filterMode:`all`}}function E(e){return e.replace(/&/g,`&amp;`).replace(/</g,`&lt;`).replace(/>/g,`&gt;`).replace(/"/g,`&quot;`).replace(/'/g,`&#39;`)}function Se(e){if(e===void 0||!Number.isFinite(e))return`—`;if(e<1e3)return`${Math.round(e)}ms`;let t=Math.floor(e/1e3),n=Math.floor(t/60),r=t%60;if(n===0)return`${r}s`;let i=Math.floor(n/60),a=n%60;return i===0?`${n}m ${r}s`:`${i}h ${a}m`}function Ce(e){if(e===void 0)return`—`;let t=new Date(e);return Number.isNaN(t.getTime())?`—`:t.toLocaleTimeString(`es-ES`,{hour:`2-digit`,minute:`2-digit`,second:`2-digit`})}function we(e){if(!e)return`Pendiente / Sin registrar`;let t=new Date(e);return Number.isNaN(t.getTime())?`—`:t.toLocaleString(`es-ES`,{year:`numeric`,month:`2-digit`,day:`2-digit`,hour:`2-digit`,minute:`2-digit`,second:`2-digit`})}function D(e,t){if(t===`rca`)return{barBg:`bg-rose-500/80 border-rose-400 text-white`,badgeClass:`bg-rose-500/15 text-rose-400 border-rose-500/30`,dotClass:`bg-rose-500`,label:`RCA`};if(t===`remediation`&&e!==`failed`)return{barBg:e===`running`?`bg-orange-500/85 border-orange-400 text-white animate-pulse`:`bg-orange-500/75 border-orange-400 text-white`,badgeClass:`bg-orange-500/15 text-orange-400 border-orange-500/30`,dotClass:`bg-orange-400`,label:e===`running`?`Reparando`:`Reparado`};switch(e){case`completed`:return{barBg:`bg-emerald-500/75 border-emerald-400 text-white`,badgeClass:`bg-emerald-500/15 text-emerald-400 border-emerald-500/30`,dotClass:`bg-emerald-400`,label:`Completado`};case`running`:return{barBg:`bg-primary/85 border-primary text-white animate-pulse`,badgeClass:`bg-primary/15 text-primary border-primary/35`,dotClass:`bg-primary animate-ping`,label:`En curso`};case`waiting`:return{barBg:`bg-amber-500/80 border-amber-400 text-slate-950`,badgeClass:`bg-amber-500/15 text-amber-400 border-amber-500/35`,dotClass:`bg-amber-400`,label:`Esperando HITL`};case`failed`:return{barBg:`bg-red-500/80 border-red-400 text-white`,badgeClass:`bg-red-500/15 text-red-400 border-red-500/35`,dotClass:`bg-red-500`,label:`Fallido`};case`skipped`:return{barBg:`bg-bg-app/60 border-border-default border-dashed text-text-muted`,badgeClass:`bg-bg-app text-text-muted border-border-default`,dotClass:`bg-text-muted/40`,label:`Condicional`};default:return{barBg:`bg-bg-elevated border-border-default border-dashed text-text-muted`,badgeClass:`bg-bg-app text-text-muted border-border-default`,dotClass:`bg-text-muted/50`,label:`Planificado`}}}function O(e){switch(e){case`remediation`:return`Auto-remediación`;case`rca`:return`RCA Fase 5`;case`hitl`:return`HITL Humano`;case`routing`:return`Reconducción`;default:return`Planificada`}}function Te(e){switch(e){case`tether_cli`:return`<span class="rounded border border-primary/35 bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">⚡ Tether</span>`;case`assisted_hitl`:return`<span class="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">✋ HITL</span>`;case`browser_iframe_sandbox`:return`<span class="rounded border border-border-default bg-bg-app px-1.5 py-0.5 text-[10px] text-text-muted">🌐 Browser</span>`;case`js_sandbox`:return`<span class="rounded border border-border-default bg-bg-app px-1.5 py-0.5 text-[10px] text-text-muted">🧪 JS</span>`;default:return``}}function k(e,t){return t.expandedLaneIds.has(e.id)?!0:!t.manuallyCollapsedLaneIds.has(e.id)&&e.laneType===`component`&&e.isActiveComponent}function Ee(e){return`
    <div class="grid grid-cols-[minmax(220px,300px)_1fr] items-center border-b border-border-default bg-bg-card/70 px-4 py-2 text-[10px] font-mono text-text-muted">
      <div class="font-sans font-semibold uppercase tracking-wider text-text-secondary">
        Actividad / Componente (DAG Fin-Inicio)
      </div>
      <div class="relative flex items-center justify-between px-1">
        ${[0,.25,.5,.75,1].map(t=>{let n=e.timelineStartMs+Math.round(e.totalDurationMs*t),r=Math.round(e.totalDurationMs*t);return`
              <div class="flex flex-col items-center">
                <span class="text-text-secondary">${E(Ce(n))}</span>
                <span class="text-[9px] text-text-muted">+${E(Se(r))}</span>
              </div>
            `}).join(``)}
      </div>
    </div>
  `}function A(e,t){let n=D(e.status,e.kind),r=Se(e.durationMs),i=e.startedAt&&e.endedAt?`${Ce(e.startedAt)} → ${Ce(e.endedAt)}`:e.startedAt?`Inicio ${Ce(e.startedAt)}`:`Pendiente`;return`
    <div class="grid grid-cols-[minmax(220px,300px)_1fr] items-center border-t border-border-subtle/60 bg-bg-app/50 hover:bg-bg-elevated/40 transition px-4 py-1.5">
      <button
        type="button"
        data-timeline-pill="${E(e.id)}"
        class="flex items-center gap-2 pl-6 pr-2 text-left min-w-0 rounded-md py-0.5 ${t?`ring-1 ring-primary bg-primary/10`:``}"
      >
        <span class="h-1.5 w-1.5 rounded-full shrink-0 ${n.dotClass}"></span>
        <span class="truncate text-[11px] text-text-secondary font-medium">${E(e.label)}</span>
        ${e.kind===`planned`?``:`<span class="shrink-0 rounded border px-1 py-0.2 text-[9px] font-semibold ${n.badgeClass}">${E(O(e.kind))}</span>`}
        ${Te(e.verificationRoute)}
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
          data-timeline-pill="${E(e.id)}"
          title="${E(`${e.label} · ${i} (${r})`)}"
          style="left: ${e.leftPct}%; width: ${e.widthPct}%;"
          class="absolute h-5 overflow-hidden rounded-full border px-2 flex items-center justify-between gap-1 text-[10px] font-mono shadow-sm transition hover:brightness-110 ${n.barBg} ${t?`ring-2 ring-primary ring-offset-1 ring-offset-bg-app`:``}"
        >
          <span class="truncate font-sans font-semibold text-[10px]">${E(e.label)}</span>
          <span class="shrink-0 opacity-90">${E(r)}</span>
        </button>
      </div>
    </div>
  `}function De(e){return e.laneType===`component`?`<div class="flex flex-wrap items-center gap-1 pt-0.5">${(e.children.some(e=>e.nodeName===`phase2_gatekeeper`||e.nodeName===`phase3_implement_component`||e.nodeName===`phase3_unit_tests`)?[{nodeName:`phase2_technical_design`,short:`F2 Diseño`},{nodeName:`phase2_gatekeeper`,short:`F2 Gate`},{nodeName:`phase3_implement_component`,short:`F3 Código`},{nodeName:`phase3_unit_tests`,short:`F3 Test`}]:[{nodeName:`phase2_implement_component`,short:`F2 Impl (Sub-Agentes)`}]).map(t=>{let n=e.children.filter(e=>e.nodeName===t.nodeName||t.nodeName===`phase2_implement_component`&&e.nodeName===`phase2_technical_design`),r=n[n.length-1]?.status??`planned`;return`<span class="rounded border px-1 py-0.2 text-[9px] ${r===`completed`?`border-emerald-500/40 bg-emerald-500/10 text-emerald-400`:r===`running`?`border-primary/50 bg-primary/15 text-primary font-bold`:r===`waiting`?`border-amber-500/40 bg-amber-500/15 text-amber-400`:r===`failed`?`border-red-500/40 bg-red-500/15 text-red-400`:`border-border-default border-dashed bg-bg-app text-text-muted`}">${t.short}</span>`}).join(`<span class="text-[8px] text-text-muted">→</span>`)}</div>`:``}function Oe(e,t){let n=D(e.status,e.laneType===`remediation_bridge`?`rca`:void 0),r=k(e,t),i=e.children.length>0,a=e.children[e.children.length-1]?.id||e.id,o=Se(e.durationMs),s=e.dependsOn.length>0?`<span class="rounded border border-border-default bg-bg-app px-1.5 py-0.2 font-mono text-[9px] text-text-muted" title="Dependencias Fin-Inicio">← ${E(e.dependsOn.join(`, `))}</span>`:``;return`
    <div class="border-b border-border-default/70 ${e.isActiveComponent?`bg-primary/[0.04]`:``}">
      <div class="grid grid-cols-[minmax(220px,300px)_1fr] items-center px-4 py-2.5 hover:bg-bg-elevated/30 transition">
        <div class="flex items-start gap-2 pr-3 min-w-0">
          ${i?`<button
                   type="button"
                   data-toggle-lane="${E(e.id)}"
                   aria-expanded="${r?`true`:`false`}"
                   class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border border-border-default bg-bg-app text-[10px] text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition"
                   title="${r?`Colapsar detalle`:`Expandir sub-actividades`}"
                 >${r?`▾`:`▸`}</button>`:`<span class="mt-0.5 h-5 w-5 shrink-0"></span>`}
          <div class="min-w-0 flex-1 space-y-1">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="h-2 w-2 rounded-full shrink-0 ${n.dotClass}"></span>
              <button
                type="button"
                data-timeline-pill="${E(a)}"
                class="truncate text-left text-xs font-semibold text-text-primary hover:text-primary transition"
                title="${E(e.title)}"
              >${E(e.title)}</button>
            </div>
            <div class="flex flex-wrap items-center gap-1">
              <span class="rounded border px-1.5 py-0.2 text-[9px] font-semibold ${n.badgeClass}">${E(n.label)}</span>
              ${s}
              ${e.remediationCount>0?`<span class="rounded border border-orange-500/35 bg-orange-500/15 px-1.5 py-0.2 text-[9px] font-semibold text-orange-400">↻ ${e.remediationCount}</span>`:``}
              ${e.isParallelOverlap?`<span class="rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.2 text-[9px] font-semibold text-sky-400" title="Ejecución concurrente detectada">∥ Paralelo</span>`:``}
              ${Te(e.verificationRoute)}
            </div>
            ${De(e)}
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
            data-toggle-lane="${E(e.id)}"
            data-timeline-pill="${E(a)}"
            title="${E(`${e.title} · ${o} (${e.children.length} actividad(es))`)}"
            style="left: ${e.leftPct}%; width: ${e.widthPct}%;"
            class="absolute h-6 overflow-hidden rounded-full border px-2.5 flex items-center justify-between gap-1.5 text-[10px] font-mono shadow-sm transition hover:brightness-110 ${n.barBg}"
          >
            <span class="truncate font-sans font-semibold">${E(e.componentId||e.title)}</span>
            <span class="shrink-0 opacity-90">${E(o)}</span>
          </button>
        </div>
      </div>

      ${r&&i?`<div class="bg-bg-app/40">
               ${e.children.map(e=>A(e,t.selectedPillId===e.id)).join(``)}
             </div>`:``}
    </div>
  `}function j(e,t){if(!t)return``;let n=e.allPillsById[t];if(!n)return``;let r=D(n.status,n.kind);return`
    <div id="timeline-pill-detail-panel" class="rounded-2xl border border-primary/35 bg-bg-card p-4 shadow-sm space-y-3">
      <div class="flex items-start justify-between gap-3">
        <div class="space-y-1 min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span class="rounded border px-2 py-0.5 text-[10px] font-bold ${r.badgeClass}">${E(r.label)}</span>
            <span class="rounded border border-border-default bg-bg-app px-2 py-0.5 text-[10px] font-semibold text-text-secondary">${E(O(n.kind))}</span>
            <span class="rounded border border-border-default bg-bg-app px-2 py-0.5 font-mono text-[10px] text-text-muted">Iteración #${n.iteration}</span>
            ${n.componentId?`<span class="rounded border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-[10px] text-primary">${E(n.componentId)}</span>`:``}
            ${Te(n.verificationRoute)}
          </div>
          <h4 class="font-display text-sm font-bold text-text-primary">${E(n.label)}</h4>
        </div>
        <button id="timeline-close-detail-btn" type="button" class="rounded-lg border border-border-default bg-bg-app px-2.5 py-1 text-[11px] font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
          Cerrar
        </button>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-border-default bg-bg-app p-3 text-[11px]">
        <div>
          <span class="block text-[10px] uppercase tracking-wider text-text-muted">Inicio</span>
          <span class="font-mono text-text-primary">${E(we(n.startedAt))}</span>
        </div>
        <div>
          <span class="block text-[10px] uppercase tracking-wider text-text-muted">Fin</span>
          <span class="font-mono text-text-primary">${E(we(n.endedAt))}</span>
        </div>
        <div>
          <span class="block text-[10px] uppercase tracking-wider text-text-muted">Duración</span>
          <span class="font-mono font-bold text-primary">${E(Se(n.durationMs))}</span>
        </div>
        <div>
          <span class="block text-[10px] uppercase tracking-wider text-text-muted">Dependencias Fin-Inicio</span>
          <span class="font-mono text-text-primary">${n.dependsOn.length>0?E(n.dependsOn.join(`, `)):`Ninguna`}</span>
        </div>
      </div>

      ${n.summary?`<div class="rounded-xl border border-border-subtle bg-bg-app/70 px-3 py-2 text-xs text-text-secondary leading-relaxed">
               <strong class="text-text-primary">Resumen / Evidencia:</strong> ${E(n.summary)}
             </div>`:``}
    </div>
  `}function ke(e,t){let{summary:n}=e,r=n.totalPlannedActivities>0?Math.round(n.completedActivities/n.totalPlannedActivities*100):0;return`
    <div id="sdlc-timeline-root" class="flex-1 overflow-y-auto px-6 sm:px-8 py-6 space-y-5">
      <!-- Cabecera de métricas y controles -->
      <div class="rounded-2xl border border-border-default bg-bg-card p-4 shadow-sm space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="font-display text-sm font-bold text-text-primary flex items-center gap-2">
              <span>🗺️ Mapa Vivo & Timeline SDLC</span>
              ${n.isGenericSkeleton?`<span class="rounded-md border border-border-default bg-bg-app px-2 py-0.5 text-[10px] font-medium text-text-muted">Esqueleto Inicial (se expande en Fase 1)</span>`:`<span class="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-primary">${n.componentsVerified}/${n.componentsTotal} componentes verificados</span>`}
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
                class="rounded-md px-2.5 py-1 font-semibold transition ${t.filterMode===`all`?`bg-primary text-white`:`text-text-secondary hover:text-text-primary`}"
              >Todas</button>
              <button
                type="button"
                data-timeline-filter="issues_only"
                class="rounded-md px-2.5 py-1 font-semibold transition ${t.filterMode===`issues_only`?`bg-orange-500 text-white`:`text-text-secondary hover:text-text-primary`}"
              >Incidencias / Remediación (${n.remediationActivities+n.failedActivities+n.hitlActivities})</button>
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
            <span class="font-mono font-bold text-text-primary">${n.completedActivities}/${n.totalPlannedActivities} (${r}%)</span>
          </div>
          <div class="rounded-xl border border-border-subtle bg-bg-app px-3 py-2">
            <span class="block text-[10px] text-text-muted">Duración acumulada</span>
            <span class="font-mono font-bold text-primary">${E(Se(n.totalDurationMs))}</span>
          </div>
          <div class="rounded-xl border border-border-subtle bg-bg-app px-3 py-2">
            <span class="block text-[10px] text-text-muted">Iteraciones</span>
            <span class="font-mono font-bold text-text-primary">${n.iterationsCount}</span>
          </div>
          <div class="rounded-xl border border-border-subtle bg-bg-app px-3 py-2">
            <span class="block text-[10px] text-text-muted">Auto-remediaciones / RCA</span>
            <span class="font-mono font-bold ${n.remediationActivities>0?`text-orange-400`:`text-text-primary`}">${n.remediationActivities}</span>
          </div>
          <div class="rounded-xl border border-border-subtle bg-bg-app px-3 py-2">
            <span class="block text-[10px] text-text-muted">Pausas HITL</span>
            <span class="font-mono font-bold ${n.hitlActivities>0?`text-amber-400`:`text-text-primary`}">${n.hitlActivities}</span>
          </div>
        </div>
      </div>

      <!-- Grupos por Iteración (Multi-fase) -->
      ${e.iterations.map(n=>{let r=t.filterMode===`issues_only`?n.lanes.filter(e=>e.laneType===`remediation_bridge`||e.remediationCount>0||e.hitlCount>0||e.status===`failed`||e.status===`waiting`):n.lanes;return`
            <section class="rounded-2xl border border-border-default bg-bg-card overflow-hidden shadow-sm">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border-default bg-bg-elevated/40 px-4 py-2.5">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="rounded-md px-2 py-0.5 font-mono text-[10px] font-bold ${n.iteration>1?`bg-orange-500/15 text-orange-400 border border-orange-500/30`:`bg-primary/15 text-primary border border-primary/30`}">
                    Ronda #${n.iteration}
                  </span>
                  <h3 class="truncate text-xs font-bold text-text-primary">${E(n.title)}</h3>
                  ${n.triggerReason?`<span class="hidden md:inline truncate text-[11px] text-orange-400">— ${E(n.triggerReason)}</span>`:``}
                </div>
                <div class="flex items-center gap-3 font-mono text-[10px] text-text-muted shrink-0">
                  <span>Inicio: ${E(Ce(n.startedAt))}</span>
                  <span>Fin: ${E(Ce(n.endedAt))}</span>
                  <span class="font-bold text-text-secondary">${E(Se(n.durationMs))}</span>
                </div>
              </div>

              ${Ee(e)}

              <div class="divide-y divide-border-subtle/40">
                ${r.length>0?(()=>{let e=!1;return r.map(n=>{let i=``;if(n.laneType===`component`&&!e){e=!0;let t=r.filter(e=>e.laneType===`component`),n=t.length,a=t.some(e=>e.children.some(e=>e.nodeName===`phase2_gatekeeper`||e.nodeName===`phase3_implement_component`||e.nodeName===`phase3_unit_tests`));i=`
                                <div class="flex flex-wrap items-center justify-between gap-2 bg-bg-elevated/30 px-4 py-1.5 border-y border-border-default/60 text-[10px]">
                                  <span class="font-bold uppercase tracking-wider text-primary">
                                    ${a?`Fases 2 y 3 · Diseño Técnico, Gatekeeper, Construcción y Pruebas Unitarias (${n} componente${n===1?``:`s`})`:`Fase 2 · Implementación de Componentes (Diseño + Sub-Agentes) (${n} componente${n===1?``:`s`})`}
                                  </span>
                                  <span class="text-text-muted">
                                    ${a?`Haz clic en ▸ en cualquier componente para desplegar sus tiempos por sub-fase`:`Cada componente diseña y despacha sub-agentes por fichero; al terminar todos se ejecuta Fase 3 (QA Tester & Builder)`}
                                  </span>
                                </div>
                              `}return i+Oe(n,t)}).join(``)})():`<div class="px-4 py-6 text-center text-xs text-text-muted">No hay incidencias ni remediaciones registradas en esta ronda.</div>`}
              </div>
            </section>
          `}).join(``)}

      ${j(e,t.selectedPillId)}
    </div>
  `}function Ae(e,t,n,r){e.querySelectorAll(`[data-toggle-lane]`).forEach(e=>{e.addEventListener(`click`,i=>{i.stopPropagation();let a=e.dataset.toggleLane;if(!a)return;let o=t.iterations.flatMap(e=>e.lanes).find(e=>e.id===a);(o?k(o,n):n.expandedLaneIds.has(a))?(n.expandedLaneIds.delete(a),n.manuallyCollapsedLaneIds.add(a)):(n.expandedLaneIds.add(a),n.manuallyCollapsedLaneIds.delete(a)),e.dataset.timelinePill&&(n.selectedPillId=e.dataset.timelinePill),r()})}),e.querySelectorAll(`[data-timeline-pill]`).forEach(e=>{e.dataset.toggleLane||e.addEventListener(`click`,t=>{t.stopPropagation();let i=e.dataset.timelinePill;i&&(n.selectedPillId=n.selectedPillId===i?null:i,r())})}),e.querySelectorAll(`[data-timeline-filter]`).forEach(e=>{e.addEventListener(`click`,()=>{let t=e.dataset.timelineFilter;(t===`all`||t===`issues_only`)&&(n.filterMode=t,r())})}),e.querySelector(`#timeline-expand-all-btn`)?.addEventListener(`click`,()=>{n.manuallyCollapsedLaneIds.clear();for(let e of t.iterations)for(let t of e.lanes)n.expandedLaneIds.add(t.id);r()}),e.querySelector(`#timeline-collapse-all-btn`)?.addEventListener(`click`,()=>{n.expandedLaneIds.clear();for(let e of t.iterations)for(let t of e.lanes)n.manuallyCollapsedLaneIds.add(t.id);r()}),e.querySelector(`#timeline-close-detail-btn`)?.addEventListener(`click`,()=>{n.selectedPillId=null,r()})}var je=!1,Me=``,M=`chat`,Ne=new Map,Pe,Fe,Ie,N,P=!1,F=null,I=1,Le=!1,L={featureTitle:`Plataforma Web Modular`,rawBusinessLanguageText:`Como equipo de producto, necesitamos construir una aplicación modular, interactiva y de alto rendimiento que permita gestionar las operaciones clave de los usuarios con contratos tipados y validación automatizada en sandbox.`,designDocument:null,needsList:[{id:`NEED-1`,description:`Arquitectura desacoplada con lógica de dominio pura y pruebas unitarias.`,expectedImpact:`Mantenibilidad a largo plazo y reducción de regresiones.`},{id:`NEED-2`,description:`Interfaz de usuario interactiva y accesible adaptada a estándares modernos.`,expectedImpact:`Experiencia interactiva fluida y sin regresiones.`}],architectureSource:`STANDARD`,marketStandard:C,mcpUrl:``,currentSituationTitle:`Arquitectura legada monolítica sin tipado estricto ni pruebas automatizadas.`,currentSituationLimitations:[`Dificultad para escalar módulos de forma independiente.`,`Falta de contratos de integración tipados.`,`Coste de mantenimiento elevado y falta de modularidad.`],desiredSituationTitle:`Arquitectura modular limpia orientada a componentes con contratos tipados y verificación continua.`,desiredSituationCapabilities:[`Componentes desacoplados con contratos TypeScript estrictos.`,`Testing automatizado determinista en sandbox.`,`Escalabilidad elástica y observabilidad completa.`],transitionSituationTitle:`Migración progresiva con adaptadores de transición y mitigación de riesgos.`,transitionMilestones:[`Hito 1: Implementar núcleo de dominio y contratos.`,`Hito 2: Integrar interfaz interactiva y suite de auditoría E2E.`],components:[{componentId:`comp_core`,name:`Motor Core de Dominio & Reglas de Negocio`,action:`CREATE`,targetState:`DESIRED`,description:`Entidades centrales, contratos tipados y validaciones de dominio.`,dependsOn:[]},{componentId:`comp_service`,name:`Servicio de Aplicación y Casos de Uso`,action:`CREATE`,targetState:`DESIRED`,description:`Orquestación de casos de uso y gestión de estado.`,dependsOn:[`comp_core`]},{componentId:`comp_ui`,name:`Interfaz Visual e Interacción`,action:`CREATE`,targetState:`DESIRED`,description:`Componente visual interactivo y presentación.`,dependsOn:[`comp_core`,`comp_service`]}]};function Re(e){e.step1?.featureTitle&&(L.featureTitle=e.step1.featureTitle),e.step1?.rawBusinessLanguageText&&(L.rawBusinessLanguageText=e.step1.rawBusinessLanguageText),e.step1?.designDocument?L.designDocument=e.step1.designDocument:e.step1&&(L.designDocument=null),Array.isArray(e.step1?.needsList)&&e.step1.needsList.length>0&&(L.needsList=e.step1.needsList.map((e,t)=>({id:e.id||`NEED-${t+1}`,description:e.description||``,expectedImpact:e.expectedImpact||``}))),L.architectureSource=e.step2?.architectureSource===`TOGAF_MCP`||e.step2?.architectureSource===`STANDARD`?e.step2.architectureSource:e.step2?.marketStandard===`TOGAF_ENTERPRISE_ARCH_MCP`||!e.step2?.marketStandard&&e.step2?.mcpUrl?.trim()?`TOGAF_MCP`:`STANDARD`,e.step2?.marketStandard&&e.step2.marketStandard!==`TOGAF_ENTERPRISE_ARCH_MCP`&&(L.marketStandard=e.step2.marketStandard),e.step2?.mcpUrl!==void 0&&(L.mcpUrl=e.step2.mcpUrl),e.step2?.currentSituation?.title&&(L.currentSituationTitle=e.step2.currentSituation.title),Array.isArray(e.step2?.currentSituation?.limitationsOrCapabilities)&&(L.currentSituationLimitations=[...e.step2.currentSituation.limitationsOrCapabilities]),e.step2?.desiredSituation?.title&&(L.desiredSituationTitle=e.step2.desiredSituation.title),Array.isArray(e.step2?.desiredSituation?.limitationsOrCapabilities)&&(L.desiredSituationCapabilities=[...e.step2.desiredSituation.limitationsOrCapabilities]),e.step2?.transitionSituation?.title&&(L.transitionSituationTitle=e.step2.transitionSituation.title),Array.isArray(e.step2?.transitionSituation?.limitationsOrCapabilities)&&(L.transitionMilestones=[...e.step2.transitionSituation.limitationsOrCapabilities]),Array.isArray(e.step3?.featureComponentMappings)&&e.step3.featureComponentMappings.length>0&&(L.components=e.step3.featureComponentMappings.map(e=>({componentId:e.componentId,name:e.name,action:e.action||`CREATE`,targetState:e.targetState||`DESIRED`,description:e.description||``,dependsOn:Array.isArray(e.dependsOn)?[...e.dependsOn]:[]})))}function ze(e){I=1,Le=!1,e?.preserveBusinessDefinition??!0?e?.initiativeTitle&&(!L.featureTitle||L.featureTitle===`Plataforma Web Modular`)&&(L.featureTitle=e.initiativeTitle):(L.featureTitle=e?.initiativeTitle||`Plataforma Web Modular`,L.rawBusinessLanguageText=``,L.designDocument=null,L.needsList=[{id:`NEED-1`,description:``,expectedImpact:``}],L.architectureSource=`STANDARD`,L.marketStandard=C,L.mcpUrl=``,L.currentSituationTitle=``,L.currentSituationLimitations=[``],L.desiredSituationTitle=``,L.desiredSituationCapabilities=[``],L.transitionSituationTitle=``,L.transitionMilestones=[``],L.components=[{componentId:`comp_core`,name:`Motor Core de Dominio & Reglas de Negocio`,action:`CREATE`,targetState:`DESIRED`,description:`Entidades centrales, contratos tipados y validaciones de dominio.`,dependsOn:[]},{componentId:`comp_service`,name:`Servicio de Aplicación y Casos de Uso`,action:`CREATE`,targetState:`DESIRED`,description:`Orquestación de casos de uso y gestión de estado.`,dependsOn:[`comp_core`]},{componentId:`comp_ui`,name:`Interfaz Visual e Interacción`,action:`CREATE`,targetState:`DESIRED`,description:`Componente visual interactivo y presentación.`,dependsOn:[`comp_core`,`comp_service`]}])}function Be(e){let t=`# Especificación de Fase 0: Descubrimiento y Arquitectura

`;return t+=`## 1. Necesidades de Negocio
`,t+=`* **Iniciativa:** ${e.featureTitle}\n`,t+=`* **Narrativa:**\n${e.rawBusinessLanguageText}\n`,e.designDocument&&(t+=`* **Diseño Conceptual / Sistema de Diseño:** ${e.designDocument.name} (${e.designDocument.mimeType})${e.designDocument.description?` - ${e.designDocument.description}`:``}\n`),t+=`
`,t+=`### Lista de Necesidades de Negocio
`,e.needsList.forEach((e,n)=>{let r=(e.description||``).trim(),i=(e.expectedImpact||``).trim();if(!i){let t=r.match(/^(.*?)(?:\s*(?:\*\(|\(\*?|\()(?:Impacto|Impact):\s*(.*?)(?:\)\*|\*\)|\))\s*)$/i);t&&(r=t[1].trim(),i=t[2].trim(),e.description=r,e.expectedImpact=i)}let a=i?` *(Impacto: ${i})*`:``;t+=`${n+1}. **${e.id||`NEED-${n+1}`}**: ${r}${a}\n`}),t+=`
## 2. Arquitectura Empresarial (Caso de Negocio)
`,e.architectureSource===`TOGAF_MCP`?(t+=`* **Origen de Arquitectura:** MCP Arquitectura Empresarial (TOGAF)
`,t+=`* **Marco Estándar:** ${me}\n`,e.mcpUrl&&(t+=`* **Conexión MCP:** ${e.mcpUrl}\n`)):(t+=`* **Origen de Arquitectura:** Estándar de Arquitectura
`,t+=`* **Marco Estándar:** ${e.marketStandard}\n`),t+=`
### Situación Actual (As-Is)
`,t+=`${e.currentSituationTitle}\n`,e.currentSituationLimitations.forEach(e=>{t+=`- [Limitación]: ${e}\n`}),t+=`
### Situación Deseada (To-Be)
`,t+=`${e.desiredSituationTitle}\n`,e.desiredSituationCapabilities.forEach(e=>{t+=`- [Capacidad Objetivo]: ${e}\n`}),(e.transitionSituationTitle||e.transitionMilestones.length>0)&&(t+=`
### Situación de Transición (Estadio Intermedio)
`,t+=`${e.transitionSituationTitle}\n`,e.transitionMilestones.forEach(e=>{t+=`- [Hito]: ${e}\n`})),t+=`
## 3. Arquitectura de Soluciones & Componentes
`,e.components.forEach(e=>{t+=`- **[${e.action}] ${e.name}** (\`${e.componentId}\` - ${e.targetState})\n`,t+=`  - Depende de: ${e.dependsOn.join(`, `)||`Ninguno`}\n`,t+=`  - Descripción: ${e.description}\n`}),t}function Ve(e){if(!e||e.trim().length===0)return;let t=e.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*Iniciativa:\*\*\s*(.*)/i);t&&t[1]?.trim()&&(L.featureTitle=t[1].trim());let n=e.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*Narrativa:\*\*\s*\r?\n([\s\S]*?)(?=\r?\n###|\r?\n##|\r?\n\*\s*\*\*Diseño|$)/i);n&&n[1]?.trim()&&(L.rawBusinessLanguageText=n[1].trim());let r=e.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*(?:Diseño Conceptual \/ Sistema de Diseño|Diseño Gráfico Conceptual o Sistema de Diseño):\*\*\s*([^\r\n]+)/i);if(r&&r[1]?.trim()){let e=r[1].trim(),t=e,n=`image/png`,i=``,a=e.match(/^(.*?)\s*\(([^)]+)\)(?:\s*(?:-|\u2013)\s*(.*))?$/);if(a)t=a[1]?.trim()||``,n=a[2]?.trim()||`image/png`,i=a[3]?.trim()||``;else{let n=e.indexOf(` - `);n===-1?t=e.trim():(t=e.slice(0,n).trim(),i=e.slice(n+3).trim())}t&&(L.designDocument={name:t,mimeType:n,dataUrl:L.designDocument?.name===t?L.designDocument.dataUrl:``,description:i})}let i=e.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*Origen de Arquitectura:\*\*\s*([^\r\n]+)/i),a=null;i&&i[1]?.trim()&&(a=/mcp|togaf_mcp/i.test(i[1])?`TOGAF_MCP`:`STANDARD`,L.architectureSource=a);let o=e.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*Marco Estándar:\*\*\s*([^\r\n|]+)/i),s=null;if(o&&o[1]?.trim()){let e=o[1].trim();if(e===`TOGAF_ENTERPRISE_ARCH_MCP`)s=me,a||(L.architectureSource=`TOGAF_MCP`);else{let t=T(e);t&&(s=t.id,L.marketStandard=t.id,a||(L.architectureSource=`STANDARD`))}}let c=e.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*Conexión MCP:\*\*\s*(https?:\/\/[^\s\r\n]+)/i);c&&c[1]?.trim()?(L.mcpUrl=c[1].trim(),a||s&&s!==`TOGAF_ENTERPRISE_ARCH_MCP`||(L.architectureSource=`TOGAF_MCP`)):a===`STANDARD`&&(L.mcpUrl=``);let l=e.match(/### Lista de Necesidades de Negocio\s*\r?\n([\s\S]*?)(?=\r?\n##|$)/i),u=l?l[1]:e,d=Array.from(u.matchAll(/^\s*(?:\d+[\.\)]|-|\*)\s+(?:\*\*([^*]+)\*\*:\s*)?(.*?)(?:\s*(?:\*\(|\(\*?|\()(?:Impacto|Impact):\s*(.*?)(?:\)\*|\*\)|\))\s*)?\s*$/gim));d.length>0&&(L.needsList=d.map((e,t)=>{let n=e[2]?.trim()||``,r=e[3]?.trim()||``;if(!r){let e=n.match(/^(.*?)(?:\s*(?:\*\(|\(\*?|\()(?:Impacto|Impact):\s*(.*?)(?:\)\*|\*\)|\))\s*)$/i);e&&(n=e[1].trim(),r=e[2].trim())}return{id:e[1]?.trim()||`NEED-${t+1}`,description:n,expectedImpact:r}}));let f=e.match(/### Situación Actual \(As-Is\)\s*\r?\n([\s\S]*?)(?=\r?\n###|\r?\n##|$)/i);if(f&&f[1]){let e=f[1].split(/\r?\n/).map(e=>e.trim()).filter(Boolean),t=e=>/^[-*]\s+/.test(e),n=e.find(e=>!t(e));n&&(L.currentSituationTitle=n);let r=e.filter(e=>t(e));r.length>0&&(L.currentSituationLimitations=r.map(e=>e.replace(/^[-*]\s*(\[Limitación\]:\s*)?/i,``).trim()))}let p=e.match(/### Situación Deseada \(To-Be\)\s*\r?\n([\s\S]*?)(?=\r?\n###|\r?\n##|$)/i);if(p&&p[1]){let e=p[1].split(/\r?\n/).map(e=>e.trim()).filter(Boolean),t=e=>/^[-*]\s+/.test(e),n=e.find(e=>!t(e));n&&(L.desiredSituationTitle=n);let r=e.filter(e=>t(e));r.length>0&&(L.desiredSituationCapabilities=r.map(e=>e.replace(/^[-*]\s*(\[Capacidad Objetivo\]:\s*)?/i,``).trim()))}let m=e.match(/### Situación de Transición[^\r\n]*\s*\r?\n([\s\S]*?)(?=\r?\n###|\r?\n##|$)/i);if(m&&m[1]){let e=m[1].split(/\r?\n/).map(e=>e.trim()).filter(Boolean),t=e=>/^[-*]\s+/.test(e),n=e.find(e=>!t(e));n&&(L.transitionSituationTitle=n);let r=e.filter(e=>t(e));r.length>0&&(L.transitionMilestones=r.map(e=>e.replace(/^[-*]\s*(\[Hito\]:\s*)?/i,``).trim()))}let h=Array.from(e.matchAll(/[-*]\s*\*\*\[(CREATE|EVOLVE)\]\s*(.*?)\*\*\s*\(`([^`]+)`\s*-\s*(DESIRED|TRANSITION)\)([\s\S]*?)(?=\r?\n[-*]\s*\*\*\[|\r?\n##|$)/gi));h.length>0&&(L.components=h.map(e=>{let t=e[1].toUpperCase(),n=e[2].trim(),r=e[3].trim(),i=e[4].toUpperCase(),a=e[5]||``,o=a.match(/Depende de:\s*([^\r\n]+)/i),s=a.match(/Descripción:\s*([^\r\n]+)/i),c=o&&o[1]?.trim()!==`Ninguno`?o[1].split(`,`).map(e=>e.trim()).filter(Boolean):[];return{componentId:r,name:n,action:t,targetState:i,description:s?s[1].trim():``,dependsOn:c}}))}function R(e){if(Le){let t=e.querySelector(`#p0-markdown-textarea`);t&&Ve(t.value);return}let t=e.querySelector(`#step1-title-input`);t&&t.value.trim().length>0&&(L.featureTitle=t.value.trim());let n=e.querySelector(`#step1-raw-text-input`);n&&(L.rawBusinessLanguageText=n.value.trim());let r=e.querySelector(`#step1-design-desc-input`);r&&L.designDocument&&(L.designDocument.description=r.value.trim()),e.querySelectorAll(`[data-need-desc]`).forEach(e=>{let t=Number(e.dataset.needDesc);L.needsList[t]&&(L.needsList[t].description=e.value)}),e.querySelectorAll(`[data-need-impact]`).forEach(e=>{let t=Number(e.dataset.needImpact);L.needsList[t]&&(L.needsList[t].expectedImpact=e.value)}),L.needsList.forEach(e=>{if(!e.expectedImpact?.trim()&&e.description?.trim()){let t=e.description.match(/^(.*?)(?:\s*(?:\*\(|\(\*?|\()(?:Impacto|Impact):\s*(.*?)(?:\)\*|\*\)|\))\s*)$/i);t&&(e.description=t[1].trim(),e.expectedImpact=t[2].trim())}});let i=e.querySelector(`input[name="step2-arch-source"]:checked`);i&&(i.value===`STANDARD`||i.value===`TOGAF_MCP`)&&(L.architectureSource=i.value);let a=e.querySelector(`#step2-standard-select`);a&&(L.marketStandard=a.value);let o=e.querySelector(`#step2-mcp-input`);o&&(L.mcpUrl=o.value.trim());let s=e.querySelector(`#step2-cur-title`);s&&(L.currentSituationTitle=s.value.trim()),e.querySelectorAll(`[data-cur-limit]`).forEach(e=>{let t=Number(e.dataset.curLimit);t<L.currentSituationLimitations.length&&(L.currentSituationLimitations[t]=e.value)});let c=e.querySelector(`#step2-des-title`);c&&(L.desiredSituationTitle=c.value.trim()),e.querySelectorAll(`[data-des-cap]`).forEach(e=>{let t=Number(e.dataset.desCap);t<L.desiredSituationCapabilities.length&&(L.desiredSituationCapabilities[t]=e.value)});let l=e.querySelector(`#step2-trans-title`);l&&(L.transitionSituationTitle=l.value.trim()),e.querySelectorAll(`[data-trans-mile]`).forEach(e=>{let t=Number(e.dataset.transMile);t<L.transitionMilestones.length&&(L.transitionMilestones[t]=e.value)}),e.querySelectorAll(`[data-comp-name]`).forEach(e=>{let t=Number(e.dataset.compName);L.components[t]&&(L.components[t].name=e.value)}),e.querySelectorAll(`[data-comp-action]`).forEach(e=>{let t=Number(e.dataset.compAction);L.components[t]&&(L.components[t].action=e.value)}),e.querySelectorAll(`[data-comp-state]`).forEach(e=>{let t=Number(e.dataset.compState);L.components[t]&&(L.components[t].targetState=e.value)}),e.querySelectorAll(`[data-comp-id]`).forEach(e=>{let t=Number(e.dataset.compId);L.components[t]&&(L.components[t].componentId=e.value)}),e.querySelectorAll(`[data-comp-deps]`).forEach(e=>{let t=Number(e.dataset.compDeps);L.components[t]&&(L.components[t].dependsOn=e.value.split(`,`).map(e=>e.trim()).filter(Boolean))}),e.querySelectorAll(`[data-comp-desc]`).forEach(e=>{let t=Number(e.dataset.compDesc);L.components[t]&&(L.components[t].description=e.value)})}function He(e){let t=w(e)||T(e)||w(`FEATURE_BASED_MODULAR`);return`
    <div class="flex flex-wrap items-center gap-2 mb-1">
      <span class="inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${t.complexityBadge===`Sencilla`?`border-emerald-500/30 bg-emerald-500/10 text-emerald-300`:t.complexityBadge===`Intermedia`?`border-sky-500/30 bg-sky-500/10 text-sky-300`:`border-amber-500/30 bg-amber-500/10 text-amber-300`}">
        Complejidad: ${B(t.complexityBadge)}
      </span>
      <span class="text-[11px] font-semibold text-text-primary">${B(t.shortLabel)}</span>
    </div>
    <p class="text-[11px] leading-relaxed text-text-secondary">${B(t.whenToUse)}</p>
    <p class="mt-1 text-[11px] text-text-muted"><strong class="text-text-secondary">Estructura típica:</strong> ${B(t.structureHint)}</p>
  `}function Ue(){L.featureTitle=`Plataforma Web Modular`,L.rawBusinessLanguageText=`Como equipo de producto, necesitamos construir una aplicación modular, interactiva y de alto rendimiento que permita gestionar las operaciones clave de los usuarios con contratos tipados y validación automatizada en sandbox.`,L.needsList=[{id:`NEED-1`,description:`Arquitectura desacoplada con lógica de dominio pura y pruebas unitarias.`,expectedImpact:`Mantenibilidad a largo plazo y reducción de regresiones.`},{id:`NEED-2`,description:`Interfaz de usuario interactiva y accesible adaptada a estándares modernos.`,expectedImpact:`Experiencia interactiva fluida y sin regresiones.`}],L.architectureSource=`STANDARD`,L.marketStandard=C,L.mcpUrl=``,L.currentSituationTitle=`Arquitectura legada monolítica sin tipado estricto ni pruebas automatizadas.`,L.currentSituationLimitations=[`Dificultad para escalar módulos de forma independiente.`,`Falta de contratos de integración tipados.`,`Coste de mantenimiento elevado y falta de modularidad.`],L.desiredSituationTitle=`Arquitectura modular limpia orientada a componentes con contratos tipados y verificación continua.`,L.desiredSituationCapabilities=[`Componentes desacoplados con contratos TypeScript estrictos.`,`Testing automatizado determinista en sandbox.`,`Escalabilidad elástica y observabilidad completa.`],L.transitionSituationTitle=`Migración progresiva con adaptadores de transición y mitigación de riesgos.`,L.transitionMilestones=[`Hito 1: Implementar núcleo de dominio y contratos.`,`Hito 2: Integrar interfaz interactiva y suite de auditoría E2E.`],L.components=[{componentId:`comp_core`,name:`Motor Core de Dominio & Reglas de Negocio`,action:`CREATE`,targetState:`DESIRED`,description:`Entidades centrales, contratos tipados y validaciones de dominio.`,dependsOn:[]},{componentId:`comp_service`,name:`Servicio de Aplicación y Casos de Uso`,action:`CREATE`,targetState:`DESIRED`,description:`Orquestación de casos de uso y gestión de estado.`,dependsOn:[`comp_core`]},{componentId:`comp_ui`,name:`Interfaz Visual e Interacción`,action:`CREATE`,targetState:`DESIRED`,description:`Componente visual interactivo y presentación.`,dependsOn:[`comp_core`,`comp_service`]}]}function z(e){return e.replace(/&/g,`&amp;`).replace(/</g,`&lt;`).replace(/>/g,`&gt;`)}function B(e){return e.replace(/&/g,`&amp;`).replace(/</g,`&lt;`).replace(/>/g,`&gt;`).replace(/"/g,`&quot;`).replace(/'/g,`&#39;`)}function V(e){return B(e).replace(/`/g,`&#96;`).replace(/[\r\n]+/g,` `)}function H(e){let t=new Set([`color`,`background-color`,`background`,`font-weight`,`font-size`,`font-style`,`text-decoration`,`border-radius`,`padding`,`margin`]),n=e.split(`;`),r=[];for(let e of n){let n=e.indexOf(`:`);if(n>0){let i=e.slice(0,n).trim().toLowerCase(),a=e.slice(n+1).trim();i&&a&&t.has(i)&&(/[<>()"']|javascript:/i.test(a)||r.push(`${i}: ${a}`))}}return r.join(`; `)}function We(e){if(!e)return``;let t=e.replace(/\r\n/g,`
`);t=t.replace(/([^\n|]+)\s+(\|[^\n|]+(?:\|[^\n|]+)+\|\s*\|:?-+:?)/g,`$1
$2`),t=t.replace(/(\|\s*)((?:#{1,6}|---|---|\d+\.|Estado\s+Final|[A-Z]\.)\s+[^\n]+)$/gm,`$1
$2`),t=t.replace(/(^|\n)([^\n]*\|:?-+:?[^\n]*)/g,(e,t,n)=>/\|\s*\|/.test(n)?t+n.replace(/\|\s*\|/g,`|
|`):t+n),t=t.replace(/(^|\n)(Cliente:[^\n]+)/g,(e,t,n)=>t+n.replace(/\s+(Proyecto:)/g,`
$1`).replace(/\s+(Responsable de QA:)/g,`
$1`).replace(/\s+(Estado del Componente:)/g,`
$1`));let n=[];t=t.replace(/```([a-zA-Z0-9_\-]+)?(?:\n([\s\S]*?)(?:```|$)|(?:\s+([^\n`][\s\S]*?)(?:```|$))|$)/g,(e,t,r,i)=>{let a=n.length,o=(t||``).trim(),s=(r??i??``).trimEnd();o===`log`?s=s.replace(/\s+\[(INFO|WARN|ERROR|SUCCESS)\]/g,`
[$1]`):o===`html`&&!s.includes(`
`)&&(s=s.replace(/>\s*</g,`>
<`));let c=z(s);if(o.toLowerCase()===`mermaid`){if(!e.trimEnd().endsWith("```")){let e=`<div class="my-2.5 overflow-hidden rounded-xl border border-border-default bg-bg-app shadow-sm"><div class="flex items-center justify-between border-b border-border-default bg-bg-card/70 px-3 py-1 font-mono text-[10px] text-text-muted"><span class="font-bold uppercase text-primary">MERMAID (Generando diagrama...)</span></div><pre class="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-text-primary whitespace-pre"><code>${c}</code></pre></div>`;return n.push(e),`\n___LOCALLOOP_CODE_BLOCK_${a}___\n`}let t=`<div class="my-3 overflow-hidden rounded-xl border border-border-default bg-bg-card/40 shadow-sm">
          <div class="flex items-center justify-between border-b border-border-default bg-bg-card/70 px-3 py-1.5 font-mono text-[10px] text-text-muted">
            <span class="flex items-center gap-1.5 font-bold uppercase text-primary">
              <span>📊</span> Diagrama Mermaid
            </span>
          </div>
          <div class="mermaid-container flex justify-center overflow-x-auto p-4 bg-bg-app/60">
            <pre class="mermaid text-xs font-mono text-text-secondary leading-relaxed">${c}</pre>
          </div>
        </div>`;return n.push(t),`\n___LOCALLOOP_CODE_BLOCK_${a}___\n`}let l=`<div class="my-2.5 overflow-hidden rounded-xl border border-border-default bg-bg-app shadow-sm">${o?`<div class="flex items-center justify-between border-b border-border-default bg-bg-card/70 px-3 py-1 font-mono text-[10px] text-text-muted"><span class="font-bold uppercase text-primary">${z(o)}</span></div>`:``}<pre class="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-text-primary whitespace-pre"><code>${c}</code></pre></div>`;return n.push(l),`\n___LOCALLOOP_CODE_BLOCK_${a}___\n`}),t=t.replace(/`\s*(log|html|json|ts|typescript|js|javascript|css|bash|sh|shell|mermaid)\s+([^`]+?)`/g,(e,t,r)=>{let i=n.length,a=t.trim(),o=r.trim();a===`log`?o=o.replace(/\s+\[(INFO|WARN|ERROR|SUCCESS)\]/g,`
[$1]`):a===`html`&&(o=o.replace(/>\s*</g,`>
<`));let s=z(o),c=`<div class="my-2.5 overflow-hidden rounded-xl border border-border-default bg-bg-app shadow-sm"><div class="flex items-center justify-between border-b border-border-default bg-bg-card/70 px-3 py-1 font-mono text-[10px] text-text-muted"><span class="font-bold uppercase text-primary">${z(a)}</span></div><pre class="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-text-primary whitespace-pre"><code>${s}</code></pre></div>`;return n.push(c),`\n___LOCALLOOP_CODE_BLOCK_${i}___\n`});let r=[];t=t.replace(/<span\s+style=(["'])(.*?)\1\s*>(.*?)<\/span>/gi,(e,t,n,i)=>{let a=r.length,o=`<span style="${V(H(n))}">${z(i)}</span>`;return r.push(o),`___LOCALLOOP_SAFE_SPAN_${a}___`});let i=[],a=t.split(`
`),o=[],s=0;for(;s<a.length;){let e=a[s],t=s+1<a.length?a[s+1]:``,n=e.includes(`|`)&&e.trim().length>1,r=t.includes(`|`)&&/^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(t.trim());if(n&&r){let n=[e,t];for(s+=2;s<a.length;){let e=a[s];if(!e.trim()||!e.includes(`|`)||/^\s*(#{1,6}\s|---|\*\*\*)/.test(e))break;n.push(e),s++}let r=n[0],c=n[1],l=n.slice(2),u=e=>{let t=e.trim();return t.startsWith(`|`)&&(t=t.slice(1)),t.endsWith(`|`)&&(t=t.slice(0,-1)),t.split(`|`).map(e=>e.trim())},d=u(r),f=u(c).map(e=>{let t=e.startsWith(`:`),n=e.endsWith(`:`);return t&&n?`text-center`:n?`text-right`:`text-left`}),p=`<div class="my-3 overflow-x-auto rounded-xl border border-border-default bg-bg-app/40 shadow-sm"><table class="w-full text-left text-xs border-collapse"><thead><tr class="border-b border-border-default bg-bg-card font-semibold text-text-primary">`;for(let e=0;e<d.length;e++){let t=f[e]||`text-left`;p+=`<th class="py-2.5 px-3 text-[11px] font-bold uppercase tracking-wider text-text-primary ${t}">${z(d[e])}</th>`}p+=`</tr></thead><tbody class="divide-y divide-border-default/50">`;for(let e of l){let t=u(e);p+=`<tr class="hover:bg-primary/[0.04] transition-colors">`;for(let e=0;e<d.length;e++){let n=f[e]||`text-left`,r=t[e]===void 0?``:t[e];p+=`<td class="py-2 px-3 text-text-secondary ${n}">${z(r)}</td>`}p+=`</tr>`}p+=`</tbody></table></div>`;let m=i.length;i.push(p),o.push(`___LOCALLOOP_TABLE_${m}___`)}else o.push(e),s++}t=o.join(`
`);let c=z(t);c=c.replace(/&lt;br\s*\/?&gt;/gi,`<br />`),c=c.replace(/^\s*([-*_]\s*){3,}\s*$/gim,`<hr class="my-3 border-0 border-t border-border-default" />`),c=c.replace(/^######\s+(.*$)/gim,`<h6 class="text-[10px] font-bold uppercase tracking-wider text-text-muted mt-2 mb-1">$1</h6>`),c=c.replace(/^#####\s+(.*$)/gim,`<h5 class="text-[11px] font-bold text-text-secondary mt-2 mb-1">$1</h5>`),c=c.replace(/^####\s+(.*$)/gim,`<h4 class="text-xs font-bold text-text-primary mt-2 mb-1">$1</h4>`),c=c.replace(/^###\s+(.*$)/gim,`<h3 class="text-xs font-bold uppercase tracking-wider text-primary mt-3 mb-1.5">$1</h3>`),c=c.replace(/^##\s+(.*$)/gim,`<h2 class="text-sm font-bold text-text-primary mt-3 mb-2">$1</h2>`),c=c.replace(/^#\s+(.*$)/gim,`<h1 class="text-base font-bold text-text-primary mt-3 mb-2">$1</h1>`),c=c.replace(/^\s*■\s+(.*$)/gim,`<h2 class="text-sm font-bold text-text-primary mt-3 mb-2 flex items-center gap-1.5"><span class="text-primary text-xs">■</span> $1</h2>`),c=c.replace(/^\s*([A-Z])\.\s+(.*$)/gim,`<h4 class="text-xs font-bold uppercase tracking-wider text-primary mt-2.5 mb-1"><span class="inline-block w-4 font-mono text-accent">$1.</span> $2</h4>`),c=c.replace(/^\s*&gt;\s+(.*$)/gim,`<blockquote class="border-l-2 border-primary/60 pl-3 my-2 text-text-secondary italic text-xs">$1</blockquote>`),c=c.replace(/^\s*(\d+)\.\s+(.*$)/gim,`<div class="flex items-start gap-2.5 my-1.5"><span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-bold text-primary mt-0.5">$1</span><div class="leading-relaxed text-xs text-text-primary">$2</div></div>`),c=c.replace(/^\s{2,}[\*\-]\s+(.*$)/gim,`<div class="flex items-start gap-2 my-1 ml-4"><span class="h-1.5 w-1.5 rounded-full bg-primary/60 shrink-0 mt-1.5"></span><div class="leading-relaxed text-xs text-text-secondary">$1</div></div>`),c=c.replace(/^\s*[\*\-]\s+(.*$)/gim,`<div class="flex items-start gap-2 my-1"><span class="h-1.5 w-1.5 rounded-full bg-primary shrink-0 mt-1.5"></span><div class="leading-relaxed text-xs text-text-primary">$1</div></div>`),c=c.replace(/\*\*([^\n]+?)\*\*/gim,`<strong class="font-semibold text-text-primary">$1</strong>`),c=c.replace(/\*([^\*\n]+)\*/gim,`<em class="italic text-text-secondary">$1</em>`),c=c.replace(/`([^`\n]+)`/gim,`<code class="rounded bg-bg-app px-1.5 py-0.5 font-mono text-[11px] text-accent border border-border-default break-words [overflow-wrap:anywhere] max-w-full inline-block align-baseline">$1</code>`);let l=c.split(`
`),u=[];for(let e=0;e<l.length;e++){let t=l[e],n=e+1<l.length?l[e+1]:void 0;if(!t.trim()){u.push(`<div class="h-2"></div>`);continue}let r=t.startsWith(`<h1`)||t.startsWith(`<h2`)||t.startsWith(`<h3`)||t.startsWith(`<h4`)||t.startsWith(`<h5`)||t.startsWith(`<h6`)||t.startsWith(`<div class="flex`)||t.startsWith(`<div class="h-2`)||t.startsWith(`<blockquote`)||t.startsWith(`<hr`)||t.includes(`___LOCALLOOP_TABLE_`)||t.includes(`___LOCALLOOP_CODE_BLOCK_`),i=n===void 0||!n.trim()||n.startsWith(`<h1`)||n.startsWith(`<h2`)||n.startsWith(`<h3`)||n.startsWith(`<h4`)||n.startsWith(`<h5`)||n.startsWith(`<h6`)||n.startsWith(`<div`)||n.startsWith(`<blockquote`)||n.startsWith(`<hr`)||n.includes(`___LOCALLOOP_TABLE_`)||n.includes(`___LOCALLOOP_CODE_BLOCK_`);!r&&!i?u.push(t+`<br />`):u.push(t)}return c=u.join(`
`),c=c.replace(/(?:<div class="h-2"><\/div>\s*){2,}/g,`<div class="h-2"></div>`),c=c.replace(/___LOCALLOOP_TABLE_(\d+)___/g,(e,t)=>{let n=i[Number(t)]||``;return n=n.replace(/&lt;br\s*\/?&gt;/gi,`<br />`),n=n.replace(/\*\*([^\n]+?)\*\*/gim,`<strong class="font-semibold text-text-primary">$1</strong>`),n=n.replace(/\*([^\*\n]+)\*/gim,`<em class="italic text-text-secondary">$1</em>`),n=n.replace(/`([^`\n]+)`/gim,`<code class="rounded bg-bg-app px-1.5 py-0.5 font-mono text-[11px] text-accent border border-border-default break-words [overflow-wrap:anywhere] max-w-full">$1</code>`),n=n.replace(/✅\s*PASS\b/g,`<span class="inline-flex items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-accent">✅ PASS</span>`),n=n.replace(/❌\s*FAIL\b/g,`<span class="inline-flex items-center gap-1 rounded bg-coral/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-coral">❌ FAIL</span>`),n}),c=c.replace(/___LOCALLOOP_CODE_BLOCK_(\d+)___/g,(e,t)=>n[Number(t)]||``),c=c.replace(/___LOCALLOOP_SAFE_SPAN_(\d+)___/g,(e,t)=>r[Number(t)]||``),c}function U(e){return/definici[oó]n formal de fase 0/i.test(e)}function Ge(e){let t=-1;for(let n=0;n<e.length;n++){let r=e[n];r.role===`user`&&U(r.content)&&(t=n)}let n=new Set,r=[],i=``;for(let a=0;a<e.length;a++){let o=e[a],s=o.content.trim();if(!s||s===`Definición y elaboración de software con SDLC Graph`)continue;let c=s.replace(/\s+/g,` `);if(o.role===`assistant`){if(n.has(c))continue;n.add(c),i=``,r.push(o)}else if(o.role===`user`){if(U(s)&&a!==t||c===i)continue;i=c,r.push(o)}else i=``,r.push(o)}return r}function W(e){let t=e.trim();return t===`[LOCALLOOP_PHASE1_APPROVE]`?`Aprobación formal de Fase 1: confirmo que la planificación de proyectos, módulos, componentes, relaciones y orden lógico es coherente y completa.`:t.replace(`[LOCALLOOP_PHASE1_APPROVE]`,``).replace(`[LOCALLOOP_TETHER_CONNECTED_RETRY]`,``).trim()||t}function Ke(e){if(e.role===`user`){let t=W(e.content);return`
      <div data-message-role="user" data-message-content="${V(e.content)}" class="ml-auto max-w-3xl w-full rounded-2xl rounded-tr-sm border border-primary/30 bg-primary/[0.06] dark:bg-primary/[0.12] p-5 text-xs text-text-primary shadow-sm space-y-3 transition-all">
        <div class="flex items-center justify-between border-b border-primary/20 pb-2 text-[11px]">
          <div class="flex items-center gap-1.5 font-bold text-primary">
            ${d(`sparkles`,`h-3.5 w-3.5 text-primary`)}
            <span>Tú (Usuario)</span>
          </div>
          <span class="rounded bg-primary/15 border border-primary/25 px-2 py-0.5 font-mono text-[10px] font-semibold text-primary">
            Prompt / Definición
          </span>
        </div>
        <div class="leading-relaxed space-y-2 text-text-primary">
          ${We(t)}
        </div>
      </div>
    `}if(e.role===`tool`)return`
      <div data-message-role="tool" data-message-content="${V(e.content)}" class="max-w-3xl w-full rounded-xl border border-border-default bg-bg-app/80 px-4 py-3 font-mono text-[11px] text-text-secondary">
        <div class="flex items-center gap-2 text-accent">
          ${d(`wrench-screwdriver`,`h-3.5 w-3.5`)}
          <span class="font-semibold">${B(e.toolName??`tool`)}</span>
        </div>
        <pre class="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-[10px] text-text-muted">${B(e.content)}</pre>
      </div>
    `;let t=e.tokenUsage?`
      <div class="flex items-center gap-1.5 rounded-lg bg-bg-app border border-border-default px-2.5 py-1 text-[10px] font-mono text-text-secondary">
        <span class="text-text-muted">Tokens:</span>
        <span title="Tokens de Contexto / Entrada">Contexto: <strong class="text-text-primary">${e.tokenUsage.promptTokens.toLocaleString()}</strong></span>
        <span class="text-border-default">|</span>
        <span title="Tokens Generados / Salida">Salida: <strong class="text-text-primary">${e.tokenUsage.completionTokens.toLocaleString()}</strong></span>
      </div>
    `:``,n=e.phaseName?`<span class="rounded bg-primary/15 border border-primary/30 px-2 py-0.5 text-[10px] font-mono font-semibold text-primary">${B(e.phaseName)}</span>`:``;return`
    <div data-message-role="assistant" data-message-content="${V(e.content)}" class="max-w-3xl w-full rounded-2xl border border-border-default bg-bg-card p-6 text-xs text-text-primary shadow-sm space-y-3">
      <div class="flex items-center justify-between border-b border-border-default pb-2.5 text-[11px]">
        <div class="flex items-center gap-2">
          <div class="flex items-center gap-1.5 font-bold text-primary">
            ${d(`sparkles`,`h-3.5 w-3.5 text-primary`)}
            <span>LocalLoop (SDLC Agent)</span>
          </div>
          ${n}
        </div>
        ${t}
      </div>
      ${e.thought&&g().renderThinking?`
            <details class="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-[11px] text-text-secondary">
              <summary class="cursor-pointer font-semibold text-primary select-none">Razonamiento del Agente (&lt;think&gt;)</summary>
              <pre class="mt-2 whitespace-pre-wrap font-mono text-[10px] text-text-muted">${B(e.thought)}</pre>
            </details>
          `:``}
      <div class="leading-relaxed space-y-2 text-text-secondary">${We(e.content)}</div>
    </div>
  `}function G(e){return e?e===`COMPLETED`?7:e.startsWith(`0_`)?0:e.startsWith(`1_`)?1:e.startsWith(`2_`)?2:e.startsWith(`3_`)?3:e.startsWith(`4_`)?4:e.startsWith(`5_`)?5:e.startsWith(`6_`)?6:-1:-1}function qe(e){let{sessionStatus:t,currentPhase:n,turnsUsed:r,messages:i,running:a,liveStreamPhase:o,hasUnimplementedComponents:s}=e,c=i.map(e=>e.content).join(`
`),l=i.filter(e=>e.role!==`user`).map(e=>e.content).join(`
`),u=i[i.length-1]?.content??``,d=G(n),f=l.includes(`### 🏁 Fase 5 & 6`)||l.includes(`Fase 5 & 6: Cierre`)||l.includes(`Informe de Entrega Final`)||l.includes(`Ciclo de Desarrollo LocalLoop - Fase 6 Finalizada`)||l.includes(`Ciclo de desarrollo completado con éxito`),p=f||l.includes(`### 🔄 Fase 5`)||l.includes(`Fase 5: Bucle de Resiliencia`),m=p||l.includes(`### 🧪 Fase 4`)||l.includes(`### ⚖️ Fase 4`)||l.includes(`Fase 4: Pruebas Automatizadas de Integración E2E`)||l.includes(`Fase 4: Solicitud de Aprobación Formal de Negocio`),h=m||l.includes(`### 🔨 Fase 3`)||l.includes(`### 🛠️ Fase 3: Asistencia Requerida en Verificación Unitaria`)||l.includes(`### Informe de Verificación Unitaria`)||l.includes(`Fase 3: Construcción & Pruebas Unitarias`),g=h||l.includes(`### 📐 Fase 2`)||l.includes(`Fase 2: Diseño Técnico & Gatekeeper`)||l.includes(`Fase 2: Dictamen Gatekeeper`),_=g||l.includes(`### 📋 Fase 1`)||l.includes(`### 🛠️ Fase 1`)||l.includes(`### ✅ Fase 1`)||l.includes(`Fase 1: Planificación`)||l.includes(`Fase 1: Aprobación Formal`)||l.includes(`Fase 1: Evaluación de Requerimientos`)||l.includes(`Fase 1: Alineamiento`)||l.includes(`Fase 1: Marco de Referencia`),ee=_||c.includes(`Definición Formal de Fase 0`)||l.includes(`Fase 0: Descubrimiento`)||r>=1;if(!s&&(t===x.COMPLETED||n===`COMPLETED`||!a&&t!==x.WAITING_APPROVAL&&d<0&&f))return[{id:0,label:`0. Descubrimiento`,sublabel:`HITL 1`,status:`completed`},{id:1,label:`1. Estrategia & Plan`,sublabel:`DAG / HITL`,status:`completed`},{id:2,label:`2. Implementación`,sublabel:`Sub-Agentes`,status:`completed`},{id:3,label:`3. QA & Builder`,sublabel:`Build + Unit`,status:`completed`},{id:4,label:`4. Evaluación & E2E`,sublabel:`HITL`,status:`completed`},{id:5,label:`5. RCA & Fix`,sublabel:`Resolución`,status:`completed`},{id:6,label:`6. Cierre & Docs`,sublabel:`doc/ y src/`,status:`completed`}];let v=(o||``).trim().toLowerCase(),y=G(o);a&&y<0&&v&&(v.startsWith(`fase 6`)||v.startsWith(`fase 5 & 6`)||v.includes(`fase 5 & 6:`)?y=6:v.startsWith(`fase 5`)||v.includes(`fase 5:`)?y=5:v.startsWith(`fase 4`)||v.includes(`fase 4:`)?y=4:v.startsWith(`fase 3`)||v.includes(`fase 3:`)?y=3:v.startsWith(`fase 2`)||v.includes(`fase 2:`)||v.includes(`fase 2.1:`)?y=2:v.startsWith(`fase 1`)||v.includes(`fase 1:`)?y=1:(v.startsWith(`fase 0`)||v.includes(`fase 0:`))&&(y=0));let b=d>=0&&d<=6?d:-1;a&&y>=0&&(b=y),b<0&&(b=f?6:p?5:m?4:h?3:g?2:+!!_);let te=!a&&t===x.WAITING_APPROVAL&&(b===4||d<0&&(m||u.includes(`Fase 4: Solicitud de Aprobación Formal`)||u.includes(`Aprobación Formal de Negocio`))),ne=!a&&!te&&t===x.WAITING_APPROVAL&&n===`1_5_PROJECT_SCAFFOLDING`,re=!a&&!te&&!ne&&t===x.WAITING_APPROVAL&&(b===1||d<0&&(u.includes(`Pausa de Fase 1`)||u.includes(`Iteración con el Usuario (Fase 1`)||u.includes(`Marco de Referencia del Desarrollo`))),ie=!a&&!te&&!re&&t===x.WAITING_APPROVAL&&(b===3||ne||u.includes(`Asistencia Requerida en Verificación Unitaria`)||u.includes(`Tether MCP Aún No Detectado`)),ae=!a&&!te&&!ie&&!re&&(t===x.WAITING_APPROVAL&&b===0||r===0&&(u.includes(`Fase 0`)||i.length<=1));ae?b=0:re?b=1:ie?b=3:te&&(b=4);let S=[{id:0,label:`0. Descubrimiento`,sublabel:`HITL 1`,status:`pending`},{id:1,label:`1. Estrategia & Plan`,sublabel:`DAG / HITL`,status:`pending`},{id:2,label:`2. Implementación`,sublabel:`Sub-Agentes`,status:`pending`},{id:3,label:`3. QA & Builder`,sublabel:`Build + Unit`,status:`pending`},{id:4,label:`4. Evaluación & E2E`,sublabel:`HITL`,status:`pending`},{id:5,label:`5. RCA & Fix`,sublabel:`Resolución`,status:`pending`},{id:6,label:`6. Cierre & Docs`,sublabel:`doc/ y src/`,status:n===`completed`?`completed`:`pending`}];for(let e=0;e<=6;e++){let t=e===0&&ee||e===1&&_||e===2&&g||e===3&&h||e===4&&m||e===5&&p||e===6&&f;s&&e>=2?e===2?S[e].status=a?`active`:`pending`:e===5&&b===5&&a?S[e].status=`active`:S[e].status=`pending`:e===b?e===0&&ae||e===1&&re||e===3&&ie||e===4&&te?S[e].status=`waiting`:a?S[e].status=`active`:S[e].status=t?`completed`:`pending`:e<b||t?S[e].status=`completed`:S[e].status=`pending`}return S}function Je(e){return e.map((t,n)=>{let r=``,i=``;switch(t.status){case`completed`:r=`border-emerald-500/50 bg-emerald-500/10 text-emerald-400 font-semibold shadow-sm`,i=d(`check`,`h-3.5 w-3.5 text-emerald-400 shrink-0 inline-block mr-1`);break;case`active`:r=`border-2 border-primary bg-primary/20 text-primary font-bold shadow-md shadow-primary/25 animate-pulse`,i=`<span class="inline-block h-2 w-2 rounded-full bg-primary animate-ping mr-1.5 shrink-0"></span>`;break;case`waiting`:r=`border-2 border-amber-500 bg-amber-500/20 text-amber-300 font-bold shadow-md shadow-amber-500/30 animate-pulse`,i=d(`exclamation-triangle`,`h-3.5 w-3.5 text-amber-300 shrink-0 inline-block mr-1`);break;default:r=`border-border-default/60 bg-bg-card/40 text-text-muted/60`,i=`<span class="inline-block h-1.5 w-1.5 rounded-full bg-text-muted/30 mr-1.5 shrink-0"></span>`}let a=n<e.length-1?`<span class="shrink-0 text-xs ${t.status===`completed`?`text-emerald-500/80 font-bold`:t.status===`active`?`text-primary font-bold`:`text-text-muted/30`}">→</span>`:``;return`
        <div class="flex items-center gap-2 shrink-0">
          <div class="inline-flex items-center rounded-lg border px-2.5 py-1 text-[11px] transition-all duration-300 ${r}" title="${t.sublabel}">
            ${i}
            <span class="whitespace-nowrap">${t.label}</span>
          </div>
          ${a}
        </div>
      `}).join(``)}function Ye(e,t){let n=String(t),r=e.querySelector(`[data-session-status]`);r&&r.dataset.sessionStatus!==n&&(r.dataset.sessionStatus=n,r.className=`rounded-md px-2.5 py-0.5 text-[11px] font-semibold ${S(t)}`,r.textContent=u(t));let i=e.querySelector(`#sdlc-lifecycle-stepper`);i&&i.dataset.sessionStatus!==n&&(i.dataset.sessionStatus=n)}function Xe(e,t,n,r){let i=e.querySelector(`#sdlc-lifecycle-stepper`);if(!i)return;let o=s(t),c=a(t),l=e.querySelectorAll(`[data-message-role]`),d=Array.from(l).map(e=>({role:e.dataset.messageRole||`assistant`,content:e.dataset.messageContent||e.textContent||``,sessionId:t,createdAt:new Date().toISOString()})),f=e.querySelector(`[data-session-status]`),p=f?.dataset.sessionStatus||i.dataset.sessionStatus,m=p!==void 0&&p!==``?Number(p):void 0,h=x.IDLE;o?(h=x.RUNNING,f&&f.dataset.sessionStatus!==String(x.RUNNING)&&(f.dataset.sessionStatus=String(x.RUNNING),f.className=`rounded-md px-2.5 py-0.5 text-[11px] font-semibold ${S(x.RUNNING)}`,f.textContent=u(x.RUNNING))):m===x.COMPLETED?h=x.COMPLETED:m===x.WAITING_APPROVAL?h=x.WAITING_APPROVAL:m!==void 0&&(h=m);let g=r||c?.sdlcPhase||i.dataset.currentPhase||void 0;g&&(i.dataset.currentPhase=g),m!==void 0&&(i.dataset.sessionStatus=String(m));let _=Je(qe({sessionStatus:h,currentPhase:g,turnsUsed:d.length,messages:d,running:o,isThinking:!!c?.isThinking,thinkingPhase:c?.phase,thinkingThought:c?.thought,liveStreamPhase:n}));i.innerHTML!==_&&(i.innerHTML=_)}function Ze(e,t){let n=(e||t||``).trim();return n?n.replace(/(?:\s*[—–-]\s*)?\[Skill:[^\]]*\]/gi,``).replace(/\s*[—–-]\s*(?:ajuste requerido|hitl|completado|aprobado|rechazado)\s*$/gi,``).replace(/[()—–]/g,` `).replace(/\s+/g,` `).trim().toLowerCase():``}var Qe=class{latestChunk=null;root=null;sessionId=0;isDirty=!1;currentPhaseKey=``;lastRenderedCard=null;start(e,t){let n=this.sessionId===e,r=n&&this.isDirty?this.latestChunk:null;this.sessionId=e,this.root=t,this.latestChunk=r,this.isDirty=!!r,this.lastRenderedCard=null,n||(this.currentPhaseKey=``)}enqueue(e){e.sessionId===this.sessionId&&(this.latestChunk={...e,receivedAt:Date.now()},this.isDirty=!0,e.isFinal&&this.flush())}flush(){if(!this.isDirty||!this.latestChunk||!this.root)return;let e=this.latestChunk;this.latestChunk=null,this.isDirty=!1,this.applyCompletedDomUpdate(e)}hasVisibleChunkContent(e,t){return!!(e.contentSoFar&&e.contentSoFar.trim().length>0||t&&e.thought&&e.thought.trim().length>0)}applyCompletedDomUpdate(e){if(!this.root)return;let t=this.root.querySelector(`#chat-messages-scroll`);if(!t)return;let n=g();if(!this.hasVisibleChunkContent(e,n.renderThinking)){(e.phase||e.sdlcPhase)&&Xe(this.root,this.sessionId,e.phase,e.sdlcPhase);return}let r=Ze(e.phase,e.sdlcPhase),i=t.querySelectorAll(`[data-sealed-phase="true"]`),a=this.lastRenderedCard&&r&&this.currentPhaseKey===r&&Array.from(i).includes(this.lastRenderedCard)?this.lastRenderedCard:null;if(!a){a=document.createElement(`div`),a.setAttribute(`data-sealed-phase`,`true`),a.setAttribute(`data-message-role`,`assistant`),a.className=`max-w-3xl w-full rounded-2xl border border-border-default bg-bg-card p-6 text-xs text-text-primary shadow-sm space-y-3 transition-all`;let e=t.querySelector(`[data-thinking-pill="${this.sessionId}"]`);e?t.insertBefore(a,e):t.appendChild(a)}r&&(this.currentPhaseKey=r,a.setAttribute(`data-phase-key`,r)),a.setAttribute(`data-message-content`,e.contentSoFar||``);let o=e.phase?B(e.phase):`LocalLoop (SDLC Agent)`,s=e.tokenUsage?`<span id="stream-tokens-pill" class="rounded bg-bg-app border border-border-default px-2 py-0.5 text-[10px] font-mono text-text-muted">Contexto: <strong class="text-text-primary">${e.tokenUsage.promptTokens.toLocaleString()}</strong> | Salida: <strong class="text-text-primary">${e.tokenUsage.completionTokens.toLocaleString()}</strong></span>`:``,c=n.renderThinking&&e.thought&&e.thought.trim()?`
        <details id="stream-thought-box" class="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-[11px] text-text-secondary">
          <summary class="cursor-pointer font-semibold text-primary select-none">Razonamiento del Agente (&lt;think&gt;)</summary>
          <pre class="mt-2 font-mono text-[10px] text-text-muted whitespace-pre-wrap">${B(e.thought)}</pre>
        </details>`:``,l=e.contentSoFar&&e.contentSoFar.trim().length>0?We(e.contentSoFar):``;a.innerHTML=`
      <div class="flex items-center justify-between border-b border-border-default pb-2.5">
        <div class="flex items-center gap-2">
          <span id="stream-phase-title" class="font-display text-xs font-bold text-primary">${o}</span>
        </div>
        <div class="flex items-center gap-2">
          ${s}
          <span id="stream-status-badge" class="rounded bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-400">Completado</span>
        </div>
      </div>
      ${c}
      <div id="stream-content-box" class="leading-relaxed space-y-2 text-text-secondary">${l}</div>
    `,this.lastRenderedCard=a,a.querySelector(`.mermaid:not([data-processed="true"])`)&&de(a),t.scrollHeight-t.scrollTop-t.clientHeight<180&&(t.scrollTop=t.scrollHeight),(e.phase||e.sdlcPhase)&&Xe(this.root,this.sessionId,e.phase,e.sdlcPhase)}stop(){this.isDirty&&this.latestChunk&&this.root&&this.flush(),this.root&&this.root.querySelector(`.mermaid:not([data-processed="true"])`)&&de(this.root),this.latestChunk=null,this.isDirty=!1,this.currentPhaseKey=``,this.lastRenderedCard=null}};async function K(e,t,n){if(P)F={root:e,sessionId:t,rerender:n};else{P=!0;try{await q(e,t,n)}finally{if(P=!1,F){let e=F;F=null,K(e.root,e.sessionId,e.rerender)}}}}async function q(C,w,T){let E=C.querySelector(`#chat-messages-scroll`),Se=E?E.scrollTop:0,Ce=!!(C.querySelector(`#live-streaming-bubble-${w}`)||C.querySelector(`[data-sealed-phase="true"]`)),we=!E||E.scrollHeight-E.scrollTop-E.clientHeight<240;await p();let[D,O,Te]=await Promise.all([te(w),re(w),ie()]),k=n();if(!D){window.location.hash=`#/sessions`;return}D.phase0Data&&Re(D.phase0Data),D.workspacePath&&ee(D.workspacePath)?(ne(D.workspacePath),i()):!D.workspacePath&&v()&&(D.workspacePath=v(),await y(w,{workspacePath:D.workspacePath}),i());let Ee=D.workspacePath||v(),A=f(),De=g(),Oe=h(De),j=s(w),P=a(w),F=!j&&D.status===x.RUNNING,z=j?x.RUNNING:F?x.IDLE:D.status,H=Ne.get(w);H||(H=xe(),Ne.set(w,H));let U=await be(async()=>{let{getLiveSdlcTimelineForThread:e}=await import(`./session-runner-C0ubeYVK.js`);return{getLiveSdlcTimelineForThread:e}},__vite__mapDeps([0,1,2,3,4,5,6,7,8,9,10,11,12]),import.meta.url).then(({getLiveSdlcTimelineForThread:e})=>e(D.threadId,{fallbackPhase:D.currentPhase,phase0Data:D.phase0Data,sessionCreatedAt:D.createdAt})).catch(()=>null),W=U?.currentPhase||D.currentPhase,G=!!(U&&U.summary.componentsTotal>0&&U.summary.componentsVerified<U.summary.componentsTotal),Ze=Ge(O),q=O[O.length-1]?.content??``,J=U?.pendingManualResolutionHitl??null,$e=!j&&!F&&z!==x.ERROR&&!G&&!!J,Y=!j&&!F&&!$e&&z!==x.ERROR&&!G&&(W===`4_E2E_BUSINESS_AUDIT`||!W&&z===x.WAITING_APPROVAL&&(q.includes(`Fase 4: Solicitud de Aprobación Formal de Negocio`)||q.includes(`Aprobación Formal de Negocio`))),X=!j&&!Y&&z!==x.ERROR&&(W===`1_5_PROJECT_SCAFFOLDING`||D.currentPhase===`1_5_PROJECT_SCAFFOLDING`||z===x.WAITING_APPROVAL&&(q.includes(`Fase 1.5 —`)||q.includes(`Fase 1.5: Tether CLI Requerido`))),et=!j&&!Y&&!X&&z!==x.ERROR&&(D.currentPhase===`1_STRATEGY_AND_PLAN`||!D.currentPhase&&z===x.WAITING_APPROVAL&&(q.includes(`Iteración con el Usuario (Fase 1`)||q.includes(`Pausa de Fase 1`)||q.includes(`Fase 1: Planificación`)||q.includes(`Marco de Referencia del Desarrollo`))),Z=U?.pendingPhase2GatekeeperHitl??null,tt=!j&&!Y&&!X&&!et&&z===x.WAITING_APPROVAL&&(!!Z||W===`2_TECHNICAL_DESIGN_GATE`&&q.includes(`Decisión Gatekeeper Requerida (HITL)`)),nt=!j&&!$e&&!Y&&!et&&!X&&!tt&&z===x.WAITING_APPROVAL&&(D.currentPhase===`3_COMPONENT_CONSTRUCTION`||q.includes(`Asistencia Requerida en Verificación Unitaria`)||q.includes(`Tether MCP Aún No Detectado`)),rt=X||nt,it=X&&q.includes(`Tether CLI Requerido`),at=[...O].reverse().find(e=>e.role===`assistant`&&(e.content.includes(`Asistencia Requerida en Verificación Unitaria`)||e.content.includes(`Fase 1.5 —`)||e.content.includes(`Fase 1.5: Tether CLI Requerido`)))?.content??q,ot=at.match(/\*\s*\*\*Comando(?:\s+(?:Solicitado|ejecutado|intentado))?(?:\s*\([^)]+\))?:\*\*\s*`([^`]+)`/i)?.[1]?.trim()||at.match(/```(?:powershell|bash|cmd|sh|shell)?\s*\n([^\n`]+)/i)?.[1]?.trim()||(X?``:`npx tsc --noEmit`),st=at.match(/\*\s*\*\*Componente en Verificación:\*\*\s*`([^`]+)`/i)?.[1]?.trim()||``,ct=!j&&!Y&&!rt&&!tt&&!et&&(W===`0_DISCOVERY_RIGOR`||!W&&(q.includes(`Fase 0: Descubrimiento`)||O.length<=1||D.title.includes(`Nueva sesión`))),lt=!j&&!ct&&!et&&!rt&&!tt&&!$e&&!Y&&O.length>0&&(W!==`COMPLETED`||G)&&(z===x.IDLE||z===x.ERROR||F||G);C.innerHTML=`
    <div class="flex h-screen overflow-hidden bg-bg-app text-text-primary">
      ${oe(`sessions`)}

      <div class="flex flex-1 flex-col overflow-hidden relative">
        <!-- Barra Superior de Navegación -->
        <header class="flex shrink-0 items-center justify-between border-b border-border-default bg-bg-app/95 px-8 py-3.5 backdrop-blur z-10">
          <div class="flex items-center gap-3.5 min-w-0">
            <a href="#/sessions" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs font-medium text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary">
              ${d(`arrow-left`,`h-3.5 w-3.5`)}
              <span>Dashboard</span>
            </a>

            <div class="flex items-center gap-2.5 min-w-0">
              <h1 id="session-title-header" class="truncate font-display text-base font-bold text-text-primary" title="${B(D.title)}">
                ${B(D.title)}
              </h1>
              <span data-session-status="${z}" class="rounded-md px-2.5 py-0.5 text-[11px] font-semibold ${S(z)}">
                ${u(z)}
              </span>
              <span class="inline-flex items-center gap-1.5 rounded-md border border-border-default bg-bg-card px-2.5 py-0.5 text-[11px] text-text-secondary" title="${D.workspacePath||`Ruta física en anfitrión no definida`}">
                ${d(`folder-open`,`h-3.5 w-3.5 text-primary`)}
                <span class="font-semibold">${B(D.workspaceName||A?.name||`Workspace`)}</span>
                ${D.workspacePath?`<span class="font-mono text-text-muted text-[10px]">(${B(D.workspacePath)})</span>`:`<span class="text-amber-400 text-[10px] font-bold">⚠️ Sin ruta de anfitrión</span>`}
              </span>
              <span class="rounded-md border border-border-default bg-bg-card px-2.5 py-0.5 font-mono text-[11px] text-text-muted" title="Thread GUID">
                ${B(D.threadId.slice(0,18))}...
              </span>
            </div>
          </div>

          <div class="flex items-center gap-2.5">
            ${lt?`
                <button id="header-resume-sdlc-btn" type="button" class="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-400 transition hover:bg-emerald-500/25" title="Reanudar la ejecución SDLC desde el último checkpoint sin perder los componentes ya verificados">
                  <span>▶ Reanudar ejecución</span>
                </button>
              `:``}
            ${!j&&!G&&(W===`4_E2E_BUSINESS_AUDIT`||W===`5_STRATEGIC_RESILIENCE`||W===`6_DOCUMENTATION_PROJECTION`||W===`COMPLETED`||W===`3_COMPONENT_CONSTRUCTION`&&U&&U.summary.componentsVerified>0)?`
                <button id="header-rerun-phase4-btn" type="button" class="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary transition hover:bg-primary/20" title="Forzar relanzamiento completo de Fase 4 (E2E + Gate de Calidad para Producción)">
                  ${d(`arrow-path`,`h-3.5 w-3.5`)}
                  <span>Relanzar Fase 4</span>
                </button>
              `:``}
            <button id="reset-session-from-scratch-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-400 transition hover:bg-red-500/20 hover:text-red-300 hover:border-red-500/50" title="${k.common.resetProcess}">
              ${d(`arrow-path`,`h-3.5 w-3.5`)}
              <span>${k.common.restartFromScratch}</span>
            </button>

            <button id="toggle-files-drawer-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs font-medium text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary">
              ${d(`folder-open`,`h-3.5 w-3.5 text-primary`)}
              <span>Archivos</span>
              <span class="rounded bg-bg-app px-1.5 py-0.2 font-mono text-[10px] text-text-muted">${Te.length}</span>
            </button>

            ${se()}
            <button id="theme-toggle" class="rounded-lg border border-border-default bg-bg-card p-2 text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary" title="${k.common.toggleTheme}">
              ${d(`sun-moon`,`h-4 w-4`)}
            </button>
          </div>
        </header>

        <!-- Sub-header: Contexto & Stepper de Fases SDLC Progresivo Dinámico -->
        <div class="border-b border-border-default bg-bg-app px-8 py-3 space-y-2">
          ${le()}
          <div class="flex flex-wrap items-center justify-between gap-3">
            <p class="text-xs text-text-muted font-medium truncate">
              ${B(D.goal||`Ciclo de Vida de Software Guiado por Árbol de Habilidades y Arquitectura Empresarial`)}
            </p>
            <div role="tablist" aria-label="Vistas de la sesión" class="inline-flex items-center rounded-lg border border-border-default bg-bg-card p-0.5 text-[11px] shrink-0">
              <button
                type="button"
                role="tab"
                data-workspace-tab="chat"
                aria-selected="${M===`chat`?`true`:`false`}"
                class="inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${M===`chat`?`bg-primary text-white shadow-sm`:`text-text-secondary hover:text-text-primary`}"
              >
                <span>💬 Conversación</span>
              </button>
              <button
                type="button"
                role="tab"
                data-workspace-tab="timeline"
                aria-selected="${M===`timeline`?`true`:`false`}"
                class="inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${M===`timeline`?`bg-primary text-white shadow-sm`:`text-text-secondary hover:text-text-primary`}"
              >
                <span>🗺️ Mapa &amp; Timeline</span>
                ${U?`<span class="rounded px-1.5 py-0.2 font-mono text-[10px] ${M===`timeline`?`bg-white/20 text-white`:`bg-bg-app text-text-muted`}">${U.summary.completedActivities}/${U.summary.totalPlannedActivities}</span>`:``}
                ${U&&U.summary.remediationActivities>0?`<span class="rounded bg-orange-500/20 px-1.5 py-0.2 font-mono text-[10px] font-bold text-orange-400" title="Auto-remediaciones / RCA">↻ ${U.summary.remediationActivities}</span>`:``}
              </button>
            </div>
          </div>
          <div id="sdlc-lifecycle-stepper"
               data-session-status="${z}"
               data-current-phase="${D.currentPhase||``}"
               class="flex items-center gap-2 overflow-x-auto text-[11px] font-medium py-1 scrollbar-none">
            ${Je(qe({sessionStatus:z,currentPhase:W,turnsUsed:D.turnsUsed,messages:Ze,running:j,isThinking:!!P?.isThinking,thinkingPhase:P?.phase,thinkingThought:P?.thought,hasUnimplementedComponents:G}))}
          </div>
        </div>

        <!-- Canvas Principal de Conversación / Mapa & Timeline SDLC -->
        <main class="flex flex-1 flex-col overflow-hidden bg-bg-app">
          <div id="workspace-timeline-panel" class="${M===`timeline`?`flex flex-1 flex-col overflow-hidden`:`hidden`}">
            ${U?ke(U,H):``}
          </div>
          <div id="chat-messages-scroll" class="${M===`timeline`?`hidden`:`flex-1 overflow-y-auto px-8 py-6 space-y-5`}">
            ${!A||!D.workspacePath?`
                  <div class="max-w-3xl w-full rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 shadow-sm space-y-3">
                    <div class="flex items-center justify-between gap-4">
                      <div class="flex items-center gap-3">
                        <span class="text-amber-500 text-lg">📁</span>
                        <div>
                          <h4 class="font-bold text-xs text-text-primary">
                            ${A?`Ruta física del Workspace en el anfitrión no definida`:`Carpeta física del Workspace no vinculada`}
                          </h4>
                          <p class="text-[11px] text-text-secondary mt-0.5">
                            Para que Tether MCP, la compilación y los scripts operen en tu equipo, vincula la carpeta y confirma su ruta física absoluta.
                          </p>
                        </div>
                      </div>
                      <button id="btn-banner-link-workspace" class="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-bg-card px-4 py-2 text-xs font-bold text-text-primary hover:bg-bg-elevated transition shadow-sm">
                        ${d(`folder-open`,`h-4 w-4 text-primary`)}
                        <span>${A?`Cambiar Carpeta`:`Vincular Carpeta`}</span>
                      </button>
                    </div>
                    <div class="flex items-center gap-2 pt-2 border-t border-amber-500/20">
                      <label class="text-[11px] font-semibold text-text-secondary shrink-0" for="banner-workspace-path-input">Ruta absoluta anfitrión:</label>
                      <input id="banner-workspace-path-input" type="text" value="${B(D.workspacePath||Ee||``)}" placeholder="c:/Users/alvar/git/mi-proyecto" class="flex-1 rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs font-mono text-text-primary outline-none focus:border-primary" />
                      <button id="btn-banner-save-path" class="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 transition">Guardar Ruta</button>
                    </div>
                  </div>
                `:``}

            ${Ze.map(e=>Ke(e)).join(``)}

            ${z===x.ERROR?`
                <div class="max-w-3xl w-full rounded-2xl border border-red-500/40 bg-red-500/10 p-5 shadow-sm space-y-3 animate-in fade-in">
                  <div class="flex items-center gap-2.5 text-red-400 font-bold text-sm">
                    <span>⚠️</span>
                    <span>El proceso se ha detenido por un error o invalidación de viabilidad técnica.</span>
                  </div>
                  <p class="text-xs text-text-secondary">
                    Puedes <strong>reanudar desde el último checkpoint</strong> (se conservarán los componentes ya verificados y se reintentarán los pendientes/fallidos) o iniciar el proceso desde cero.
                  </p>
                  <div class="flex flex-wrap items-center gap-2.5">
                    ${lt?`
                      <button id="btn-error-resume-sdlc" type="button" class="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/45 bg-emerald-500/15 px-4 py-2 text-xs font-bold text-emerald-400 hover:bg-emerald-500/25 transition shadow-sm">
                        <span>▶ Reanudar desde el último checkpoint</span>
                      </button>
                    `:``}
                    <button id="btn-error-reset-from-scratch" class="inline-flex items-center gap-1.5 rounded-xl border border-red-500/40 bg-bg-card px-4 py-2 text-xs font-bold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition shadow-sm">
                      ${d(`arrow-path`,`h-4 w-4`)}
                      <span>${k.common.restartFromScratch}</span>
                    </button>
                  </div>
                </div>
              `:``}

            <!-- WIDGET INTERACTIVO HITL 1: FASE 0 EN 3 PASOS RIGUROSOS -->
            ${ct?`
                  <div class="max-w-3xl w-full rounded-2xl border border-border-default bg-bg-card p-6 shadow-sm space-y-5">
                    <!-- Cabecera del Wizard con botón para cargar plantilla de ejemplo y toggle Markdown -->
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between border-b border-border-default pb-3.5 gap-3">
                      <div class="flex items-center gap-2.5">
                        <div class="text-primary">${d(`sparkles`,`h-5 w-5`)}</div>
                        <div>
                          <h3 class="font-display text-sm font-bold text-text-primary">Definición de Fase 0 (Marco en 3 Pasos)</h3>
                          <p class="text-xs text-text-muted mt-0.5">Visión de Negocio → Arquitectura Empresarial (As-Is / To-Be) → Arquitectura de Soluciones</p>
                        </div>
                      </div>
                      <div class="flex items-center gap-2 shrink-0">
                        <button type="button" id="toggle-p0-view-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-xs font-semibold ${Le?`text-primary border-primary/40 bg-primary/10`:`text-text-secondary hover:bg-bg-elevated`} transition">
                          <span>${Le?`📝 Ver Formulario`:`📄 Ver Markdown`}</span>
                        </button>
                        <button type="button" id="load-p0-example-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-xs font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition" title="Pre-llenar con una especificación empresarial completa">
                          <span>✨ Cargar Ejemplo</span>
                        </button>
                        <button type="button" id="clear-p0-form-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-xs font-semibold text-text-muted hover:bg-bg-elevated hover:text-red-400 transition" title="Vaciar todos los campos del formulario">
                          <span>🗑️ Limpiar Campos</span>
                        </button>
                      </div>
                    </div>

                    ${Le?`
                          <!-- VISTA PLANTILLA MARKDOWN EDITABLE -->
                          <div class="space-y-4 pt-1 animate-in fade-in duration-200">
                            <div class="flex items-center justify-between">
                              <div>
                                <label class="text-xs font-semibold text-text-primary">Plantilla Markdown Completa</label>
                                <p class="text-[11px] text-text-muted">Edita o pega la especificación directamente en formato Markdown estructurado.</p>
                              </div>
                              <button type="button" id="copy-p0-md-btn" class="inline-flex items-center gap-1 rounded-lg border border-border-default bg-bg-app px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-bg-elevated transition">
                                <span>📋 Copiar Plantilla</span>
                              </button>
                            </div>

                            <textarea id="p0-markdown-textarea" rows="16" class="w-full rounded-xl border border-border-default bg-bg-app p-3 font-mono text-xs text-text-primary outline-none focus:border-primary leading-relaxed">${B(Be(L))}</textarea>

                            <div class="flex items-center justify-between pt-3 border-t border-border-default">
                              <button type="button" id="btn-back-to-form" class="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-bg-card px-4 py-2 text-xs font-semibold text-text-secondary hover:bg-bg-elevated transition">
                                <span>Volver a Formulario Guiado</span>
                              </button>
                              <button type="button" id="btn-complete-phase0-from-md" class="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-bg-card px-5 py-2.5 text-xs font-bold text-text-primary hover:bg-bg-elevated transition shadow-md">
                                <span>&gt; Iniciar Fase 1 desde Markdown</span>
                              </button>
                            </div>
                          </div>
                        `:`
                          <!-- Navegador de Sub-Pasos (Stepper Interno) -->
                          <div class="grid grid-cols-3 gap-2 text-center text-xs font-semibold">
                            <button type="button" id="tab-p0-step-1" class="py-2 px-2.5 rounded-xl transition ${I===1?`bg-primary/15 text-primary border border-primary/30`:`bg-bg-app text-text-muted hover:text-text-secondary`}">
                              1. Necesidades de Negocio
                            </button>
                            <button type="button" id="tab-p0-step-2" class="py-2 px-2.5 rounded-xl transition ${I===2?`bg-primary/15 text-primary border border-primary/30`:`bg-bg-app text-text-muted hover:text-text-secondary`}">
                              2. Arq. Empresarial (As-Is / To-Be)
                            </button>
                            <button type="button" id="tab-p0-step-3" class="py-2 px-2.5 rounded-xl transition ${I===3?`bg-primary/15 text-primary border border-primary/30`:`bg-bg-app text-text-muted hover:text-text-secondary`}">
                              3. Arq. de Soluciones & Componentes
                            </button>
                          </div>

                          <!-- ================= SUB-PASO 1: NECESIDADES DE NEGOCIO ================= -->
                          ${I===1?`
                                <div class="space-y-4 pt-1 animate-in fade-in duration-200">
                                  <div>
                                    <label class="block text-xs font-semibold text-text-primary mb-1.5">Nombre / Título de la Funcionalidad (Etiqueta de Sesión)</label>
                                    <input id="step1-title-input" value="${B(L.featureTitle)}" required placeholder="ej. Emisión de Facturación Electrónica B2B" class="w-full rounded-xl border border-border-default bg-bg-app px-3.5 py-2 text-xs text-text-primary outline-none focus:border-primary" />
                                  </div>

                                  <div>
                                    <label class="block text-xs font-semibold text-text-primary mb-1.5">Narrativa en Lenguaje de Negocio (Texto multilínea)</label>
                                    <textarea id="step1-raw-text-input" rows="3" placeholder="Pega aquí la descripción en lenguaje de negocio con las necesidades, dolores operativos y objetivos..." class="w-full rounded-xl border border-border-default bg-bg-app px-3.5 py-2 text-xs text-text-primary outline-none focus:border-primary">${B(L.rawBusinessLanguageText)}</textarea>
                                  </div>

                                  ${Oe?`
                                        <div id="step1-design-upload-section" class="rounded-xl border border-border-default bg-bg-app p-3 space-y-2.5">
                                          <div class="flex items-center justify-between">
                                            <label class="block text-xs font-semibold text-text-primary flex items-center gap-1.5">
                                              ${d(`photo`,`h-4 w-4 text-primary`)}
                                              <span>Diseño Gráfico Conceptual o Sistema de Diseño (Opcional)</span>
                                            </label>
                                            <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-primary/10 text-primary border border-primary/20">
                                              Multimodal LLM Activo
                                            </span>
                                          </div>
                                          <p class="text-[11px] text-text-muted">
                                            Carga un diagrama conceptual, wireframe, captura de pantalla o guía del sistema de diseño (PNG, JPG, SVG, WebP). Este documento y la narrativa de negocio serán parte del contexto base del workflow.
                                          </p>

                                          ${L.designDocument?`
                                              <div class="flex items-start gap-3 rounded-xl border border-border-default bg-bg-card p-2.5">
                                                <div class="shrink-0 relative group">
                                                  <img src="${L.designDocument.dataUrl}" alt="Diseño conceptual" class="h-20 w-28 object-cover rounded-lg border border-border-default shadow-sm" />
                                                </div>
                                                <div class="flex-1 space-y-1.5 min-w-0">
                                                  <div class="flex items-center justify-between gap-2">
                                                    <div class="truncate">
                                                      <span class="text-xs font-semibold text-text-primary truncate block" title="${B(L.designDocument.name)}">${B(L.designDocument.name)}</span>
                                                      <span class="text-[10px] text-text-muted">${L.designDocument.mimeType} • ${L.designDocument.size?Math.round(L.designDocument.size/1024)+` KB`:`Cargado`}</span>
                                                    </div>
                                                    <button type="button" id="step1-remove-design-btn" class="p-1.5 text-text-muted hover:text-red-400 hover:bg-bg-elevated rounded-lg transition" title="Eliminar diseño">
                                                      ${d(`trash`,`h-4 w-4`)}
                                                    </button>
                                                  </div>
                                                  <input id="step1-design-desc-input" value="${B(L.designDocument.description||``)}" placeholder="Nota opcional del diseño (ej. Guía Tailwind, vista mobile, pantalla principal)..." class="w-full rounded-lg border border-border-default bg-bg-app px-2.5 py-1 text-xs text-text-primary outline-none focus:border-primary" />
                                                </div>
                                              </div>
                                            `:`
                                              <input type="file" id="step1-design-file-input" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/*" class="hidden" />
                                              <div id="step1-design-dropzone" class="flex flex-col items-center justify-center border-2 border-dashed border-border-default hover:border-primary/60 rounded-xl p-4 cursor-pointer transition bg-bg-card hover:bg-bg-elevated text-center group">
                                                <div class="p-2 rounded-full bg-primary/10 text-primary mb-1.5 group-hover:scale-105 transition-transform">
                                                  ${d(`arrow-up-tray`,`h-5 w-5`)}
                                                </div>
                                                <span class="text-xs font-medium text-text-primary">Arrastra un diseño gráfico conceptual o <span class="text-primary underline">explora tus archivos</span></span>
                                                <span class="text-[10px] text-text-muted mt-0.5">Formatos admitidos: PNG, JPG, WebP, SVG (No obligatorio)</span>
                                              </div>
                                            `}
                                        </div>
                                      `:``}

                                  <div>
                                    <div class="flex items-center justify-between mb-1.5">
                                      <label class="text-xs font-semibold text-text-primary">Lista de Necesidades de Negocio & Impacto Esperado</label>
                                      <button type="button" id="add-need-btn" class="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline">
                                        <span>+ Añadir Necesidad</span>
                                      </button>
                                    </div>
                                    <div id="needs-list-container" class="space-y-2">
                                      ${L.needsList.map((e,t)=>`
                                          <div class="flex items-start gap-2 rounded-xl border border-border-default bg-bg-app p-2.5">
                                            <div class="flex-1 space-y-1.5">
                                              <input data-need-desc="${t}" value="${B(e.description)}" placeholder="Descripción de la necesidad de negocio..." class="w-full rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs text-text-primary outline-none focus:border-primary" />
                                              <input data-need-impact="${t}" value="${B(e.expectedImpact)}" placeholder="Impacto u objetivo cuantificable..." class="w-full rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-[11px] text-text-muted outline-none focus:border-primary" />
                                            </div>
                                            <button type="button" data-remove-need="${t}" class="p-1 text-text-muted hover:text-red-400">
                                              ${d(`trash`,`h-4 w-4`)}
                                            </button>
                                          </div>
                                        `).join(``)}
                                    </div>
                                  </div>

                                  <div class="flex items-center justify-end pt-3 border-t border-border-default">
                                    <button type="button" id="btn-goto-step-2" class="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-bg-card px-4 py-2 text-xs font-semibold text-text-primary hover:bg-bg-elevated transition shadow-sm">
                                      <span>Siguiente: 2. Arquitectura Empresarial &gt;</span>
                                    </button>
                                  </div>
                                </div>
                              `:``}

                          <!-- ================= SUB-PASO 2: ARQUITECTURA EMPRESARIAL ================= -->
                          ${I===2?`
                                <div class="space-y-4 pt-1 animate-in fade-in duration-200">
                                  <fieldset class="rounded-xl border border-border-default bg-bg-app/50 p-3.5 space-y-3">
                                    <legend class="px-1.5 text-xs font-semibold text-text-primary">Origen de la Arquitectura</legend>
                                    <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                      <label for="step2-source-standard" class="flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition ${L.architectureSource===`TOGAF_MCP`?`border-border-default bg-bg-card/70 text-text-secondary hover:border-primary/50`:`border-primary bg-primary/10 text-text-primary`}">
                                        <input
                                          id="step2-source-standard"
                                          type="radio"
                                          name="step2-arch-source"
                                          value="STANDARD"
                                          ${L.architectureSource===`TOGAF_MCP`?``:`checked`}
                                          class="mt-0.5 h-4 w-4 shrink-0 accent-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                                        />
                                        <span class="block">
                                          <span class="block text-xs font-semibold text-text-primary">Estándar de Arquitectura</span>
                                          <span class="block text-[11px] text-text-muted mt-0.5">Elige un marco predefinido (de sencillo a complejo).</span>
                                        </span>
                                      </label>
                                      <label for="step2-source-mcp" class="flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition ${L.architectureSource===`TOGAF_MCP`?`border-primary bg-primary/10 text-text-primary`:`border-border-default bg-bg-card/70 text-text-secondary hover:border-primary/50`}">
                                        <input
                                          id="step2-source-mcp"
                                          type="radio"
                                          name="step2-arch-source"
                                          value="TOGAF_MCP"
                                          ${L.architectureSource===`TOGAF_MCP`?`checked`:``}
                                          class="mt-0.5 h-4 w-4 shrink-0 accent-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                                        />
                                        <span class="block">
                                          <span class="block text-xs font-semibold text-text-primary">MCP Arquitectura TOGAF</span>
                                          <span class="block text-[11px] text-text-muted mt-0.5">Descarga principios y artefactos desde tu servidor MCP.</span>
                                        </span>
                                      </label>
                                    </div>

                                    ${L.architectureSource===`TOGAF_MCP`?`
                                      <div class="pt-1 space-y-2">
                                        <label for="step2-mcp-input" class="block text-xs font-semibold text-text-primary">
                                          Servidor MCP de Arquitectura Empresarial TOGAF <span aria-hidden="true" class="text-red-400">*</span>
                                        </label>
                                        <input
                                          id="step2-mcp-input"
                                          name="mcpUrl"
                                          type="url"
                                          autocomplete="url"
                                          autocorrect="off"
                                          autocapitalize="none"
                                          spellcheck="false"
                                          required
                                          aria-describedby="step2-mcp-help"
                                          value="${B(L.mcpUrl)}"
                                          placeholder="http://localhost:3000/sse"
                                          class="w-full rounded-xl border border-border-default bg-bg-app px-3.5 py-2 text-xs text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary focus:border-primary"
                                        />
                                        <div id="step2-mcp-help" class="rounded-lg border border-border-default/80 bg-bg-card/70 px-3 py-2.5 text-[11px] leading-relaxed text-text-secondary">
                                          ${B(ye)}
                                        </div>
                                      </div>
                                    `:`
                                      <div class="pt-1 space-y-2">
                                        <label for="step2-standard-select" class="block text-xs font-semibold text-text-primary">Marco de Arquitectura Estándar</label>
                                        <select
                                          id="step2-standard-select"
                                          name="marketStandard"
                                          aria-describedby="step2-standard-help"
                                          class="w-full rounded-xl border border-border-default bg-bg-app px-3.5 py-2 text-xs text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary focus:border-primary"
                                        >
                                          <optgroup label="Sencillas y Pragmáticas">
                                            ${fe.filter(e=>e.group===`simple`).map(e=>`<option value="${e.id}" ${L.marketStandard===e.id?`selected`:``}>${B(e.shortLabel)}</option>`).join(``)}
                                          </optgroup>
                                          <optgroup label="Empresariales y Avanzadas">
                                            ${fe.filter(e=>e.group===`enterprise`).map(e=>`<option value="${e.id}" ${L.marketStandard===e.id?`selected`:``}>${B(e.shortLabel)}</option>`).join(``)}
                                          </optgroup>
                                        </select>
                                        <div id="step2-standard-help" role="status" aria-live="polite" class="rounded-lg border border-border-default/80 bg-bg-card/70 px-3 py-2.5">
                                          ${He(L.marketStandard)}
                                        </div>
                                      </div>
                                    `}
                                  </fieldset>

                                  <!-- Caso de Negocio: Situación Actual (As-Is) -->
                                  <div class="rounded-xl border border-border-default bg-bg-app/50 p-3.5 space-y-2">
                                    <div class="flex items-center justify-between">
                                      <label class="text-xs font-bold text-text-primary">1. Situación Actual (As-Is)</label>
                                      <button type="button" id="add-cur-limit-btn" class="text-[11px] font-semibold text-primary hover:underline">+ Añadir Limitación</button>
                                    </div>
                                    <input id="step2-cur-title" value="${B(L.currentSituationTitle)}" placeholder="Descripción de las soluciones actuales..." class="w-full rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs text-text-primary outline-none focus:border-primary" />
                                    <div id="cur-limits-container" class="space-y-1.5">
                                      ${L.currentSituationLimitations.map((e,t)=>`
                                          <div class="flex items-center gap-2">
                                            <span class="text-text-muted text-xs">•</span>
                                            <input data-cur-limit="${t}" value="${B(e)}" placeholder="Limitación que impone al negocio..." class="flex-1 rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs text-text-primary outline-none focus:border-primary" />
                                            <button type="button" data-remove-cur-limit="${t}" class="p-1 text-text-muted hover:text-red-400">${d(`x-mark`,`h-3.5 w-3.5`)}</button>
                                          </div>
                                        `).join(``)}
                                    </div>
                                  </div>

                                  <!-- Caso de Negocio: Situación Deseada (To-Be) -->
                                  <div class="rounded-xl border border-border-default bg-bg-app/50 p-3.5 space-y-2">
                                    <div class="flex items-center justify-between">
                                      <label class="text-xs font-bold text-text-primary">2. Situación Deseada (To-Be)</label>
                                      <button type="button" id="add-des-cap-btn" class="text-[11px] font-semibold text-primary hover:underline">+ Añadir Capacidad</button>
                                    </div>
                                    <input id="step2-des-title" value="${B(L.desiredSituationTitle)}" placeholder="Descripción de las soluciones futuras deseadas..." class="w-full rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs text-text-primary outline-none focus:border-primary" />
                                    <div id="des-caps-container" class="space-y-1.5">
                                      ${L.desiredSituationCapabilities.map((e,t)=>`
                                          <div class="flex items-center gap-2">
                                            <span class="text-text-muted text-xs">•</span>
                                            <input data-des-cap="${t}" value="${B(e)}" placeholder="Capacidad objetivo a habilitar..." class="flex-1 rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs text-text-primary outline-none focus:border-primary" />
                                            <button type="button" data-remove-des-cap="${t}" class="p-1 text-text-muted hover:text-red-400">${d(`x-mark`,`h-3.5 w-3.5`)}</button>
                                          </div>
                                        `).join(``)}
                                    </div>
                                  </div>

                                  <!-- Caso de Negocio: Situación de Transición (Opcional) -->
                                  <div class="rounded-xl border border-border-default bg-bg-app/50 p-3.5 space-y-2">
                                    <div class="flex items-center justify-between">
                                      <label class="text-xs font-bold text-text-primary">3. Situación de Transición (Estadio Intermedio)</label>
                                      <button type="button" id="add-trans-mile-btn" class="text-[11px] font-semibold text-primary hover:underline">+ Añadir Hito</button>
                                    </div>
                                    <input id="step2-trans-title" value="${B(L.transitionSituationTitle)}" placeholder="Estadio intermedio de adaptación (opcional)..." class="w-full rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs text-text-primary outline-none focus:border-primary" />
                                    <div id="trans-miles-container" class="space-y-1.5">
                                      ${L.transitionMilestones.map((e,t)=>`
                                          <div class="flex items-center gap-2">
                                            <span class="text-text-muted text-xs">•</span>
                                            <input data-trans-mile="${t}" value="${B(e)}" placeholder="Hito o convivencia intermedia..." class="flex-1 rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs text-text-primary outline-none focus:border-primary" />
                                            <button type="button" data-remove-trans-mile="${t}" class="p-1 text-text-muted hover:text-red-400">${d(`x-mark`,`h-3.5 w-3.5`)}</button>
                                          </div>
                                        `).join(``)}
                                    </div>
                                  </div>

                                  <div class="flex items-center justify-between pt-3 border-t border-border-default">
                                    <button type="button" id="btn-backto-step-1" class="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-bg-card px-4 py-2 text-xs font-semibold text-text-secondary hover:bg-bg-elevated transition">
                                      <span>&lt; Volver a Negocio</span>
                                    </button>
                                    <button type="button" id="btn-goto-step-3" class="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-bg-card px-4 py-2 text-xs font-semibold text-text-primary hover:bg-bg-elevated transition shadow-sm">
                                      <span>Siguiente: 3. Arq. de Soluciones &gt;</span>
                                    </button>
                                  </div>
                                </div>
                              `:``}

                          <!-- ================= SUB-PASO 3: ARQUITECTURA DE SOLUCIONES ================= -->
                          ${I===3?`
                                <div class="space-y-4 pt-1 animate-in fade-in duration-200">
                                  <div>
                                    <div class="flex items-center justify-between mb-1.5">
                                      <div>
                                        <label class="text-xs font-semibold text-text-primary">Componentes de la Arquitectura a Definir o Evolucionar</label>
                                        <p class="text-[11px] text-text-muted">Mapeo de componentes impactados, acción (creación/evolución) y dependencias Fin-Inicio.</p>
                                      </div>
                                      <button type="button" id="add-component-btn" class="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline">
                                        <span>+ Añadir Componente</span>
                                      </button>
                                    </div>

                                    <div id="components-list-container" class="space-y-2.5">
                                      ${L.components.map((e,t)=>`
                                          <div class="rounded-xl border border-border-default bg-bg-app p-3 space-y-2">
                                            <div class="flex items-center justify-between gap-2">
                                              <input data-comp-name="${t}" value="${B(e.name)}" placeholder="Nombre del componente..." class="flex-1 rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs font-semibold text-text-primary outline-none focus:border-primary" />
                                              <select data-comp-action="${t}" class="rounded-lg border border-border-default bg-bg-card px-2 py-1 text-[11px] text-text-primary outline-none">
                                                <option value="CREATE" ${e.action===`CREATE`?`selected`:``}>Crear</option>
                                                <option value="EVOLVE" ${e.action===`EVOLVE`?`selected`:``}>Evolucionar</option>
                                              </select>
                                              <select data-comp-state="${t}" class="rounded-lg border border-border-default bg-bg-card px-2 py-1 text-[11px] text-text-primary outline-none">
                                                <option value="DESIRED" ${e.targetState===`DESIRED`?`selected`:``}>Deseado (To-Be)</option>
                                                <option value="TRANSITION" ${e.targetState===`TRANSITION`?`selected`:``}>Transición</option>
                                              </select>
                                              <button type="button" data-remove-comp="${t}" class="p-1 text-text-muted hover:text-red-400">
                                                ${d(`trash`,`h-4 w-4`)}
                                              </button>
                                            </div>
                                            <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                                              <input data-comp-id="${t}" value="${B(e.componentId)}" placeholder="ID (ej. comp_billing_core)..." class="rounded-lg border border-border-default bg-bg-card px-2.5 py-1 font-mono text-[11px] text-text-secondary outline-none" />
                                              <input data-comp-deps="${t}" value="${B(e.dependsOn.join(`, `))}" placeholder="Dependencias Fin-Inicio (ej. comp_billing_core)..." class="rounded-lg border border-border-default bg-bg-card px-2.5 py-1 font-mono text-[11px] text-text-secondary outline-none" />
                                            </div>
                                            <input data-comp-desc="${t}" value="${B(e.description)}" placeholder="Descripción técnica y responsabilidades..." class="w-full rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs text-text-muted outline-none" />
                                          </div>
                                        `).join(``)}
                                    </div>
                                  </div>

                                  <div class="flex items-center justify-between pt-3 border-t border-border-default">
                                    <button type="button" id="btn-backto-step-2" class="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-bg-card px-4 py-2 text-xs font-semibold text-text-secondary hover:bg-bg-elevated transition">
                                      <span>&lt; Volver a Arq. Empresarial</span>
                                    </button>
                                    <button type="button" id="btn-complete-phase0" class="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-bg-card px-5 py-2.5 text-xs font-bold text-text-primary hover:bg-bg-elevated transition shadow-md">
                                      <span>&gt; Iniciar Fase 1 (Alineamiento y Planificación)</span>
                                    </button>
                                  </div>
                                </div>
                              `:``}
                        `}
                  </div>
                `:``}

            <!-- NOTIFICACIÓN HITL: FASE 1 (APROBACIÓN FORMAL DE PLANIFICACIÓN) -->
            ${et?`
                  <div class="max-w-3xl w-full rounded-2xl border border-primary/40 bg-bg-card p-5 shadow-sm space-y-3">
                    <div class="flex items-start gap-3">
                      <div class="text-primary mt-0.5">
                        ${d(`chat-bubble-left-right`,`h-5 w-5`)}
                      </div>
                      <div class="space-y-1">
                        <h3 class="font-display text-sm font-bold text-text-primary">Aprobación Formal de Planificación (Fase 1 - HITL)</h3>
                        <p class="text-xs text-text-muted">
                          Revisa los proyectos (y su tecnología específica si aplica), módulos, componentes, la justificación de cada elemento, sus relaciones y el orden lógico de implementación. Confirma formalmente que la solución es <strong>coherente y completa</strong>, o escribe en el chat inferior si deseas solicitar ajustes antes de aprobar.
                        </p>
                      </div>
                    </div>
                    <div class="rounded-xl border border-border-default bg-bg-app p-3 text-xs text-text-secondary">
                      <p>✅ <em>Esta aprobación es únicamente formal sobre la coherencia y completitud de la planificación para las fases posteriores (no solicita ejecuciones ni crea carpetas, contratos o código en Fase 1).</em></p>
                    </div>
                    <div class="flex items-center justify-between pt-1">
                      <button id="hitl-phase1-reset-btn" type="button" class="inline-flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${k.common.resetProcess}">
                        ${d(`arrow-path`,`h-3.5 w-3.5`)}
                        <span>${k.common.restartFromScratch}</span>
                      </button>
                      <button id="hitl-phase1-approve-btn" type="button" class="inline-flex items-center justify-center gap-2 rounded-xl border border-primary/40 bg-primary/10 px-4 py-2 text-xs font-semibold text-primary hover:bg-primary/20 transition shadow-sm">
                        <span>&gt; Aprobar Formalmente (Solución Coherente y Completa)</span>
                      </button>
                    </div>
                  </div>
                `:``}

            <!-- WIDGET INTERACTIVO HITL FASE 2.2: DECISIÓN GATEKEEPER (DEUDA TÉCNICA O INSTRUCCIONES POR PUNTO) -->
            ${tt?(()=>{let e=Z?.componentId||U?.activeComponentId||`componente`,t=Z?.componentName||e,n=Z?.conflicts&&Z.conflicts.length>0?Z.conflicts:[{id:`CONFLICT-1`,point:`Incumplimiento señalado por el Gatekeeper en la validación de Fase 2.2.`,expectedImpact:`Riesgo de desalineación arquitectónica o integración en Fase 3.`}],r=Z?.origin===`phase2_1_design`||n.some(e=>e.id.startsWith(`SPEC-L1-`)),i=!r||Z?.hasRecoverableDraft!==!1,a=r?`Validación de Contrato Técnico (Fase 2.1 - HITL)`:`Decisión Gatekeeper de Arquitectura (Fase 2.2 - HITL)`,o=r?`El contrato JSON técnico de <code class="font-mono text-text-primary">${B(t)}</code> (<code class="font-mono">${B(e)}</code>) mantiene ${n.length} error(es) deterministas tras ${Z?.attemptsUsed||3} intentos.`:`El diseño técnico de <code class="font-mono text-text-primary">${B(t)}</code> (<code class="font-mono">${B(e)}</code>) mantiene ${n.length} punto(s) sin cumplir tras ${Z?.attemptsUsed||2} validaciones.`,s=r?`Reintentar Fase 2.1`:`Re-validar Fase 2.2`,c=r?`Vuelve a ejecutar el diseño técnico de Fase 2.1 para este componente`:`Vuelve a ejecutar la validación determinista de Fase 2.2 leyendo los .spec.json actuales en disco`;return`
                  <div id="hitl-phase2-gatekeeper-card" data-component-id="${V(e)}" data-hitl-origin="${r?`phase2_1_design`:`phase2_2_coordination`}" class="max-w-3xl w-full rounded-2xl border border-amber-500/50 bg-amber-500/5 p-6 shadow-sm space-y-4">
                    <div class="flex items-center gap-3">
                      <div class="text-amber-400">
                        ${d(`exclamation-triangle`,`h-5 w-5`)}
                      </div>
                      <div>
                        <h3 class="font-display text-sm font-bold text-text-primary">${a}</h3>
                        <p class="text-xs text-text-muted mt-0.5">${o}</p>
                      </div>
                    </div>

                    <div class="space-y-3">
                      ${n.map((t,n)=>`
                        <div class="rounded-xl border border-border-default bg-bg-app p-3.5 space-y-2">
                          <div class="flex items-start justify-between gap-2">
                            <span class="inline-flex items-center rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-mono font-semibold text-amber-300">${B(t.id)}</span>
                            <span class="text-[11px] text-text-muted">Punto #${n+1}</span>
                          </div>
                          <p class="text-xs text-text-primary font-medium">${B(t.point)}</p>
                          <p class="text-[11px] text-amber-300/90"><strong>Impacto previsto en el desarrollo:</strong> ${B(t.expectedImpact)}</p>
                          <div class="pt-1">
                            <label class="block text-[11px] font-medium text-text-secondary mb-1">Instrucciones para solventar ${B(t.id)} (solo si eliges actualizar Fase 2.1):</label>
                            <textarea
                              class="hitl-phase2-conflict-input w-full rounded-lg border border-border-default bg-bg-card px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-primary focus:outline-none"
                              rows="2"
                              data-conflict-id="${V(t.id)}"
                              data-conflict-point="${V(t.point)}"
                              placeholder="Indica cómo debe ajustarse el diseño de ${V(e)} para resolver este punto..."
                            ></textarea>
                          </div>
                        </div>
                      `).join(``)}
                    </div>

                    <div class="space-y-1.5">
                      <label for="hitl-phase2-notes-input" class="block text-[11px] font-medium text-text-secondary">Notas o plan de mitigación (opcional):</label>
                      <input id="hitl-phase2-notes-input" type="text" class="w-full rounded-lg border border-border-default bg-bg-card px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-primary focus:outline-none" placeholder="Ej. Se abordará en el siguiente sprint o criterio adicional para Fase 2.1..." />
                    </div>

                    <p id="hitl-phase2-error-msg" class="hidden text-xs font-medium text-red-400"></p>

                    <div class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                      <button id="hitl-phase2-reset-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${k.common.resetProcess}">
                        ${d(`arrow-path`,`h-3.5 w-3.5`)}
                        <span>${k.common.restartFromScratch}</span>
                      </button>
                      <div class="flex flex-col sm:flex-row items-center gap-2.5 w-full sm:w-auto">
                        <button id="hitl-phase2-revalidate-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition shadow-sm" title="${V(c)}">
                          ${d(`arrow-path`,`h-3.5 w-3.5`)}
                          <span>${s}</span>
                        </button>
                        ${i?`<button id="hitl-phase2-accept-debt-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 transition shadow-sm">
                          <span>1) Anotar Deuda Técnica y Aceptar</span>
                        </button>`:``}
                        <button id="hitl-phase2-send-instructions-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-primary/50 bg-primary/15 px-4 py-2 text-xs font-semibold text-primary hover:bg-primary/25 transition shadow-sm">
                          <span>${i?`2) Enviar Instrucciones a Fase 2.1`:`Enviar Instrucciones a Fase 2.1`}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                `})():``}

            <!-- WIDGET INTERACTIVO HITL FASE 1.5 / FASE 3: EJECUCIÓN MANUAL ASISTIDA O CONEXIÓN TETHER MCP -->
            ${rt?`
                  <div id="hitl-phase3-card" class="max-w-3xl w-full rounded-2xl border border-amber-500/50 bg-amber-500/5 p-6 shadow-sm space-y-4">
                    <div class="flex items-start gap-3">
                      <div class="text-amber-400 mt-0.5">
                        ${d(`command-line`,`h-5 w-5`)}
                      </div>
                      <div class="space-y-1">
                        <h3 class="font-display text-sm font-bold text-text-primary">
                          ${X?it?`Tether CLI Requerido (Fase 1.5 - HITL)`:`Scaffolding Asistido — Ejecución Manual y Salida de Consola (Fase 1.5 - HITL)`:`Asistencia en Verificación Unitaria${st?` — <code>${B(st)}</code>`:``} (Fase 3 - HITL)`}
                        </h3>
                        <p class="text-xs text-text-muted">
                          ${X?it?`Fase 1.5 depende al 100% de <strong>Tether CLI</strong>. Conecta y autoriza Tether MCP en Configuración y pulsa <strong>Reanudar con Tether MCP</strong>.`:`Ejecuta el comando en tu terminal dentro de la carpeta del proyecto indicada arriba y <strong>pega aquí toda la salida generada en consola</strong>. El agente la analizará para dar por OK el paso y guardar lecciones aprendidas en Engram.`:`La prueba unitaria por el método por defecto en el <strong>Sandbox del Navegador</strong> no es viable para este código TypeScript/modular y se ha confirmado que <strong>Tether MCP no está activo</strong>. Conecta Tether como método alternativo o confirma la ejecución manual aportando su salida.`}
                        </p>
                      </div>
                    </div>

                    ${!X||it?`<!-- Opción 1: Conectar Tether MCP -->
                    <div class="rounded-xl border border-border-default bg-bg-card p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div class="space-y-0.5">
                        <div class="text-xs font-bold text-text-primary flex items-center gap-1.5">
                          ${d(`bolt`,`h-4 w-4 text-primary`)}
                          <span>${it?`Conectar Tether MCP (Obligatorio en Fase 1.5)`:`Opción 1 — Conectar Tether MCP (Método Alternativo Automático)`}</span>
                        </div>
                        <p class="text-[11px] text-text-muted">
                          Autoriza Tether en Configuración y pulsa reanudar para continuar la ejecución automática.
                        </p>
                      </div>
                      <div class="flex items-center gap-2 shrink-0">
                        <a href="#/settings" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
                          ${d(`cog-6-tooth`,`h-3.5 w-3.5`)}
                          <span>Configurar Tether</span>
                        </a>
                        <button id="hitl-phase3-tether-btn" type="button" class="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/15 px-3.5 py-1.5 text-xs font-semibold text-primary hover:bg-primary/25 transition">
                          <span>⚡ Reanudar con Tether MCP</span>
                        </button>
                      </div>
                    </div>`:``}

                    ${it?``:`<!-- Opción 2: Ejecución Manual Asistida (Herramienta HITL) -->
                    <div class="rounded-xl border border-amber-500/30 bg-bg-card p-4 space-y-3">
                      <div class="text-xs font-bold text-text-primary flex items-center gap-1.5">
                        ${d(`wrench-screwdriver`,`h-4 w-4 text-amber-400`)}
                        <span>${X?`Ejecución Manual Asistida (HITL) — Pega la Salida Completa de Consola`:`Opción 2 — Ejecución Manual Asistida (Herramienta HITL Equivalente a Tether)`}</span>
                      </div>

                      <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div class="md:col-span-2 space-y-1">
                          <label for="hitl-phase3-cmd-input" class="block text-[11px] font-semibold text-text-secondary">
                            Comando ejecutado en tu terminal local
                          </label>
                          <div class="flex items-center gap-1.5">
                            <input id="hitl-phase3-cmd-input" type="text" value="${B(ot)}" placeholder="Introduce el comando ejecutado..." class="flex-1 rounded-lg border border-border-default bg-bg-app px-3 py-1.5 font-mono text-xs text-text-primary outline-none focus:border-primary" />
                            <button id="hitl-phase3-copy-cmd-btn" type="button" class="rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-[11px] font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
                              Copiar
                            </button>
                          </div>
                        </div>

                        <div class="space-y-1">
                          <label for="hitl-phase3-exitcode-select" class="block text-[11px] font-semibold text-text-secondary">
                            Resultado del proceso
                          </label>
                          <select id="hitl-phase3-exitcode-select" class="w-full rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-xs text-text-primary outline-none focus:border-primary">
                            <option value="0" selected>Código 0 (Ejecución sin fallo)</option>
                            <option value="1">Código != 0 (Con errores / fallo)</option>
                          </select>
                        </div>
                      </div>

                      <div class="space-y-1">
                        <label for="hitl-phase3-output-textarea" class="block text-[11px] font-semibold text-text-secondary">
                          Salida completa obtenida en consola (stdout / stderr)
                        </label>
                        <textarea id="hitl-phase3-output-textarea" rows="6" placeholder="${X?`Pega aquí TODA la salida generada en la línea de comandos para que el agente la analice, valide el paso y registre las lecciones aprendidas en Engram...`:`Pega aquí la salida completa de la ejecución en tu terminal (ej. resumen PASS de Vitest/tsc o traza del error para que el agente lo repare)...`}" class="w-full rounded-xl border border-border-default bg-bg-app p-3 font-mono text-xs text-text-primary outline-none focus:border-primary leading-relaxed"></textarea>
                      </div>

                      <label for="hitl-phase3-confirm-check" class="flex items-center gap-2 text-xs text-text-secondary cursor-pointer select-none">
                        <input id="hitl-phase3-confirm-check" type="checkbox" checked class="rounded border-border-default text-primary focus:ring-primary" />
                        <span>Confirmo haber ejecutado el comando en la carpeta del proyecto y adjunto su salida completa.</span>
                      </label>

                      <p id="hitl-phase3-error-msg" role="alert" class="hidden text-xs font-semibold text-red-400"></p>

                      <div class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-border-default">
                        <button id="hitl-phase3-reset-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${k.common.resetProcess}">
                          ${d(`arrow-path`,`h-3.5 w-3.5`)}
                          <span>${k.common.restartFromScratch}</span>
                        </button>
                        <button id="hitl-phase3-submit-output-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 transition shadow-sm">
                          <span>&gt; Confirmar Ejecución Manual y Enviar Salida</span>
                        </button>
                      </div>
                    </div>`}
                  </div>
                `:``}

            <!-- WIDGET INTERACTIVO HITL RESOLUCIÓN MANUAL (FASE 3 QA & BUILD / ESTANCAMIENTO) -->
            ${$e&&J?`
                  <div id="hitl-manual-resolution-card" class="max-w-3xl w-full rounded-2xl border border-amber-500/50 bg-amber-500/5 p-6 shadow-sm space-y-4">
                    <div class="flex items-start gap-3">
                      <div class="text-amber-400 mt-0.5">
                        ${d(`wrench-screwdriver`,`h-5 w-5`)}
                      </div>
                      <div class="space-y-1">
                        <h3 class="font-display text-sm font-bold text-text-primary">Resolución Manual Requerida (Fase 3 · QA &amp; Build — HITL)</h3>
                        <p class="text-xs text-text-muted">${B(J.reason)}</p>
                      </div>
                    </div>

                    ${J.repairHistorySummary&&J.repairHistorySummary.length>0?`
                      <div class="rounded-xl border border-border-default bg-bg-card p-3.5 text-xs text-text-secondary space-y-1">
                        <p class="font-bold text-text-primary">Progresión del bucle de auto-reparación:</p>
                        ${J.repairHistorySummary.map(e=>`<p class="font-mono text-[11px]">• ${B(e)}</p>`).join(``)}
                      </div>
                    `:``}

                    ${J.implicatedPaths.length>0?`
                      <div class="rounded-xl border border-border-default bg-bg-app p-3 text-xs text-text-secondary space-y-1">
                        <p class="font-bold text-text-primary">Ficheros implicados:</p>
                        <div class="flex flex-wrap gap-1.5">
                          ${J.implicatedPaths.map(e=>`<code class="rounded border border-border-default bg-bg-card px-2 py-0.5 font-mono text-[11px] text-amber-300">${B(e)}</code>`).join(``)}
                        </div>
                      </div>
                    `:``}

                    <div class="space-y-1">
                      <label for="hitl-manual-notes-textarea" class="block text-[11px] font-semibold text-text-secondary">
                        Notas de resolución o cambios aplicados (opcional)
                      </label>
                      <textarea id="hitl-manual-notes-textarea" rows="3" placeholder="Describe brevemente qué has corregido en el workspace (o deja vacío y pulsa Confirmar para relanzar build y tests)..." class="w-full rounded-xl border border-border-default bg-bg-app p-3 text-xs text-text-primary outline-none focus:border-primary"></textarea>
                    </div>

                    <div class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-border-default">
                      <button id="hitl-manual-reset-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${k.common.resetProcess}">
                        ${d(`arrow-path`,`h-3.5 w-3.5`)}
                        <span>${k.common.restartFromScratch}</span>
                      </button>
                      <button id="hitl-manual-confirm-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition shadow-sm">
                        <span>✅ Errores resueltos — Revalidar Fase 3 (QA &amp; Build)</span>
                      </button>
                    </div>
                  </div>
                `:``}

            <!-- WIDGET INTERACTIVO HITL 2: FASE 4 (APROBACIÓN FORMAL DE NEGOCIO) -->
            ${Y?`
                  <div class="max-w-3xl w-full rounded-2xl border border-border-default bg-bg-card p-6 shadow-sm space-y-4">
                    <div class="flex items-center gap-3">
                      <div class="text-warning">
                        ${d(`check-circle`,`h-5 w-5`)}
                      </div>
                      <div>
                        <h3 class="font-display text-sm font-bold text-text-primary">Aprobación Formal de Negocio (Fase 4 - HITL)</h3>
                        <p class="text-xs text-text-muted mt-0.5">Todos los componentes han sido construidos y verificados con pruebas unitarias y pruebas integradas E2E.</p>
                      </div>
                    </div>

                    <div class="rounded-xl border border-border-default bg-bg-app p-3.5 text-xs text-text-secondary space-y-1.5">
                      <p>✓ <strong>Integración entre Componentes:</strong> ${U?`${U.summary.componentsVerified}/${U.summary.componentsTotal} componente(s) verificados y contratos de imports/exports auditados.`:`Contratos de imports/exports auditados.`}</p>
                      <p>${q.includes(`Compilación real superada`)||q.includes(`EXITOSA`)?`✓ <strong>Gate de Compilación &amp; Regresión (Producción):</strong> Validado en host real mediante Tether CLI con los comandos del proyecto.`:`⚠️ <strong>Gate de Compilación en Host:</strong> Validación estática superada; conecta Tether CLI o ejecuta los scripts generados (<code class="font-mono">start.cmd</code> / <code class="font-mono">start.sh</code>) para confirmar el artefacto de producción.`}</p>
                      <p>${q.includes(`Simulación Registrada`)?`⚠️ <strong>Pruebas E2E de Casos de Uso:</strong> Simulación registrada — requiere verificación interactiva antes de aprobar traspaso a producción.`:`✓ <strong>Pruebas E2E de Casos de Uso:</strong> Aserciones verificadas.`}</p>
                    </div>

                    <div class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                      <button id="hitl-phase4-reset-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${k.common.resetProcess}">
                        ${d(`arrow-path`,`h-3.5 w-3.5`)}
                        <span>${k.common.restartFromScratch}</span>
                      </button>
                      <div class="flex flex-col sm:flex-row items-center gap-3">
                        <button id="hitl-phase4-rerun-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 transition" title="Volver a ejecutar Fase 4 completa (E2E + Gate de Calidad para Producción)">
                          ${d(`arrow-path`,`h-3.5 w-3.5`)}
                          <span>Relanzar Fase 4</span>
                        </button>
                        <button id="hitl-reject-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-border-default bg-bg-app px-4 py-2 text-xs font-semibold text-warning hover:bg-bg-elevated transition">
                          ${d(`arrow-path`,`h-4 w-4`)}
                          <span>Rechazar / Activar Resiliencia (RCA)</span>
                        </button>
                        <button id="hitl-approve-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-border-default bg-bg-card px-4 py-2 text-xs font-semibold text-text-primary hover:bg-bg-elevated transition shadow-sm">
                          <span>&gt; Otorgar Aprobación Formal de Negocio</span>
                        </button>
                      </div>
                    </div>
                  </div>
                `:``}

            <!-- WIDGET DE REANUDACIÓN: Sesión SDLC detenida, interrumpida o con componentes pendientes antes de COMPLETED -->
            ${lt?`
                  <div id="sdlc-resume-card" class="max-w-3xl w-full rounded-2xl border border-primary/30 bg-bg-card p-4 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div class="space-y-0.5 min-w-0">
                      <div class="text-xs font-bold text-text-primary flex items-center gap-1.5">
                        ${d(`arrow-path`,`h-4 w-4 text-primary shrink-0`)}
                        <span>${G?`Quedan ${(U?.summary.componentsTotal??0)-(U?.summary.componentsVerified??0)} componente(s) sin implementar en`:F?`Ejecución SDLC interrumpida a medias (tras recarga) en`:`Ejecución SDLC detenida en`} <code class="font-mono text-primary">${B(G?`2_TECHNICAL_DESIGN_GATE`:W||`SDLC`)}</code></span>
                      </div>
                      <p class="text-[11px] text-text-muted">
                        El último checkpoint está guardado. Al reanudar se conservarán los componentes ya verificados y se completarán los pendientes/fallidos antes de pasar a Fase 3 (QA &amp; Builder).
                      </p>
                    </div>
                    <button id="btn-resume-sdlc" type="button" class="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/15 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/25 transition">
                      <span>▶ Reanudar ejecución</span>
                    </button>
                  </div>
                `:``}

            <!-- Banner de Feedback en Tiempo Real (Fases Autónomas) -->
            <div data-thinking-pill="${w}" class="${P?.isThinking||j?`flex`:`hidden`} max-w-3xl items-center gap-3 rounded-xl border border-primary/30 bg-primary/10 px-4 py-3 text-xs text-primary shadow-sm">
              <span class="h-2.5 w-2.5 rounded-full bg-primary animate-ping shrink-0"></span>
              <div class="min-w-0 flex-1">
                <span data-thinking-phase="${w}" class="font-bold">Ejecutando ciclo agéntico SDLC...</span>
                <p data-thinking-text="${w}" class="truncate font-mono text-[11px] text-text-secondary mt-0.5">
                  ${B(P?.thought?.trim()?P.thought.trim().length>180?`${P.thought.trim().slice(0,180)}…`:P.thought.trim():P?.phase===`executing_tools`&&P.activeTool?`Ejecutando herramienta ${P.activeTool}...`:`Procesando paso en LangGraph...`)}
                </p>
              </div>
            </div>
          </div>

          <!-- Barra de Entrada Inferior Flotante / Centrada conforme a la imagen -->
          <footer class="p-4 flex justify-center bg-bg-app">
            <form id="chat-prompt-form" class="flex items-center gap-3 w-full max-w-3xl rounded-xl border border-border-default bg-bg-card px-4 py-2 shadow-sm">
              <input
                id="chat-prompt-input"
                type="text"
                placeholder="${k.workspace.promptPlaceholder}"
                class="flex-1 bg-transparent text-xs text-text-primary placeholder:text-text-muted outline-none"
              />
              ${j?`
                    <button type="button" id="stop-agent-btn" class="inline-flex items-center gap-1.5 text-xs font-semibold text-red-500 hover:text-red-400 transition shrink-0">
                      ${d(`stop`,`h-4 w-4`)}
                      <span>${k.common.stop}</span>
                    </button>
                  `:`
                    <button type="submit" class="inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary hover:text-text-primary transition shrink-0">
                      <span>▷</span>
                      <span>${k.common.send}</span>
                    </button>
                  `}
            </form>
          </footer>
        </main>

        <!-- Drawer Lateral Opcional de Archivos (Slide-Over) -->
        <aside id="workspace-files-drawer" class="absolute top-0 right-0 h-full w-80 max-w-[85vw] transform transition-transform duration-300 ease-in-out border-l border-border-default bg-bg-sidebar shadow-2xl z-20 flex flex-col ${je?`translate-x-0`:`translate-x-full`}">
          <div class="flex items-center justify-between border-b border-border-default px-4 py-3 bg-bg-card">
            <div class="flex items-center gap-2 min-w-0">
              ${d(`folder-open`,`h-4 w-4 text-primary shrink-0`)}
              <span class="truncate text-xs font-semibold text-text-primary">
                ${A?B(A.name):`Explorador de Archivos`}
              </span>
            </div>
            <div class="flex items-center gap-1.5">
              <button id="btn-link-workspace-dir" class="inline-flex items-center gap-1 rounded-md border border-border-default bg-bg-app px-2 py-1 text-[11px] font-medium text-text-secondary hover:text-text-primary hover:bg-bg-elevated transition" title="Vincular carpeta física del disco local">
                ${d(`folder-open`,`h-3 w-3 text-primary`)}
                <span>${A?`Cambiar`:`Vincular`}</span>
              </button>
              <button id="close-files-drawer-btn" class="rounded-lg p-1 text-text-muted hover:bg-bg-elevated hover:text-text-primary">
                ${d(`x-mark`,`h-4 w-4`)}
              </button>
            </div>
          </div>

          <div class="flex-1 overflow-y-auto p-3 space-y-1">
            ${Te.length>0?Te.map(e=>{let t=e.path.startsWith(`.localloop/`),n=!t&&(e.path.startsWith(`doc/`)||e.path.endsWith(`.md`)),r=e.path.startsWith(`src/`),i=t?d(`check-circle`,`h-3.5 w-3.5 shrink-0 text-emerald-400`):n?d(`book-open`,`h-3.5 w-3.5 shrink-0 text-amber-400`):r?d(`code-bracket`,`h-3.5 w-3.5 shrink-0 text-cyan-400`):d(`document-text`,`h-3.5 w-3.5 shrink-0 text-text-muted`),a=t?`<span class="ml-auto rounded px-1.5 py-0.5 text-[9px] font-mono font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">LOCALLOOP</span>`:n?`<span class="ml-auto rounded px-1.5 py-0.5 text-[9px] font-mono font-bold bg-amber-500/15 text-amber-400 border border-amber-500/30">DOC</span>`:r?`<span class="ml-auto rounded px-1.5 py-0.5 text-[9px] font-mono font-bold bg-cyan-500/15 text-cyan-400 border border-cyan-500/30">SRC</span>`:``;return`
                      <button
                        data-open-file="${B(e.path)}"
                        class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-xs transition ${Me===e.path?`bg-primary/15 text-primary font-semibold`:`text-text-secondary hover:bg-bg-elevated hover:text-text-primary`}"
                      >
                        ${i}
                        <span class="truncate">${B(e.path)}</span>
                        ${a}
                      </button>
                    `}).join(``):`
                  <div class="rounded-xl border border-dashed border-border-default p-4 text-center">
                    <p class="text-xs font-semibold text-text-primary">No hay archivos en workspace</p>
                    <p class="mt-1 text-[11px] text-text-muted">Los componentes y documentación generados aparecerán aquí.</p>
                  </div>
                `}
          </div>
        </aside>
      </div>
    </div>
  `,ue(T??(()=>void K(C,w,T))),C.querySelector(`#theme-toggle`)?.addEventListener(`click`,ce),C.querySelector(`#toggle-files-drawer-btn`)?.addEventListener(`click`,()=>{je=!je;let e=C.querySelector(`#workspace-files-drawer`);e&&(e.classList.toggle(`translate-x-full`,!je),e.classList.toggle(`translate-x-0`,je))}),C.querySelector(`#close-files-drawer-btn`)?.addEventListener(`click`,()=>{je=!1;let e=C.querySelector(`#workspace-files-drawer`);e&&(e.classList.add(`translate-x-full`),e.classList.remove(`translate-x-0`))}),C.querySelector(`#btn-link-workspace-dir`)?.addEventListener(`click`,async()=>{try{let e=await _();if(e){let t=e.path||v();await y(w,{workspaceName:e.name,workspacePath:t}),D.workspaceName=e.name,D.workspacePath=t,i(),K(C,w,T)}}catch(e){console.warn(`Vincular carpeta cancelado o error:`,e)}}),C.querySelectorAll(`[data-open-file]`).forEach(e=>{e.addEventListener(`click`,async()=>{let t=e.getAttribute(`data-open-file`);if(t)try{let e=await m(t);Me=t;let n=document.getElementById(`workspace-file-viewer-dialog`);n||(n=document.createElement(`dialog`),n.id=`workspace-file-viewer-dialog`,n.className=`fixed inset-0 z-50 m-auto max-w-4xl w-[90vw] max-h-[85vh] rounded-2xl border border-border-default bg-bg-card p-6 shadow-2xl backdrop:bg-black/60 text-text-primary flex flex-col`,document.body.appendChild(n));let r=t.endsWith(`.md`),i=r,a=()=>i?`<div class="leading-relaxed space-y-3 text-text-primary text-xs select-text">${We(e.content)}</div>`:`<pre class="font-mono text-xs text-text-secondary whitespace-pre-wrap leading-relaxed select-text">${B(e.numberedContent)}</pre>`;n.innerHTML=`
          <div class="flex items-center justify-between border-b border-border-default pb-3 shrink-0">
            <div class="flex items-center gap-2.5 min-w-0">
              ${d(`document-text`,`h-5 w-5 text-primary shrink-0`)}
              <h3 class="font-mono text-sm font-bold truncate text-text-primary">${B(t)}</h3>
              <span class="rounded bg-bg-app px-2 py-0.5 font-mono text-[10px] text-text-muted">${e.totalLines} líneas</span>
            </div>
            <div class="flex items-center gap-2">
              ${r?`<button id="toggle-file-preview-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-semibold text-primary hover:bg-bg-elevated transition">
                      <span>${i?`🔢 Ver Código`:`👁️ Vista Previa`}</span>
                    </button>`:``}
              <button id="copy-file-content-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
                <span>📋 Copiar</span>
              </button>
              <button id="download-file-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
                <span>⬇️ Descargar</span>
              </button>
              <button id="close-file-viewer-btn" class="rounded-lg p-1 text-text-muted hover:bg-bg-elevated hover:text-text-primary">
                ${d(`x-mark`,`h-4 w-4`)}
              </button>
            </div>
          </div>
          <div id="file-viewer-body-container" class="flex-1 overflow-auto mt-4 rounded-xl border border-border-default bg-bg-app p-4">
            ${a()}
          </div>
        `;let o=()=>{let e=n.querySelector(`#file-viewer-body-container`);if(!e)return;e.innerHTML=a(),i&&de(e);let t=n.querySelector(`#toggle-file-preview-btn`);t&&(t.innerHTML=`<span>${i?`🔢 Ver Código`:`👁️ Vista Previa`}</span>`)};if(r&&i){let e=n.querySelector(`#file-viewer-body-container`);e&&de(e)}n.querySelector(`#toggle-file-preview-btn`)?.addEventListener(`click`,()=>{i=!i,o()}),n.querySelector(`#copy-file-content-btn`)?.addEventListener(`click`,async()=>{await navigator.clipboard.writeText(e.content);let t=n.querySelector(`#copy-file-content-btn`);t.innerHTML=`<span>✓ Copiado</span>`,setTimeout(()=>{t.innerHTML=`<span>📋 Copiar</span>`},2e3)}),n.querySelector(`#download-file-btn`)?.addEventListener(`click`,()=>{let n=new Blob([e.content],{type:`text/plain`}),r=URL.createObjectURL(n),i=document.createElement(`a`);i.href=r,i.download=t.split(`/`).pop()||`file.txt`,i.click(),URL.revokeObjectURL(r)}),n.querySelector(`#close-file-viewer-btn`)?.addEventListener(`click`,()=>{n.close()}),n.showModal()}catch(e){console.error(`Error al abrir archivo:`,e)}})}),C.querySelector(`#toggle-p0-view-btn`)?.addEventListener(`click`,()=>{R(C),Le=!Le,K(C,w,T)}),C.querySelector(`#btn-back-to-form`)?.addEventListener(`click`,()=>{R(C),Le=!1,K(C,w,T)}),C.querySelector(`#copy-p0-md-btn`)?.addEventListener(`click`,async()=>{R(C);let e=Be(L);try{await navigator.clipboard.writeText(e);let t=C.querySelector(`#copy-p0-md-btn`);t&&(t.innerHTML=`<span>✓ ¡Copiado!</span>`),setTimeout(()=>{t&&(t.innerHTML=`<span>📋 Copiar Plantilla</span>`)},2e3)}catch(e){console.error(`No se pudo copiar al portapapeles`,e)}}),C.querySelector(`#load-p0-example-btn`)?.addEventListener(`click`,()=>{Ue(),K(C,w,T)}),C.querySelector(`#clear-p0-form-btn`)?.addEventListener(`click`,()=>{ze({preserveBusinessDefinition:!1,initiativeTitle:D.title}),K(C,w,T)}),C.querySelector(`#tab-p0-step-1`)?.addEventListener(`click`,()=>{R(C),I=1,K(C,w,T)}),C.querySelector(`#tab-p0-step-2`)?.addEventListener(`click`,()=>{R(C),I=2,K(C,w,T)}),C.querySelector(`#tab-p0-step-3`)?.addEventListener(`click`,()=>{R(C),I=3,K(C,w,T)}),C.querySelector(`#btn-goto-step-2`)?.addEventListener(`click`,()=>{R(C),I=2,K(C,w,T)}),C.querySelector(`#btn-backto-step-1`)?.addEventListener(`click`,()=>{R(C),I=1,K(C,w,T)}),C.querySelector(`#btn-goto-step-3`)?.addEventListener(`click`,()=>{R(C),I=3,K(C,w,T)}),C.querySelector(`#btn-backto-step-2`)?.addEventListener(`click`,()=>{R(C),I=2,K(C,w,T)});let Q=C.querySelector(`#step1-design-dropzone`),ut=C.querySelector(`#step1-design-file-input`),dt=e=>{if(!e)return;if(!e.type.startsWith(`image/`)&&!e.name.toLowerCase().endsWith(`.svg`)){alert(`Por favor selecciona un archivo de imagen válido (PNG, JPG, WebP, SVG).`);return}let t=new FileReader;t.onload=()=>{R(C),L.designDocument={name:e.name,mimeType:e.type||`image/png`,dataUrl:t.result,size:e.size,description:L.designDocument?.description||``},K(C,w,T)},t.readAsDataURL(e)};Q&&ut&&(Q.addEventListener(`click`,()=>{ut.click()}),ut.addEventListener(`change`,()=>{let e=ut.files?.[0];e&&dt(e)}),Q.addEventListener(`dragover`,e=>{e.preventDefault(),Q.classList.add(`border-primary`,`bg-primary/5`)}),Q.addEventListener(`dragleave`,()=>{Q.classList.remove(`border-primary`,`bg-primary/5`)}),Q.addEventListener(`drop`,e=>{e.preventDefault(),Q.classList.remove(`border-primary`,`bg-primary/5`);let t=e.dataTransfer?.files?.[0];t&&dt(t)})),C.querySelector(`#step1-remove-design-btn`)?.addEventListener(`click`,()=>{R(C),L.designDocument=null,K(C,w,T)}),C.querySelector(`#step1-design-desc-input`)?.addEventListener(`input`,e=>{L.designDocument&&(L.designDocument.description=e.target.value)}),C.querySelector(`#add-need-btn`)?.addEventListener(`click`,()=>{R(C),L.needsList.push({id:`NEED-${L.needsList.length+1}`,description:``,expectedImpact:``}),K(C,w,T)}),C.querySelectorAll(`[data-remove-need]`).forEach(e=>{e.addEventListener(`click`,()=>{R(C);let t=Number(e.dataset.removeNeed);L.needsList.splice(t,1),K(C,w,T)})}),C.querySelectorAll(`input[name="step2-arch-source"]`).forEach(e=>{e.addEventListener(`change`,()=>{R(C),L.architectureSource=e.value===`TOGAF_MCP`?`TOGAF_MCP`:`STANDARD`,K(C,w,T)})});let ft=C.querySelector(`#step2-standard-select`);ft?.addEventListener(`change`,()=>{L.marketStandard=ft.value;let e=C.querySelector(`#step2-standard-help`);e&&(e.innerHTML=He(L.marketStandard))}),C.querySelector(`#add-cur-limit-btn`)?.addEventListener(`click`,()=>{R(C),L.currentSituationLimitations.push(``),K(C,w,T)}),C.querySelectorAll(`[data-remove-cur-limit]`).forEach(e=>{e.addEventListener(`click`,()=>{R(C);let t=Number(e.dataset.removeCurLimit);L.currentSituationLimitations.splice(t,1),K(C,w,T)})}),C.querySelector(`#add-des-cap-btn`)?.addEventListener(`click`,()=>{R(C),L.desiredSituationCapabilities.push(``),K(C,w,T)}),C.querySelectorAll(`[data-remove-des-cap]`).forEach(e=>{e.addEventListener(`click`,()=>{R(C);let t=Number(e.dataset.removeDesCap);L.desiredSituationCapabilities.splice(t,1),K(C,w,T)})}),C.querySelector(`#add-trans-mile-btn`)?.addEventListener(`click`,()=>{R(C),L.transitionMilestones.push(``),K(C,w,T)}),C.querySelectorAll(`[data-remove-trans-mile]`).forEach(e=>{e.addEventListener(`click`,()=>{R(C);let t=Number(e.dataset.removeTransMile);L.transitionMilestones.splice(t,1),K(C,w,T)})}),C.querySelector(`#add-component-btn`)?.addEventListener(`click`,()=>{R(C),L.components.push({componentId:`comp_module_${L.components.length+1}`,name:`Nuevo Componente de Arquitectura`,action:`CREATE`,targetState:`DESIRED`,description:`Responsabilidad y contratos de interfaz.`,dependsOn:[]}),K(C,w,T)}),C.querySelectorAll(`[data-remove-comp]`).forEach(e=>{e.addEventListener(`click`,()=>{R(C);let t=Number(e.dataset.removeComp);L.components.splice(t,1),K(C,w,T)})});let pt=!1,mt=async()=>{if(!(pt||s(w))){pt=!0;try{await ht()}finally{pt=!1}}},ht=async()=>{let e=f(),t=D.workspacePath||v();if(!e||!t)try{e=await _(),t=e?.path||v(),i()}catch(e){console.warn(`Vincular carpeta cancelado:`,e)}if(!e||!t){alert(`Debes indicar y vincular la carpeta física del workspace y su ruta absoluta en el anfitrión antes de iniciar la Fase 1.`);return}if(await y(w,{workspaceName:e.name,workspacePath:t}),D.workspaceName=e.name,D.workspacePath=t,R(C),L.architectureSource===`TOGAF_MCP`&&!L.mcpUrl.trim()){I=2,await K(C,w,T);let e=C.querySelector(`#step2-mcp-input`);e&&(e.setAttribute(`aria-invalid`,`true`),e.focus()),alert(`Debes indicar la URL del servidor MCP de Arquitectura Empresarial TOGAF o seleccionar un estándar de la lista.`);return}if(L.components.length===3&&L.components[0]?.componentId===`comp_core`&&L.components[1]?.componentId===`comp_service`&&L.components[2]?.componentId===`comp_ui`&&L.featureTitle!==`Plataforma Web Modular`){let e=L.featureTitle.toLowerCase().replace(/[^a-z0-9]+/g,`_`).replace(/^_+|_+$/g,``).slice(0,18)||`app`;L.components=[{componentId:`comp_${e}_core`,name:`Motor de Dominio y Lógica Principal (${L.featureTitle})`,action:`CREATE`,targetState:`DESIRED`,description:`Entidades, contratos, estado y reglas de negocio para: ${L.rawBusinessLanguageText.slice(0,140)}`,dependsOn:[]},{componentId:`comp_${e}_service`,name:`Servicio de Aplicación y Orquestación (${L.featureTitle})`,action:`CREATE`,targetState:`DESIRED`,description:L.needsList[0]?.description||`Coordinación de casos de uso y persistencia para ${L.featureTitle}.`,dependsOn:[`comp_${e}_core`]},{componentId:`comp_${e}_ui`,name:`Interfaz Interactiva y Punto de Entrada (${L.featureTitle})`,action:`CREATE`,targetState:`DESIRED`,description:L.needsList[1]?.description||`Interfaz de usuario interactiva, eventos y presentación para ${L.featureTitle}.`,dependsOn:[`comp_${e}_core`,`comp_${e}_service`]}]}let n={step1:{featureTitle:L.featureTitle,rawBusinessLanguageText:L.rawBusinessLanguageText,designDocument:L.designDocument||void 0,needsList:L.needsList.filter(e=>e.description.trim().length>0)},step2:{architectureSource:L.architectureSource,marketStandard:L.architectureSource===`TOGAF_MCP`?me:L.marketStandard,mcpUrl:L.architectureSource===`TOGAF_MCP`?L.mcpUrl.trim():void 0,currentSituation:{title:L.currentSituationTitle,description:L.currentSituationTitle,limitationsOrCapabilities:L.currentSituationLimitations.filter(e=>e.trim().length>0)},desiredSituation:{title:L.desiredSituationTitle,description:L.desiredSituationTitle,limitationsOrCapabilities:L.desiredSituationCapabilities.filter(e=>e.trim().length>0)},transitionSituation:L.transitionSituationTitle.trim()?{title:L.transitionSituationTitle,description:L.transitionSituationTitle,limitationsOrCapabilities:L.transitionMilestones.filter(e=>e.trim().length>0)}:void 0},step3:{featureComponentMappings:L.components.filter(e=>e.name.trim().length>0)}};await y(w,{title:L.featureTitle,phase0Data:n});let r=`## Definición Formal de Fase 0 (3 Pasos Completados)

### 1. Necesidades de Negocio
* **Iniciativa:** ${L.featureTitle}\n* **Narrativa:** ${L.rawBusinessLanguageText}\n`+(L.designDocument?`* **Diseño Gráfico Conceptual / Sistema de Diseño:** Documento adjunto "${L.designDocument.name}" (${L.designDocument.mimeType}${L.designDocument.description?` - ${L.designDocument.description}`:``}). Documento integrado en el contexto base del workflow.\n`:``)+L.needsList.map(e=>`  - **${e.id}:** ${e.description} (Impacto: ${e.expectedImpact})`).join(`
`)+`

### 2. Arquitectura Empresarial (As-Is / To-Be / Transición)
`+(L.architectureSource===`TOGAF_MCP`?`* **Origen de Arquitectura:** MCP Arquitectura Empresarial (TOGAF) | URL: ${L.mcpUrl.trim()}\n`:`* **Marco:** ${ve(L.marketStandard)} (\`${L.marketStandard}\`)\n`)+`* **Situación Actual (As-Is):** ${L.currentSituationTitle}\n`+L.currentSituationLimitations.map(e=>`  - [Limitación]: ${e}`).join(`
`)+`\n* **Situación Deseada (To-Be):** ${L.desiredSituationTitle}\n`+L.desiredSituationCapabilities.map(e=>`  - [Capacidad Objetivo]: ${e}`).join(`
`)+(L.transitionSituationTitle?`\n* **Situación de Transición:** ${L.transitionSituationTitle}\n`+L.transitionMilestones.map(e=>`  - [Hito]: ${e}`).join(`
`):``)+`

### 3. Arquitectura de Soluciones & Componentes
`+L.components.map(e=>`* **[${e.action}] ${e.name}** (\`${e.componentId}\` - Estado: ${e.targetState}): ${e.description} (Depende de: ${e.dependsOn.join(`, `)||`Ninguno`})`).join(`
`);await $(r,n)};C.querySelectorAll(`[data-workspace-tab]`).forEach(e=>{e.addEventListener(`click`,()=>{let t=e.dataset.workspaceTab;(t===`chat`||t===`timeline`)&&t!==M&&(M=t,K(C,w,T))})});let gt=C.querySelector(`#workspace-timeline-panel`);if(gt&&U&&M===`timeline`){let e=()=>{gt.innerHTML=ke(U,H),Ae(gt,U,H,e)};Ae(gt,U,H,e)}let _t=async()=>{await ae().catch(()=>void 0)&&i()},$=async(e,n)=>{await _t(),N?.stop(),Ye(C,x.RUNNING),Xe(C,w),t(w,e,n,{beforeDispatch:async()=>{await K(C,w,T)}})},vt=async()=>{await $(`/resume`)};C.querySelector(`#btn-resume-sdlc`)?.addEventListener(`click`,vt),C.querySelector(`#header-resume-sdlc-btn`)?.addEventListener(`click`,vt),C.querySelector(`#btn-error-resume-sdlc`)?.addEventListener(`click`,vt),C.querySelector(`#hitl-manual-confirm-btn`)?.addEventListener(`click`,async()=>{let e=C.querySelector(`#hitl-manual-notes-textarea`)?.value.trim()||`Errores resueltos manualmente en el workspace. Revalidar Fase 3.`;await $(e)}),C.querySelector(`#hitl-manual-reset-btn`)?.addEventListener(`click`,async()=>{window.confirm(k.common.resetProcessConfirm)&&await $(`/reset`)}),C.querySelector(`#btn-banner-link-workspace`)?.addEventListener(`click`,async()=>{try{let e=await _();if(e){let n=e.path||v(),r=D.status===x.ERROR;await y(w,{workspaceName:e.name,workspacePath:n,status:r?x.IDLE:void 0}),D.workspaceName=e.name,D.workspacePath=n,r&&(D.status=x.IDLE),i(),r&&n&&t(w),K(C,w,T)}}catch(e){console.warn(`Vincular carpeta cancelado:`,e)}}),C.querySelector(`#btn-banner-save-path`)?.addEventListener(`click`,async()=>{let e=C.querySelector(`#banner-workspace-path-input`)?.value.trim();if(!e||!ee(e)){alert(`Debes introducir una ruta física absoluta válida del sistema operativo (ej: C:/Users/alvar/git/mi-proyecto o /home/user/proyecto).`);return}let n=e.replace(/\\/g,`/`);ne(n);let r=D.status===x.ERROR;await y(w,{workspacePath:n,status:r?x.IDLE:void 0}),D.workspacePath=n,r&&(D.status=x.IDLE),i(),r&&t(w),K(C,w,T)}),C.querySelector(`#btn-complete-phase0`)?.addEventListener(`click`,mt),C.querySelector(`#btn-complete-phase0-from-md`)?.addEventListener(`click`,mt);let yt=async()=>{window.confirm(k.common.resetProcessConfirm)&&(N?.stop(),await c(w),ze(),await K(C,w,T))};C.querySelector(`#reset-session-from-scratch-btn`)?.addEventListener(`click`,yt),C.querySelector(`#btn-error-reset-from-scratch`)?.addEventListener(`click`,yt),C.querySelector(`#hitl-phase1-reset-btn`)?.addEventListener(`click`,yt),C.querySelector(`#hitl-phase2-reset-btn`)?.addEventListener(`click`,yt),C.querySelector(`#hitl-phase3-reset-btn`)?.addEventListener(`click`,yt),C.querySelector(`#hitl-phase4-reset-btn`)?.addEventListener(`click`,yt),C.querySelector(`#hitl-phase2-revalidate-btn`)?.addEventListener(`click`,async()=>{let e=C.querySelector(`#hitl-phase2-gatekeeper-card`)?.getAttribute(`data-component-id`)||Z?.componentId||`componente`,t=C.querySelector(`#hitl-phase2-notes-input`)?.value.trim()||``,n=_e({decision:`revalidate`,componentId:e,origin:Z?.origin,generalNotes:t||void 0});await $(n)}),C.querySelector(`#hitl-phase2-accept-debt-btn`)?.addEventListener(`click`,async()=>{let e=C.querySelector(`#hitl-phase2-gatekeeper-card`)?.getAttribute(`data-component-id`)||Z?.componentId||`componente`,t=C.querySelector(`#hitl-phase2-notes-input`)?.value.trim()||``,n=_e({decision:`accept_with_debt`,componentId:e,generalNotes:t||void 0});await $(n)}),C.querySelector(`#hitl-phase2-send-instructions-btn`)?.addEventListener(`click`,async()=>{let e=C.querySelector(`#hitl-phase2-gatekeeper-card`)?.getAttribute(`data-component-id`)||Z?.componentId||`componente`,t=C.querySelector(`#hitl-phase2-error-msg`),n=C.querySelector(`#hitl-phase2-notes-input`)?.value.trim()||``,r=Array.from(C.querySelectorAll(`.hitl-phase2-conflict-input`)),i=r.map(e=>({conflictId:e.getAttribute(`data-conflict-id`)||`CONFLICT-1`,point:e.getAttribute(`data-conflict-point`)||``,instruction:e.value.trim()})).filter(e=>e.instruction.length>0);if(i.length===0){t&&(t.textContent=`Indica al menos una instrucción en las cajas de los puntos conflictivos antes de relanzar Fase 2.1.`,t.classList.remove(`hidden`)),r[0]?.focus();return}t?.classList.add(`hidden`);let a=_e({decision:`provide_instructions`,componentId:e,instructionsByConflict:i,generalNotes:n||void 0});await $(a)}),C.querySelector(`#hitl-phase3-copy-cmd-btn`)?.addEventListener(`click`,async e=>{let t=C.querySelector(`#hitl-phase3-cmd-input`)?.value.trim()||``,n=e.currentTarget;if(t&&typeof navigator<`u`&&navigator.clipboard?.writeText){await navigator.clipboard.writeText(t).catch(()=>{});let e=n.textContent;n.textContent=`Copiado ✓`,setTimeout(()=>{n.textContent=e},1400)}}),C.querySelector(`#hitl-phase3-tether-btn`)?.addEventListener(`click`,async()=>{await $(`${pe}\nHe conectado y autorizado Tether MCP como método alternativo. Reanuda la validación unitaria automática.`)}),C.querySelector(`#hitl-phase3-submit-output-btn`)?.addEventListener(`click`,async()=>{let e=C.querySelector(`#hitl-phase3-confirm-check`),t=C.querySelector(`#hitl-phase3-cmd-input`),n=C.querySelector(`#hitl-phase3-exitcode-select`),r=C.querySelector(`#hitl-phase3-output-textarea`),i=C.querySelector(`#hitl-phase3-error-msg`),a=!!e?.checked,o=t?.value.trim()||ot,s=Number(n?.value??`0`),c=r?.value.trim()||``;if(!a){i&&(i.textContent=`Debes confirmar que has ejecutado el comando solicitado antes de enviar el resultado.`,i.classList.remove(`hidden`));return}if(!c){i&&(i.textContent=`Pega la salida obtenida en tu terminal para que el agente pueda validarla con rigor.`,i.classList.remove(`hidden`)),r?.focus();return}i?.classList.add(`hidden`);let l=ge({command:o,exitCode:Number.isFinite(s)?s:0,output:c,componentId:st||void 0});await $(l)}),C.querySelector(`#hitl-phase1-approve-btn`)?.addEventListener(`click`,async()=>{let e=C.querySelector(`#chat-prompt-input`),t=e?.value.trim();e&&(e.value=``),await $(t&&t.length>0?t:he)});let bt=async()=>{await $(`/rerun-phase4`)};C.querySelector(`#header-rerun-phase4-btn`)?.addEventListener(`click`,()=>{bt()}),C.querySelector(`#hitl-phase4-rerun-btn`)?.addEventListener(`click`,()=>{bt()}),C.querySelector(`#hitl-approve-btn`)?.addEventListener(`click`,async()=>{await $(`Aprobación formal de negocio concedida.`)}),C.querySelector(`#hitl-reject-btn`)?.addEventListener(`click`,async()=>{await $(`Rechazo de negocio: Activar análisis de causa raíz (RCA).`)}),C.querySelector(`#chat-prompt-form`)?.addEventListener(`submit`,async e=>{e.preventDefault();let t=C.querySelector(`#chat-prompt-input`),n=t?.value.trim()??``;if(n){if(t.value=``,/^\s*(\/reset|\/restart|reiniciar(\s+(el\s+)?(proceso|sesi[oó]n))?|iniciar(\s+(el\s+)?proceso)?\s+desde\s+cero|empezar\s+de\s+nuevo)\s*$/i.test(n))await yt();else if(N?.stop(),Ye(C,x.RUNNING),Xe(C,w),ct){if(R(C),n.includes(`**Iniciativa:**`)||n.includes(`## 1.`))Ve(n);else{let e=n.split(/\r?\n/)[0]?.replace(/^[#*\-\d\.\s]+/,``).trim()||``;L.featureTitle=(e.length>4&&e.length<=80?e:n.slice(0,60).trim())||L.featureTitle,L.rawBusinessLanguageText=n;let t=n.split(/\r?\n/).map(e=>e.trim()).filter(e=>/^[-*\d]/.test(e));L.needsList=t.length>0?t.slice(0,6).map((e,t)=>({id:`NEED-${t+1}`,description:e.replace(/^[-*\d\.\)\s]+/,``).trim(),expectedImpact:`Cumplimiento del requerimiento funcional solicitado por el usuario.`})):[{id:`NEED-1`,description:n,expectedImpact:`Entrega funcional completa conforme a la respuesta del usuario.`}]}let e=L.featureTitle.toLowerCase().replace(/[^a-z0-9]+/g,`_`).replace(/^_+|_+$/g,``).slice(0,18)||`app`;L.components.length===3&&L.components[0]?.componentId===`comp_core`&&L.components[1]?.componentId===`comp_service`&&(L.components=[{componentId:`comp_${e}_core`,name:`Motor de Dominio y Lógica Principal (${L.featureTitle})`,action:`CREATE`,targetState:`DESIRED`,description:`Entidades, contratos y lógica principal para: ${n.slice(0,140)}`,dependsOn:[]},{componentId:`comp_${e}_service`,name:`Servicio de Aplicación y Estado (${L.featureTitle})`,action:`CREATE`,targetState:`DESIRED`,description:`Orquestación de casos de uso y gestión de datos para ${L.featureTitle}.`,dependsOn:[`comp_${e}_core`]},{componentId:`comp_${e}_ui`,name:`Interfaz Interactiva y Presentación (${L.featureTitle})`,action:`CREATE`,targetState:`DESIRED`,description:`Renderizado, controles interactivos y vista principal para ${L.featureTitle}.`,dependsOn:[`comp_${e}_core`,`comp_${e}_service`]}]),await b(w,L.featureTitle);let t={step1:{featureTitle:L.featureTitle,rawBusinessLanguageText:L.rawBusinessLanguageText,designDocument:L.designDocument||void 0,needsList:L.needsList.filter(e=>e.description.trim().length>0)},step2:{architectureSource:L.architectureSource,marketStandard:L.architectureSource===`TOGAF_MCP`?me:L.marketStandard,mcpUrl:L.architectureSource===`TOGAF_MCP`?L.mcpUrl.trim():void 0,currentSituation:{title:L.currentSituationTitle,description:L.currentSituationTitle,limitationsOrCapabilities:L.currentSituationLimitations.filter(e=>e.trim().length>0)},desiredSituation:{title:L.desiredSituationTitle,description:L.desiredSituationTitle,limitationsOrCapabilities:L.desiredSituationCapabilities.filter(e=>e.trim().length>0)}},step3:{featureComponentMappings:L.components.filter(e=>e.name.trim().length>0)}};await $(n,t)}else await $(n)}}),C.querySelector(`#stop-agent-btn`)?.addEventListener(`click`,()=>{N?.stop(),l(w),K(C,w,T)}),N||=new Qe,N.start(w,C),Pe?.(),Pe=e(e=>{e.sessionId===w&&N?.enqueue(e)}),Ie?.(),Ie=r(async e=>{e===w&&(s(w)?Ye(C,x.RUNNING):(N?.stop(),await K(C,w,T)))}),Fe?.(),Fe=o(async e=>{if(e.sessionId!==w)return;(e.isThinking||s(w))&&Ye(C,x.RUNNING);let t=C.querySelector(`[data-thinking-pill="${w}"]`);t&&(t.classList.toggle(`hidden`,!e.isThinking),t.classList.toggle(`flex`,e.isThinking));let n=C.querySelector(`[data-thinking-text="${w}"]`);if(n){let t=(e.thought||``).trim();n.textContent=t?t.length>180?`${t.slice(0,180)}…`:t:e.phase===`executing_tools`&&e.activeTool?`Ejecutando herramienta ${e.activeTool}...`:`Procesando paso en LangGraph...`}Xe(C,w,void 0,e.sdlcPhase),!e.isThinking&&!s(w)&&(N?.stop(),await K(C,w,T))}),de(C);let xt=C.querySelector(`#chat-messages-scroll`);if(xt){let e=Ze[Ze.length-1]?.role===`user`;if(j&&e)xt.scrollTop=xt.scrollHeight;else if(Ce||we||et||nt||Y){let e=xt.querySelectorAll(`[data-message-role="assistant"]`),t=e.length>0?e[e.length-1]:null;xt.scrollTop=Ce&&t&&(et||nt||Y)?Math.max(0,t.offsetTop-24):xt.scrollHeight}else Se>0&&(xt.scrollTop=Se)}}export{K as renderAgentWorkspace,K as renderWorkspaceScreen};