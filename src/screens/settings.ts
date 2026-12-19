import {
  getBrandConfig,
  resetBrandConfig,
  rgbTripletToHex,
  saveBrandConfig,
  type BrandFontFamily,
} from '../config/brand-config'
import { heroIcon } from '../config/heroicons'
import { FsWriteMode, type FsWriteMode as FsWriteModeType } from '../enums'
import { verifyActiveWorkspaceExistsOnDisk } from '../fs/workspace-fs'
import { formatText, t } from '../i18n'
import {
  DEFAULT_CODING_MAX_TOKENS,
  DEFAULT_INSTRUCT_TEMPERATURE,
  DEFAULT_THINKING_TEMPERATURE,
  MAX_CODING_MAX_TOKENS,
  defaultCodingLlmConfig,
  getLlmConfig,
  getRecommendedTemperatureForThinking,
  isCloudLlmUrl,
  saveLlmConfig,
  testLlmConnection,
  validateLlmBaseUrl,
} from '../llm/llm-config'
import {
  analyzeAndAssignMcpCapabilities,
  authenticateMcpServer,
  clearMcpCapabilityCache,
  closeAllTetherSessions,
  isContext7Server,
  isTetherServer,
  testContext7Connection,
} from '../mcp/mcp-client'
import {
  addMcpServer,
  deleteMcpServer,
  listMcpServers,
  resetDatabaseAndCache,
  updateMcpServer,
} from '../memory/app-db'
import { syncModernWebGuidance } from '../memory/web-guidance-manager'
import { applyPwaUpdate, checkForPwaUpdates, isPwaUpdateReady } from '../pwa-update'
import { syncWorkerEnvironment } from '../worker/agent-bridge'
import { bindLangToggle, renderLangToggle, renderSidebar, toggleTheme } from './shared'

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export async function renderSettingsScreen(root: HTMLElement, rerender: () => void): Promise<void> {
  let config = getLlmConfig()
  let codingConfig = config.codingModel ?? { ...defaultCodingLlmConfig, baseUrl: config.baseUrl }
  const isCodingEnabled = Boolean(codingConfig.enabled)
  const isApiKeyEnabled = Boolean(config.useApiKey)
  const hasSessionApiKey = Boolean(config.useApiKey && config.apiKey)
  const isPrimaryCloud = isCloudLlmUrl(config.baseUrl)
  const brand = getBrandConfig()
  const mcpServers = await listMcpServers()
  const i18n = t()
  const updateReady = isPwaUpdateReady()

  // Separar servidores MCP especializados: Tether (CLI/workspace) y Context7 (documentación)
  const tetherServer = mcpServers.find((s) => isTetherServer(s))
  const context7Server = mcpServers.find((s) => isContext7Server(s))
  const otherServers = mcpServers.filter(
    (s) => s.id !== tetherServer?.id && s.id !== context7Server?.id,
  )

  const tetherUrl = tetherServer?.url || 'http://localhost:7432/sse'
  const activeWsCheck = await verifyActiveWorkspaceExistsOnDisk().catch(() => ({
    exists: false,
    path: undefined,
    reason: 'check_failed',
  }))
  const canAuthorizeTether = Boolean(activeWsCheck.exists && activeWsCheck.path)
  const hasAnyTetherToken = Boolean(
    tetherServer?.authToken ||
      (tetherServer?.authTokensByWorkspace && Object.keys(tetherServer.authTokensByWorkspace).length > 0),
  )
  const isTetherConnected = tetherServer?.authStatus === 'authorized' || hasAnyTetherToken
  const isTetherPending = tetherServer?.authStatus === 'pending_approval'
  const isTetherFailed = tetherServer?.authStatus === 'failed'

  const tetherBadge = isTetherConnected
    ? `<span class="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-400">● ${i18n.settings.tetherStatusConnected}</span>`
    : isTetherPending
      ? `<span class="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-400">⏳ ${i18n.settings.tetherStatusWaiting}</span>`
      : isTetherFailed
        ? `<span class="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2.5 py-1 text-[11px] font-semibold text-red-400">✕ ${i18n.settings.tetherStatusDisconnected}</span>`
        : `<span class="inline-flex items-center gap-1 rounded-full bg-slate-500/15 px-2.5 py-1 text-[11px] font-semibold text-text-muted">○ ${i18n.settings.tetherStatusDisconnected}</span>`

  const context7Url = context7Server?.url || 'https://mcp.context7.com/mcp'
  const context7Token = context7Server?.authToken || ''
  const isContext7Connected = context7Server?.authStatus === 'authorized'
  const isContext7Failed = context7Server?.authStatus === 'failed'

  const context7Badge = isContext7Connected
    ? `<span class="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-400">● ${i18n.settings.context7StatusConfigured}</span>`
    : isContext7Failed
      ? `<span class="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2.5 py-1 text-[11px] font-semibold text-red-400">✕ Error de conexión</span>`
      : context7Server
        ? `<span class="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-400">○ ${i18n.settings.context7StatusConfigured}</span>`
        : `<span class="inline-flex items-center gap-1 rounded-full bg-slate-500/15 px-2.5 py-1 text-[11px] font-semibold text-text-muted">○ ${i18n.settings.context7StatusUnconfigured}</span>`

  root.innerHTML = `
    <div class="flex min-h-screen bg-bg-app text-text-primary">
      ${renderSidebar('settings')}

      <div class="flex flex-1 flex-col">
        <header class="sticky top-0 z-30 flex items-center justify-between border-b border-border-default bg-bg-app/90 px-8 py-4 backdrop-blur shadow-sm">
          <div>
            <p class="text-xs uppercase tracking-[0.2em] text-primary">${i18n.settings.eyebrow}</p>
            <h1 class="font-display text-2xl font-bold text-text-primary">${i18n.settings.title}</h1>
          </div>
          <div class="flex items-center gap-3">
            <span id="header-status" class="hidden text-xs font-medium md:inline"></span>
            <button type="submit" form="llm-settings-form" id="save-llm-btn-header" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white shadow-md shadow-primary/20 transition hover:opacity-95 active:scale-95" title="${i18n.settings.saveBtn}">
              ${heroIcon('check-circle', 'h-3.5 w-3.5')}
              <span>${i18n.settings.saveBtn}</span>
            </button>
            <div class="h-4 w-px bg-border-default"></div>
            <span class="rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs text-text-secondary">${i18n.settings.localOnly}</span>
            ${renderLangToggle()}
            <button id="theme-toggle" class="rounded-lg border border-border-default bg-bg-card p-2 text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary" title="${i18n.common.toggleTheme}">
              ${heroIcon('sun-moon', 'h-4 w-4')}
            </button>
          </div>
        </header>

        <main class="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 px-8 py-7">
          <div class="rounded-2xl border border-primary/25 bg-primary/10 p-5">
            <p class="text-sm font-semibold text-text-primary">${i18n.settings.introTitle}</p>
            <p class="mt-1 text-xs leading-relaxed text-text-secondary">${i18n.settings.introDesc}</p>
          </div>

          <form id="llm-settings-form" class="space-y-6">
            <!-- 1. OpenAI-Compatible Runtime -->
            <section class="rounded-2xl border border-border-default bg-bg-card p-6">
              <div class="mb-5 flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-4">
                <div>
                  <p class="text-xs uppercase tracking-widest text-primary">${i18n.settings.connEyebrow}</p>
                  <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${i18n.settings.connTitle}</h2>
                  <p class="mt-0.5 text-xs text-text-muted">${i18n.settings.connDesc}</p>
                </div>
                <span id="primary-endpoint-badge" class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${isPrimaryCloud ? 'bg-sky-500/15 text-sky-400' : 'bg-slate-500/15 text-text-muted'}">
                  ${isPrimaryCloud ? heroIcon('cloud', 'h-3.5 w-3.5') : heroIcon('cpu-chip', 'h-3.5 w-3.5')}
                  <span>${isPrimaryCloud ? i18n.settings.endpointBadgeCloud : i18n.settings.endpointBadgeLocal}</span>
                </span>
              </div>

              <div class="grid grid-cols-1 gap-5 md:grid-cols-2">
                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="runtimeUrl">${i18n.settings.runtimeUrlLabel}</label>
                  <input
                    id="runtimeUrl"
                    name="runtimeUrl"
                    type="url"
                    value="${escapeHtmlAttr(config.baseUrl)}"
                    placeholder="${escapeHtmlAttr(i18n.settings.runtimeUrlPlaceholder)}"
                    autocorrect="off"
                    autocapitalize="none"
                    spellcheck="false"
                    aria-describedby="runtime-url-hint"
                    class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary"
                    required
                  />
                  <p id="runtime-url-hint" class="mt-1 text-[11px] text-text-muted">${i18n.settings.runtimeUrlHint}</p>
                </div>

                <div class="md:col-span-2 space-y-3">
                  <label class="flex cursor-pointer items-start gap-3 rounded-xl border border-border-default bg-bg-app p-3.5 transition hover:border-primary/40">
                    <input
                      id="useApiKey"
                      name="useApiKey"
                      type="checkbox"
                      aria-expanded="${isApiKeyEnabled ? 'true' : 'false'}"
                      aria-controls="api-key-fields"
                      ${isApiKeyEnabled ? 'checked' : ''}
                      class="mt-0.5 h-4 w-4 rounded border-border-default text-primary focus:ring-primary"
                    />
                    <div class="min-w-0 flex-1">
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <span class="inline-flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                          ${heroIcon('key', 'h-3.5 w-3.5 text-primary')}
                          <span>${i18n.settings.useApiKeyLabel}</span>
                        </span>
                        <span id="api-key-session-badge" class="${isApiKeyEnabled ? 'inline-flex' : 'hidden'} items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${hasSessionApiKey ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}">
                          ${hasSessionApiKey ? `● ${i18n.settings.apiKeyStatusActive}` : `○ ${i18n.settings.apiKeyStatusRequired}`}
                        </span>
                      </div>
                      <span class="mt-0.5 block text-[11px] text-text-muted">${i18n.settings.useApiKeyHint}</span>
                    </div>
                  </label>

                  <div id="api-key-fields" class="${isApiKeyEnabled ? '' : 'hidden'} rounded-xl border border-border-default bg-bg-app/60 p-4">
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="apiKey">
                      ${i18n.settings.apiKeyLabel}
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
                        placeholder="${escapeHtmlAttr(i18n.settings.apiKeyPlaceholder)}"
                        aria-describedby="api-key-hint"
                        class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 font-mono text-sm text-text-primary outline-none transition focus:border-primary"
                        ${isApiKeyEnabled ? 'required' : ''}
                      />
                      <button
                        type="button"
                        id="toggle-api-key-visibility"
                        aria-pressed="false"
                        aria-label="${escapeHtmlAttr(i18n.settings.apiKeyShowLabel)}"
                        aria-describedby="api-key-visibility-warning"
                        title="${escapeHtmlAttr(i18n.settings.apiKeyShowLabel)}"
                        class="inline-flex shrink-0 items-center justify-center rounded-lg border border-border-default bg-bg-app p-2.5 text-text-secondary transition hover:border-primary/40 hover:bg-bg-elevated hover:text-text-primary"
                      >
                        <span data-eye-show>${heroIcon('eye', 'h-4 w-4')}</span>
                        <span data-eye-hide class="hidden">${heroIcon('eye-slash', 'h-4 w-4')}</span>
                      </button>
                      <span id="api-key-visibility-warning" class="sr-only">${i18n.settings.apiKeyRevealWarning}</span>
                    </div>
                    <p id="api-key-hint" class="mt-1.5 flex items-start gap-1.5 text-[11px] text-text-muted">
                      <span class="mt-0.5 shrink-0 text-primary">${heroIcon('lock-closed', 'h-3.5 w-3.5')}</span>
                      <span>${i18n.settings.apiKeyHint}</span>
                    </p>
                  </div>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="model">${i18n.settings.modelLabel}</label>
                  <div class="flex items-center gap-2">
                    <input
                      id="model"
                      name="model"
                      type="text"
                      list="primary-models-list"
                      value="${escapeHtmlAttr(config.model)}"
                      placeholder="${escapeHtmlAttr(i18n.settings.modelPlaceholder)}"
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                      aria-describedby="model-hint"
                      class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary"
                      required
                    />
                    <datalist id="primary-models-list">
                      <option value="${escapeHtmlAttr(config.model)}"></option>
                    </datalist>
                    <button type="button" id="refresh-models-btn" class="inline-flex shrink-0 items-center justify-center rounded-lg border border-border-default bg-bg-app p-2.5 text-text-secondary transition hover:border-primary/40 hover:bg-bg-elevated hover:text-text-primary" title="${i18n.settings.refreshModelsTitle}">
                      ${heroIcon('arrow-path', 'h-4 w-4')}
                    </button>
                  </div>
                  <p id="model-hint" class="mt-1 text-[11px] text-text-muted">${i18n.settings.loadingModels}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxConcurrency">${i18n.settings.maxConcurrencyLabel}</label>
                  <input id="maxConcurrency" name="maxConcurrency" type="number" min="1" max="6" step="1" value="${config.maxConcurrency}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.maxConcurrencyHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="enableThinking">${i18n.settings.enableThinkingLabel}</label>
                  <select id="enableThinking" name="enableThinking" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="true" ${config.enableThinking !== false ? 'selected' : ''}>${i18n.settings.enableThinkingEnabled}</option>
                    <option value="false" ${config.enableThinking === false ? 'selected' : ''}>${i18n.settings.enableThinkingDisabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.enableThinkingHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="temperature">${i18n.settings.tempLabel}</label>
                  <input id="temperature" name="temperature" type="number" min="0" max="2" step="any" value="${config.temperature ?? ''}" placeholder="${i18n.settings.tempAutoPlaceholder}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" />
                  <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.tempHint}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="renderThinking">${i18n.settings.renderThinkingLabel}</label>
                  <select id="renderThinking" name="renderThinking" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="false" ${!config.renderThinking ? 'selected' : ''}>${i18n.settings.renderThinkingDisabled}</option>
                    <option value="true" ${config.renderThinking ? 'selected' : ''}>${i18n.settings.renderThinkingEnabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.renderThinkingHint}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="supportsVision">${i18n.settings.supportsVisionLabel}</label>
                  <select id="supportsVision" name="supportsVision" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="auto" ${config.supportsVision === undefined ? 'selected' : ''}>${i18n.settings.supportsVisionAuto}</option>
                    <option value="true" ${config.supportsVision === true ? 'selected' : ''}>${i18n.settings.supportsVisionEnabled}</option>
                    <option value="false" ${config.supportsVision === false ? 'selected' : ''}>${i18n.settings.supportsVisionDisabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.supportsVisionHint}</p>
                </div>

                <div class="md:col-span-2">
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="stableToolCatalog">${i18n.settings.stableToolCatalogLabel}</label>
                  <select id="stableToolCatalog" name="stableToolCatalog" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                    <option value="true" ${config.stableToolCatalog ? 'selected' : ''}>${i18n.settings.stableToolCatalogEnabled}</option>
                    <option value="false" ${!config.stableToolCatalog ? 'selected' : ''}>${i18n.settings.stableToolCatalogDisabled}</option>
                  </select>
                  <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.stableToolCatalogHint}</p>
                </div>
              </div>

              <!-- Test connection inside LLM / SLM Engine group -->
              <div class="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
                <div class="flex items-center gap-2.5">
                  <button type="button" id="test-llm-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3.5 py-2 text-xs font-medium text-text-primary transition hover:border-primary/40 hover:bg-bg-elevated active:scale-95">
                    ${heroIcon('bolt', 'h-3.5 w-3.5 text-primary')}
                    <span>${i18n.settings.testBtn}</span>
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
                  <p class="text-xs uppercase tracking-widest text-accent">${i18n.settings.codingConnEyebrow}</p>
                  <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${i18n.settings.codingConnTitle}</h2>
                  <p class="mt-0.5 text-xs text-text-muted">${i18n.settings.codingConnDesc}</p>
                </div>
                <span id="coding-model-badge" class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${isCodingEnabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-slate-500/15 text-text-muted'}">
                  ${isCodingEnabled ? `● ${i18n.settings.codingBadgeActive}` : `○ ${i18n.settings.codingBadgeInactive}`}
                </span>
              </div>

              <label class="flex cursor-pointer items-start gap-3 rounded-xl border border-border-default bg-bg-app p-3.5 transition hover:border-primary/40">
                <input id="codingModelEnabled" name="codingModelEnabled" type="checkbox" ${isCodingEnabled ? 'checked' : ''} class="mt-0.5 h-4 w-4 rounded border-border-default text-primary focus:ring-primary" />
                <div>
                  <span class="block text-xs font-semibold text-text-primary">${i18n.settings.codingEnabledLabel}</span>
                  <span class="mt-0.5 block text-[11px] text-text-muted">${i18n.settings.codingEnabledHint}</span>
                </div>
              </label>

              <div id="coding-model-fields" class="${isCodingEnabled ? '' : 'hidden'} mt-5 space-y-5">
                <div class="grid grid-cols-1 gap-5 md:grid-cols-2">
                  <div class="md:col-span-2">
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingRuntimeUrl">${i18n.settings.codingRuntimeUrlLabel}</label>
                    <input id="codingRuntimeUrl" name="codingRuntimeUrl" value="${codingConfig.baseUrl}" placeholder="http://127.0.0.1:1234/v1" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary" ${isCodingEnabled ? 'required' : ''} />
                    <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.codingRuntimeUrlHint}</p>
                  </div>

                  <div class="md:col-span-2">
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingModel">${i18n.settings.codingModelLabel}</label>
                    <div class="flex items-center gap-2">
                      <select id="codingModel" name="codingModel" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary" ${isCodingEnabled ? 'required' : ''}>
                        ${codingConfig.model ? `<option value="${codingConfig.model}" selected>${codingConfig.model}</option>` : `<option value="" selected>${i18n.settings.codingModelPlaceholder}</option>`}
                      </select>
                      <button type="button" id="refresh-coding-models-btn" class="inline-flex shrink-0 items-center justify-center rounded-lg border border-border-default bg-bg-app p-2.5 text-text-secondary transition hover:border-primary/40 hover:bg-bg-elevated hover:text-text-primary" title="${i18n.settings.refreshModelsTitle}">
                        ${heroIcon('arrow-path', 'h-4 w-4')}
                      </button>
                    </div>
                    <p id="coding-model-hint" class="mt-1 text-[11px] text-text-muted">${i18n.settings.codingModelPlaceholder}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingMaxConcurrency">${i18n.settings.codingMaxConcurrencyLabel}</label>
                    <input id="codingMaxConcurrency" name="codingMaxConcurrency" type="number" min="1" max="6" step="1" value="${codingConfig.maxConcurrency}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" ${isCodingEnabled ? 'required' : ''} />
                    <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.codingMaxConcurrencyHint}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingMaxTokens">${i18n.settings.codingMaxTokensLabel}</label>
                    <input id="codingMaxTokens" name="codingMaxTokens" type="number" min="512" max="${MAX_CODING_MAX_TOKENS}" step="1" value="${codingConfig.maxTokens ?? DEFAULT_CODING_MAX_TOKENS}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" ${isCodingEnabled ? 'required' : ''} />
                    <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.codingMaxTokensHint}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingEnableThinking">${i18n.settings.codingEnableThinkingLabel}</label>
                    <select id="codingEnableThinking" name="codingEnableThinking" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none transition focus:border-primary">
                      <option value="false" ${!codingConfig.enableThinking ? 'selected' : ''}>${i18n.settings.codingEnableThinkingDisabled}</option>
                      <option value="true" ${codingConfig.enableThinking ? 'selected' : ''}>${i18n.settings.codingEnableThinkingEnabled}</option>
                    </select>
                    <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.codingEnableThinkingHint}</p>
                  </div>

                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="codingTemperature">${i18n.settings.codingTempLabel}</label>
                    <input id="codingTemperature" name="codingTemperature" type="number" min="0" max="2" step="any" value="${codingConfig.temperature ?? ''}" placeholder="${i18n.settings.tempAutoPlaceholder}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" />
                    <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.codingTempHint}</p>
                  </div>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
                  <div class="flex items-center gap-2.5">
                    <button type="button" id="test-coding-llm-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3.5 py-2 text-xs font-medium text-text-primary transition hover:border-primary/40 hover:bg-bg-elevated active:scale-95">
                      ${heroIcon('bolt', 'h-3.5 w-3.5 text-accent')}
                      <span>${i18n.settings.codingTestBtn}</span>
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
                <p class="text-xs uppercase tracking-widest text-primary">${i18n.settings.budgetEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${i18n.settings.budgetTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${i18n.settings.budgetDesc}</p>
              </div>

              <div class="grid grid-cols-1 gap-5 md:grid-cols-3">
                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxTurns">${i18n.settings.maxTurnsLabel}</label>
                  <input id="maxTurns" name="maxTurns" type="number" min="1" max="50" step="1" value="${config.maxTurns}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.maxTurnsHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxTokenBudget">${i18n.settings.maxTokenBudgetLabel}</label>
                  <input id="maxTokenBudget" name="maxTokenBudget" type="number" min="2048" max="512000" step="1" value="${config.maxTokenBudget}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.maxTokenBudgetHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxTokens">${i18n.settings.maxTokensLabel}</label>
                  <input id="maxTokens" name="maxTokens" type="number" min="256" max="131072" step="1" value="${config.maxTokens}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.maxTokensHint}</p>
                </div>

                <div>
                  <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="maxDepth">${i18n.settings.maxDepthLabel}</label>
                  <input id="maxDepth" name="maxDepth" type="number" min="1" max="5" step="1" value="${config.maxDepth}" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary" required />
                  <p class="mt-1 text-[11px] text-text-muted">${i18n.settings.maxDepthHint}</p>
                </div>
              </div>
            </section>

            <!-- 3. File System Write Policy (Default Human Confirmation, Configurable) -->
            <section class="rounded-2xl border border-border-default bg-bg-card p-6">
              <div class="mb-4 border-b border-border-subtle pb-4">
                <p class="text-xs uppercase tracking-widest text-warning">${i18n.settings.fsPolicyEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${i18n.settings.fsPolicyTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${i18n.settings.fsPolicyDesc}</p>
              </div>

              <div>
                <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="fsWriteMode">${i18n.settings.fsWriteModeLabel}</label>
                <select id="fsWriteMode" name="fsWriteMode" class="w-full rounded-lg border border-border-default bg-bg-app px-3.5 py-2.5 text-sm text-text-primary outline-none focus:border-primary">
                  <option value="${FsWriteMode.CONFIRM}" ${config.fsWriteMode === FsWriteMode.CONFIRM ? 'selected' : ''}>
                    ${i18n.settings.fsWriteModeConfirm}
                  </option>
                  <option value="${FsWriteMode.AUTO}" ${config.fsWriteMode === FsWriteMode.AUTO ? 'selected' : ''}>
                    ${i18n.settings.fsWriteModeAuto}
                  </option>
                </select>
                <p class="mt-1.5 text-[11px] text-text-muted">${i18n.settings.fsWriteModeHint}</p>
              </div>
            </section>
          </form>

          <!-- 5. Specialized MCP Integrations: Tether & Context7 -->
          <section class="rounded-2xl border border-border-default bg-bg-card p-6 space-y-6">
            <div class="border-b border-border-subtle pb-4">
              <p class="text-xs uppercase tracking-widest text-accent">${i18n.settings.mcpEyebrow}</p>
              <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${i18n.settings.mcpTitle}</h2>
              <p class="mt-0.5 text-xs text-text-muted">${i18n.settings.mcpDesc}</p>
            </div>

            <p id="mcp-feedback" class="hidden rounded-lg border border-border-subtle bg-bg-app px-3.5 py-2.5 text-xs text-text-secondary leading-relaxed"></p>

            <!-- Bloque 1: Tether MCP (1 sola configuración admitida) -->
            <div class="rounded-xl border border-border-default bg-bg-app p-5 space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-3">
                <div class="flex items-center gap-2.5">
                  <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    ${heroIcon('command-line', 'h-4 w-4')}
                  </div>
                  <div>
                    <h3 class="text-sm font-bold text-text-primary">${i18n.settings.tetherTitle}</h3>
                    <p class="text-[11px] text-text-muted">${i18n.settings.tetherDesc}</p>
                  </div>
                </div>
                <div>
                  ${tetherBadge}
                </div>
              </div>

              <form id="tether-mcp-form" class="space-y-4">
                <div class="space-y-2">
                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="tether-url">${i18n.settings.tetherUrlLabel}</label>
                    <input id="tether-url" name="tetherUrl" value="${tetherUrl}" placeholder="http://localhost:7432/sse" class="w-full rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs text-text-primary font-mono outline-none focus:border-primary" required />
                  </div>
                  <p class="text-[11px] leading-relaxed ${canAuthorizeTether ? 'text-emerald-400' : 'text-text-muted'}">
                    ${
                      canAuthorizeTether && activeWsCheck.path
                        ? formatText(i18n.settings.tetherWorkspaceSessionHint, { path: activeWsCheck.path })
                        : i18n.settings.tetherWorkspaceMissingHint
                    }
                  </p>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <div class="flex items-center gap-2.5">
                    <button type="submit" id="save-tether-btn" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 active:scale-95">
                      ${heroIcon('check-circle', 'h-3.5 w-3.5')}
                      <span>${i18n.settings.tetherSaveBtn}</span>
                    </button>
                    <button
                      type="button"
                      id="auth-tether-btn"
                      ${canAuthorizeTether ? '' : 'disabled'}
                      title="${canAuthorizeTether ? i18n.settings.tetherConnectBtn : i18n.settings.tetherWorkspaceMissingHint}"
                      class="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-primary/10 disabled:active:scale-100"
                    >
                      ${heroIcon('bolt', 'h-3.5 w-3.5')}
                      <span>${i18n.settings.tetherConnectBtn}</span>
                    </button>
                  </div>
                  ${
                    tetherServer?.id
                      ? `<button type="button" data-delete-mcp="${tetherServer.id}" class="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-text-muted hover:text-red-500 hover:bg-red-500/10 transition" title="${i18n.settings.tetherDeleteBtn}">
                          ${heroIcon('trash', 'h-3.5 w-3.5')}
                          <span>${i18n.settings.tetherDeleteBtn}</span>
                        </button>`
                      : ''
                  }
                </div>
              </form>
            </div>

            <!-- Bloque 2: Context7 MCP (Párrafo / Bloque específico) -->
            <div class="rounded-xl border border-border-default bg-bg-app p-5 space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-3">
                <div class="flex items-center gap-2.5">
                  <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/15 text-accent">
                    ${heroIcon('book-open', 'h-4 w-4')}
                  </div>
                  <div>
                    <h3 class="text-sm font-bold text-text-primary">${i18n.settings.context7Title}</h3>
                    <p class="text-[11px] text-text-muted">${i18n.settings.context7Desc}</p>
                  </div>
                </div>
                <div>
                  ${context7Badge}
                </div>
              </div>

              <form id="context7-mcp-form" class="space-y-4">
                <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="context7-url">${i18n.settings.context7UrlLabel}</label>
                    <input id="context7-url" name="context7Url" value="${context7Url}" placeholder="https://mcp.context7.com/mcp" class="w-full rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs text-text-primary font-mono outline-none focus:border-primary" required />
                  </div>
                  <div>
                    <label class="mb-1.5 block text-xs font-medium text-text-secondary" for="context7-token">${i18n.settings.context7TokenLabel}</label>
                    <input id="context7-token" name="context7Token" type="password" value="${context7Token}" placeholder="ctx7_... (opcional)" class="w-full rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs text-text-primary font-mono outline-none focus:border-primary" />
                  </div>
                </div>
                <p class="text-[11px] text-text-muted">${i18n.settings.context7TokenHint}</p>

                <div class="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <div class="flex items-center gap-2.5">
                    <button type="submit" id="save-context7-btn" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 active:scale-95">
                      ${heroIcon('check-circle', 'h-3.5 w-3.5')}
                      <span>${i18n.settings.context7SaveBtn}</span>
                    </button>
                    <button type="button" id="test-context7-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-3.5 py-2 text-xs font-semibold text-accent hover:bg-accent/20 active:scale-95">
                      ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
                      <span>${i18n.settings.context7TestBtn}</span>
                    </button>
                  </div>
                  ${
                    context7Server?.id
                      ? `<button type="button" data-delete-mcp="${context7Server.id}" class="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-text-muted hover:text-red-500 hover:bg-red-500/10 transition" title="${i18n.settings.context7DeleteBtn}">
                          ${heroIcon('trash', 'h-3.5 w-3.5')}
                          <span>${i18n.settings.context7DeleteBtn}</span>
                        </button>`
                      : ''
                  }
                </div>
              </form>
            </div>

            ${
              otherServers.length > 0
                ? `
              <div class="pt-2 border-t border-border-subtle">
                <p class="mb-3 text-xs font-semibold uppercase tracking-wider text-text-muted">Otros Servidores MCP Registrados</p>
                <div class="space-y-2">
                  ${otherServers
                    .map(
                      (srv) => `
                    <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-default bg-bg-app px-3.5 py-2.5 text-xs">
                      <div>
                        <span class="font-semibold text-text-primary">${srv.name}</span>
                        <span class="ml-1 font-mono text-[11px] text-text-muted">${srv.url}</span>
                      </div>
                      <button type="button" data-delete-mcp="${srv.id}" class="rounded-lg p-1 text-text-muted hover:text-red-500">
                        ${heroIcon('trash', 'h-4 w-4')}
                      </button>
                    </div>
                  `,
                    )
                    .join('')}
                </div>
              </div>
            `
                : ''
            }
          </section>

          <!-- 6. Brand & 5-Color Theme Configurator -->
          <section class="rounded-2xl border border-border-default bg-bg-card p-6 space-y-5">
            <div class="flex items-start justify-between border-b border-border-subtle pb-4">
              <div>
                <p class="text-xs uppercase tracking-widest text-primary">${i18n.settings.brandEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${i18n.settings.brandTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${i18n.settings.brandDesc}</p>
              </div>
              <button type="button" id="reset-brand-btn" class="rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-bg-elevated">
                ${i18n.settings.resetBrandBtn}
              </button>
            </div>

            <form id="brand-settings-form" class="space-y-4">
              <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label class="mb-1 block text-xs font-medium text-text-secondary" for="brand-company">${i18n.settings.companyNameLabel}</label>
                  <input id="brand-company" name="companyName" value="${brand.companyName}" class="w-full rounded-lg border border-border-default bg-bg-app px-3 py-2 text-xs text-text-primary outline-none focus:border-primary" />
                </div>
                <div>
                  <label class="mb-1 block text-xs font-medium text-text-secondary" for="brand-font">${i18n.settings.fontFamilyLabel}</label>
                  <select id="brand-font" name="fontFamily" class="w-full rounded-lg border border-border-default bg-bg-app px-3 py-2 text-xs text-text-primary outline-none focus:border-primary">
                    <option value="Inter" ${brand.fontFamily === 'Inter' ? 'selected' : ''}>Inter (UI Moderna)</option>
                    <option value="Roboto" ${brand.fontFamily === 'Roboto' ? 'selected' : ''}>Roboto (Clásica Técnica)</option>
                  </select>
                </div>
                <div class="md:col-span-2">
                  <label class="mb-1 block text-xs font-medium text-text-secondary" for="brand-logo">${i18n.settings.logoSvgLabel}</label>
                  <input id="brand-logo" name="logoSvgOrUrl" value="${brand.logoSvgOrUrl.replace(/"/g, '&quot;')}" placeholder="<svg ...> o https://..." class="w-full rounded-lg border border-border-default bg-bg-app px-3 py-2 font-mono text-xs text-text-primary outline-none focus:border-primary" />
                </div>
              </div>

              <div class="grid grid-cols-2 gap-4 md:grid-cols-5">
                ${(['primary', 'secondary', 'accent', 'info', 'warning'] as const)
                  .map(
                    (colorKey) => `
                    <div class="rounded-xl border border-border-default bg-bg-app p-3 space-y-2">
                      <p class="text-xs font-semibold capitalize text-text-primary">${colorKey}</p>
                      <div class="flex items-center justify-between text-[11px] text-text-muted">
                        <span>Light</span>
                        <input type="color" name="light_${colorKey}" value="${rgbTripletToHex(brand.colors[colorKey].light)}" class="h-6 w-10 cursor-pointer rounded border border-border-default bg-transparent" />
                      </div>
                      <div class="flex items-center justify-between text-[11px] text-text-muted">
                        <span>Dark</span>
                        <input type="color" name="dark_${colorKey}" value="${rgbTripletToHex(brand.colors[colorKey].dark)}" class="h-6 w-10 cursor-pointer rounded border border-border-default bg-transparent" />
                      </div>
                    </div>
                  `,
                  )
                  .join('')}
              </div>

              <div class="flex justify-end">
                <button type="submit" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white">
                  ${heroIcon('paint-brush', 'h-3.5 w-3.5')}
                  <span>Aplicar Marca y Paleta</span>
                </button>
              </div>
            </form>
          </section>

          <!-- 7. Storage & PWA Reset -->
          <section class="rounded-2xl border border-red-500/25 bg-bg-card p-6">
            <div class="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p class="text-xs uppercase tracking-widest text-red-500">${i18n.settings.storageEyebrow}</p>
                <h2 class="mt-1 font-display text-lg font-bold text-text-primary">${i18n.settings.storageTitle}</h2>
                <p class="mt-0.5 text-xs text-text-muted">${i18n.settings.storageDesc}</p>
              </div>
              <div class="flex items-center gap-2.5">
                <button type="button" id="check-pwa-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3.5 py-2 text-xs font-medium text-text-primary hover:bg-bg-elevated">
                  ${heroIcon('arrow-path', 'h-3.5 w-3.5 text-primary')}
                  <span>${updateReady ? i18n.pwa.updateBtn : i18n.pwa.checkUpdatesBtn}</span>
                </button>
                <button type="button" id="reset-db-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-500/10 px-4 py-2 text-xs font-semibold text-red-500 hover:bg-red-500/20">
                  ${heroIcon('trash', 'h-3.5 w-3.5')}
                  <span>${i18n.settings.resetDataBtn}</span>
                </button>
              </div>
            </div>
          </section>
        </main>
      </div>
    </div>
  `

  bindLangToggle(rerender)
  root.querySelector<HTMLButtonElement>('#theme-toggle')?.addEventListener('click', toggleTheme)

  const runtimeUrlInput = root.querySelector<HTMLInputElement>('#runtimeUrl')!
  const primaryEndpointBadge = root.querySelector<HTMLElement>('#primary-endpoint-badge')
  const useApiKeyCheckbox = root.querySelector<HTMLInputElement>('#useApiKey')
  const apiKeyFieldsContainer = root.querySelector<HTMLElement>('#api-key-fields')
  const apiKeySessionBadge = root.querySelector<HTMLElement>('#api-key-session-badge')
  const apiKeyInput = root.querySelector<HTMLInputElement>('#apiKey')
  const toggleApiKeyVisibilityBtn = root.querySelector<HTMLButtonElement>('#toggle-api-key-visibility')
  const modelInput = root.querySelector<HTMLInputElement>('#model')!
  const modelsDatalist = root.querySelector<HTMLDataListElement>('#primary-models-list')
  const modelHint = root.querySelector<HTMLElement>('#model-hint')!
  const primaryEnableThinkingSelect = root.querySelector<HTMLSelectElement>('#enableThinking')
  const primaryTemperatureInput = root.querySelector<HTMLInputElement>('#temperature')
  const codingEnabledCheckbox = root.querySelector<HTMLInputElement>('#codingModelEnabled')
  const codingFieldsContainer = root.querySelector<HTMLElement>('#coding-model-fields')
  const codingBadgeEl = root.querySelector<HTMLElement>('#coding-model-badge')
  const codingRuntimeUrlInput = root.querySelector<HTMLInputElement>('#codingRuntimeUrl')
  const codingModelSelect = root.querySelector<HTMLSelectElement>('#codingModel')
  const codingModelHint = root.querySelector<HTMLElement>('#coding-model-hint')
  const codingMaxConcurrencyInput = root.querySelector<HTMLInputElement>('#codingMaxConcurrency')
  const codingMaxTokensInput = root.querySelector<HTMLInputElement>('#codingMaxTokens')
  const codingEnableThinkingSelect = root.querySelector<HTMLSelectElement>('#codingEnableThinking')
  const codingTemperatureInput = root.querySelector<HTMLInputElement>('#codingTemperature')
  const testCodingLlmBtn = root.querySelector<HTMLButtonElement>('#test-coding-llm-btn')
  const testCodingLlmStatus = root.querySelector<HTMLElement>('#test-coding-llm-status')
  const headerStatusEl = root.querySelector<HTMLElement>('#header-status')
  const testLlmBtn = root.querySelector<HTMLButtonElement>('#test-llm-btn')
  const testLlmStatus = root.querySelector<HTMLElement>('#test-llm-status')
  const saveBtnHeader = root.querySelector<HTMLButtonElement>('#save-llm-btn-header')

  // Asignar el valor en memoria mediante propiedad DOM (nunca en atributos HTML/innerHTML)
  if (apiKeyInput && config.useApiKey && config.apiKey) {
    apiKeyInput.value = config.apiKey
  }

  function setApiKeyMasked(masked: boolean) {
    if (!apiKeyInput || !toggleApiKeyVisibilityBtn) return
    apiKeyInput.type = masked ? 'password' : 'text'
    toggleApiKeyVisibilityBtn.setAttribute('aria-pressed', masked ? 'false' : 'true')
    const label = masked ? i18n.settings.apiKeyShowLabel : i18n.settings.apiKeyHideLabel
    toggleApiKeyVisibilityBtn.setAttribute('aria-label', label)
    toggleApiKeyVisibilityBtn.title = label
    toggleApiKeyVisibilityBtn.querySelector<HTMLElement>('[data-eye-show]')?.classList.toggle('hidden', !masked)
    toggleApiKeyVisibilityBtn.querySelector<HTMLElement>('[data-eye-hide]')?.classList.toggle('hidden', masked)
  }

  function updatePrimaryEndpointBadge(rawUrl: string) {
    if (!primaryEndpointBadge) return
    const isCloud = isCloudLlmUrl(rawUrl)
    primaryEndpointBadge.className = `inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
      isCloud ? 'bg-sky-500/15 text-sky-400' : 'bg-slate-500/15 text-text-muted'
    }`
    primaryEndpointBadge.innerHTML = `${isCloud ? heroIcon('cloud', 'h-3.5 w-3.5') : heroIcon('cpu-chip', 'h-3.5 w-3.5')}<span>${isCloud ? i18n.settings.endpointBadgeCloud : i18n.settings.endpointBadgeLocal}</span>`
  }

  function updateApiKeySessionBadge(enabled: boolean, hasValue: boolean) {
    if (!apiKeySessionBadge) return
    apiKeySessionBadge.className = `${enabled ? 'inline-flex' : 'hidden'} items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
      hasValue ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'
    }`
    apiKeySessionBadge.textContent = hasValue
      ? `● ${i18n.settings.apiKeyStatusActive}`
      : `○ ${i18n.settings.apiKeyStatusRequired}`
  }

  runtimeUrlInput.addEventListener('input', () => {
    runtimeUrlInput.setCustomValidity('')
    runtimeUrlInput.removeAttribute('aria-invalid')
    updatePrimaryEndpointBadge(runtimeUrlInput.value)
  })

  runtimeUrlInput.addEventListener('blur', () => {
    const val = runtimeUrlInput.value.trim()
    if (!val) return
    try {
      validateLlmBaseUrl(val)
      runtimeUrlInput.setCustomValidity('')
      runtimeUrlInput.removeAttribute('aria-invalid')
    } catch (err) {
      runtimeUrlInput.setCustomValidity(err instanceof Error ? err.message : i18n.settings.errorSave)
      runtimeUrlInput.setAttribute('aria-invalid', 'true')
    }
  })

  useApiKeyCheckbox?.addEventListener('change', () => {
    const enabled = Boolean(useApiKeyCheckbox.checked)
    useApiKeyCheckbox.setAttribute('aria-expanded', enabled ? 'true' : 'false')
    apiKeyFieldsContainer?.classList.toggle('hidden', !enabled)
    if (apiKeyInput) {
      apiKeyInput.required = enabled
      apiKeyInput.setCustomValidity('')
      apiKeyInput.removeAttribute('aria-invalid')
      if (!enabled) {
        apiKeyInput.value = ''
        setApiKeyMasked(true)
      }
    }
    updateApiKeySessionBadge(enabled, Boolean(apiKeyInput?.value.trim()))
  })

  apiKeyInput?.addEventListener('input', () => {
    apiKeyInput.setCustomValidity('')
    apiKeyInput.removeAttribute('aria-invalid')
  })

  toggleApiKeyVisibilityBtn?.addEventListener('click', () => {
    if (!apiKeyInput) return
    setApiKeyMasked(apiKeyInput.type !== 'password')
  })

  async function populateModelsList(selectedModel?: string) {
    const url = runtimeUrlInput.value.trim()
    if (!url) return
    const useKey = Boolean(useApiKeyCheckbox?.checked)
    const currentKey = useKey ? (apiKeyInput?.value.trim() ?? '') : ''
    if (useKey && !currentKey) {
      modelHint.textContent = i18n.settings.apiKeyRequiredToLoadModels
      return
    }
    modelHint.textContent = i18n.settings.loadingModels
    try {
      const res = await testLlmConnection({
        baseUrl: url,
        useApiKey: useKey,
        apiKey: currentKey || undefined,
      })
      const availableModels = (res.data ?? []).map((item) => item.id).filter(Boolean)
      const currentVal = selectedModel ?? (modelInput.value.trim() || config.model)
      const models = availableModels.length > 0 ? [...availableModels] : [currentVal]
      if (currentVal && !models.includes(currentVal)) models.unshift(currentVal)
      if (modelsDatalist) {
        modelsDatalist.innerHTML = models
          .map((m: string) => `<option value="${escapeHtmlAttr(m)}"></option>`)
          .join('')
      }
      if (!modelInput.value.trim() && models.length > 0) {
        modelInput.value = models[0]
      }
      modelHint.textContent = formatText(i18n.settings.modelsAvailable, {
        count: availableModels.length,
      })
    } catch {
      modelHint.textContent = i18n.settings.modelsError
    }
  }

  void populateModelsList(config.model)

  async function populateCodingModelsList(selectedModel?: string) {
    if (!codingRuntimeUrlInput || !codingModelSelect || !codingModelHint) return
    const url = codingRuntimeUrlInput.value.trim()
    if (!url) return
    codingModelHint.textContent = i18n.settings.loadingModels
    try {
      const res = await testLlmConnection({ baseUrl: url })
      const availableModels = (res.data ?? []).map((item) => item.id)
      const currentVal = selectedModel ?? (codingModelSelect.value || codingConfig.model)
      const models = availableModels.length > 0 ? [...availableModels] : currentVal ? [currentVal] : []
      if (currentVal && !models.includes(currentVal)) models.unshift(currentVal)
      if (models.length === 0) {
        codingModelSelect.innerHTML = `<option value="" selected>${i18n.settings.codingModelPlaceholder}</option>`
      } else {
        codingModelSelect.innerHTML = models
          .map((m: string) => `<option value="${m}" ${m === (currentVal || models[0]) ? 'selected' : ''}>${m}</option>`)
          .join('')
      }
      codingModelHint.textContent = formatText(i18n.settings.modelsAvailable, {
        count: availableModels.length,
      })
    } catch {
      codingModelHint.textContent = i18n.settings.modelsError
    }
  }

  if (isCodingEnabled) {
    void populateCodingModelsList(codingConfig.model)
  }

  function bindThinkingTemperatureSync(
    thinkingSelect: HTMLSelectElement | null,
    tempInput: HTMLInputElement | null,
  ) {
    if (!thinkingSelect || !tempInput) return
    thinkingSelect.addEventListener('change', () => {
      const trimmed = tempInput.value.trim()
      if (!trimmed) return
      const currentNum = Number(trimmed)
      if (
        currentNum === DEFAULT_THINKING_TEMPERATURE ||
        currentNum === DEFAULT_INSTRUCT_TEMPERATURE
      ) {
        const nextThinking = thinkingSelect.value === 'true'
        tempInput.value = String(getRecommendedTemperatureForThinking(nextThinking))
      }
    })
  }

  bindThinkingTemperatureSync(primaryEnableThinkingSelect, primaryTemperatureInput)
  bindThinkingTemperatureSync(codingEnableThinkingSelect, codingTemperatureInput)

  codingEnabledCheckbox?.addEventListener('change', () => {
    const enabled = Boolean(codingEnabledCheckbox.checked)
    codingFieldsContainer?.classList.toggle('hidden', !enabled)
    if (codingRuntimeUrlInput) codingRuntimeUrlInput.required = enabled
    if (codingModelSelect) codingModelSelect.required = enabled
    if (codingMaxConcurrencyInput) codingMaxConcurrencyInput.required = enabled
    if (codingMaxTokensInput) codingMaxTokensInput.required = enabled
    if (codingBadgeEl) {
      codingBadgeEl.textContent = enabled
        ? `● ${i18n.settings.codingBadgeActive}`
        : `○ ${i18n.settings.codingBadgeInactive}`
      codingBadgeEl.className = `inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
        enabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-slate-500/15 text-text-muted'
      }`
    }
    if (enabled) {
      void populateCodingModelsList()
    }
  })

  root.querySelector<HTMLButtonElement>('#refresh-models-btn')?.addEventListener('click', () => {
    void populateModelsList()
  })

  root.querySelector<HTMLButtonElement>('#refresh-coding-models-btn')?.addEventListener('click', () => {
    void populateCodingModelsList()
  })

  testCodingLlmBtn?.addEventListener('click', async () => {
    const url = codingRuntimeUrlInput?.value.trim() || ''
    if (!url) {
      if (testCodingLlmStatus) {
        testCodingLlmStatus.textContent = i18n.settings.errorRequired
        testCodingLlmStatus.className = 'text-xs font-medium text-red-500'
      }
      return
    }

    if (testCodingLlmBtn) testCodingLlmBtn.disabled = true
    if (testCodingLlmStatus) {
      testCodingLlmStatus.textContent = i18n.settings.testConnectionTesting
      testCodingLlmStatus.className = 'text-xs text-text-muted animate-pulse'
    }

    try {
      const res = await testLlmConnection({ baseUrl: url })
      const count = res.data?.length ?? 0
      if (testCodingLlmStatus) {
        testCodingLlmStatus.textContent = formatText(i18n.settings.testConnectionSuccess, { count })
        testCodingLlmStatus.className = 'text-xs font-medium text-accent'
      }
      void populateCodingModelsList()
    } catch (err) {
      if (testCodingLlmStatus) {
        testCodingLlmStatus.textContent =
          err instanceof Error ? `✕ ${err.message}` : `✕ ${i18n.settings.errorTest}`
        testCodingLlmStatus.className = 'text-xs font-medium text-red-500'
      }
    } finally {
      if (testCodingLlmBtn) testCodingLlmBtn.disabled = false
    }
  })

  testLlmBtn?.addEventListener('click', async () => {
    const url = runtimeUrlInput.value.trim()
    if (!url) {
      if (testLlmStatus) {
        testLlmStatus.textContent = i18n.settings.errorRequired
        testLlmStatus.className = 'text-xs font-medium text-red-500'
      }
      return
    }

    const useKey = Boolean(useApiKeyCheckbox?.checked)
    const currentKey = useKey ? (apiKeyInput?.value.trim() ?? '') : ''

    if (testLlmBtn) testLlmBtn.disabled = true
    if (testLlmStatus) {
      testLlmStatus.textContent = i18n.settings.testConnectionTesting
      testLlmStatus.className = 'text-xs text-text-muted animate-pulse'
    }

    try {
      const res = await testLlmConnection({
        baseUrl: url,
        useApiKey: useKey,
        apiKey: currentKey || undefined,
      })
      const count = res.data?.length ?? 0
      if (testLlmStatus) {
        testLlmStatus.textContent = formatText(i18n.settings.testConnectionSuccess, { count })
        testLlmStatus.className = 'text-xs font-medium text-accent'
      }
      void populateModelsList()
    } catch (err) {
      if (testLlmStatus) {
        testLlmStatus.textContent = err instanceof Error ? `✕ ${err.message}` : `✕ ${i18n.settings.errorTest}`
        testLlmStatus.className = 'text-xs font-medium text-red-500'
      }
    } finally {
      if (testLlmBtn) testLlmBtn.disabled = false
    }
  })

  const llmSettingsForm = root.querySelector<HTMLFormElement>('#llm-settings-form')
  llmSettingsForm?.addEventListener(
    'invalid',
    (ev) => {
      const target = ev.target as HTMLInputElement | HTMLSelectElement | null
      if (!target) return
      const labelEl = target.id ? root.querySelector<HTMLLabelElement>(`label[for="${target.id}"]`) : null
      const fieldLabel = labelEl?.textContent?.trim() || target.name || target.id || 'Campo'
      if (headerStatusEl) {
        headerStatusEl.textContent = `✕ ${fieldLabel}: ${target.validationMessage || i18n.settings.errorSave}`
        headerStatusEl.className = 'inline text-xs font-medium text-red-500'
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    },
    true,
  )

  llmSettingsForm?.addEventListener('submit', (ev) => {
    ev.preventDefault()
    const fd = new FormData(ev.currentTarget as HTMLFormElement)
    const parseOptionalTemperature = (raw: FormDataEntryValue | null): number | undefined => {
      if (raw === null) return undefined
      const trimmed = String(raw).trim().replace(',', '.')
      if (!trimmed) return undefined
      const parsed = Number(trimmed)
      return Number.isFinite(parsed) ? parsed : undefined
    }
    const parsePositiveInt = (
      raw: FormDataEntryValue | string | null | undefined,
      fallback: number,
    ): number => {
      if (raw === null || raw === undefined) return fallback
      const trimmed = String(raw).trim()
      if (!trimmed) return fallback
      const parsed = Number(trimmed)
      return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
    }
    try {
      const useApiKey = fd.get('useApiKey') === 'on'
      const rawApiKey = useApiKey ? String(fd.get('apiKey') ?? '') : undefined
      const saved = saveLlmConfig({
        baseUrl: String(fd.get('runtimeUrl') ?? config.baseUrl),
        model: String(fd.get('model') ?? config.model),
        useApiKey,
        apiKey: rawApiKey,
        enableThinking: fd.get('enableThinking') !== 'false',
        renderThinking: fd.get('renderThinking') === 'true',
        supportsVision:
          fd.get('supportsVision') === 'auto'
            ? undefined
            : fd.get('supportsVision') === 'true',
        stableToolCatalog: fd.get('stableToolCatalog') === 'true',
        temperature: parseOptionalTemperature(fd.get('temperature')),
        maxTokens: parsePositiveInt(fd.get('maxTokens'), config.maxTokens),
        maxTurns: parsePositiveInt(fd.get('maxTurns'), config.maxTurns),
        maxTokenBudget: parsePositiveInt(fd.get('maxTokenBudget'), config.maxTokenBudget),
        maxDepth: parsePositiveInt(fd.get('maxDepth'), config.maxDepth),
        maxConcurrency: parsePositiveInt(fd.get('maxConcurrency'), config.maxConcurrency),
        fsWriteMode: (fd.get('fsWriteMode') as FsWriteModeType) ?? FsWriteMode.CONFIRM,
        systemPrompt: config.systemPrompt,
        codingModel: {
          enabled: fd.get('codingModelEnabled') === 'on',
          baseUrl: String(fd.get('codingRuntimeUrl') ?? codingConfig.baseUrl),
          model: String(fd.get('codingModel') ?? codingConfig.model),
          maxConcurrency: parsePositiveInt(
            fd.get('codingMaxConcurrency'),
            codingConfig.maxConcurrency,
          ),
          maxTokens: parsePositiveInt(
            fd.get('codingMaxTokens') ?? codingMaxTokensInput?.value,
            codingConfig.maxTokens ?? DEFAULT_CODING_MAX_TOKENS,
          ),
          temperature: parseOptionalTemperature(fd.get('codingTemperature')),
          enableThinking: fd.get('codingEnableThinking') === 'true',
          supportsVision: false,
        },
      })
      config = saved
      codingConfig = saved.codingModel ?? { ...defaultCodingLlmConfig, baseUrl: saved.baseUrl }
      updatePrimaryEndpointBadge(saved.baseUrl)
      updateApiKeySessionBadge(Boolean(saved.useApiKey), Boolean(saved.apiKey))
      root
        .querySelector<HTMLElement>('#sidebar-settings-apikey-dot')
        ?.classList.toggle('hidden', !(saved.useApiKey && !saved.apiKey))
      setApiKeyMasked(true)
      if (!saved.useApiKey && apiKeyInput) {
        apiKeyInput.value = ''
      }
      if (codingMaxTokensInput && codingConfig.maxTokens) {
        codingMaxTokensInput.value = String(codingConfig.maxTokens)
      }
      syncWorkerEnvironment()

      const successNotice = i18n.settings.savedSuccess
      const btnSuccessText = i18n.settings.saveBtnSuccess

      if (headerStatusEl) {
        headerStatusEl.textContent = successNotice
        headerStatusEl.className = 'inline text-xs font-medium text-accent'
      }

      if (saveBtnHeader) {
        const span = saveBtnHeader.querySelector('span')
        if (span) span.textContent = btnSuccessText
        saveBtnHeader.classList.add('bg-accent')
        saveBtnHeader.classList.remove('bg-primary')
      }

      setTimeout(() => {
        if (headerStatusEl) {
          headerStatusEl.textContent = ''
          headerStatusEl.className = 'hidden text-xs text-text-muted md:inline'
        }
        if (saveBtnHeader) {
          const span = saveBtnHeader.querySelector('span')
          if (span) span.textContent = i18n.settings.saveBtn
          saveBtnHeader.classList.remove('bg-accent')
          saveBtnHeader.classList.add('bg-primary')
        }
      }, 3000)
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : i18n.settings.errorSave
      if (headerStatusEl) {
        headerStatusEl.textContent = errorMsg
        headerStatusEl.className = 'inline text-xs font-medium text-red-500'
      }
    }
  })

  const mcpFeedbackEl = root.querySelector<HTMLParagraphElement>('#mcp-feedback')
  const showMcpFeedback = (text: string) => {
    if (!mcpFeedbackEl) return
    mcpFeedbackEl.textContent = text
    mcpFeedbackEl.classList.remove('hidden')
  }

  // 1. Manejo del Formulario Tether MCP (Guardar y Conectar)
  root.querySelector<HTMLFormElement>('#tether-mcp-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const urlInput = root.querySelector<HTMLInputElement>('#tether-url')
    const url = urlInput?.value.trim() || 'http://localhost:7432/sse'

    if (tetherServer?.id) {
      await updateMcpServer(tetherServer.id, {
        name: 'tether',
        url,
      })
    } else {
      await addMcpServer({
        name: 'tether',
        url,
      })
    }
    await closeAllTetherSessions({ includeRemoteList: false }).catch(() => {})
    clearMcpCapabilityCache()
    syncWorkerEnvironment()
    showMcpFeedback('✅ Configuración de Tether guardada.')
    setTimeout(() => rerender(), 800)
  })

  root.querySelector<HTMLButtonElement>('#auth-tether-btn')?.addEventListener('click', async () => {
    const wsCheck = await verifyActiveWorkspaceExistsOnDisk().catch(() => ({
      exists: false,
      path: undefined,
      reason: 'check_failed',
    }))
    if (!wsCheck.exists || !wsCheck.path) {
      showMcpFeedback(`⚠️ ${i18n.settings.tetherWorkspaceMissingHint}`)
      return
    }

    const urlInput = root.querySelector<HTMLInputElement>('#tether-url')
    const url = urlInput?.value.trim() || 'http://localhost:7432/sse'
    const ws = wsCheck.path

    let target = tetherServer
    if (!target) {
      const id = await addMcpServer({ name: 'tether', url })
      const list = await listMcpServers()
      target = list.find((s) => s.id === id)
    } else {
      await updateMcpServer(target.id!, { url })
      target.url = url
    }
    if (!target) return

    showMcpFeedback(`Iniciando /auth/connect con Tether (${target.url}) en workspace "${ws}"...`)
    try {
      await authenticateMcpServer(target, {
        forceReconnect: true,
        workspace: ws,
        onAuthStatus: (msg) => showMcpFeedback(msg),
      })
      const report = await analyzeAndAssignMcpCapabilities({
        forceRefresh: true,
        authContext: { workspace: ws },
      })
      showMcpFeedback(
        `✅ Conectado a Tether en "${ws}": ${report.tools.length} herramientas MCP descubiertas y asignadas a roles SDLC.`,
      )
      setTimeout(() => rerender(), 1200)
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err)
      showMcpFeedback(`❌ Error al conectar con Tether: ${errorMsg}`)
    }
  })

  // 2. Manejo del Formulario Context7 MCP (Guardar y Probar/Sincronizar)
  root.querySelector<HTMLFormElement>('#context7-mcp-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const urlInput = root.querySelector<HTMLInputElement>('#context7-url')
    const tokenInput = root.querySelector<HTMLInputElement>('#context7-token')
    const url = urlInput?.value.trim() || 'https://mcp.context7.com/mcp'
    const token = tokenInput?.value.trim() || ''

    if (context7Server?.id) {
      await updateMcpServer(context7Server.id, {
        name: 'context7',
        url,
        authToken: token || undefined,
        authStatus: token ? 'authorized' : 'none',
      })
    } else {
      await addMcpServer({
        name: 'context7',
        url,
        authToken: token || undefined,
        authStatus: token ? 'authorized' : 'none',
      })
    }
    clearMcpCapabilityCache(false, true)
    syncWorkerEnvironment()
    showMcpFeedback('✅ Configuración de Context7 guardada.')
    setTimeout(() => rerender(), 800)
  })

  root.querySelector<HTMLButtonElement>('#test-context7-btn')?.addEventListener('click', async () => {
    const urlInput = root.querySelector<HTMLInputElement>('#context7-url')
    const tokenInput = root.querySelector<HTMLInputElement>('#context7-token')
    const url = urlInput?.value.trim() || 'https://mcp.context7.com/mcp'
    const token = tokenInput?.value.trim() || ''

    let target = context7Server
    if (!target) {
      const id = await addMcpServer({
        name: 'context7',
        url,
        authToken: token || undefined,
      })
      const list = await listMcpServers()
      target = list.find((s) => s.id === id)
    } else {
      await updateMcpServer(target.id!, {
        url,
        authToken: token || undefined,
      })
      target.url = url
      target.authToken = token || undefined
    }
    if (!target) return

    showMcpFeedback(`Conectando con Context7 (${target.url})...`)
    const result = await testContext7Connection(target)
    if (result.ok) {
      await analyzeAndAssignMcpCapabilities({ forceRefresh: true })
      showMcpFeedback(
        `✅ Conectado a Context7: ${result.toolsCount} herramientas disponibles (${result.tools.join(', ')}).`,
      )
      setTimeout(() => rerender(), 1200)
    } else {
      showMcpFeedback(`❌ Error al conectar con Context7: ${result.error ?? 'Verifica la URL o API Key'}`)
    }
  })

  // 3. Eliminar / Desvincular servidores MCP
  root.querySelectorAll<HTMLButtonElement>('[data-delete-mcp]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.deleteMcp)
      if (!id) return
      await closeAllTetherSessions({ includeRemoteList: false }).catch(() => {})
      await deleteMcpServer(id)
      clearMcpCapabilityCache(true)
      rerender()
    })
  })

  root.querySelector<HTMLFormElement>('#brand-settings-form')?.addEventListener('submit', (ev) => {
    ev.preventDefault()
    const fd = new FormData(ev.currentTarget as HTMLFormElement)
    saveBrandConfig({
      companyName: String(fd.get('companyName') ?? brand.companyName).trim() || 'LocalLoop',
      productHighlight: brand.productHighlight,
      fontFamily: (fd.get('fontFamily') as BrandFontFamily) ?? 'Inter',
      logoSvgOrUrl: String(fd.get('logoSvgOrUrl') ?? ''),
      colors: {
        primary: {
          light: String(fd.get('light_primary') ?? '#0284c7'),
          dark: String(fd.get('dark_primary') ?? '#38bdf8'),
        },
        secondary: {
          light: String(fd.get('light_secondary') ?? '#4f46e5'),
          dark: String(fd.get('dark_secondary') ?? '#818cf8'),
        },
        accent: {
          light: String(fd.get('light_accent') ?? '#059669'),
          dark: String(fd.get('dark_accent') ?? '#34d399'),
        },
        info: {
          light: String(fd.get('light_info') ?? '#0891b2'),
          dark: String(fd.get('dark_info') ?? '#22d3ee'),
        },
        warning: {
          light: String(fd.get('light_warning') ?? '#d97706'),
          dark: String(fd.get('dark_warning') ?? '#fbbf24'),
        },
      },
    })
    rerender()
  })

  root.querySelector<HTMLButtonElement>('#reset-brand-btn')?.addEventListener('click', () => {
    resetBrandConfig()
    rerender()
  })

  root.querySelector<HTMLButtonElement>('#check-pwa-btn')?.addEventListener('click', async () => {
    if (isPwaUpdateReady()) {
      await syncModernWebGuidance()
      syncWorkerEnvironment()
      await applyPwaUpdate()
    } else {
      await checkForPwaUpdates()
      syncWorkerEnvironment()
      rerender()
    }
  })

  root.querySelector<HTMLButtonElement>('#reset-db-btn')?.addEventListener('click', async () => {
    if (window.confirm(i18n.settings.resetDataConfirm)) {
      await resetDatabaseAndCache()
    }
  })
}
