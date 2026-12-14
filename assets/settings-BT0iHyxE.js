import{C as e,S as t,d as n,f as r,g as i,l as a,m as o,p as s,w as ee,x as te,y as c}from"./index-lQ5rIDFW.js";import{Dt as ne,Et as re,G as l,It as ie,M as u,Mt as ae,Nt as d,O as f,Ot as oe,Rt as p,T as m,U as se,V as ce,W as le,Y as ue,at as h,et as g,j as _,k as de,rt as fe}from"./core-mcp-llm-85MEsxRF.js";import{a as pe,n as me,r as v,t as he}from"./shared-Baa8pxOS.js";async function y(y,b){let x=ne(),S=x.codingModel??{...re,baseUrl:x.baseUrl},C=!!S.enabled,w=te(),T=await g(),E=i(),ge=s(),D=T.find(e=>se(e)),O=T.find(e=>ce(e)),k=T.filter(e=>e.id!==D?.id&&e.id!==O?.id),_e=D?.url||`http://localhost:7432/sse`,A=await m().catch(()=>({exists:!1,path:void 0,reason:`check_failed`})),j=!!(A.exists&&A.path),ve=!!(D?.authToken||D?.authTokensByWorkspace&&Object.keys(D.authTokensByWorkspace).length>0),ye=D?.authStatus===`authorized`||ve,be=D?.authStatus===`pending_approval`,M=D?.authStatus===`failed`,N=ye?`<span class="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-400">● ${E.settings.tetherStatusConnected}</span>`:be?`<span class="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-400">⏳ ${E.settings.tetherStatusWaiting}</span>`:M?`<span class="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2.5 py-1 text-[11px] font-semibold text-red-400">✕ ${E.settings.tetherStatusDisconnected}</span>`:`<span class="inline-flex items-center gap-1 rounded-full bg-slate-500/15 px-2.5 py-1 text-[11px] font-semibold text-text-muted">○ ${E.settings.tetherStatusDisconnected}</span>`,xe=O?.url||`https://mcp.context7.com/mcp`,Se=O?.authToken||``,Ce=O?.authStatus===`authorized`,we=O?.authStatus===`failed`,Te=Ce?`<span class="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-400">● ${E.settings.context7StatusConfigured}</span>`:we?`<span class="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2.5 py-1 text-[11px] font-semibold text-red-400">✕ Error de conexión</span>`:O?`<span class="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-400">○ ${E.settings.context7StatusConfigured}</span>`:`<span class="inline-flex items-center gap-1 rounded-full bg-slate-500/15 px-2.5 py-1 text-[11px] font-semibold text-text-muted">○ ${E.settings.context7StatusUnconfigured}</span>`;y.innerHTML=`
    <div class="flex min-h-screen bg-bg-app text-text-primary">
      ${v(`settings`)}

      <div class="flex flex-1 flex-col">
        <header class="sticky top-0 z-30 flex items-center justify-between border-b border-border-default bg-bg-app/90 px-8 py-4 backdrop-blur shadow-sm">
          <div>
            <p class="text-xs uppercase tracking-[0.2em] text-primary">${E.settings.eyebrow}</p>
            <h1 class="font-display text-2xl font-bold text-text-primary">${E.settings.title}</h1>
          </div>
          <div class="flex items-center gap-3">
            <span id="header-status" class="hidden text-xs font-medium md:inline"></span>
            <button type="submit" form="llm-settings-form" id="save-llm-btn-header" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white shadow-md shadow-primary/20 transition hover:opacity-95 active:scale-95" title="${E.settings.saveBtn}">
              ${c(`check-circle`,`h-3.5 w-3.5`)}
              <span>${E.settings.saveBtn}</span>
            </button>
            <div class="h-4 w-px bg-border-default"></div>
            <span class="rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs text-text-secondary">${E.settings.localOnly}</span>
            ${me()}
            <button id="theme-toggle" class="rounded-lg border border-border-default bg-bg-card p-2 text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary" title="${E.common.toggleTheme}">
              ${c(`sun-moon`,`h-4 w-4`)}
            </button>
          </div>
        </header>

        <main class="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 px-8 py-7">
          <div class="rounded-2xl border border-primary/25 bg-primary/10 p-5">
            <p class="text-sm font-semibold text-text-primary">${E.settings.introTitle}</p>
            <p class="mt-1 text-xs leading-relaxed text-text-secondary">${E.settings.introDesc}</p>
          </div>

          <form id="llm-settings-form" class="space-y-6">
            <!-- 1. OpenAI-Compatible Runtime -->
            <section class="rounded-2xl border border-border-default bg-bg-card p-6">
              <div class="mb-5 border-b border-border-subtle pb-4">
                <p class="text-xs uppercase tracking-widest text-primary">${E.settings.connEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${E.settings.connTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${E.settings.connDesc}</p>
              </div>

              <div class="grid grid-cols-1 gap-5 md:grid-cols-2">
                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="runtimeUrl">${E.settings.runtimeUrlLabel}</label>
                  <input id="runtimeUrl" name="runtimeUrl" value="${x.baseUrl}" placeholder="http://127.0.0.1:1234/v1" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.runtimeUrlHint}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="model">${E.settings.modelLabel}</label>
                  <div class="flex items-center gap-2">
                    <select id="model" name="model" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary" required>
                      <option value="${x.model}" selected>${x.model}</option>
                    </select>
                    <button type="button" id="refresh-models-btn" class="inline-flex shrink-0 items-center justify-center rounded-lg border border-border-default bg-bg-app p-2.5 text-text-secondary transition hover:border-primary/40 hover:bg-bg-elevated hover:text-text-primary" title="${E.settings.refreshModelsTitle}">
                      ${c(`arrow-path`,`h-4 w-4`)}
                    </button>
                  </div>
                  <p id="model-hint" class="mt-1 text-[11px] text-text-muted">${E.settings.loadingModels}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxConcurrency">${E.settings.maxConcurrencyLabel}</label>
                  <input id="maxConcurrency" name="maxConcurrency" type="number" min="1" max="6" step="1" value="${x.maxConcurrency}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.maxConcurrencyHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="enableThinking">${E.settings.enableThinkingLabel}</label>
                  <select id="enableThinking" name="enableThinking" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="true" ${x.enableThinking===!1?``:`selected`}>${E.settings.enableThinkingEnabled}</option>
                    <option value="false" ${x.enableThinking===!1?`selected`:``}>${E.settings.enableThinkingDisabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.enableThinkingHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="temperature">${E.settings.tempLabel}</label>
                  <input id="temperature" name="temperature" type="number" min="0" max="2" step="0.05" value="${x.temperature??``}" placeholder="${E.settings.tempAutoPlaceholder}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" />
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.tempHint}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="renderThinking">${E.settings.renderThinkingLabel}</label>
                  <select id="renderThinking" name="renderThinking" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="false" ${x.renderThinking?``:`selected`}>${E.settings.renderThinkingDisabled}</option>
                    <option value="true" ${x.renderThinking?`selected`:``}>${E.settings.renderThinkingEnabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.renderThinkingHint}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="supportsVision">${E.settings.supportsVisionLabel}</label>
                  <select id="supportsVision" name="supportsVision" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="auto" ${x.supportsVision===void 0?`selected`:``}>${E.settings.supportsVisionAuto}</option>
                    <option value="true" ${x.supportsVision===!0?`selected`:``}>${E.settings.supportsVisionEnabled}</option>
                    <option value="false" ${x.supportsVision===!1?`selected`:``}>${E.settings.supportsVisionDisabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.supportsVisionHint}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="stableToolCatalog">${E.settings.stableToolCatalogLabel}</label>
                  <select id="stableToolCatalog" name="stableToolCatalog" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="true" ${x.stableToolCatalog?`selected`:``}>${E.settings.stableToolCatalogEnabled}</option>
                    <option value="false" ${x.stableToolCatalog?``:`selected`}>${E.settings.stableToolCatalogDisabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.stableToolCatalogHint}</p>
                </div>
              </div>

              <!-- Test connection inside LLM / SLM Engine group -->
              <div class="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
                <div class="flex items-center gap-2.5">
                  <button type="button" id="test-llm-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3.5 py-2 text-xs font-medium text-text-primary transition hover:border-primary/40 hover:bg-bg-elevated active:scale-95">
                    ${c(`bolt`,`h-3.5 w-3.5 text-primary`)}
                    <span>${E.settings.testBtn}</span>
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
                  <p class="text-xs uppercase tracking-widest text-accent">${E.settings.codingConnEyebrow}</p>
                  <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${E.settings.codingConnTitle}</h2>
                  <p class="mt-0.5 text-xs text-text-muted">${E.settings.codingConnDesc}</p>
                </div>
                <span id="coding-model-badge" class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${C?`bg-emerald-500/15 text-emerald-400`:`bg-slate-500/15 text-text-muted`}">
                  ${C?`● ${E.settings.codingBadgeActive}`:`○ ${E.settings.codingBadgeInactive}`}
                </span>
              </div>

              <label class="flex cursor-pointer items-start gap-3 rounded-xl border border-border-default bg-bg-app p-3.5 transition hover:border-primary/40">
                <input id="codingModelEnabled" name="codingModelEnabled" type="checkbox" ${C?`checked`:``} class="mt-0.5 h-4 w-4 rounded border-border-default text-primary focus:ring-primary" />
                <div>
                  <span class="block text-xs font-semibold text-text-primary">${E.settings.codingEnabledLabel}</span>
                  <span class="mt-0.5 block text-[11px] text-text-muted">${E.settings.codingEnabledHint}</span>
                </div>
              </label>

              <div id="coding-model-fields" class="${C?``:`hidden`} mt-5 space-y-5">
                <div class="grid grid-cols-1 gap-5 md:grid-cols-2">
                  <div class="md:col-span-2">
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingRuntimeUrl">${E.settings.codingRuntimeUrlLabel}</label>
                    <input id="codingRuntimeUrl" name="codingRuntimeUrl" value="${S.baseUrl}" placeholder="http://127.0.0.1:1234/v1" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary" ${C?`required`:``} />
                    <p class="mt-1 text-[11px] text-text-muted">${E.settings.codingRuntimeUrlHint}</p>
                  </div>

                  <div class="md:col-span-2">
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingModel">${E.settings.codingModelLabel}</label>
                    <div class="flex items-center gap-2">
                      <select id="codingModel" name="codingModel" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary" ${C?`required`:``}>
                        ${S.model?`<option value="${S.model}" selected>${S.model}</option>`:`<option value="" selected>${E.settings.codingModelPlaceholder}</option>`}
                      </select>
                      <button type="button" id="refresh-coding-models-btn" class="inline-flex shrink-0 items-center justify-center rounded-lg border border-border-default bg-bg-app p-2.5 text-text-secondary transition hover:border-primary/40 hover:bg-bg-elevated hover:text-text-primary" title="${E.settings.refreshModelsTitle}">
                        ${c(`arrow-path`,`h-4 w-4`)}
                      </button>
                    </div>
                    <p id="coding-model-hint" class="mt-1 text-[11px] text-text-muted">${E.settings.codingModelPlaceholder}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingMaxConcurrency">${E.settings.codingMaxConcurrencyLabel}</label>
                    <input id="codingMaxConcurrency" name="codingMaxConcurrency" type="number" min="1" max="6" step="1" value="${S.maxConcurrency}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" ${C?`required`:``} />
                    <p class="mt-1 text-[11px] text-text-muted">${E.settings.codingMaxConcurrencyHint}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingMaxTokens">${E.settings.codingMaxTokensLabel}</label>
                    <input id="codingMaxTokens" name="codingMaxTokens" type="number" min="512" max="65536" step="512" value="${S.maxTokens??8192}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" ${C?`required`:``} />
                    <p class="mt-1 text-[11px] text-text-muted">${E.settings.codingMaxTokensHint}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingEnableThinking">${E.settings.codingEnableThinkingLabel}</label>
                    <select id="codingEnableThinking" name="codingEnableThinking" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                      <option value="false" ${S.enableThinking?``:`selected`}>${E.settings.codingEnableThinkingDisabled}</option>
                      <option value="true" ${S.enableThinking?`selected`:``}>${E.settings.codingEnableThinkingEnabled}</option>
                    </select>
                    <p class="mt-1 text-[11px] text-text-muted">${E.settings.codingEnableThinkingHint}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingTemperature">${E.settings.codingTempLabel}</label>
                    <input id="codingTemperature" name="codingTemperature" type="number" min="0" max="2" step="0.05" value="${S.temperature??``}" placeholder="${E.settings.tempAutoPlaceholder}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" />
                    <p class="mt-1 text-[11px] text-text-muted">${E.settings.codingTempHint}</p>
                  </div>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
                  <div class="flex items-center gap-2.5">
                    <button type="button" id="test-coding-llm-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3.5 py-2 text-xs font-medium text-text-primary transition hover:border-primary/40 hover:bg-bg-elevated active:scale-95">
                      ${c(`bolt`,`h-3.5 w-3.5 text-accent`)}
                      <span>${E.settings.codingTestBtn}</span>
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
                <p class="text-xs uppercase tracking-widest text-primary">${E.settings.budgetEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${E.settings.budgetTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${E.settings.budgetDesc}</p>
              </div>

              <div class="grid grid-cols-1 gap-5 md:grid-cols-3">
                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxTurns">${E.settings.maxTurnsLabel}</label>
                  <input id="maxTurns" name="maxTurns" type="number" min="1" max="50" step="1" value="${x.maxTurns}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.maxTurnsHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxTokenBudget">${E.settings.maxTokenBudgetLabel}</label>
                  <input id="maxTokenBudget" name="maxTokenBudget" type="number" min="2048" max="512000" step="512" value="${x.maxTokenBudget}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.maxTokenBudgetHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxTokens">${E.settings.maxTokensLabel}</label>
                  <input id="maxTokens" name="maxTokens" type="number" min="256" max="131072" step="128" value="${x.maxTokens}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.maxTokensHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxDepth">${E.settings.maxDepthLabel}</label>
                  <input id="maxDepth" name="maxDepth" type="number" min="1" max="5" step="1" value="${x.maxDepth}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${E.settings.maxDepthHint}</p>
                </div>
              </div>
            </section>

            <!-- 3. File System Write Policy (Default Human Confirmation, Configurable) -->
            <section class="rounded-2xl border border-border-default bg-bg-card p-6">
              <div class="mb-4 border-b border-border-subtle pb-4">
                <p class="text-xs uppercase tracking-widest text-warning">${E.settings.fsPolicyEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${E.settings.fsPolicyTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${E.settings.fsPolicyDesc}</p>
              </div>

              <div>
                <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="fsWriteMode">${E.settings.fsWriteModeLabel}</label>
                <select id="fsWriteMode" name="fsWriteMode" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary">
                  <option value="${p.CONFIRM}" ${x.fsWriteMode===p.CONFIRM?`selected`:``}>
                    ${E.settings.fsWriteModeConfirm}
                  </option>
                  <option value="${p.AUTO}" ${x.fsWriteMode===p.AUTO?`selected`:``}>
                    ${E.settings.fsWriteModeAuto}
                  </option>
                </select>
                <p class="mt-1.5 text-[11px] text-text-muted">${E.settings.fsWriteModeHint}</p>
              </div>
            </section>
          </form>

          <!-- 5. Specialized MCP Integrations: Tether & Context7 -->
          <section class="rounded-2xl border border-border-default bg-bg-card p-6 space-y-6">
            <div class="border-b border-border-subtle pb-4">
              <p class="text-xs uppercase tracking-widest text-accent">${E.settings.mcpEyebrow}</p>
              <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${E.settings.mcpTitle}</h2>
              <p class="mt-0.5 text-xs text-text-muted">${E.settings.mcpDesc}</p>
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
                    <h3 class="text-sm font-bold text-text-primary">${E.settings.tetherTitle}</h3>
                    <p class="text-[11px] text-text-muted">${E.settings.tetherDesc}</p>
                  </div>
                </div>
                <div>
                  ${N}
                </div>
              </div>

              <form id="tether-mcp-form" class="space-y-4">
                <div class="space-y-2">
                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="tether-url">${E.settings.tetherUrlLabel}</label>
                    <input id="tether-url" name="tetherUrl" value="${_e}" placeholder="http://localhost:7432/sse" class="w-full rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs text-text-primary font-mono outline-none focus:border-primary" required />
                  </div>
                  <p class="text-[11px] leading-relaxed ${j?`text-emerald-400`:`text-text-muted`}">
                    ${j&&A.path?o(E.settings.tetherWorkspaceSessionHint,{path:A.path}):E.settings.tetherWorkspaceMissingHint}
                  </p>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <div class="flex items-center gap-2.5">
                    <button type="submit" id="save-tether-btn" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 active:scale-95">
                      ${c(`check-circle`,`h-3.5 w-3.5`)}
                      <span>${E.settings.tetherSaveBtn}</span>
                    </button>
                    <button
                      type="button"
                      id="auth-tether-btn"
                      ${j?``:`disabled`}
                      title="${j?E.settings.tetherConnectBtn:E.settings.tetherWorkspaceMissingHint}"
                      class="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-primary/10 disabled:active:scale-100"
                    >
                      ${c(`bolt`,`h-3.5 w-3.5`)}
                      <span>${E.settings.tetherConnectBtn}</span>
                    </button>
                  </div>
                  ${D?.id?`<button type="button" data-delete-mcp="${D.id}" class="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-text-muted hover:text-red-500 hover:bg-red-500/10 transition" title="${E.settings.tetherDeleteBtn}">
                          ${c(`trash`,`h-3.5 w-3.5`)}
                          <span>${E.settings.tetherDeleteBtn}</span>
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
                    <h3 class="text-sm font-bold text-text-primary">${E.settings.context7Title}</h3>
                    <p class="text-[11px] text-text-muted">${E.settings.context7Desc}</p>
                  </div>
                </div>
                <div>
                  ${Te}
                </div>
              </div>

              <form id="context7-mcp-form" class="space-y-4">
                <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="context7-url">${E.settings.context7UrlLabel}</label>
                    <input id="context7-url" name="context7Url" value="${xe}" placeholder="https://mcp.context7.com/mcp" class="w-full rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs text-text-primary font-mono outline-none focus:border-primary" required />
                  </div>
                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="context7-token">${E.settings.context7TokenLabel}</label>
                    <input id="context7-token" name="context7Token" type="password" value="${Se}" placeholder="ctx7_... (opcional)" class="w-full rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs text-text-primary font-mono outline-none focus:border-primary" />
                  </div>
                </div>
                <p class="text-[11px] text-text-muted">${E.settings.context7TokenHint}</p>

                <div class="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <div class="flex items-center gap-2.5">
                    <button type="submit" id="save-context7-btn" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 active:scale-95">
                      ${c(`check-circle`,`h-3.5 w-3.5`)}
                      <span>${E.settings.context7SaveBtn}</span>
                    </button>
                    <button type="button" id="test-context7-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-3.5 py-2 text-xs font-semibold text-accent hover:bg-accent/20 active:scale-95">
                      ${c(`arrow-path`,`h-3.5 w-3.5`)}
                      <span>${E.settings.context7TestBtn}</span>
                    </button>
                  </div>
                  ${O?.id?`<button type="button" data-delete-mcp="${O.id}" class="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-text-muted hover:text-red-500 hover:bg-red-500/10 transition" title="${E.settings.context7DeleteBtn}">
                          ${c(`trash`,`h-3.5 w-3.5`)}
                          <span>${E.settings.context7DeleteBtn}</span>
                        </button>`:``}
                </div>
              </form>
            </div>

            ${k.length>0?`
              <div class="pt-2 border-t border-border-subtle">
                <p class="mb-3 text-xs font-semibold uppercase tracking-wider text-text-muted">Otros Servidores MCP Registrados</p>
                <div class="space-y-2">
                  ${k.map(e=>`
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
                <p class="text-xs uppercase tracking-widest text-primary">${E.settings.brandEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${E.settings.brandTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${E.settings.brandDesc}</p>
              </div>
              <button type="button" id="reset-brand-btn" class="rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-bg-elevated">
                ${E.settings.resetBrandBtn}
              </button>
            </div>

            <form id="brand-settings-form" class="space-y-4">
              <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label class="mb-1 block text-xs font-medium text-text-secondary" for="brand-company">${E.settings.companyNameLabel}</label>
                  <input id="brand-company" name="companyName" value="${w.companyName}" class="w-full rounded-lg border border-border-default bg-bg-app px-3 py-2 text-xs text-text-primary outline-none focus:border-primary" />
                </div>
                <div>
                  <label class="mb-1 block text-xs font-medium text-text-secondary" for="brand-font">${E.settings.fontFamilyLabel}</label>
                  <select id="brand-font" name="fontFamily" class="w-full rounded-lg border border-border-default bg-bg-app px-3 py-2 text-xs text-text-primary outline-none focus:border-primary">
                    <option value="Inter" ${w.fontFamily===`Inter`?`selected`:``}>Inter (UI Moderna)</option>
                    <option value="Roboto" ${w.fontFamily===`Roboto`?`selected`:``}>Roboto (Clásica Técnica)</option>
                  </select>
                </div>
                <div class="md:col-span-2">
                  <label class="mb-1 block text-xs font-medium text-text-secondary" for="brand-logo">${E.settings.logoSvgLabel}</label>
                  <input id="brand-logo" name="logoSvgOrUrl" value="${w.logoSvgOrUrl.replace(/"/g,`&quot;`)}" placeholder="<svg ...> o https://..." class="w-full rounded-lg border border-border-default bg-bg-app px-3 py-2 font-mono text-xs text-text-primary outline-none focus:border-primary" />
                </div>
              </div>

              <div class="grid grid-cols-2 gap-4 md:grid-cols-5">
                ${[`primary`,`secondary`,`accent`,`info`,`warning`].map(t=>`
                    <div class="rounded-xl border border-border-default bg-bg-app p-3 space-y-2">
                      <p class="text-xs font-semibold capitalize text-text-primary">${t}</p>
                      <div class="flex items-center justify-between text-[11px] text-text-muted">
                        <span>Light</span>
                        <input type="color" name="light_${t}" value="${e(w.colors[t].light)}" class="h-6 w-10 cursor-pointer rounded border border-border-default bg-transparent" />
                      </div>
                      <div class="flex items-center justify-between text-[11px] text-text-muted">
                        <span>Dark</span>
                        <input type="color" name="dark_${t}" value="${e(w.colors[t].dark)}" class="h-6 w-10 cursor-pointer rounded border border-border-default bg-transparent" />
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
                <p class="text-xs uppercase tracking-widest text-red-500">${E.settings.storageEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${E.settings.storageTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${E.settings.storageDesc}</p>
              </div>
              <div class="flex items-center gap-2.5">
                <button type="button" id="check-pwa-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3.5 py-2 text-xs font-medium text-text-primary hover:bg-bg-elevated">
                  ${c(`arrow-path`,`h-3.5 w-3.5 text-primary`)}
                  <span>${ge?E.pwa.updateBtn:E.pwa.checkUpdatesBtn}</span>
                </button>
                <button type="button" id="reset-db-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-500/10 px-4 py-2 text-xs font-semibold text-red-500 hover:bg-red-500/20">
                  ${c(`trash`,`h-3.5 w-3.5`)}
                  <span>${E.settings.resetDataBtn}</span>
                </button>
              </div>
            </div>
          </section>
        </main>
      </div>
    </div>
  `,he(b),y.querySelector(`#theme-toggle`)?.addEventListener(`click`,pe);let P=y.querySelector(`#runtimeUrl`),F=y.querySelector(`#model`),I=y.querySelector(`#model-hint`),Ee=y.querySelector(`#enableThinking`),De=y.querySelector(`#temperature`),L=y.querySelector(`#codingModelEnabled`),Oe=y.querySelector(`#coding-model-fields`),R=y.querySelector(`#coding-model-badge`),z=y.querySelector(`#codingRuntimeUrl`),B=y.querySelector(`#codingModel`),V=y.querySelector(`#coding-model-hint`),H=y.querySelector(`#codingMaxConcurrency`),ke=y.querySelector(`#codingEnableThinking`),Ae=y.querySelector(`#codingTemperature`),U=y.querySelector(`#test-coding-llm-btn`),W=y.querySelector(`#test-coding-llm-status`),G=y.querySelector(`#header-status`),K=y.querySelector(`#test-llm-btn`),q=y.querySelector(`#test-llm-status`),J=y.querySelector(`#save-llm-btn-header`);async function Y(e){let t=P.value.trim();if(t){I.textContent=E.settings.loadingModels;try{let n=((await d({baseUrl:t})).data??[]).map(e=>e.id),r=e??(F.value||x.model),i=n.length>0?[...n]:[r];i.includes(r)||i.unshift(r),F.innerHTML=i.map(e=>`<option value="${e}" ${e===r?`selected`:``}>${e}</option>`).join(``),I.textContent=o(E.settings.modelsAvailable,{count:n.length})}catch{I.textContent=E.settings.modelsError}}}Y(x.model);async function X(e){if(!z||!B||!V)return;let t=z.value.trim();if(t){V.textContent=E.settings.loadingModels;try{let n=((await d({baseUrl:t})).data??[]).map(e=>e.id),r=e??(B.value||S.model),i=n.length>0?[...n]:r?[r]:[];r&&!i.includes(r)&&i.unshift(r),i.length===0?B.innerHTML=`<option value="" selected>${E.settings.codingModelPlaceholder}</option>`:B.innerHTML=i.map(e=>`<option value="${e}" ${e===(r||i[0])?`selected`:``}>${e}</option>`).join(``),V.textContent=o(E.settings.modelsAvailable,{count:n.length})}catch{V.textContent=E.settings.modelsError}}}C&&X(S.model);function Z(e,t){e&&t&&e.addEventListener(`change`,()=>{let n=t.value.trim();if(!n)return;let r=Number(n);if(r===.6||r===.2){let n=e.value===`true`;t.value=String(oe(n))}})}Z(Ee,De),Z(ke,Ae),L?.addEventListener(`change`,()=>{let e=!!L.checked;Oe?.classList.toggle(`hidden`,!e),z&&(z.required=e),B&&(B.required=e),H&&(H.required=e),R&&(R.textContent=e?`● ${E.settings.codingBadgeActive}`:`○ ${E.settings.codingBadgeInactive}`,R.className=`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${e?`bg-emerald-500/15 text-emerald-400`:`bg-slate-500/15 text-text-muted`}`),e&&X()}),y.querySelector(`#refresh-models-btn`)?.addEventListener(`click`,()=>{Y()}),y.querySelector(`#refresh-coding-models-btn`)?.addEventListener(`click`,()=>{X()}),U?.addEventListener(`click`,async()=>{let e=z?.value.trim()||``;if(!e)W&&(W.textContent=E.settings.errorRequired,W.className=`text-xs font-medium text-red-500`);else{U&&(U.disabled=!0),W&&(W.textContent=E.settings.testConnectionTesting,W.className=`text-xs text-text-muted animate-pulse`);try{let t=(await d({baseUrl:e})).data?.length??0;W&&(W.textContent=o(E.settings.testConnectionSuccess,{count:t}),W.className=`text-xs font-medium text-accent`),X()}catch(e){W&&(W.textContent=e instanceof Error?`✕ ${e.message}`:`✕ ${E.settings.errorTest}`,W.className=`text-xs font-medium text-red-500`)}finally{U&&(U.disabled=!1)}}}),K?.addEventListener(`click`,async()=>{let e=P.value.trim();if(!e)q&&(q.textContent=E.settings.errorRequired,q.className=`text-xs font-medium text-red-500`);else{K&&(K.disabled=!0),q&&(q.textContent=E.settings.testConnectionTesting,q.className=`text-xs text-text-muted animate-pulse`);try{let t=(await d({baseUrl:e})).data?.length??0;q&&(q.textContent=o(E.settings.testConnectionSuccess,{count:t}),q.className=`text-xs font-medium text-accent`),Y()}catch(e){q&&(q.textContent=e instanceof Error?`✕ ${e.message}`:`✕ ${E.settings.errorTest}`,q.className=`text-xs font-medium text-red-500`)}finally{K&&(K.disabled=!1)}}}),y.querySelector(`#llm-settings-form`)?.addEventListener(`submit`,e=>{e.preventDefault();let t=new FormData(e.currentTarget),n=e=>{if(e===null)return;let t=String(e).trim();if(!t)return;let n=Number(t);return Number.isFinite(n)?n:void 0};try{ae({baseUrl:String(t.get(`runtimeUrl`)??x.baseUrl),model:String(t.get(`model`)??x.model),enableThinking:t.get(`enableThinking`)!==`false`,renderThinking:t.get(`renderThinking`)===`true`,supportsVision:t.get(`supportsVision`)===`auto`?void 0:t.get(`supportsVision`)===`true`,stableToolCatalog:t.get(`stableToolCatalog`)===`true`,temperature:n(t.get(`temperature`)),maxTokens:Number(t.get(`maxTokens`)??x.maxTokens),maxTurns:Number(t.get(`maxTurns`)??x.maxTurns),maxTokenBudget:Number(t.get(`maxTokenBudget`)??x.maxTokenBudget),maxDepth:Number(t.get(`maxDepth`)??x.maxDepth),maxConcurrency:Number(t.get(`maxConcurrency`)??x.maxConcurrency),fsWriteMode:t.get(`fsWriteMode`)??p.CONFIRM,systemPrompt:x.systemPrompt,codingModel:{enabled:t.get(`codingModelEnabled`)===`on`,baseUrl:String(t.get(`codingRuntimeUrl`)??S.baseUrl),model:String(t.get(`codingModel`)??S.model),maxConcurrency:Number(t.get(`codingMaxConcurrency`)??S.maxConcurrency),maxTokens:Number(t.get(`codingMaxTokens`)??S.maxTokens??8192),temperature:n(t.get(`codingTemperature`)),enableThinking:t.get(`codingEnableThinking`)===`true`,supportsVision:!1}}),a();let e=E.settings.savedSuccess,r=E.settings.saveBtnSuccess;if(G&&(G.textContent=e,G.className=`inline text-xs font-medium text-accent`),J){let e=J.querySelector(`span`);e&&(e.textContent=r),J.classList.add(`bg-accent`),J.classList.remove(`bg-primary`)}setTimeout(()=>{if(G&&(G.textContent=``,G.className=`hidden text-xs text-text-muted md:inline`),J){let e=J.querySelector(`span`);e&&(e.textContent=E.settings.saveBtn),J.classList.remove(`bg-accent`),J.classList.add(`bg-primary`)}},3e3)}catch(e){let t=e instanceof Error?e.message:E.settings.errorSave;G&&(G.textContent=t,G.className=`inline text-xs font-medium text-red-500`)}});let Q=y.querySelector(`#mcp-feedback`),$=e=>{Q&&(Q.textContent=e,Q.classList.remove(`hidden`))};y.querySelector(`#tether-mcp-form`)?.addEventListener(`submit`,async e=>{e.preventDefault();let t=y.querySelector(`#tether-url`)?.value.trim()||`http://localhost:7432/sse`;D?.id?await h(D.id,{name:`tether`,url:t}):await l({name:`tether`,url:t}),await u({includeRemoteList:!1}).catch(()=>{}),_(),a(),$(`✅ Configuración de Tether guardada.`),setTimeout(()=>b(),800)}),y.querySelector(`#auth-tether-btn`)?.addEventListener(`click`,async()=>{let e=await m().catch(()=>({exists:!1,path:void 0,reason:`check_failed`}));if(!e.exists||!e.path){$(`⚠️ ${E.settings.tetherWorkspaceMissingHint}`);return}let t=y.querySelector(`#tether-url`)?.value.trim()||`http://localhost:7432/sse`,n=e.path,r=D;if(r)await h(r.id,{url:t}),r.url=t;else{let e=await l({name:`tether`,url:t});r=(await g()).find(t=>t.id===e)}if(r){$(`Iniciando /auth/connect con Tether (${r.url}) en workspace "${n}"...`);try{await de(r,{forceReconnect:!0,workspace:n,onAuthStatus:e=>$(e)});let e=await f({forceRefresh:!0,authContext:{workspace:n}});$(`✅ Conectado a Tether en "${n}": ${e.tools.length} herramientas MCP descubiertas y asignadas a roles SDLC.`),setTimeout(()=>b(),1200)}catch(e){let t=e instanceof Error?e.message:String(e);$(`❌ Error al conectar con Tether: ${t}`)}}}),y.querySelector(`#context7-mcp-form`)?.addEventListener(`submit`,async e=>{e.preventDefault();let t=y.querySelector(`#context7-url`),n=y.querySelector(`#context7-token`),r=t?.value.trim()||`https://mcp.context7.com/mcp`,i=n?.value.trim()||``;O?.id?await h(O.id,{name:`context7`,url:r,authToken:i||void 0,authStatus:i?`authorized`:`none`}):await l({name:`context7`,url:r,authToken:i||void 0,authStatus:i?`authorized`:`none`}),_(!1,!0),a(),$(`✅ Configuración de Context7 guardada.`),setTimeout(()=>b(),800)}),y.querySelector(`#test-context7-btn`)?.addEventListener(`click`,async()=>{let e=y.querySelector(`#context7-url`),t=y.querySelector(`#context7-token`),n=e?.value.trim()||`https://mcp.context7.com/mcp`,r=t?.value.trim()||``,i=O;if(i)await h(i.id,{url:n,authToken:r||void 0}),i.url=n,i.authToken=r||void 0;else{let e=await l({name:`context7`,url:n,authToken:r||void 0});i=(await g()).find(t=>t.id===e)}if(!i)return;$(`Conectando con Context7 (${i.url})...`);let a=await le(i);a.ok?(await f({forceRefresh:!0}),$(`✅ Conectado a Context7: ${a.toolsCount} herramientas disponibles (${a.tools.join(`, `)}).`),setTimeout(()=>b(),1200)):$(`❌ Error al conectar con Context7: ${a.error??`Verifica la URL o API Key`}`)}),y.querySelectorAll(`[data-delete-mcp]`).forEach(e=>{e.addEventListener(`click`,async()=>{let t=Number(e.dataset.deleteMcp);t&&(await u({includeRemoteList:!1}).catch(()=>{}),await ue(t),_(!0),b())})}),y.querySelector(`#brand-settings-form`)?.addEventListener(`submit`,e=>{e.preventDefault();let t=new FormData(e.currentTarget);ee({companyName:String(t.get(`companyName`)??w.companyName).trim()||`LocalLoop`,productHighlight:w.productHighlight,fontFamily:t.get(`fontFamily`)??`Inter`,logoSvgOrUrl:String(t.get(`logoSvgOrUrl`)??``),colors:{primary:{light:String(t.get(`light_primary`)??`#0284c7`),dark:String(t.get(`dark_primary`)??`#38bdf8`)},secondary:{light:String(t.get(`light_secondary`)??`#4f46e5`),dark:String(t.get(`dark_secondary`)??`#818cf8`)},accent:{light:String(t.get(`light_accent`)??`#059669`),dark:String(t.get(`dark_accent`)??`#34d399`)},info:{light:String(t.get(`light_info`)??`#0891b2`),dark:String(t.get(`dark_info`)??`#22d3ee`)},warning:{light:String(t.get(`light_warning`)??`#d97706`),dark:String(t.get(`dark_warning`)??`#fbbf24`)}}}),b()}),y.querySelector(`#reset-brand-btn`)?.addEventListener(`click`,()=>{t(),b()}),y.querySelector(`#check-pwa-btn`)?.addEventListener(`click`,async()=>{s()?(await ie(),a(),await n()):(await r(),a(),b())}),y.querySelector(`#reset-db-btn`)?.addEventListener(`click`,async()=>{window.confirm(E.settings.resetDataConfirm)&&await fe()})}export{y as renderSettingsScreen};