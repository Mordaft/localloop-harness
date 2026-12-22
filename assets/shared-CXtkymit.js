import{_ as e,b as t,g as n,x as r,y as i}from"./index-d2hSqQe7.js";import{Ut as a,kt as o}from"./core-mcp-llm-BGrkD0vL.js";import{Gt as s}from"./sdlc-execution-JfHo3isK.js";function c(){let e=document.documentElement.classList.toggle(`dark`);localStorage.setItem(`theme`,e?`dark`:`light`),t(),s(e)}function l(){let e=n();return`
    <button id="lang-toggle" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-card px-2.5 py-2 text-xs font-semibold text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary" title="${e.common.toggleLang}">
      ${i(`globe-alt`,`h-4 w-4 text-primary`)}
      <span>${e.common.langCode}</span>
    </button>
  `}function u(t){document.querySelector(`#lang-toggle`)?.addEventListener(`click`,()=>{e(),t()})}function d(e=`h-7 w-7`){let t=r(),n=t.logoSvgOrUrl?.trim()??``;return n.startsWith(`<svg`)?`<div class="${e} flex items-center justify-center text-primary overflow-hidden">${n}</div>`:n.startsWith(`http://`)||n.startsWith(`https://`)||n.startsWith(`data:image/`)||n.startsWith(`/`)?`<img src="${n}" alt="${t.companyName}" class="${e} rounded object-contain" />`:`
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" class="${e}">
      <rect width="64" height="64" rx="14" fill="rgb(var(--color-bg-elevated))"/>
      <path d="M22 24C16.477 24 12 28.477 12 34C12 39.523 16.477 44 22 44C26.5 44 29.8 40.5 32 37L35.5 31C37.7 27.5 41 24 45.5 24C51.023 24 55.5 28.477 55.5 34C55.5 39.523 51.023 44 45.5 44C41 44 37.7 40.5 35.5 37" stroke="rgb(var(--color-primary))" stroke-width="5" stroke-linecap="round"/>
      <circle cx="22" cy="34" r="4" fill="rgb(var(--color-accent))"/>
      <circle cx="45.5" cy="34" r="4" fill="rgb(var(--color-primary))"/>
    </svg>
  `}function f(e){let t=n();return e===a.COMPLETED||e===t.domain.statuses.completed?`bg-accent/15 text-accent border border-accent/30`:e===a.WAITING_APPROVAL||e===t.domain.statuses.waitingApproval?`bg-warning/15 text-warning border border-warning/30`:e===a.BUDGET_EXCEEDED||e===t.domain.statuses.budgetExceeded?`bg-warning/20 text-warning border border-warning/40`:e===a.ERROR||e===t.domain.statuses.error?`bg-red-500/15 text-red-500 border border-red-500/30`:e===a.RUNNING||e===t.domain.statuses.running?`bg-primary/15 text-primary border border-primary/30`:`bg-secondary/15 text-secondary border border-secondary/30`}function p(){let e=o();if(!e.useApiKey||e.apiKey)return``;let t=n();return`
    <div role="alert" class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-300">
      <div class="flex items-start gap-2.5 min-w-0">
        <span class="mt-0.5 shrink-0 text-amber-400">${i(`key`,`h-4 w-4`)}</span>
        <div class="min-w-0">
          <p class="font-semibold text-amber-200">${t.settings.apiKeyBannerTitle}</p>
          <p class="mt-0.5 text-[11px] leading-relaxed text-amber-300/90">${t.settings.apiKeyBannerDesc}</p>
        </div>
      </div>
      <a href="#/settings" class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/30">
        ${i(`lock-closed`,`h-3.5 w-3.5`)}
        <span>${t.settings.apiKeyBannerAction}</span>
      </a>
    </div>
  `}function m(e){let t=n(),a=r(),s=o(),c=!(!s.useApiKey||s.apiKey),l=t=>t===e?`flex w-full items-center gap-3 rounded-lg bg-primary/15 px-3 py-2.5 text-left text-sm font-medium text-primary border border-primary/30`:`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary`;return`
    <aside class="flex w-64 shrink-0 flex-col justify-between border-r border-border-default bg-bg-sidebar p-4">
      <div>
        <div class="mb-6 flex items-center gap-3 px-2 py-1">
          <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 border border-primary/25 shadow-sm">
            ${d(`h-7 w-7`)}
          </div>
          <div class="min-w-0">
            <p class="truncate font-display text-sm font-bold tracking-tight text-text-primary">${a.companyName}</p>
            <p class="text-[11px] text-text-muted">${t.sidebar.workspace}</p>
          </div>
        </div>

        <nav class="space-y-1.5">
          <a href="#/sessions" class="${l(`sessions`)}">
            ${i(`cpu-chip`,`h-4 w-4 shrink-0`)}
            <span>${t.sidebar.sessions}</span>
          </a>
          <a href="#/memory" class="${l(`memory`)}">
            ${i(`circle-stack`,`h-4 w-4 shrink-0`)}
            <span>${t.sidebar.memory}</span>
          </a>
          <a href="#/settings" class="${l(`settings`)}">
            ${i(`cog-6-tooth`,`h-4 w-4 shrink-0`)}
            <span class="flex-1">${t.sidebar.settings}</span>
            <span id="sidebar-settings-apikey-dot" class="${c?``:`hidden `}h-2 w-2 shrink-0 rounded-full bg-amber-400" title="${t.settings.apiKeyBannerTitle}" aria-label="${t.settings.apiKeyBannerTitle}"></span>
          </a>
        </nav>
      </div>

      <div class="rounded-xl border border-border-default bg-bg-card p-3">
        <div class="flex items-center gap-2.5">
          <div class="flex h-8 w-8 items-center justify-center rounded-full bg-accent/15 text-xs font-bold text-accent border border-accent/30">LL</div>
          <div class="min-w-0 flex-1">
            <p class="truncate text-xs font-medium text-text-primary">${t.sidebar.localSession}</p>
            <p class="inline-flex items-center gap-1 text-[11px] text-accent">
              <span class="h-1.5 w-1.5 rounded-full bg-accent animate-pulse"></span>
              ${t.sidebar.workerReady}
            </p>
          </div>
        </div>
        <div class="mt-2.5 flex items-center justify-between border-t border-border-subtle pt-2 text-[10px] text-text-muted">
          <span>LangGraph.js + Engram</span>
          <span class="font-mono font-semibold text-text-secondary">v0.1.0</span>
        </div>
      </div>
    </aside>
  `}export{f as a,m as i,l as n,c as o,p as r,u as t};