import{C as e,S as t,d as n,f as r,g as i,l as a,m as o,p as s,w as ee,x as te,y as c}from"./index-BGK9ajMh.js";import{A as ne,Bt as l,Ft as re,I as u,J as ie,K as ae,Kt as d,L as oe,Mt as se,N as ce,Nt as le,P as ue,Pt as de,Vt as fe,Wt as pe,X as f,Y as me,at as p,ct as he,et as ge,jt as _e,ut as m,zt as ve}from"./core-mcp-llm-BSoCQCZ0.js";import{i as ye,n as be,o as xe,t as Se}from"./shared-CTOJvC6d.js";function h(e){return e.replace(/&/g,`&amp;`).replace(/"/g,`&quot;`).replace(/</g,`&lt;`).replace(/>/g,`&gt;`)}async function g(g,_){let v=le(),y=v.codingModel??{...se,baseUrl:v.baseUrl},b=!!y.enabled,x=!!v.useApiKey,Ce=!!(v.useApiKey&&v.apiKey),S=re(v.baseUrl),C=te(),w=await p(),T=i(),we=s(),E=w.find(e=>ie(e)),D=w.find(e=>ae(e)),Te=w.filter(e=>e.id!==E?.id&&e.id!==D?.id),Ee=E?.url||`http://localhost:7432/sse`,O=await ne().catch(()=>({exists:!1,path:void 0,reason:`check_failed`})),k=!!(O.exists&&O.path),De=!!(E?.authToken||E?.authTokensByWorkspace&&Object.keys(E.authTokensByWorkspace).length>0),Oe=E?.authStatus===`authorized`||De,ke=E?.authStatus===`pending_approval`,Ae=E?.authStatus===`failed`,je=Oe?`<span class="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-400">● ${T.settings.tetherStatusConnected}</span>`:ke?`<span class="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-400">⏳ ${T.settings.tetherStatusWaiting}</span>`:Ae?`<span class="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2.5 py-1 text-[11px] font-semibold text-red-400">✕ ${T.settings.tetherStatusDisconnected}</span>`:`<span class="inline-flex items-center gap-1 rounded-full bg-slate-500/15 px-2.5 py-1 text-[11px] font-semibold text-text-muted">○ ${T.settings.tetherStatusDisconnected}</span>`,Me=D?.url||`https://mcp.context7.com/mcp`,Ne=D?.authToken||``,Pe=D?.authStatus===`authorized`,Fe=D?.authStatus===`failed`,Ie=Pe?`<span class="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-400">● ${T.settings.context7StatusConfigured}</span>`:Fe?`<span class="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2.5 py-1 text-[11px] font-semibold text-red-400">✕ Error de conexión</span>`:D?`<span class="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-400">○ ${T.settings.context7StatusConfigured}</span>`:`<span class="inline-flex items-center gap-1 rounded-full bg-slate-500/15 px-2.5 py-1 text-[11px] font-semibold text-text-muted">○ ${T.settings.context7StatusUnconfigured}</span>`;g.innerHTML=`
    <div class="flex min-h-screen bg-bg-app text-text-primary">
      ${ye(`settings`)}

      <div class="flex flex-1 flex-col">
        <header class="sticky top-0 z-30 flex items-center justify-between border-b border-border-default bg-bg-app/90 px-8 py-4 backdrop-blur shadow-sm">
          <div>
            <p class="text-xs uppercase tracking-[0.2em] text-primary">${T.settings.eyebrow}</p>
            <h1 class="font-display text-2xl font-bold text-text-primary">${T.settings.title}</h1>
          </div>
          <div class="flex items-center gap-3">
            <span id="header-status" class="hidden text-xs font-medium md:inline"></span>
            <button type="submit" form="llm-settings-form" id="save-llm-btn-header" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white shadow-md shadow-primary/20 transition hover:opacity-95 active:scale-95" title="${T.settings.saveBtn}">
              ${c(`check-circle`,`h-3.5 w-3.5`)}
              <span>${T.settings.saveBtn}</span>
            </button>
            <div class="h-4 w-px bg-border-default"></div>
            <span class="rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs text-text-secondary">${T.settings.localOnly}</span>
            ${be()}
            <button id="theme-toggle" class="rounded-lg border border-border-default bg-bg-card p-2 text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary" title="${T.common.toggleTheme}">
              ${c(`sun-moon`,`h-4 w-4`)}
            </button>
          </div>
        </header>

        <main class="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 px-8 py-7">
          <div class="rounded-2xl border border-primary/25 bg-primary/10 p-5">
            <p class="text-sm font-semibold text-text-primary">${T.settings.introTitle}</p>
            <p class="mt-1 text-xs leading-relaxed text-text-secondary">${T.settings.introDesc}</p>
          </div>

          <form id="llm-settings-form" class="space-y-6">
            <!-- 1. OpenAI-Compatible Runtime -->
            <section class="rounded-2xl border border-border-default bg-bg-card p-6">
              <div class="mb-5 flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-4">
                <div>
                  <p class="text-xs uppercase tracking-widest text-primary">${T.settings.connEyebrow}</p>
                  <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${T.settings.connTitle}</h2>
                  <p class="mt-0.5 text-xs text-text-muted">${T.settings.connDesc}</p>
                </div>
                <span id="primary-endpoint-badge" class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${S?`bg-sky-500/15 text-sky-400`:`bg-slate-500/15 text-text-muted`}">
                  ${c(S?`cloud`:`cpu-chip`,`h-3.5 w-3.5`)}
                  <span>${S?T.settings.endpointBadgeCloud:T.settings.endpointBadgeLocal}</span>
                </span>
              </div>

              <div class="grid grid-cols-1 gap-5 md:grid-cols-2">
                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="runtimeUrl">${T.settings.runtimeUrlLabel}</label>
                  <input
                    id="runtimeUrl"
                    name="runtimeUrl"
                    type="url"
                    value="${h(v.baseUrl)}"
                    placeholder="${h(T.settings.runtimeUrlPlaceholder)}"
                    autocorrect="off"
                    autocapitalize="none"
                    spellcheck="false"
                    aria-describedby="runtime-url-hint"
                    class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary"
                    required
                  />
                  <p id="runtime-url-hint" class="mt-1 text-[11px] text-text-muted">${T.settings.runtimeUrlHint}</p>
                </div>

                <div class="md:col-span-2 space-y-3">
                  <label class="flex cursor-pointer items-start gap-3 rounded-xl border border-border-default bg-bg-app p-3.5 transition hover:border-primary/40">
                    <input
                      id="useApiKey"
                      name="useApiKey"
                      type="checkbox"
                      aria-expanded="${x?`true`:`false`}"
                      aria-controls="api-key-fields"
                      ${x?`checked`:``}
                      class="mt-0.5 h-4 w-4 rounded border-border-default text-primary focus:ring-primary"
                    />
                    <div class="min-w-0 flex-1">
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <span class="inline-flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                          ${c(`key`,`h-3.5 w-3.5 text-primary`)}
                          <span>${T.settings.useApiKeyLabel}</span>
                        </span>
                        <span id="api-key-session-badge" class="${x?`inline-flex`:`hidden`} items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${Ce?`bg-emerald-500/15 text-emerald-400`:`bg-amber-500/15 text-amber-400`}">
                          ${Ce?`● ${T.settings.apiKeyStatusActive}`:`○ ${T.settings.apiKeyStatusRequired}`}
                        </span>
                      </div>
                      <span class="mt-0.5 block text-[11px] text-text-muted">${T.settings.useApiKeyHint}</span>
                    </div>
                  </label>

                  <div id="api-key-fields" class="${x?``:`hidden`} rounded-xl border border-border-default bg-bg-app/60 p-4">
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="apiKey">
                      ${T.settings.apiKeyLabel}
                    </label>
                    <div class="flex items-center gap-2">
                      <input
                        id="apiKey"
                        name="apiKey"
                        type="password"
                        autocomplete="off"
                        autocorrect="off"
                        autocapitalize="none"
                        spellcheck="false"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        placeholder="${h(T.settings.apiKeyPlaceholder)}"
                        aria-describedby="api-key-hint"
                        class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 font-mono text-sm text-text-primary outline-none transition focus:border-primary"
                        ${x?`required`:``}
                      />
                      <button
                        type="button"
                        id="toggle-api-key-visibility"
                        aria-pressed="false"
                        aria-label="${h(T.settings.apiKeyShowLabel)}"
                        aria-describedby="api-key-visibility-warning"
                        title="${h(T.settings.apiKeyShowLabel)}"
                        class="inline-flex shrink-0 items-center justify-center rounded-lg border border-border-default bg-bg-app p-2.5 text-text-secondary transition hover:border-primary/40 hover:bg-bg-elevated hover:text-text-primary"
                      >
                        <span data-eye-show>${c(`eye`,`h-4 w-4`)}</span>
                        <span data-eye-hide class="hidden">${c(`eye-slash`,`h-4 w-4`)}</span>
                      </button>
                      <span id="api-key-visibility-warning" class="sr-only">${T.settings.apiKeyRevealWarning}</span>
                    </div>
                    <p id="api-key-hint" class="mt-1.5 flex items-start gap-1.5 text-[11px] text-text-muted">
                      <span class="mt-0.5 shrink-0 text-primary">${c(`lock-closed`,`h-3.5 w-3.5`)}</span>
                      <span>${T.settings.apiKeyHint}</span>
                    </p>
                  </div>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="model">${T.settings.modelLabel}</label>
                  <div class="flex items-center gap-2">
                    <input
                      id="model"
                      name="model"
                      type="text"
                      list="primary-models-list"
                      value="${h(v.model)}"
                      placeholder="${h(T.settings.modelPlaceholder)}"
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                      aria-describedby="model-hint"
                      class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary"
                      required
                    />
                    <datalist id="primary-models-list">
                      <option value="${h(v.model)}"></option>
                    </datalist>
                    <button type="button" id="refresh-models-btn" class="inline-flex shrink-0 items-center justify-center rounded-lg border border-border-default bg-bg-app p-2.5 text-text-secondary transition hover:border-primary/40 hover:bg-bg-elevated hover:text-text-primary" title="${T.settings.refreshModelsTitle}">
                      ${c(`arrow-path`,`h-4 w-4`)}
                    </button>
                  </div>
                  <p id="model-hint" class="mt-1 text-[11px] text-text-muted">${T.settings.loadingModels}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxConcurrency">${T.settings.maxConcurrencyLabel}</label>
                  <input id="maxConcurrency" name="maxConcurrency" type="number" min="1" max="6" step="1" value="${v.maxConcurrency}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${T.settings.maxConcurrencyHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="enableThinking">${T.settings.enableThinkingLabel}</label>
                  <select id="enableThinking" name="enableThinking" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="true" ${v.enableThinking===!1?``:`selected`}>${T.settings.enableThinkingEnabled}</option>
                    <option value="false" ${v.enableThinking===!1?`selected`:``}>${T.settings.enableThinkingDisabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${T.settings.enableThinkingHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="temperature">${T.settings.tempLabel}</label>
                  <input id="temperature" name="temperature" type="number" min="0" max="2" step="any" value="${v.temperature??``}" placeholder="${T.settings.tempAutoPlaceholder}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" />
                  <p class="mt-1 text-[11px] text-text-muted">${T.settings.tempHint}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="renderThinking">${T.settings.renderThinkingLabel}</label>
                  <select id="renderThinking" name="renderThinking" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="false" ${v.renderThinking?``:`selected`}>${T.settings.renderThinkingDisabled}</option>
                    <option value="true" ${v.renderThinking?`selected`:``}>${T.settings.renderThinkingEnabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${T.settings.renderThinkingHint}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="supportsVision">${T.settings.supportsVisionLabel}</label>
                  <select id="supportsVision" name="supportsVision" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="auto" ${v.supportsVision===void 0?`selected`:``}>${T.settings.supportsVisionAuto}</option>
                    <option value="true" ${v.supportsVision===!0?`selected`:``}>${T.settings.supportsVisionEnabled}</option>
                    <option value="false" ${v.supportsVision===!1?`selected`:``}>${T.settings.supportsVisionDisabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${T.settings.supportsVisionHint}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="stableToolCatalog">${T.settings.stableToolCatalogLabel}</label>
                  <select id="stableToolCatalog" name="stableToolCatalog" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="true" ${v.stableToolCatalog?`selected`:``}>${T.settings.stableToolCatalogEnabled}</option>
                    <option value="false" ${v.stableToolCatalog?``:`selected`}>${T.settings.stableToolCatalogDisabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${T.settings.stableToolCatalogHint}</p>
                </div>
              </div>

              <!-- Test connection inside LLM / SLM Engine group -->
              <div class="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
                <div class="flex items-center gap-2.5">
                  <button type="button" id="test-llm-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3.5 py-2 text-xs font-medium text-text-primary transition hover:border-primary/40 hover:bg-bg-elevated active:scale-95">
                    ${c(`bolt`,`h-3.5 w-3.5 text-primary`)}
                    <span>${T.settings.testBtn}</span>
                  </button>
                  <span id="test-llm-status" class="text-xs"></span>
                </div>
                <span class="text-[11px] text-text-muted">OpenAI /v1 specification</span>
              </div>
            </section>

            <!-- 1B. Optional Dedicated Coding & Unit Testing Model -->
            <section class="rounded-2xl border border-border-default bg-bg-card p-6">
              <div class="mb-5 flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-4">
                <div>
                  <p class="text-xs uppercase tracking-widest text-accent">${T.settings.codingConnEyebrow}</p>
                  <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${T.settings.codingConnTitle}</h2>
                  <p class="mt-0.5 text-xs text-text-muted">${T.settings.codingConnDesc}</p>
                </div>
                <span id="coding-model-badge" class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${b?`bg-emerald-500/15 text-emerald-400`:`bg-slate-500/15 text-text-muted`}">
                  ${b?`● ${T.settings.codingBadgeActive}`:`○ ${T.settings.codingBadgeInactive}`}
                </span>
              </div>

              <label class="flex cursor-pointer items-start gap-3 rounded-xl border border-border-default bg-bg-app p-3.5 transition hover:border-primary/40">
                <input id="codingModelEnabled" name="codingModelEnabled" type="checkbox" ${b?`checked`:``} class="mt-0.5 h-4 w-4 rounded border-border-default text-primary focus:ring-primary" />
                <div>
                  <span class="block text-xs font-semibold text-text-primary">${T.settings.codingEnabledLabel}</span>
                  <span class="mt-0.5 block text-[11px] text-text-muted">${T.settings.codingEnabledHint}</span>
                </div>
              </label>

              <div id="coding-model-fields" class="${b?``:`hidden`} mt-5 space-y-5">
                <div class="grid grid-cols-1 gap-5 md:grid-cols-2">
                  <div class="md:col-span-2">
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingRuntimeUrl">${T.settings.codingRuntimeUrlLabel}</label>
                    <input id="codingRuntimeUrl" name="codingRuntimeUrl" value="${y.baseUrl}" placeholder="http://127.0.0.1:1234/v1" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary" ${b?`required`:``} />
                    <p class="mt-1 text-[11px] text-text-muted">${T.settings.codingRuntimeUrlHint}</p>
                  </div>

                  <div class="md:col-span-2">
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingModel">${T.settings.codingModelLabel}</label>
                    <div class="flex items-center gap-2">
                      <select id="codingModel" name="codingModel" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary" ${b?`required`:``}>
                        ${y.model?`<option value="${y.model}" selected>${y.model}</option>`:`<option value="" selected>${T.settings.codingModelPlaceholder}</option>`}
                      </select>
                      <button type="button" id="refresh-coding-models-btn" class="inline-flex shrink-0 items-center justify-center rounded-lg border border-border-default bg-bg-app p-2.5 text-text-secondary transition hover:border-primary/40 hover:bg-bg-elevated hover:text-text-primary" title="${T.settings.refreshModelsTitle}">
                        ${c(`arrow-path`,`h-4 w-4`)}
                      </button>
                    </div>
                    <p id="coding-model-hint" class="mt-1 text-[11px] text-text-muted">${T.settings.codingModelPlaceholder}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingMaxConcurrency">${T.settings.codingMaxConcurrencyLabel}</label>
                    <input id="codingMaxConcurrency" name="codingMaxConcurrency" type="number" min="1" max="6" step="1" value="${y.maxConcurrency}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" ${b?`required`:``} />
                    <p class="mt-1 text-[11px] text-text-muted">${T.settings.codingMaxConcurrencyHint}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingMaxTokens">${T.settings.codingMaxTokensLabel}</label>
                    <input id="codingMaxTokens" name="codingMaxTokens" type="number" min="512" max="${_e}" step="1" value="${y.maxTokens??8192}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" ${b?`required`:``} />
                    <p class="mt-1 text-[11px] text-text-muted">${T.settings.codingMaxTokensHint}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingEnableThinking">${T.settings.codingEnableThinkingLabel}</label>
                    <select id="codingEnableThinking" name="codingEnableThinking" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                      <option value="false" ${y.enableThinking?``:`selected`}>${T.settings.codingEnableThinkingDisabled}</option>
                      <option value="true" ${y.enableThinking?`selected`:``}>${T.settings.codingEnableThinkingEnabled}</option>
                    </select>
                    <p class="mt-1 text-[11px] text-text-muted">${T.settings.codingEnableThinkingHint}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingTemperature">${T.settings.codingTempLabel}</label>
                    <input id="codingTemperature" name="codingTemperature" type="number" min="0" max="2" step="any" value="${y.temperature??``}" placeholder="${T.settings.tempAutoPlaceholder}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" />
                    <p class="mt-1 text-[11px] text-text-muted">${T.settings.codingTempHint}</p>
                  </div>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
                  <div class="flex items-center gap-2.5">
                    <button type="button" id="test-coding-llm-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3.5 py-2 text-xs font-medium text-text-primary transition hover:border-primary/40 hover:bg-bg-elevated active:scale-95">
                      ${c(`bolt`,`h-3.5 w-3.5 text-accent`)}
                      <span>${T.settings.codingTestBtn}</span>
                    </button>
                    <span id="test-coding-llm-status" class="text-xs"></span>
                  </div>
                  <span class="text-[11px] text-text-muted">OpenAI /v1 specification</span>
                </div>
              </div>
            </section>

            <!-- 2. Turn / Token Budget -->
            <section class="rounded-2xl border border-border-default bg-bg-card p-6">
              <div class="mb-5 border-b border-border-subtle pb-4">
                <p class="text-xs uppercase tracking-widest text-primary">${T.settings.budgetEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${T.settings.budgetTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${T.settings.budgetDesc}</p>
              </div>

              <div class="grid grid-cols-1 gap-5 md:grid-cols-3">
                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxTurns">${T.settings.maxTurnsLabel}</label>
                  <input id="maxTurns" name="maxTurns" type="number" min="1" max="50" step="1" value="${v.maxTurns}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${T.settings.maxTurnsHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxTokenBudget">${T.settings.maxTokenBudgetLabel}</label>
                  <input id="maxTokenBudget" name="maxTokenBudget" type="number" min="2048" max="512000" step="1" value="${v.maxTokenBudget}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${T.settings.maxTokenBudgetHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxTokens">${T.settings.maxTokensLabel}</label>
                  <input id="maxTokens" name="maxTokens" type="number" min="256" max="131072" step="1" value="${v.maxTokens}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${T.settings.maxTokensHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxDepth">${T.settings.maxDepthLabel}</label>
                  <input id="maxDepth" name="maxDepth" type="number" min="1" max="5" step="1" value="${v.maxDepth}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${T.settings.maxDepthHint}</p>
                </div>
              </div>
            </section>

            <!-- 3. File System Write Policy (Default Human Confirmation, Configurable) -->
            <section class="rounded-2xl border border-border-default bg-bg-card p-6">
              <div class="mb-4 border-b border-border-subtle pb-4">
                <p class="text-xs uppercase tracking-widest text-warning">${T.settings.fsPolicyEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${T.settings.fsPolicyTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${T.settings.fsPolicyDesc}</p>
              </div>

              <div>
                <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="fsWriteMode">${T.settings.fsWriteModeLabel}</label>
                <select id="fsWriteMode" name="fsWriteMode" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary">
                  <option value="${d.CONFIRM}" ${v.fsWriteMode===d.CONFIRM?`selected`:``}>
                    ${T.settings.fsWriteModeConfirm}
                  </option>
                  <option value="${d.AUTO}" ${v.fsWriteMode===d.AUTO?`selected`:``}>
                    ${T.settings.fsWriteModeAuto}
                  </option>
                </select>
                <p class="mt-1.5 text-[11px] text-text-muted">${T.settings.fsWriteModeHint}</p>
              </div>
            </section>
          </form>

          <!-- 5. Specialized MCP Integrations: Tether & Context7 -->
          <section class="rounded-2xl border border-border-default bg-bg-card p-6 space-y-6">
            <div class="border-b border-border-subtle pb-4">
              <p class="text-xs uppercase tracking-widest text-accent">${T.settings.mcpEyebrow}</p>
              <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${T.settings.mcpTitle}</h2>
              <p class="mt-0.5 text-xs text-text-muted">${T.settings.mcpDesc}</p>
            </div>

            <p id="mcp-feedback" class="hidden rounded-lg border border-border-subtle bg-bg-app px-3.5 py-2.5 text-xs text-text-secondary leading-relaxed"></p>

            <!-- Bloque 1: Tether MCP (1 sola configuración admitida) -->
            <div class="rounded-xl border border-border-default bg-bg-app p-5 space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-3">
                <div class="flex items-center gap-2.5">
                  <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    ${c(`command-line`,`h-4 w-4`)}
                  </div>
                  <div>
                    <h3 class="text-sm font-bold text-text-primary">${T.settings.tetherTitle}</h3>
                    <p class="text-[11px] text-text-muted">${T.settings.tetherDesc}</p>
                  </div>
                </div>
                <div>
                  ${je}
                </div>
              </div>

              <form id="tether-mcp-form" class="space-y-4">
                <div class="space-y-2">
                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="tether-url">${T.settings.tetherUrlLabel}</label>
                    <input id="tether-url" name="tetherUrl" value="${Ee}" placeholder="http://localhost:7432/sse" class="w-full rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs text-text-primary font-mono outline-none focus:border-primary" required />
                  </div>
                  <p class="text-[11px] leading-relaxed ${k?`text-emerald-400`:`text-text-muted`}">
                    ${k&&O.path?o(T.settings.tetherWorkspaceSessionHint,{path:O.path}):T.settings.tetherWorkspaceMissingHint}
                  </p>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <div class="flex items-center gap-2.5">
                    <button type="submit" id="save-tether-btn" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 active:scale-95">
                      ${c(`check-circle`,`h-3.5 w-3.5`)}
                      <span>${T.settings.tetherSaveBtn}</span>
                    </button>
                    <button
                      type="button"
                      id="auth-tether-btn"
                      ${k?``:`disabled`}
                      title="${k?T.settings.tetherConnectBtn:T.settings.tetherWorkspaceMissingHint}"
                      class="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-primary/10 disabled:active:scale-100"
                    >
                      ${c(`bolt`,`h-3.5 w-3.5`)}
                      <span>${T.settings.tetherConnectBtn}</span>
                    </button>
                  </div>
                  ${E?.id?`<button type="button" data-delete-mcp="${E.id}" class="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-text-muted hover:text-red-500 hover:bg-red-500/10 transition" title="${T.settings.tetherDeleteBtn}">
                          ${c(`trash`,`h-3.5 w-3.5`)}
                          <span>${T.settings.tetherDeleteBtn}</span>
                        </button>`:``}
                </div>
              </form>
            </div>

            <!-- Bloque 2: Context7 MCP (Párrafo / Bloque específico) -->
            <div class="rounded-xl border border-border-default bg-bg-app p-5 space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-3">
                <div class="flex items-center gap-2.5">
                  <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/15 text-accent">
                    ${c(`book-open`,`h-4 w-4`)}
                  </div>
                  <div>
                    <h3 class="text-sm font-bold text-text-primary">${T.settings.context7Title}</h3>
                    <p class="text-[11px] text-text-muted">${T.settings.context7Desc}</p>
                  </div>
                </div>
                <div>
                  ${Ie}
                </div>
              </div>

              <form id="context7-mcp-form" class="space-y-4">
                <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="context7-url">${T.settings.context7UrlLabel}</label>
                    <input id="context7-url" name="context7Url" value="${Me}" placeholder="https://mcp.context7.com/mcp" class="w-full rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs text-text-primary font-mono outline-none focus:border-primary" required />
                  </div>
                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="context7-token">${T.settings.context7TokenLabel}</label>
                    <input id="context7-token" name="context7Token" type="password" value="${Ne}" placeholder="ctx7_... (opcional)" class="w-full rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs text-text-primary font-mono outline-none focus:border-primary" />
                  </div>
                </div>
                <p class="text-[11px] text-text-muted">${T.settings.context7TokenHint}</p>

                <div class="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <div class="flex items-center gap-2.5">
                    <button type="submit" id="save-context7-btn" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 active:scale-95">
                      ${c(`check-circle`,`h-3.5 w-3.5`)}
                      <span>${T.settings.context7SaveBtn}</span>
                    </button>
                    <button type="button" id="test-context7-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-3.5 py-2 text-xs font-semibold text-accent hover:bg-accent/20 active:scale-95">
                      ${c(`arrow-path`,`h-3.5 w-3.5`)}
                      <span>${T.settings.context7TestBtn}</span>
                    </button>
                  </div>
                  ${D?.id?`<button type="button" data-delete-mcp="${D.id}" class="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-text-muted hover:text-red-500 hover:bg-red-500/10 transition" title="${T.settings.context7DeleteBtn}">
                          ${c(`trash`,`h-3.5 w-3.5`)}
                          <span>${T.settings.context7DeleteBtn}</span>
                        </button>`:``}
                </div>
              </form>
            </div>

            ${Te.length>0?`
              <div class="pt-2 border-t border-border-subtle">
                <p class="mb-3 text-xs font-semibold uppercase tracking-wider text-text-muted">Otros Servidores MCP Registrados</p>
                <div class="space-y-2">
                  ${Te.map(e=>`
                    <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-default bg-bg-app px-3.5 py-2.5 text-xs">
                      <div>
                        <span class="font-semibold text-text-primary">${e.name}</span>
                        <span class="ml-1 font-mono text-[11px] text-text-muted">${e.url}</span>
                      </div>
                      <button type="button" data-delete-mcp="${e.id}" class="rounded-lg p-1 text-text-muted hover:text-red-500">
                        ${c(`trash`,`h-4 w-4`)}
                      </button>
                    </div>
                  `).join(``)}
                </div>
              </div>
            `:``}
          </section>

          <!-- 6. Brand & 5-Color Theme Configurator -->
          <section class="rounded-2xl border border-border-default bg-bg-card p-6 space-y-5">
            <div class="flex items-start justify-between border-b border-border-subtle pb-4">
              <div>
                <p class="text-xs uppercase tracking-widest text-primary">${T.settings.brandEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${T.settings.brandTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${T.settings.brandDesc}</p>
              </div>
              <button type="button" id="reset-brand-btn" class="rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-bg-elevated">
                ${T.settings.resetBrandBtn}
              </button>
            </div>

            <form id="brand-settings-form" class="space-y-4">
              <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label class="mb-1 block text-xs font-medium text-text-secondary" for="brand-company">${T.settings.companyNameLabel}</label>
                  <input id="brand-company" name="companyName" value="${C.companyName}" class="w-full rounded-lg border border-border-default bg-bg-app px-3 py-2 text-xs text-text-primary outline-none focus:border-primary" />
                </div>
                <div>
                  <label class="mb-1 block text-xs font-medium text-text-secondary" for="brand-font">${T.settings.fontFamilyLabel}</label>
                  <select id="brand-font" name="fontFamily" class="w-full rounded-lg border border-border-default bg-bg-app px-3 py-2 text-xs text-text-primary outline-none focus:border-primary">
                    <option value="Inter" ${C.fontFamily===`Inter`?`selected`:``}>Inter (UI Moderna)</option>
                    <option value="Roboto" ${C.fontFamily===`Roboto`?`selected`:``}>Roboto (Clásica Técnica)</option>
                  </select>
                </div>
                <div class="md:col-span-2">
                  <label class="mb-1 block text-xs font-medium text-text-secondary" for="brand-logo">${T.settings.logoSvgLabel}</label>
                  <input id="brand-logo" name="logoSvgOrUrl" value="${C.logoSvgOrUrl.replace(/"/g,`&quot;`)}" placeholder="<svg ...> o https://..." class="w-full rounded-lg border border-border-default bg-bg-app px-3 py-2 font-mono text-xs text-text-primary outline-none focus:border-primary" />
                </div>
              </div>

              <div class="grid grid-cols-2 gap-4 md:grid-cols-5">
                ${[`primary`,`secondary`,`accent`,`info`,`warning`].map(t=>`
                    <div class="rounded-xl border border-border-default bg-bg-app p-3 space-y-2">
                      <p class="text-xs font-semibold capitalize text-text-primary">${t}</p>
                      <div class="flex items-center justify-between text-[11px] text-text-muted">
                        <span>Light</span>
                        <input type="color" name="light_${t}" value="${e(C.colors[t].light)}" class="h-6 w-10 cursor-pointer rounded border border-border-default bg-transparent" />
                      </div>
                      <div class="flex items-center justify-between text-[11px] text-text-muted">
                        <span>Dark</span>
                        <input type="color" name="dark_${t}" value="${e(C.colors[t].dark)}" class="h-6 w-10 cursor-pointer rounded border border-border-default bg-transparent" />
                      </div>
                    </div>
                  `).join(``)}
              </div>

              <div class="flex justify-end">
                <button type="submit" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white">
                  ${c(`paint-brush`,`h-3.5 w-3.5`)}
                  <span>Aplicar Marca y Paleta</span>
                </button>
              </div>
            </form>
          </section>

          <!-- 7. Storage & PWA Reset -->
          <section class="rounded-2xl border border-red-500/25 bg-bg-card p-6">
            <div class="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p class="text-xs uppercase tracking-widest text-red-500">${T.settings.storageEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${T.settings.storageTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${T.settings.storageDesc}</p>
              </div>
              <div class="flex items-center gap-2.5">
                <button type="button" id="check-pwa-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3.5 py-2 text-xs font-medium text-text-primary hover:bg-bg-elevated">
                  ${c(`arrow-path`,`h-3.5 w-3.5 text-primary`)}
                  <span>${we?T.pwa.updateBtn:T.pwa.checkUpdatesBtn}</span>
                </button>
                <button type="button" id="reset-db-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-500/10 px-4 py-2 text-xs font-semibold text-red-500 hover:bg-red-500/20">
                  ${c(`trash`,`h-3.5 w-3.5`)}
                  <span>${T.settings.resetDataBtn}</span>
                </button>
              </div>
            </div>
          </section>
        </main>
      </div>
    </div>
  `,Se(_),g.querySelector(`#theme-toggle`)?.addEventListener(`click`,xe);let A=g.querySelector(`#runtimeUrl`),j=g.querySelector(`#primary-endpoint-badge`),M=g.querySelector(`#useApiKey`),Le=g.querySelector(`#api-key-fields`),N=g.querySelector(`#api-key-session-badge`),P=g.querySelector(`#apiKey`),F=g.querySelector(`#toggle-api-key-visibility`),I=g.querySelector(`#model`),Re=g.querySelector(`#primary-models-list`),L=g.querySelector(`#model-hint`),ze=g.querySelector(`#enableThinking`),Be=g.querySelector(`#temperature`),Ve=g.querySelector(`#codingModelEnabled`),He=g.querySelector(`#coding-model-fields`),R=g.querySelector(`#coding-model-badge`),z=g.querySelector(`#codingRuntimeUrl`),B=g.querySelector(`#codingModel`),V=g.querySelector(`#coding-model-hint`),Ue=g.querySelector(`#codingMaxConcurrency`),H=g.querySelector(`#codingMaxTokens`),We=g.querySelector(`#codingEnableThinking`),Ge=g.querySelector(`#codingTemperature`),U=g.querySelector(`#test-coding-llm-btn`),W=g.querySelector(`#test-coding-llm-status`),G=g.querySelector(`#header-status`),K=g.querySelector(`#test-llm-btn`),q=g.querySelector(`#test-llm-status`),J=g.querySelector(`#save-llm-btn-header`);P&&v.useApiKey&&v.apiKey&&(P.value=v.apiKey);function Y(e){if(!P||!F)return;P.type=e?`password`:`text`,F.setAttribute(`aria-pressed`,e?`false`:`true`);let t=e?T.settings.apiKeyShowLabel:T.settings.apiKeyHideLabel;F.setAttribute(`aria-label`,t),F.title=t,F.querySelector(`[data-eye-show]`)?.classList.toggle(`hidden`,!e),F.querySelector(`[data-eye-hide]`)?.classList.toggle(`hidden`,e)}function Ke(e){if(!j)return;let t=re(e);j.className=`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${t?`bg-sky-500/15 text-sky-400`:`bg-slate-500/15 text-text-muted`}`,j.innerHTML=`${c(t?`cloud`:`cpu-chip`,`h-3.5 w-3.5`)}<span>${t?T.settings.endpointBadgeCloud:T.settings.endpointBadgeLocal}</span>`}function qe(e,t){N&&(N.className=`${e?`inline-flex`:`hidden`} items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${t?`bg-emerald-500/15 text-emerald-400`:`bg-amber-500/15 text-amber-400`}`,N.textContent=t?`● ${T.settings.apiKeyStatusActive}`:`○ ${T.settings.apiKeyStatusRequired}`)}A.addEventListener(`input`,()=>{A.setCustomValidity(``),A.removeAttribute(`aria-invalid`),Ke(A.value)}),A.addEventListener(`blur`,()=>{let e=A.value.trim();if(e)try{fe(e),A.setCustomValidity(``),A.removeAttribute(`aria-invalid`)}catch(e){A.setCustomValidity(e instanceof Error?e.message:T.settings.errorSave),A.setAttribute(`aria-invalid`,`true`)}}),M?.addEventListener(`change`,()=>{let e=!!M.checked;M.setAttribute(`aria-expanded`,e?`true`:`false`),Le?.classList.toggle(`hidden`,!e),P&&(P.required=e,P.setCustomValidity(``),P.removeAttribute(`aria-invalid`),e||(P.value=``,Y(!0))),qe(e,!!P?.value.trim())}),P?.addEventListener(`input`,()=>{P.setCustomValidity(``),P.removeAttribute(`aria-invalid`)}),F?.addEventListener(`click`,()=>{P&&Y(P.type!==`password`)});async function X(e){let t=A.value.trim();if(!t)return;let n=!!M?.checked,r=n?P?.value.trim()??``:``;if(n&&!r)L.textContent=T.settings.apiKeyRequiredToLoadModels;else{L.textContent=T.settings.loadingModels;try{let i=((await l({baseUrl:t,useApiKey:n,apiKey:r||void 0})).data??[]).map(e=>e.id).filter(Boolean),a=e??(I.value.trim()||v.model),s=i.length>0?[...i]:[a];a&&!s.includes(a)&&s.unshift(a),Re&&(Re.innerHTML=s.map(e=>`<option value="${h(e)}"></option>`).join(``)),!I.value.trim()&&s.length>0&&(I.value=s[0]),L.textContent=o(T.settings.modelsAvailable,{count:i.length})}catch{L.textContent=T.settings.modelsError}}}X(v.model);async function Z(e){if(!z||!B||!V)return;let t=z.value.trim();if(t){V.textContent=T.settings.loadingModels;try{let n=((await l({baseUrl:t})).data??[]).map(e=>e.id),r=e??(B.value||y.model),i=n.length>0?[...n]:r?[r]:[];r&&!i.includes(r)&&i.unshift(r),i.length===0?B.innerHTML=`<option value="" selected>${T.settings.codingModelPlaceholder}</option>`:B.innerHTML=i.map(e=>`<option value="${e}" ${e===(r||i[0])?`selected`:``}>${e}</option>`).join(``),V.textContent=o(T.settings.modelsAvailable,{count:n.length})}catch{V.textContent=T.settings.modelsError}}}b&&Z(y.model);function Je(e,t){e&&t&&e.addEventListener(`change`,()=>{let n=t.value.trim();if(!n)return;let r=Number(n);if(r===.6||r===.2){let n=e.value===`true`;t.value=String(de(n))}})}Je(ze,Be),Je(We,Ge),Ve?.addEventListener(`change`,()=>{let e=!!Ve.checked;He?.classList.toggle(`hidden`,!e),z&&(z.required=e),B&&(B.required=e),Ue&&(Ue.required=e),H&&(H.required=e),R&&(R.textContent=e?`● ${T.settings.codingBadgeActive}`:`○ ${T.settings.codingBadgeInactive}`,R.className=`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${e?`bg-emerald-500/15 text-emerald-400`:`bg-slate-500/15 text-text-muted`}`),e&&Z()}),g.querySelector(`#refresh-models-btn`)?.addEventListener(`click`,()=>{X()}),g.querySelector(`#refresh-coding-models-btn`)?.addEventListener(`click`,()=>{Z()}),U?.addEventListener(`click`,async()=>{let e=z?.value.trim()||``;if(!e)W&&(W.textContent=T.settings.errorRequired,W.className=`text-xs font-medium text-red-500`);else{U&&(U.disabled=!0),W&&(W.textContent=T.settings.testConnectionTesting,W.className=`text-xs text-text-muted animate-pulse`);try{let t=(await l({baseUrl:e})).data?.length??0;W&&(W.textContent=o(T.settings.testConnectionSuccess,{count:t}),W.className=`text-xs font-medium text-accent`),Z()}catch(e){W&&(W.textContent=e instanceof Error?`✕ ${e.message}`:`✕ ${T.settings.errorTest}`,W.className=`text-xs font-medium text-red-500`)}finally{U&&(U.disabled=!1)}}}),K?.addEventListener(`click`,async()=>{let e=A.value.trim();if(!e){q&&(q.textContent=T.settings.errorRequired,q.className=`text-xs font-medium text-red-500`);return}let t=!!M?.checked,n=t?P?.value.trim()??``:``;K&&(K.disabled=!0),q&&(q.textContent=T.settings.testConnectionTesting,q.className=`text-xs text-text-muted animate-pulse`);try{let r=(await l({baseUrl:e,useApiKey:t,apiKey:n||void 0})).data?.length??0;q&&(q.textContent=o(T.settings.testConnectionSuccess,{count:r}),q.className=`text-xs font-medium text-accent`),X()}catch(e){q&&(q.textContent=e instanceof Error?`✕ ${e.message}`:`✕ ${T.settings.errorTest}`,q.className=`text-xs font-medium text-red-500`)}finally{K&&(K.disabled=!1)}});let Ye=g.querySelector(`#llm-settings-form`);Ye?.addEventListener(`invalid`,e=>{let t=e.target;if(!t)return;let n=(t.id?g.querySelector(`label[for="${t.id}"]`):null)?.textContent?.trim()||t.name||t.id||`Campo`;G&&(G.textContent=`✕ ${n}: ${t.validationMessage||T.settings.errorSave}`,G.className=`inline text-xs font-medium text-red-500`),t.scrollIntoView({behavior:`smooth`,block:`center`})},!0),Ye?.addEventListener(`submit`,e=>{e.preventDefault();let t=new FormData(e.currentTarget),n=e=>{if(e===null)return;let t=String(e).trim().replace(`,`,`.`);if(!t)return;let n=Number(t);return Number.isFinite(n)?n:void 0},r=(e,t)=>{if(e==null)return t;let n=String(e).trim();if(!n)return t;let r=Number(n);return Number.isFinite(r)&&r>0?Math.floor(r):t};try{let e=t.get(`useApiKey`)===`on`,i=e?String(t.get(`apiKey`)??``):void 0,o=ve({baseUrl:String(t.get(`runtimeUrl`)??v.baseUrl),model:String(t.get(`model`)??v.model),useApiKey:e,apiKey:i,enableThinking:t.get(`enableThinking`)!==`false`,renderThinking:t.get(`renderThinking`)===`true`,supportsVision:t.get(`supportsVision`)===`auto`?void 0:t.get(`supportsVision`)===`true`,stableToolCatalog:t.get(`stableToolCatalog`)===`true`,temperature:n(t.get(`temperature`)),maxTokens:r(t.get(`maxTokens`),v.maxTokens),maxTurns:r(t.get(`maxTurns`),v.maxTurns),maxTokenBudget:r(t.get(`maxTokenBudget`),v.maxTokenBudget),maxDepth:r(t.get(`maxDepth`),v.maxDepth),maxConcurrency:r(t.get(`maxConcurrency`),v.maxConcurrency),fsWriteMode:t.get(`fsWriteMode`)??d.CONFIRM,systemPrompt:v.systemPrompt,codingModel:{enabled:t.get(`codingModelEnabled`)===`on`,baseUrl:String(t.get(`codingRuntimeUrl`)??y.baseUrl),model:String(t.get(`codingModel`)??y.model),maxConcurrency:r(t.get(`codingMaxConcurrency`),y.maxConcurrency),maxTokens:r(t.get(`codingMaxTokens`)??H?.value,y.maxTokens??8192),temperature:n(t.get(`codingTemperature`)),enableThinking:t.get(`codingEnableThinking`)===`true`,supportsVision:!1}});v=o,y=o.codingModel??{...se,baseUrl:o.baseUrl},Ke(o.baseUrl),qe(!!o.useApiKey,!!o.apiKey),g.querySelector(`#sidebar-settings-apikey-dot`)?.classList.toggle(`hidden`,!(o.useApiKey&&!o.apiKey)),Y(!0),!o.useApiKey&&P&&(P.value=``),H&&y.maxTokens&&(H.value=String(y.maxTokens)),a();let s=T.settings.savedSuccess,ee=T.settings.saveBtnSuccess;if(G&&(G.textContent=s,G.className=`inline text-xs font-medium text-accent`),J){let e=J.querySelector(`span`);e&&(e.textContent=ee),J.classList.add(`bg-accent`),J.classList.remove(`bg-primary`)}setTimeout(()=>{if(G&&(G.textContent=``,G.className=`hidden text-xs text-text-muted md:inline`),J){let e=J.querySelector(`span`);e&&(e.textContent=T.settings.saveBtn),J.classList.remove(`bg-accent`),J.classList.add(`bg-primary`)}},3e3)}catch(e){let t=e instanceof Error?e.message:T.settings.errorSave;G&&(G.textContent=t,G.className=`inline text-xs font-medium text-red-500`)}});let Q=g.querySelector(`#mcp-feedback`),$=e=>{Q&&(Q.textContent=e,Q.classList.remove(`hidden`))};g.querySelector(`#tether-mcp-form`)?.addEventListener(`submit`,async e=>{e.preventDefault();let t=g.querySelector(`#tether-url`)?.value.trim()||`http://localhost:7432/sse`;E?.id?await m(E.id,{name:`tether`,url:t}):await f({name:`tether`,url:t}),await oe({includeRemoteList:!1}).catch(()=>{}),u(),a(),$(`✅ Configuración de Tether guardada.`),setTimeout(()=>_(),800)}),g.querySelector(`#auth-tether-btn`)?.addEventListener(`click`,async()=>{let e=await ne().catch(()=>({exists:!1,path:void 0,reason:`check_failed`}));if(!e.exists||!e.path){$(`⚠️ ${T.settings.tetherWorkspaceMissingHint}`);return}let t=g.querySelector(`#tether-url`)?.value.trim()||`http://localhost:7432/sse`,n=e.path,r=E;if(r)await m(r.id,{url:t}),r.url=t;else{let e=await f({name:`tether`,url:t});r=(await p()).find(t=>t.id===e)}if(r){$(`Iniciando /auth/connect con Tether (${r.url}) en workspace "${n}"...`);try{await ue(r,{forceReconnect:!0,workspace:n,onAuthStatus:e=>$(e)});let e=await ce({forceRefresh:!0,authContext:{workspace:n}});$(`✅ Conectado a Tether en "${n}": ${e.tools.length} herramientas MCP descubiertas y asignadas a roles SDLC.`),setTimeout(()=>_(),1200)}catch(e){let t=e instanceof Error?e.message:String(e);$(`❌ Error al conectar con Tether: ${t}`)}}}),g.querySelector(`#context7-mcp-form`)?.addEventListener(`submit`,async e=>{e.preventDefault();let t=g.querySelector(`#context7-url`),n=g.querySelector(`#context7-token`),r=t?.value.trim()||`https://mcp.context7.com/mcp`,i=n?.value.trim()||``;D?.id?await m(D.id,{name:`context7`,url:r,authToken:i||void 0,authStatus:i?`authorized`:`none`}):await f({name:`context7`,url:r,authToken:i||void 0,authStatus:i?`authorized`:`none`}),u(!1,!0),a(),$(`✅ Configuración de Context7 guardada.`),setTimeout(()=>_(),800)}),g.querySelector(`#test-context7-btn`)?.addEventListener(`click`,async()=>{let e=g.querySelector(`#context7-url`),t=g.querySelector(`#context7-token`),n=e?.value.trim()||`https://mcp.context7.com/mcp`,r=t?.value.trim()||``,i=D;if(i)await m(i.id,{url:n,authToken:r||void 0}),i.url=n,i.authToken=r||void 0;else{let e=await f({name:`context7`,url:n,authToken:r||void 0});i=(await p()).find(t=>t.id===e)}if(!i)return;$(`Conectando con Context7 (${i.url})...`);let a=await me(i);a.ok?(await ce({forceRefresh:!0}),$(`✅ Conectado a Context7: ${a.toolsCount} herramientas disponibles (${a.tools.join(`, `)}).`),setTimeout(()=>_(),1200)):$(`❌ Error al conectar con Context7: ${a.error??`Verifica la URL o API Key`}`)}),g.querySelectorAll(`[data-delete-mcp]`).forEach(e=>{e.addEventListener(`click`,async()=>{let t=Number(e.dataset.deleteMcp);t&&(await oe({includeRemoteList:!1}).catch(()=>{}),await ge(t),u(!0),_())})}),g.querySelector(`#brand-settings-form`)?.addEventListener(`submit`,e=>{e.preventDefault();let t=new FormData(e.currentTarget);ee({companyName:String(t.get(`companyName`)??C.companyName).trim()||`LocalLoop`,productHighlight:C.productHighlight,fontFamily:t.get(`fontFamily`)??`Inter`,logoSvgOrUrl:String(t.get(`logoSvgOrUrl`)??``),colors:{primary:{light:String(t.get(`light_primary`)??`#0284c7`),dark:String(t.get(`dark_primary`)??`#38bdf8`)},secondary:{light:String(t.get(`light_secondary`)??`#4f46e5`),dark:String(t.get(`dark_secondary`)??`#818cf8`)},accent:{light:String(t.get(`light_accent`)??`#059669`),dark:String(t.get(`dark_accent`)??`#34d399`)},info:{light:String(t.get(`light_info`)??`#0891b2`),dark:String(t.get(`dark_info`)??`#22d3ee`)},warning:{light:String(t.get(`light_warning`)??`#d97706`),dark:String(t.get(`dark_warning`)??`#fbbf24`)}}}),_()}),g.querySelector(`#reset-brand-btn`)?.addEventListener(`click`,()=>{t(),_()}),g.querySelector(`#check-pwa-btn`)?.addEventListener(`click`,async()=>{s()?(await pe(),a(),await n()):(await r(),a(),_())}),g.querySelector(`#reset-db-btn`)?.addEventListener(`click`,async()=>{window.confirm(T.settings.resetDataConfirm)&&await he()})}export{g as renderSettingsScreen};