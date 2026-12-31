import { heroIcon } from '../config/heroicons'
import { SessionStatus, type SessionStatus as SessionStatusType } from '../enums'
import {
  ensureWorkspaceDirectoryPermission,
  getActiveWorkspacePath,
  getWorkspaceDirectoryHandle,
  listWorkspaceFiles,
  pickWorkspaceDirectory,
  readWorkspaceFile,
  restoreSavedWorkspaceDirectory,
  setActiveWorkspacePath,
} from '../fs/workspace-fs'
import { isAbsoluteOsPath } from '../mcp/mcp-client'
import { t, translateStatus } from '../i18n'
import { getLlmConfig, isVisionSupported } from '../llm/llm-config'
import {
  getSessionById,
  listSessionMessages,
  updateSessionMetrics,
  updateSessionTitle,
  type StoredChatMessage,
} from '../memory/app-db'
import {
  cancelAgentSession,
  getSessionThinkingState,
  isSessionRunning,
  onAgentProgress,
  onAgentStreamChunk,
  onAgentThinking,
  resetAgentSessionFromScratch,
  runAgentSessionTurn,
  syncWorkerEnvironment,
  type AgentStreamChunkEvent,
} from '../worker/agent-bridge'
import { bindLangToggle, renderLangToggle, renderMissingApiKeyBanner, renderSidebar, statusClass, toggleTheme } from './shared'
import type { Phase0DesignDocument, Phase0ThreeStepData, SdlcPhase, SolutionComponentMapping } from '../agent/sdlc-state'
import {
  ARCHITECTURE_STANDARDS,
  DEFAULT_ARCHITECTURE_STANDARD,
  TOGAF_MCP_HELP_DESCRIPTION,
  TOGAF_MCP_STANDARD_ID,
  getArchitectureStandardById,
  getArchitectureStandardShortLabel,
  resolveArchitectureStandard,
  type ArchitectureSourceMode,
} from '../agent/sdlc/architecture-standards'
import {
  formatManualExecutionSubmissionPrompt,
  formatPhase2BuildHitlSubmission,
  formatPhase2GatekeeperHitlSubmission,
  PHASE1_DIRECT_APPROVAL_MARKER,
  TETHER_CONNECTED_RETRY_MARKER,
} from '../agent/sdlc/hitl-markers'
import { renderMermaidInDom } from '../mermaid'
import {
  attachSdlcTimelineListeners,
  createDefaultTimelineUiState,
  renderSdlcTimelineView,
  type SdlcTimelineUiState,
} from './sdlc-timeline-view'

let isFileDrawerOpen = false
let selectedFilePath = ''
let activeWorkspaceTab: 'chat' | 'timeline' = 'chat'
const timelineUiStateBySession = new Map<number, SdlcTimelineUiState>()
let activeStreamListener: (() => void) | undefined
let activeThinkingListener: (() => void) | undefined
let activeProgressListener: (() => void) | undefined
let activeStreamBatcher: StreamingQueueBatcher | undefined
let workspaceRenderInFlight = false
let workspaceRenderPending: { root: HTMLElement; sessionId: number; rerender?: () => void } | null = null

// Estado del Wizard de 3 Pasos de la Fase 0
let phase0SubStep = 1
let isMarkdownView = false
export const p0State = {
  featureTitle: 'Plataforma Web Modular',
  // Paso 1: Negocio
  rawBusinessLanguageText:
    'Como equipo de producto, necesitamos construir una aplicación modular, interactiva y de alto rendimiento que permita gestionar las operaciones clave de los usuarios con contratos tipados y validación automatizada en sandbox.',
  designDocument: null as Phase0DesignDocument | null,
  needsList: [
    {
      id: 'NEED-1',
      description: 'Arquitectura desacoplada con lógica de dominio pura y pruebas unitarias.',
      expectedImpact: 'Mantenibilidad a largo plazo y reducción de regresiones.',
    },
    {
      id: 'NEED-2',
      description: 'Interfaz de usuario interactiva y accesible adaptada a estándares modernos.',
      expectedImpact: 'Experiencia interactiva fluida y sin regresiones.',
    },
  ],
  // Paso 2: Arquitectura Empresarial (As-Is / To-Be / Transición)
  architectureSource: 'STANDARD' as ArchitectureSourceMode,
  marketStandard: DEFAULT_ARCHITECTURE_STANDARD as string,
  mcpUrl: '',
  currentSituationTitle: 'Arquitectura legada monolítica sin tipado estricto ni pruebas automatizadas.',
  currentSituationLimitations: [
    'Dificultad para escalar módulos de forma independiente.',
    'Falta de contratos de integración tipados.',
    'Coste de mantenimiento elevado y falta de modularidad.',
  ],
  desiredSituationTitle: 'Arquitectura modular limpia orientada a componentes con contratos tipados y verificación continua.',
  desiredSituationCapabilities: [
    'Componentes desacoplados con contratos TypeScript estrictos.',
    'Testing automatizado determinista en sandbox.',
    'Escalabilidad elástica y observabilidad completa.',
  ],
  transitionSituationTitle: 'Migración progresiva con adaptadores de transición y mitigación de riesgos.',
  transitionMilestones: [
    'Hito 1: Implementar núcleo de dominio y contratos.',
    'Hito 2: Integrar interfaz interactiva y suite de auditoría E2E.',
  ],
  // Paso 3: Arquitectura de Soluciones
  components: [
    {
      componentId: 'comp_core',
      name: 'Motor Core de Dominio & Reglas de Negocio',
      action: 'CREATE' as const,
      targetState: 'DESIRED' as const,
      description: 'Entidades centrales, contratos tipados y validaciones de dominio.',
      dependsOn: [],
    },
    {
      componentId: 'comp_service',
      name: 'Servicio de Aplicación y Casos de Uso',
      action: 'CREATE' as const,
      targetState: 'DESIRED' as const,
      description: 'Orquestación de casos de uso y gestión de estado.',
      dependsOn: ['comp_core'],
    },
    {
      componentId: 'comp_ui',
      name: 'Interfaz Visual e Interacción',
      action: 'CREATE' as const,
      targetState: 'DESIRED' as const,
      description: 'Componente visual interactivo y presentación.',
      dependsOn: ['comp_core', 'comp_service'],
    },
  ] as SolutionComponentMapping[],
}

export function restoreP0StateFromData(data: Phase0ThreeStepData): void {
  if (data.step1?.featureTitle) p0State.featureTitle = data.step1.featureTitle
  if (data.step1?.rawBusinessLanguageText) p0State.rawBusinessLanguageText = data.step1.rawBusinessLanguageText
  if (data.step1?.designDocument) {
    p0State.designDocument = data.step1.designDocument
  } else if (data.step1) {
    p0State.designDocument = null
  }
  if (Array.isArray(data.step1?.needsList) && data.step1.needsList.length > 0) {
    p0State.needsList = data.step1.needsList.map((n, idx) => ({
      id: n.id || `NEED-${idx + 1}`,
      description: n.description || '',
      expectedImpact: n.expectedImpact || '',
    }))
  }
  if (data.step2?.architectureSource === 'TOGAF_MCP' || data.step2?.architectureSource === 'STANDARD') {
    p0State.architectureSource = data.step2.architectureSource
  } else if (
    data.step2?.marketStandard === TOGAF_MCP_STANDARD_ID ||
    (!data.step2?.marketStandard && Boolean(data.step2?.mcpUrl?.trim()))
  ) {
    p0State.architectureSource = 'TOGAF_MCP'
  } else {
    p0State.architectureSource = 'STANDARD'
  }
  if (data.step2?.marketStandard && data.step2.marketStandard !== TOGAF_MCP_STANDARD_ID) {
    p0State.marketStandard = data.step2.marketStandard
  }
  if (data.step2?.mcpUrl !== undefined) p0State.mcpUrl = data.step2.mcpUrl
  if (data.step2?.currentSituation?.title) p0State.currentSituationTitle = data.step2.currentSituation.title
  if (Array.isArray(data.step2?.currentSituation?.limitationsOrCapabilities)) {
    p0State.currentSituationLimitations = [...data.step2.currentSituation.limitationsOrCapabilities]
  }
  if (data.step2?.desiredSituation?.title) p0State.desiredSituationTitle = data.step2.desiredSituation.title
  if (Array.isArray(data.step2?.desiredSituation?.limitationsOrCapabilities)) {
    p0State.desiredSituationCapabilities = [...data.step2.desiredSituation.limitationsOrCapabilities]
  }
  if (data.step2?.transitionSituation?.title) p0State.transitionSituationTitle = data.step2.transitionSituation.title
  if (Array.isArray(data.step2?.transitionSituation?.limitationsOrCapabilities)) {
    p0State.transitionMilestones = [...data.step2.transitionSituation.limitationsOrCapabilities]
  }
  if (Array.isArray(data.step3?.featureComponentMappings) && data.step3.featureComponentMappings.length > 0) {
    p0State.components = data.step3.featureComponentMappings.map((c) => ({
      componentId: c.componentId,
      name: c.name,
      action: c.action || 'CREATE',
      targetState: c.targetState || 'DESIRED',
      description: c.description || '',
      dependsOn: Array.isArray(c.dependsOn) ? [...c.dependsOn] : [],
    }))
  }
}

export function resetP0State(options?: {
  preserveBusinessDefinition?: boolean
  initiativeTitle?: string
}): void {
  phase0SubStep = 1
  isMarkdownView = false
  const shouldPreserve = options?.preserveBusinessDefinition ?? true

  if (shouldPreserve) {
    if (options?.initiativeTitle && (!p0State.featureTitle || p0State.featureTitle === 'Plataforma Web Modular')) {
      p0State.featureTitle = options.initiativeTitle
    }
    return
  }

  p0State.featureTitle = options?.initiativeTitle || 'Plataforma Web Modular'
  p0State.rawBusinessLanguageText = ''
  p0State.designDocument = null
  p0State.needsList = [
    {
      id: 'NEED-1',
      description: '',
      expectedImpact: '',
    },
  ]
  p0State.architectureSource = 'STANDARD'
  p0State.marketStandard = DEFAULT_ARCHITECTURE_STANDARD
  p0State.mcpUrl = ''
  p0State.currentSituationTitle = ''
  p0State.currentSituationLimitations = ['']
  p0State.desiredSituationTitle = ''
  p0State.desiredSituationCapabilities = ['']
  p0State.transitionSituationTitle = ''
  p0State.transitionMilestones = ['']
  p0State.components = [
    {
      componentId: 'comp_core',
      name: 'Motor Core de Dominio & Reglas de Negocio',
      action: 'CREATE',
      targetState: 'DESIRED',
      description: 'Entidades centrales, contratos tipados y validaciones de dominio.',
      dependsOn: [],
    },
    {
      componentId: 'comp_service',
      name: 'Servicio de Aplicación y Casos de Uso',
      action: 'CREATE',
      targetState: 'DESIRED',
      description: 'Orquestación de casos de uso y gestión de estado.',
      dependsOn: ['comp_core'],
    },
    {
      componentId: 'comp_ui',
      name: 'Interfaz Visual e Interacción',
      action: 'CREATE',
      targetState: 'DESIRED',
      description: 'Componente visual interactivo y presentación.',
      dependsOn: ['comp_core', 'comp_service'],
    },
  ]
}

export function generateP0Markdown(state: typeof p0State): string {
  let md = `# Especificación de Fase 0: Descubrimiento y Arquitectura\n\n`
  md += `## 1. Necesidades de Negocio\n`
  md += `* **Iniciativa:** ${state.featureTitle}\n`
  md += `* **Narrativa:**\n${state.rawBusinessLanguageText}\n`
  if (state.designDocument) {
    md += `* **Diseño Conceptual / Sistema de Diseño:** ${state.designDocument.name} (${state.designDocument.mimeType})${state.designDocument.description ? ` - ${state.designDocument.description}` : ''}\n`
  }
  md += `\n`
  md += `### Lista de Necesidades de Negocio\n`
  state.needsList.forEach((n, idx) => {
    let desc = (n.description || '').trim()
    let impact = (n.expectedImpact || '').trim()
    // Auto-recuperar si el impacto quedó incrustado en la descripción
    if (!impact) {
      const embeddedMatch = desc.match(/^(.*?)(?:\s*(?:\*\(|\(\*?|\()(?:Impacto|Impact):\s*(.*?)(?:\)\*|\*\)|\))\s*)$/i)
      if (embeddedMatch) {
        desc = embeddedMatch[1].trim()
        impact = embeddedMatch[2].trim()
        n.description = desc
        n.expectedImpact = impact
      }
    }
    const impactSuffix = impact ? ` *(Impacto: ${impact})*` : ''
    md += `${idx + 1}. **${n.id || `NEED-${idx + 1}`}**: ${desc}${impactSuffix}\n`
  })

  md += `\n## 2. Arquitectura Empresarial (Caso de Negocio)\n`
  if (state.architectureSource === 'TOGAF_MCP') {
    md += `* **Origen de Arquitectura:** MCP Arquitectura Empresarial (TOGAF)\n`
    md += `* **Marco Estándar:** ${TOGAF_MCP_STANDARD_ID}\n`
    if (state.mcpUrl) md += `* **Conexión MCP:** ${state.mcpUrl}\n`
  } else {
    md += `* **Origen de Arquitectura:** Estándar de Arquitectura\n`
    md += `* **Marco Estándar:** ${state.marketStandard}\n`
  }
  md += `\n### Situación Actual (As-Is)\n`
  md += `${state.currentSituationTitle}\n`
  state.currentSituationLimitations.forEach((l) => {
    md += `- [Limitación]: ${l}\n`
  })

  md += `\n### Situación Deseada (To-Be)\n`
  md += `${state.desiredSituationTitle}\n`
  state.desiredSituationCapabilities.forEach((c) => {
    md += `- [Capacidad Objetivo]: ${c}\n`
  })

  if (state.transitionSituationTitle || state.transitionMilestones.length > 0) {
    md += `\n### Situación de Transición (Estadio Intermedio)\n`
    md += `${state.transitionSituationTitle}\n`
    state.transitionMilestones.forEach((m) => {
      md += `- [Hito]: ${m}\n`
    })
  }

  md += `\n## 3. Arquitectura de Soluciones & Componentes\n`
  state.components.forEach((c) => {
    md += `- **[${c.action}] ${c.name}** (\`${c.componentId}\` - ${c.targetState})\n`
    md += `  - Depende de: ${c.dependsOn.join(', ') || 'Ninguno'}\n`
    md += `  - Descripción: ${c.description}\n`
  })

  return md
}

export function parseP0Markdown(raw: string): void {
  if (!raw || raw.trim().length === 0) return

  const titleMatch = raw.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*Iniciativa:\*\*\s*(.*)/i)
  if (titleMatch && titleMatch[1]?.trim()) {
    p0State.featureTitle = titleMatch[1].trim()
  }

  const narrativeMatch = raw.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*Narrativa:\*\*\s*\r?\n([\s\S]*?)(?=\r?\n###|\r?\n##|\r?\n\*\s*\*\*Diseño|$)/i)
  if (narrativeMatch && narrativeMatch[1]?.trim()) {
    p0State.rawBusinessLanguageText = narrativeMatch[1].trim()
  }

  const designMatch = raw.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*(?:Diseño Conceptual \/ Sistema de Diseño|Diseño Gráfico Conceptual o Sistema de Diseño):\*\*\s*([^\r\n]+)/i)
  if (designMatch && designMatch[1]?.trim()) {
    const val = designMatch[1].trim()
    let name = val
    let mime = 'image/png'
    let desc = ''
    const parenMatch = val.match(/^(.*?)\s*\(([^)]+)\)(?:\s*(?:-|\u2013)\s*(.*))?$/)
    if (parenMatch) {
      name = parenMatch[1]?.trim() || ''
      mime = parenMatch[2]?.trim() || 'image/png'
      desc = parenMatch[3]?.trim() || ''
    } else {
      const dashIdx = val.indexOf(' - ')
      if (dashIdx !== -1) {
        name = val.slice(0, dashIdx).trim()
        desc = val.slice(dashIdx + 3).trim()
      } else {
        name = val.trim()
      }
    }
    if (name) {
      p0State.designDocument = {
        name,
        mimeType: mime,
        dataUrl: p0State.designDocument?.name === name ? p0State.designDocument.dataUrl : '',
        description: desc,
      }
    }
  }

  const origenMatch = raw.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*Origen de Arquitectura:\*\*\s*([^\r\n]+)/i)
  let explicitSource: ArchitectureSourceMode | null = null
  if (origenMatch && origenMatch[1]?.trim()) {
    explicitSource = /mcp|togaf_mcp/i.test(origenMatch[1]) ? 'TOGAF_MCP' : 'STANDARD'
    p0State.architectureSource = explicitSource
  }

  const marcoMatch = raw.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*Marco Estándar:\*\*\s*([^\r\n|]+)/i)
  let parsedStandardId: string | null = null
  if (marcoMatch && marcoMatch[1]?.trim()) {
    const m = marcoMatch[1].trim()
    if (m === TOGAF_MCP_STANDARD_ID) {
      parsedStandardId = TOGAF_MCP_STANDARD_ID
      if (!explicitSource) p0State.architectureSource = 'TOGAF_MCP'
    } else {
      const resolved = resolveArchitectureStandard(m)
      if (resolved) {
        parsedStandardId = resolved.id
        p0State.marketStandard = resolved.id
        if (!explicitSource) p0State.architectureSource = 'STANDARD'
      }
    }
  }

  const mcpMatch = raw.match(/(?:^|\n)\s*(?:\*|-)?\s*\*\*Conexión MCP:\*\*\s*(https?:\/\/[^\s\r\n]+)/i)
  if (mcpMatch && mcpMatch[1]?.trim()) {
    p0State.mcpUrl = mcpMatch[1].trim()
    if (!explicitSource && (!parsedStandardId || parsedStandardId === TOGAF_MCP_STANDARD_ID)) {
      p0State.architectureSource = 'TOGAF_MCP'
    }
  } else if (explicitSource === 'STANDARD') {
    p0State.mcpUrl = ''
  }

  const needsBlockMatch = raw.match(/### Lista de Necesidades de Negocio\s*\r?\n([\s\S]*?)(?=\r?\n##|$)/i)
  const needsSource = needsBlockMatch ? needsBlockMatch[1] : raw

  const needItemRegex = /^\s*(?:\d+[\.\)]|-|\*)\s+(?:\*\*([^*]+)\*\*:\s*)?(.*?)(?:\s*(?:\*\(|\(\*?|\()(?:Impacto|Impact):\s*(.*?)(?:\)\*|\*\)|\))\s*)?\s*$/gim
  const needsMatches = Array.from(needsSource.matchAll(needItemRegex))
  if (needsMatches.length > 0) {
    p0State.needsList = needsMatches.map((m, idx) => {
      let desc = m[2]?.trim() || ''
      let impact = m[3]?.trim() || ''

      if (!impact) {
        const embeddedMatch = desc.match(/^(.*?)(?:\s*(?:\*\(|\(\*?|\()(?:Impacto|Impact):\s*(.*?)(?:\)\*|\*\)|\))\s*)$/i)
        if (embeddedMatch) {
          desc = embeddedMatch[1].trim()
          impact = embeddedMatch[2].trim()
        }
      }

      return {
        id: m[1]?.trim() || `NEED-${idx + 1}`,
        description: desc,
        expectedImpact: impact,
      }
    })
  }

  const asIsBlock = raw.match(/### Situación Actual \(As-Is\)\s*\r?\n([\s\S]*?)(?=\r?\n###|\r?\n##|$)/i)
  if (asIsBlock && asIsBlock[1]) {
    const lines = asIsBlock[1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    const isListItem = (l: string) => /^[-*]\s+/.test(l)
    const titleLine = lines.find((l) => !isListItem(l))
    if (titleLine) p0State.currentSituationTitle = titleLine
    const limitLines = lines.filter((l) => isListItem(l))
    if (limitLines.length > 0) {
      p0State.currentSituationLimitations = limitLines.map((l) =>
        l.replace(/^[-*]\s*(\[Limitación\]:\s*)?/i, '').trim(),
      )
    }
  }

  const toBeBlock = raw.match(/### Situación Deseada \(To-Be\)\s*\r?\n([\s\S]*?)(?=\r?\n###|\r?\n##|$)/i)
  if (toBeBlock && toBeBlock[1]) {
    const lines = toBeBlock[1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    const isListItem = (l: string) => /^[-*]\s+/.test(l)
    const titleLine = lines.find((l) => !isListItem(l))
    if (titleLine) p0State.desiredSituationTitle = titleLine
    const capLines = lines.filter((l) => isListItem(l))
    if (capLines.length > 0) {
      p0State.desiredSituationCapabilities = capLines.map((l) =>
        l.replace(/^[-*]\s*(\[Capacidad Objetivo\]:\s*)?/i, '').trim(),
      )
    }
  }

  const transBlock = raw.match(/### Situación de Transición[^\r\n]*\s*\r?\n([\s\S]*?)(?=\r?\n###|\r?\n##|$)/i)
  if (transBlock && transBlock[1]) {
    const lines = transBlock[1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    const isListItem = (l: string) => /^[-*]\s+/.test(l)
    const titleLine = lines.find((l) => !isListItem(l))
    if (titleLine) p0State.transitionSituationTitle = titleLine
    const mileLines = lines.filter((l) => isListItem(l))
    if (mileLines.length > 0) {
      p0State.transitionMilestones = mileLines.map((l) =>
        l.replace(/^[-*]\s*(\[Hito\]:\s*)?/i, '').trim(),
      )
    }
  }

  const compRegex = /[-*]\s*\*\*\[(CREATE|EVOLVE)\]\s*(.*?)\*\*\s*\(`([^`]+)`\s*-\s*(DESIRED|TRANSITION)\)([\s\S]*?)(?=\r?\n[-*]\s*\*\*\[|\r?\n##|$)/gi
  const compMatches = Array.from(raw.matchAll(compRegex))
  if (compMatches.length > 0) {
    p0State.components = compMatches.map((m) => {
      const action = m[1].toUpperCase() as 'CREATE' | 'EVOLVE'
      const name = m[2].trim()
      const componentId = m[3].trim()
      const targetState = m[4].toUpperCase() as 'DESIRED' | 'TRANSITION'
      const details = m[5] || ''
      const depsMatch = details.match(/Depende de:\s*([^\r\n]+)/i)
      const descMatch = details.match(/Descripción:\s*([^\r\n]+)/i)
      const dependsOn = depsMatch && depsMatch[1]?.trim() !== 'Ninguno'
        ? depsMatch[1].split(',').map((s) => s.trim()).filter(Boolean)
        : []
      const description = descMatch ? descMatch[1].trim() : ''
      return {
        componentId,
        name,
        action,
        targetState,
        description,
        dependsOn,
      }
    })
  }
}

function syncP0StateFromDom(root: HTMLElement): void {
  if (isMarkdownView) {
    const mdArea = root.querySelector<HTMLTextAreaElement>('#p0-markdown-textarea')
    if (mdArea) {
      parseP0Markdown(mdArea.value)
    }
    return
  }

  // 1. Negocio
  const titleIn = root.querySelector<HTMLInputElement>('#step1-title-input')
  if (titleIn && titleIn.value.trim().length > 0) p0State.featureTitle = titleIn.value.trim()
  const rawIn = root.querySelector<HTMLTextAreaElement>('#step1-raw-text-input')
  if (rawIn) p0State.rawBusinessLanguageText = rawIn.value.trim()
  const designDescIn = root.querySelector<HTMLInputElement>('#step1-design-desc-input')
  if (designDescIn && p0State.designDocument) {
    p0State.designDocument.description = designDescIn.value.trim()
  }

  root.querySelectorAll<HTMLInputElement>('[data-need-desc]').forEach((input) => {
    const idx = Number(input.dataset.needDesc)
    if (p0State.needsList[idx]) p0State.needsList[idx].description = input.value
  })
  root.querySelectorAll<HTMLInputElement>('[data-need-impact]').forEach((input) => {
    const idx = Number(input.dataset.needImpact)
    if (p0State.needsList[idx]) p0State.needsList[idx].expectedImpact = input.value
  })

  // Auto-recuperar si el impacto quedó pegado en el campo de descripción y el impacto está vacío
  p0State.needsList.forEach((n) => {
    if (!n.expectedImpact?.trim() && n.description?.trim()) {
      const embeddedMatch = n.description.match(/^(.*?)(?:\s*(?:\*\(|\(\*?|\()(?:Impacto|Impact):\s*(.*?)(?:\)\*|\*\)|\))\s*)$/i)
      if (embeddedMatch) {
        n.description = embeddedMatch[1].trim()
        n.expectedImpact = embeddedMatch[2].trim()
      }
    }
  })

  // 2. Arquitectura Empresarial
  const checkedSource = root.querySelector<HTMLInputElement>('input[name="step2-arch-source"]:checked')
  if (checkedSource && (checkedSource.value === 'STANDARD' || checkedSource.value === 'TOGAF_MCP')) {
    p0State.architectureSource = checkedSource.value
  }
  const stdIn = root.querySelector<HTMLSelectElement>('#step2-standard-select')
  if (stdIn) p0State.marketStandard = stdIn.value
  const mcpIn = root.querySelector<HTMLInputElement>('#step2-mcp-input')
  if (mcpIn) p0State.mcpUrl = mcpIn.value.trim()
  const curIn = root.querySelector<HTMLInputElement>('#step2-cur-title')
  if (curIn) p0State.currentSituationTitle = curIn.value.trim()

  root.querySelectorAll<HTMLInputElement>('[data-cur-limit]').forEach((input) => {
    const idx = Number(input.dataset.curLimit)
    if (idx < p0State.currentSituationLimitations.length) {
      p0State.currentSituationLimitations[idx] = input.value
    }
  })

  const desIn = root.querySelector<HTMLInputElement>('#step2-des-title')
  if (desIn) p0State.desiredSituationTitle = desIn.value.trim()

  root.querySelectorAll<HTMLInputElement>('[data-des-cap]').forEach((input) => {
    const idx = Number(input.dataset.desCap)
    if (idx < p0State.desiredSituationCapabilities.length) {
      p0State.desiredSituationCapabilities[idx] = input.value
    }
  })

  const transIn = root.querySelector<HTMLInputElement>('#step2-trans-title')
  if (transIn) p0State.transitionSituationTitle = transIn.value.trim()

  root.querySelectorAll<HTMLInputElement>('[data-trans-mile]').forEach((input) => {
    const idx = Number(input.dataset.transMile)
    if (idx < p0State.transitionMilestones.length) {
      p0State.transitionMilestones[idx] = input.value
    }
  })

  // 3. Componentes
  root.querySelectorAll<HTMLInputElement>('[data-comp-name]').forEach((input) => {
    const idx = Number(input.dataset.compName)
    if (p0State.components[idx]) p0State.components[idx].name = input.value
  })
  root.querySelectorAll<HTMLSelectElement>('[data-comp-action]').forEach((sel) => {
    const idx = Number(sel.dataset.compAction)
    if (p0State.components[idx]) p0State.components[idx].action = sel.value as 'CREATE' | 'EVOLVE'
  })
  root.querySelectorAll<HTMLSelectElement>('[data-comp-state]').forEach((sel) => {
    const idx = Number(sel.dataset.compState)
    if (p0State.components[idx]) p0State.components[idx].targetState = sel.value as 'DESIRED' | 'TRANSITION'
  })
  root.querySelectorAll<HTMLInputElement>('[data-comp-id]').forEach((input) => {
    const idx = Number(input.dataset.compId)
    if (p0State.components[idx]) p0State.components[idx].componentId = input.value
  })
  root.querySelectorAll<HTMLInputElement>('[data-comp-deps]').forEach((input) => {
    const idx = Number(input.dataset.compDeps)
    if (p0State.components[idx]) {
      p0State.components[idx].dependsOn = input.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    }
  })
  root.querySelectorAll<HTMLInputElement>('[data-comp-desc]').forEach((input) => {
    const idx = Number(input.dataset.compDesc)
    if (p0State.components[idx]) p0State.components[idx].description = input.value
  })
}

function renderArchitectureStandardHelpHtml(standardId: string): string {
  const std =
    getArchitectureStandardById(standardId) ||
    resolveArchitectureStandard(standardId) ||
    getArchitectureStandardById(DEFAULT_ARCHITECTURE_STANDARD)!
  const badgeClasses =
    std.complexityBadge === 'Sencilla'
      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
      : std.complexityBadge === 'Intermedia'
        ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
        : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
  return `
    <div class="flex flex-wrap items-center gap-2 mb-1">
      <span class="inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badgeClasses}">
        Complejidad: ${escapeHtml(std.complexityBadge)}
      </span>
      <span class="text-[11px] font-semibold text-text-primary">${escapeHtml(std.shortLabel)}</span>
    </div>
    <p class="text-[11px] leading-relaxed text-text-secondary">${escapeHtml(std.whenToUse)}</p>
    <p class="mt-1 text-[11px] text-text-muted"><strong class="text-text-secondary">Estructura típica:</strong> ${escapeHtml(std.structureHint)}</p>
  `
}

function loadExampleTemplate(): void {
  p0State.featureTitle = 'Plataforma Web Modular'
  p0State.rawBusinessLanguageText =
    'Como equipo de producto, necesitamos construir una aplicación modular, interactiva y de alto rendimiento que permita gestionar las operaciones clave de los usuarios con contratos tipados y validación automatizada en sandbox.'
  p0State.needsList = [
    {
      id: 'NEED-1',
      description: 'Arquitectura desacoplada con lógica de dominio pura y pruebas unitarias.',
      expectedImpact: 'Mantenibilidad a largo plazo y reducción de regresiones.',
    },
    {
      id: 'NEED-2',
      description: 'Interfaz de usuario interactiva y accesible adaptada a estándares modernos.',
      expectedImpact: 'Experiencia interactiva fluida y sin regresiones.',
    },
  ]
  p0State.architectureSource = 'STANDARD'
  p0State.marketStandard = DEFAULT_ARCHITECTURE_STANDARD
  p0State.mcpUrl = ''
  p0State.currentSituationTitle = 'Arquitectura legada monolítica sin tipado estricto ni pruebas automatizadas.'
  p0State.currentSituationLimitations = [
    'Dificultad para escalar módulos de forma independiente.',
    'Falta de contratos de integración tipados.',
    'Coste de mantenimiento elevado y falta de modularidad.',
  ]
  p0State.desiredSituationTitle = 'Arquitectura modular limpia orientada a componentes con contratos tipados y verificación continua.'
  p0State.desiredSituationCapabilities = [
    'Componentes desacoplados con contratos TypeScript estrictos.',
    'Testing automatizado determinista en sandbox.',
    'Escalabilidad elástica y observabilidad completa.',
  ]
  p0State.transitionSituationTitle = 'Migración progresiva con adaptadores de transición y mitigación de riesgos.'
  p0State.transitionMilestones = [
    'Hito 1: Implementar núcleo de dominio y contratos.',
    'Hito 2: Integrar interfaz interactiva y suite de auditoría E2E.',
  ]
  p0State.components = [
    {
      componentId: 'comp_core',
      name: 'Motor Core de Dominio & Reglas de Negocio',
      action: 'CREATE',
      targetState: 'DESIRED',
      description: 'Entidades centrales, contratos tipados y validaciones de dominio.',
      dependsOn: [],
    },
    {
      componentId: 'comp_service',
      name: 'Servicio de Aplicación y Casos de Uso',
      action: 'CREATE',
      targetState: 'DESIRED',
      description: 'Orquestación de casos de uso y gestión de estado.',
      dependsOn: ['comp_core'],
    },
    {
      componentId: 'comp_ui',
      name: 'Interfaz Visual e Interacción',
      action: 'CREATE',
      targetState: 'DESIRED',
      description: 'Componente visual interactivo y presentación.',
      dependsOn: ['comp_core', 'comp_service'],
    },
  ]
}

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function escapeHtmlAttr(raw: string): string {
  return escapeHtml(raw)
    .replace(/`/g, '&#96;')
    .replace(/[\r\n]+/g, ' ')
}

function sanitizeCssStyle(rawStyle: string): string {
  const allowedProps = new Set([
    'color',
    'background-color',
    'background',
    'font-weight',
    'font-size',
    'font-style',
    'text-decoration',
    'border-radius',
    'padding',
    'margin',
  ])
  const rules = rawStyle.split(';')
  const safeRules: string[] = []
  for (const rule of rules) {
    const colonIdx = rule.indexOf(':')
    if (colonIdx > 0) {
      const prop = rule.slice(0, colonIdx).trim().toLowerCase()
      const val = rule.slice(colonIdx + 1).trim()
      if (prop && val && allowedProps.has(prop)) {
        if (!/[<>()"']|javascript:/i.test(val)) {
          safeRules.push(`${prop}: ${val}`)
        }
      }
    }
  }
  return safeRules.join('; ')
}

export function renderFormattedMarkdown(raw: string): string {
  if (!raw) return ''

  let text = raw.replace(/\r\n/g, '\n')

  // 1. Desacoplar texto preliminar o títulos pegados antes de una tabla colapsada
  text = text.replace(/([^\n|]+)\s+(\|[^\n|]+(?:\|[^\n|]+)+\|\s*\|:?-+:?)/g, '$1\n$2')

  // Desacoplar texto posterior (ej. conclusiones o divisores) pegado al cierre de la última celda de la tabla
  text = text.replace(/(\|\s*)((?:#{1,6}|---|---|\d+\.|Estado\s+Final|[A-Z]\.)\s+[^\n]+)$/gm, '$1\n$2')

  // 2. Normalización previa de tablas colapsadas en una sola línea (separadas por | | o ||)
  text = text.replace(/(^|\n)([^\n]*\|:?-+:?[^\n]*)/g, (_match, prefix, line) => {
    if (/\|\s*\|/.test(line)) {
      return prefix + line.replace(/\|\s*\|/g, '|\n|')
    }
    return prefix + line
  })

  // 3. Normalización de metadatos colapsados en una sola línea (Cliente: ... Proyecto: ...)
  text = text.replace(
    /(^|\n)(Cliente:[^\n]+)/g,
    (_match, prefix, line) => {
      const formatted = line
        .replace(/\s+(Proyecto:)/g, '\n$1')
        .replace(/\s+(Responsable de QA:)/g, '\n$1')
        .replace(/\s+(Estado del Componente:)/g, '\n$1')
      return prefix + formatted
    },
  )

  // 3. Extraer bloques de código cercados estándar (```lang\n...``` o ```lang ...```)
  const codeBlocks: string[] = []
  text = text.replace(
    /```([a-zA-Z0-9_\-]+)?(?:\n([\s\S]*?)(?:```|$)|(?:\s+([^\n`][\s\S]*?)(?:```|$))|$)/g,
    (fullMatch, lang, codeWithNewline, codeInline) => {
      const idx = codeBlocks.length
      const cleanLang = (lang || '').trim()
      let formattedCode = (codeWithNewline ?? codeInline ?? '').trimEnd()
      if (cleanLang === 'log') {
        formattedCode = formattedCode.replace(/\s+\[(INFO|WARN|ERROR|SUCCESS)\]/g, '\n[$1]')
      } else if (cleanLang === 'html' && !formattedCode.includes('\n')) {
        formattedCode = formattedCode.replace(/>\s*</g, '>\n<')
      }
      const escapedCode = escapeHtmlText(formattedCode)

      if (cleanLang.toLowerCase() === 'mermaid') {
        const isClosed = fullMatch.trimEnd().endsWith('```')
        if (!isClosed) {
          const blockHtml = `<div class="my-2.5 overflow-hidden rounded-xl border border-border-default bg-bg-app shadow-sm"><div class="flex items-center justify-between border-b border-border-default bg-bg-card/70 px-3 py-1 font-mono text-[10px] text-text-muted"><span class="font-bold uppercase text-primary">MERMAID (Generando diagrama...)</span></div><pre class="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-text-primary whitespace-pre"><code>${escapedCode}</code></pre></div>`
          codeBlocks.push(blockHtml)
          return `\n___LOCALLOOP_CODE_BLOCK_${idx}___\n`
        }

        const blockHtml = `<div class="my-3 overflow-hidden rounded-xl border border-border-default bg-bg-card/40 shadow-sm">
          <div class="flex items-center justify-between border-b border-border-default bg-bg-card/70 px-3 py-1.5 font-mono text-[10px] text-text-muted">
            <span class="flex items-center gap-1.5 font-bold uppercase text-primary">
              <span>📊</span> Diagrama Mermaid
            </span>
          </div>
          <div class="mermaid-container flex justify-center overflow-x-auto p-4 bg-bg-app/60">
            <pre class="mermaid text-xs font-mono text-text-secondary leading-relaxed">${escapedCode}</pre>
          </div>
        </div>`
        codeBlocks.push(blockHtml)
        return `\n___LOCALLOOP_CODE_BLOCK_${idx}___\n`
      }

      const blockHtml = `<div class="my-2.5 overflow-hidden rounded-xl border border-border-default bg-bg-app shadow-sm">${cleanLang
          ? `<div class="flex items-center justify-between border-b border-border-default bg-bg-card/70 px-3 py-1 font-mono text-[10px] text-text-muted"><span class="font-bold uppercase text-primary">${escapeHtmlText(cleanLang)}</span></div>`
          : ''
        }<pre class="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-text-primary whitespace-pre"><code>${escapedCode}</code></pre></div>`
      codeBlocks.push(blockHtml)
      return `\n___LOCALLOOP_CODE_BLOCK_${idx}___\n`
    },
  )

  // 4. Normalizar bloques de código emitidos erróneamente en línea con lenguaje (ej. `log [INFO]...` o `html <header...`)
  text = text.replace(
    /`\s*(log|html|json|ts|typescript|js|javascript|css|bash|sh|shell|mermaid)\s+([^`]+?)`/g,
    (_match, lang, code) => {
      const idx = codeBlocks.length
      const cleanLang = lang.trim()
      let formattedCode = code.trim()
      if (cleanLang === 'log') {
        formattedCode = formattedCode.replace(/\s+\[(INFO|WARN|ERROR|SUCCESS)\]/g, '\n[$1]')
      } else if (cleanLang === 'html') {
        formattedCode = formattedCode.replace(/>\s*</g, '>\n<')
      }
      const escapedCode = escapeHtmlText(formattedCode)
      const blockHtml = `<div class="my-2.5 overflow-hidden rounded-xl border border-border-default bg-bg-app shadow-sm"><div class="flex items-center justify-between border-b border-border-default bg-bg-card/70 px-3 py-1 font-mono text-[10px] text-text-muted"><span class="font-bold uppercase text-primary">${escapeHtmlText(cleanLang)}</span></div><pre class="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-text-primary whitespace-pre"><code>${escapedCode}</code></pre></div>`
      codeBlocks.push(blockHtml)
      return `\n___LOCALLOOP_CODE_BLOCK_${idx}___\n`
    },
  )

  // 5. Extraer spans con estilos o etiquetas de estado antes de escapar
  const safeSpans: string[] = []
  text = text.replace(
    /<span\s+style=(["'])(.*?)\1\s*>(.*?)<\/span>/gi,
    (_match, _q, style, inner) => {
      const idx = safeSpans.length
      const safeStyle = sanitizeCssStyle(style)
      const spanHtml = `<span style="${escapeHtmlAttr(safeStyle)}">${escapeHtmlText(inner)}</span>`
      safeSpans.push(spanHtml)
      return `___LOCALLOOP_SAFE_SPAN_${idx}___`
    },
  )

  // 6. Tablas Markdown (GFM Tables con soporte de alineación)
  const tables: string[] = []
  const rawLines = text.split('\n')
  const newLines: string[] = []
  let i = 0

  while (i < rawLines.length) {
    const line = rawLines[i]
    const nextLine = i + 1 < rawLines.length ? rawLines[i + 1] : ''

    const isHeaderLine = line.includes('|') && line.trim().length > 1
    const isDelimiterLine =
      nextLine.includes('|') &&
      /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(nextLine.trim())

    if (isHeaderLine && isDelimiterLine) {
      const tableLines: string[] = [line, nextLine]
      i += 2
      while (i < rawLines.length) {
        const rowLine = rawLines[i]
        if (!rowLine.trim() || !rowLine.includes('|') || /^\s*(#{1,6}\s|---|\*\*\*)/.test(rowLine)) {
          break
        }
        tableLines.push(rowLine)
        i++
      }

      const headerRow = tableLines[0]
      const delimiterRow = tableLines[1]
      const dataRows = tableLines.slice(2)

      const splitRow = (r: string) => {
        let trimmed = r.trim()
        if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
        if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
        return trimmed.split('|').map((c) => c.trim())
      }

      const headers = splitRow(headerRow)
      const delimiters = splitRow(delimiterRow)
      const alignments = delimiters.map((d) => {
        const left = d.startsWith(':')
        const right = d.endsWith(':')
        if (left && right) return 'text-center'
        if (right) return 'text-right'
        return 'text-left'
      })

      let tableHtml = `<div class="my-3 overflow-x-auto rounded-xl border border-border-default bg-bg-app/40 shadow-sm"><table class="w-full text-left text-xs border-collapse"><thead><tr class="border-b border-border-default bg-bg-card font-semibold text-text-primary">`

      for (let c = 0; c < headers.length; c++) {
        const align = alignments[c] || 'text-left'
        tableHtml += `<th class="py-2.5 px-3 text-[11px] font-bold uppercase tracking-wider text-text-primary ${align}">${escapeHtmlText(headers[c])}</th>`
      }
      tableHtml += `</tr></thead><tbody class="divide-y divide-border-default/50">`

      for (const row of dataRows) {
        const cells = splitRow(row)
        tableHtml += `<tr class="hover:bg-primary/[0.04] transition-colors">`
        for (let c = 0; c < headers.length; c++) {
          const align = alignments[c] || 'text-left'
          const cellVal = cells[c] !== undefined ? cells[c] : ''
          tableHtml += `<td class="py-2 px-3 text-text-secondary ${align}">${escapeHtmlText(cellVal)}</td>`
        }
        tableHtml += `</tr>`
      }

      tableHtml += `</tbody></table></div>`
      const tableIdx = tables.length
      tables.push(tableHtml)
      newLines.push(`___LOCALLOOP_TABLE_${tableIdx}___`)
      continue
    }

    newLines.push(line)
    i++
  }

  text = newLines.join('\n')

  // 4. Escapar HTML en el resto del texto
  let html = escapeHtmlText(text)
  html = html.replace(/&lt;br\s*\/?&gt;/gi, '<br />')

  // 5. Divisores horizontales (--- o *** o ___)
  html = html.replace(/^\s*([-*_]\s*){3,}\s*$/gim, '<hr class="my-3 border-0 border-t border-border-default" />')

  // 6. Encabezados: # hasta ######
  html = html.replace(/^######\s+(.*$)/gim, '<h6 class="text-[10px] font-bold uppercase tracking-wider text-text-muted mt-2 mb-1">$1</h6>')
  html = html.replace(/^#####\s+(.*$)/gim, '<h5 class="text-[11px] font-bold text-text-secondary mt-2 mb-1">$1</h5>')
  html = html.replace(/^####\s+(.*$)/gim, '<h4 class="text-xs font-bold text-text-primary mt-2 mb-1">$1</h4>')
  html = html.replace(/^###\s+(.*$)/gim, '<h3 class="text-xs font-bold uppercase tracking-wider text-primary mt-3 mb-1.5">$1</h3>')
  html = html.replace(/^##\s+(.*$)/gim, '<h2 class="text-sm font-bold text-text-primary mt-3 mb-2">$1</h2>')
  html = html.replace(/^#\s+(.*$)/gim, '<h1 class="text-base font-bold text-text-primary mt-3 mb-2">$1</h1>')

  // Encabezados con icono o marcador (■ Título o A. Sección)
  html = html.replace(/^\s*■\s+(.*$)/gim, '<h2 class="text-sm font-bold text-text-primary mt-3 mb-2 flex items-center gap-1.5"><span class="text-primary text-xs">■</span> $1</h2>')
  html = html.replace(/^\s*([A-Z])\.\s+(.*$)/gim, '<h4 class="text-xs font-bold uppercase tracking-wider text-primary mt-2.5 mb-1"><span class="inline-block w-4 font-mono text-accent">$1.</span> $2</h4>')

  // 7. Citas (> quote)
  html = html.replace(/^\s*&gt;\s+(.*$)/gim, '<blockquote class="border-l-2 border-primary/60 pl-3 my-2 text-text-secondary italic text-xs">$1</blockquote>')

  // 8. Listas ordenadas con o sin negrita inicial (ej. 1. Item o **1. Resumen...**)
  html = html.replace(
    /^\s*(\d+)\.\s+(.*$)/gim,
    '<div class="flex items-start gap-2.5 my-1.5"><span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-bold text-primary mt-0.5">$1</span><div class="leading-relaxed text-xs text-text-primary">$2</div></div>',
  )

  // 9. Viñetas anidadas (con 2 o más espacios de sangría):   - Item o   * Item
  html = html.replace(
    /^\s{2,}[\*\-]\s+(.*$)/gim,
    '<div class="flex items-start gap-2 my-1 ml-4"><span class="h-1.5 w-1.5 rounded-full bg-primary/60 shrink-0 mt-1.5"></span><div class="leading-relaxed text-xs text-text-secondary">$1</div></div>',
  )

  // 10. Viñetas estándar: - Item o * Item
  html = html.replace(
    /^\s*[\*\-]\s+(.*$)/gim,
    '<div class="flex items-start gap-2 my-1"><span class="h-1.5 w-1.5 rounded-full bg-primary shrink-0 mt-1.5"></span><div class="leading-relaxed text-xs text-text-primary">$1</div></div>',
  )

  // 11. Negrita e Itálica (sin cruzar saltos de línea para evitar corrupción de bloques)
  html = html.replace(/\*\*([^\n]+?)\*\*/gim, '<strong class="font-semibold text-text-primary">$1</strong>')
  html = html.replace(/\*([^\*\n]+)\*/gim, '<em class="italic text-text-secondary">$1</em>')

  // 12. Código en línea: `código`
  html = html.replace(/`([^`\n]+)`/gim, '<code class="rounded bg-bg-app px-1.5 py-0.5 font-mono text-[11px] text-accent border border-border-default break-words [overflow-wrap:anywhere] max-w-full inline-block align-baseline">$1</code>')

  // 13. Párrafos estructurados (\n\n) y saltos de línea suaves (\n)
  const renderedLines = html.split('\n')
  const formattedLines: string[] = []
  for (let idx = 0; idx < renderedLines.length; idx++) {
    const cur = renderedLines[idx]
    const next = idx + 1 < renderedLines.length ? renderedLines[idx + 1] : undefined

    if (!cur.trim()) {
      formattedLines.push('<div class="h-2"></div>')
      continue
    }

    const isBlockTag =
      cur.startsWith('<h1') ||
      cur.startsWith('<h2') ||
      cur.startsWith('<h3') ||
      cur.startsWith('<h4') ||
      cur.startsWith('<h5') ||
      cur.startsWith('<h6') ||
      cur.startsWith('<div class="flex') ||
      cur.startsWith('<div class="h-2') ||
      cur.startsWith('<blockquote') ||
      cur.startsWith('<hr') ||
      cur.includes('___LOCALLOOP_TABLE_') ||
      cur.includes('___LOCALLOOP_CODE_BLOCK_')

    const nextIsBlock =
      next === undefined ||
      !next.trim() ||
      next.startsWith('<h1') ||
      next.startsWith('<h2') ||
      next.startsWith('<h3') ||
      next.startsWith('<h4') ||
      next.startsWith('<h5') ||
      next.startsWith('<h6') ||
      next.startsWith('<div') ||
      next.startsWith('<blockquote') ||
      next.startsWith('<hr') ||
      next.includes('___LOCALLOOP_TABLE_') ||
      next.includes('___LOCALLOOP_CODE_BLOCK_')

    if (!isBlockTag && !nextIsBlock) {
      formattedLines.push(cur + '<br />')
    } else {
      formattedLines.push(cur)
    }
  }

  html = formattedLines.join('\n')

  // Limpiar espaciadores duplicados
  html = html.replace(/(?:<div class="h-2"><\/div>\s*){2,}/g, '<div class="h-2"></div>')

  // 14. Re-insertar tablas (procesando inline markdown, <br> y badges de PASS/FAIL dentro de celdas)
  html = html.replace(/___LOCALLOOP_TABLE_(\d+)___/g, (_m, id) => {
    let tbl = tables[Number(id)] || ''
    tbl = tbl.replace(/&lt;br\s*\/?&gt;/gi, '<br />')
    tbl = tbl.replace(/\*\*([^\n]+?)\*\*/gim, '<strong class="font-semibold text-text-primary">$1</strong>')
    tbl = tbl.replace(/\*([^\*\n]+)\*/gim, '<em class="italic text-text-secondary">$1</em>')
    tbl = tbl.replace(/`([^`\n]+)`/gim, '<code class="rounded bg-bg-app px-1.5 py-0.5 font-mono text-[11px] text-accent border border-border-default break-words [overflow-wrap:anywhere] max-w-full">$1</code>')
    tbl = tbl.replace(/✅\s*PASS\b/g, '<span class="inline-flex items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-accent">✅ PASS</span>')
    tbl = tbl.replace(/❌\s*FAIL\b/g, '<span class="inline-flex items-center gap-1 rounded bg-coral/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-coral">❌ FAIL</span>')
    return tbl
  })

  // 15. Re-insertar bloques de código
  html = html.replace(/___LOCALLOOP_CODE_BLOCK_(\d+)___/g, (_m, id) => {
    return codeBlocks[Number(id)] || ''
  })

  // 16. Re-insertar safe spans
  html = html.replace(/___LOCALLOOP_SAFE_SPAN_(\d+)___/g, (_m, id) => {
    return safeSpans[Number(id)] || ''
  })

  return html
}

export function isFormalPhase0DefinitionMessage(content: string): boolean {
  return /definici[oó]n formal de fase 0/i.test(content)
}

/**
 * Filtra mensajes plantilla, deduplica mensajes repetidos del asistente y garantiza que
 * "Definición Formal de Fase 0" del usuario no se pinte duplicada en el detalle de la sesión
 * (conservando la última definición formal enviada, que es la definitiva).
 */
export function filterVisibleSessionMessages(messages: StoredChatMessage[]): StoredChatMessage[] {
  let lastFormalPhase0UserIdx = -1
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (m.role === 'user' && isFormalPhase0DefinitionMessage(m.content)) {
      lastFormalPhase0UserIdx = i
    }
  }

  const seenAssistantContents = new Set<string>()
  const result: StoredChatMessage[] = []
  let lastKeptUserNorm = ''

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    const trimmed = m.content.trim()
    if (!trimmed || trimmed === 'Definición y elaboración de software con SDLC Graph') {
      continue
    }

    const normKey = trimmed.replace(/\s+/g, ' ')

    if (m.role === 'assistant') {
      if (seenAssistantContents.has(normKey)) {
        continue
      }
      seenAssistantContents.add(normKey)
      lastKeptUserNorm = ''
      result.push(m)
      continue
    }

    if (m.role === 'user') {
      if (isFormalPhase0DefinitionMessage(trimmed) && i !== lastFormalPhase0UserIdx) {
        continue
      }
      if (normKey === lastKeptUserNorm) {
        continue
      }
      lastKeptUserNorm = normKey
      result.push(m)
      continue
    }

    lastKeptUserNorm = ''
    result.push(m)
  }

  return result
}

export function formatUserMessageForDisplay(content: string): string {
  const trimmed = content.trim()
  if (trimmed === PHASE1_DIRECT_APPROVAL_MARKER) {
    return 'Aprobación formal de Fase 1: confirmo que la planificación de proyectos, módulos, componentes, relaciones y orden lógico es coherente y completa.'
  }
  const cleaned = trimmed
    .replace(PHASE1_DIRECT_APPROVAL_MARKER, '')
    .replace(TETHER_CONNECTED_RETRY_MARKER, '')
    .trim()
  return cleaned || trimmed
}

export function renderMessageItem(msg: StoredChatMessage): string {
  if (msg.role === 'user') {
    const displayContent = formatUserMessageForDisplay(msg.content)
    return `
      <div data-message-role="user" data-message-content="${escapeHtmlAttr(msg.content)}" class="ml-auto max-w-3xl w-full rounded-2xl rounded-tr-sm border border-primary/30 bg-primary/[0.06] dark:bg-primary/[0.12] p-5 text-xs text-text-primary shadow-sm space-y-3 transition-all">
        <div class="flex items-center justify-between border-b border-primary/20 pb-2 text-[11px]">
          <div class="flex items-center gap-1.5 font-bold text-primary">
            ${heroIcon('sparkles', 'h-3.5 w-3.5 text-primary')}
            <span>Tú (Usuario)</span>
          </div>
          <span class="rounded bg-primary/15 border border-primary/25 px-2 py-0.5 font-mono text-[10px] font-semibold text-primary">
            Prompt / Definición
          </span>
        </div>
        <div class="leading-relaxed space-y-2 text-text-primary">
          ${renderFormattedMarkdown(displayContent)}
        </div>
      </div>
    `
  }

  if (msg.role === 'tool') {
    return `
      <div data-message-role="tool" data-message-content="${escapeHtmlAttr(msg.content)}" class="max-w-3xl w-full rounded-xl border border-border-default bg-bg-app/80 px-4 py-3 font-mono text-[11px] text-text-secondary">
        <div class="flex items-center gap-2 text-accent">
          ${heroIcon('wrench-screwdriver', 'h-3.5 w-3.5')}
          <span class="font-semibold">${escapeHtml(msg.toolName ?? 'tool')}</span>
        </div>
        <pre class="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-[10px] text-text-muted">${escapeHtml(msg.content)}</pre>
      </div>
    `
  }

  const tokenPill = msg.tokenUsage
    ? `
      <div class="flex items-center gap-1.5 rounded-lg bg-bg-app border border-border-default px-2.5 py-1 text-[10px] font-mono text-text-secondary">
        <span class="text-text-muted">Tokens:</span>
        <span title="Tokens de Contexto / Entrada">Contexto: <strong class="text-text-primary">${msg.tokenUsage.promptTokens.toLocaleString()}</strong></span>
        <span class="text-border-default">|</span>
        <span title="Tokens Generados / Salida">Salida: <strong class="text-text-primary">${msg.tokenUsage.completionTokens.toLocaleString()}</strong></span>
      </div>
    `
    : ''

  const phaseTag = msg.phaseName
    ? `<span class="rounded bg-primary/15 border border-primary/30 px-2 py-0.5 text-[10px] font-mono font-semibold text-primary">${escapeHtml(msg.phaseName)}</span>`
    : ''

  return `
    <div data-message-role="assistant" data-message-content="${escapeHtmlAttr(msg.content)}" class="max-w-3xl w-full rounded-2xl border border-border-default bg-bg-card p-6 text-xs text-text-primary shadow-sm space-y-3">
      <div class="flex items-center justify-between border-b border-border-default pb-2.5 text-[11px]">
        <div class="flex items-center gap-2">
          <div class="flex items-center gap-1.5 font-bold text-primary">
            ${heroIcon('sparkles', 'h-3.5 w-3.5 text-primary')}
            <span>LocalLoop (SDLC Agent)</span>
          </div>
          ${phaseTag}
        </div>
        ${tokenPill}
      </div>
      ${msg.thought && getLlmConfig().renderThinking
      ? `
            <details class="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-[11px] text-text-secondary">
              <summary class="cursor-pointer font-semibold text-primary select-none">Razonamiento del Agente (&lt;think&gt;)</summary>
              <pre class="mt-2 whitespace-pre-wrap font-mono text-[10px] text-text-muted">${escapeHtml(msg.thought)}</pre>
            </details>
          `
      : ''
    }
      <div class="leading-relaxed space-y-2 text-text-secondary">${renderFormattedMarkdown(msg.content)}</div>
    </div>
  `
}

export type PhaseLifecycleStatus = 'completed' | 'active' | 'waiting' | 'pending'

export interface SdlcPhaseItem {
  id: number
  label: string
  sublabel: string
  status: PhaseLifecycleStatus
}

export function phaseToNumber(phase?: SdlcPhase | string): number {
  if (!phase) return -1
  if (phase === 'COMPLETED') return 7
  if (phase.startsWith('0_')) return 0
  if (phase.startsWith('1_')) return 1
  if (phase.startsWith('2_')) return 2
  if (phase.startsWith('3_')) return 3
  if (phase.startsWith('4_')) return 4
  if (phase.startsWith('5_')) return 5
  if (phase.startsWith('6_')) return 6
  return -1
}

export function computeSdlcPhasesState(params: {
  sessionStatus: SessionStatusType
  currentPhase?: SdlcPhase | string
  turnsUsed: number
  messages: StoredChatMessage[]
  running: boolean
  isThinking?: boolean
  thinkingPhase?: string
  thinkingThought?: string
  liveStreamPhase?: string
  hasUnimplementedComponents?: boolean
}): SdlcPhaseItem[] {
  const {
    sessionStatus,
    currentPhase,
    turnsUsed,
    messages,
    running,
    liveStreamPhase,
    hasUnimplementedComponents,
  } = params

  const allText = messages.map((m) => m.content).join('\n')
  const assistantText = messages
    .filter((m) => m.role !== 'user')
    .map((m) => m.content)
    .join('\n')
  const lastMsg = messages[messages.length - 1]?.content ?? ''

  const explicitPhaseNum = phaseToNumber(currentPhase)

  // Detección acumulada a partir de encabezados explícitos en los mensajes del asistente
  const msgHasP6 =
    assistantText.includes('### 🏁 Fase 5 & 6') ||
    assistantText.includes('Fase 5 & 6: Cierre') ||
    assistantText.includes('Informe de Entrega Final') ||
    assistantText.includes('Ciclo de Desarrollo LocalLoop - Fase 6 Finalizada') ||
    assistantText.includes('Ciclo de desarrollo completado con éxito')

  const msgHasP5 =
    msgHasP6 ||
    assistantText.includes('### 🔄 Fase 5') ||
    assistantText.includes('Fase 5: Bucle de Resiliencia')

  const msgHasP4 =
    msgHasP5 ||
    assistantText.includes('### 🧪 Fase 4') ||
    assistantText.includes('### ⚖️ Fase 4') ||
    assistantText.includes('Fase 4: Pruebas Automatizadas de Integración E2E') ||
    assistantText.includes('Fase 4: Solicitud de Aprobación Formal de Negocio')

  const msgHasP3 =
    msgHasP4 ||
    assistantText.includes('### 🔨 Fase 3') ||
    assistantText.includes('### 🛠️ Fase 3: Asistencia Requerida en Verificación Unitaria') ||
    assistantText.includes('### Informe de Verificación Unitaria') ||
    assistantText.includes('Fase 3: Construcción & Pruebas Unitarias')

  const msgHasP2 =
    msgHasP3 ||
    assistantText.includes('### 📐 Fase 2') ||
    assistantText.includes('Fase 2: Diseño Técnico & Gatekeeper') ||
    assistantText.includes('Fase 2: Dictamen Gatekeeper')

  const msgHasP1 =
    msgHasP2 ||
    assistantText.includes('### 📋 Fase 1') ||
    assistantText.includes('### 🛠️ Fase 1') ||
    assistantText.includes('### ✅ Fase 1') ||
    assistantText.includes('Fase 1: Planificación') ||
    assistantText.includes('Fase 1: Aprobación Formal') ||
    assistantText.includes('Fase 1: Evaluación de Requerimientos') ||
    assistantText.includes('Fase 1: Alineamiento') ||
    assistantText.includes('Fase 1: Marco de Referencia')

  const msgHasP0 =
    msgHasP1 ||
    allText.includes('Definición Formal de Fase 0') ||
    assistantText.includes('Fase 0: Descubrimiento') ||
    turnsUsed >= 1

  const isCompleted =
    !hasUnimplementedComponents &&
    (sessionStatus === SessionStatus.COMPLETED ||
      currentPhase === 'COMPLETED' ||
      (!running &&
        sessionStatus !== SessionStatus.WAITING_APPROVAL &&
        explicitPhaseNum < 0 &&
        msgHasP6))

  // 1. Si la sesión ha finalizado completamente (Fase 6 concluida)
  if (isCompleted) {
    return [
      { id: 0, label: '0. Descubrimiento', sublabel: 'HITL 1', status: 'completed' },
      { id: 1, label: '1. Estrategia & Plan', sublabel: 'DAG / HITL', status: 'completed' },
      { id: 2, label: '2. Implementación', sublabel: 'Sub-Agentes', status: 'completed' },
      { id: 3, label: '3. QA & Builder', sublabel: 'Build + Unit', status: 'completed' },
      { id: 4, label: '4. Evaluación & E2E', sublabel: 'HITL', status: 'completed' },
      { id: 5, label: '5. RCA & Fix', sublabel: 'Resolución', status: 'completed' },
      { id: 6, label: '6. Cierre & Docs', sublabel: 'doc/ y src/', status: 'completed' },
    ]
  }

  // 2. Identificación de la fase activa solo a partir del identificador explícito de fase en curso (nunca del texto libre de <think>)
  const streamPhaseIndicator = (liveStreamPhase || '').trim().toLowerCase()
  let livePhaseNumber = phaseToNumber(liveStreamPhase)
  if (running && livePhaseNumber < 0 && streamPhaseIndicator) {
    if (
      streamPhaseIndicator.startsWith('fase 6') ||
      streamPhaseIndicator.startsWith('fase 5 & 6') ||
      streamPhaseIndicator.includes('fase 5 & 6:')
    ) {
      livePhaseNumber = 6
    } else if (streamPhaseIndicator.startsWith('fase 5') || streamPhaseIndicator.includes('fase 5:')) {
      livePhaseNumber = 5
    } else if (streamPhaseIndicator.startsWith('fase 4') || streamPhaseIndicator.includes('fase 4:')) {
      livePhaseNumber = 4
    } else if (streamPhaseIndicator.startsWith('fase 3') || streamPhaseIndicator.includes('fase 3:')) {
      livePhaseNumber = 3
    } else if (
      streamPhaseIndicator.startsWith('fase 2') ||
      streamPhaseIndicator.includes('fase 2:') ||
      streamPhaseIndicator.includes('fase 2.1:')
    ) {
      livePhaseNumber = 2
    } else if (streamPhaseIndicator.startsWith('fase 1') || streamPhaseIndicator.includes('fase 1:')) {
      livePhaseNumber = 1
    } else if (streamPhaseIndicator.startsWith('fase 0') || streamPhaseIndicator.includes('fase 0:')) {
      livePhaseNumber = 0
    }
  }

  // Determinar la fase activa de forma determinista y sincronizada con el estado del grafo
  let activePhase = explicitPhaseNum >= 0 && explicitPhaseNum <= 6 ? explicitPhaseNum : -1
  if (running && livePhaseNumber >= 0) {
    activePhase = livePhaseNumber
  }
  if (activePhase < 0) {
    if (msgHasP6) activePhase = 6
    else if (msgHasP5) activePhase = 5
    else if (msgHasP4) activePhase = 4
    else if (msgHasP3) activePhase = 3
    else if (msgHasP2) activePhase = 2
    else if (msgHasP1) activePhase = 1
    else if (msgHasP0) activePhase = 0
    else activePhase = 0
  }

  // 3. Evaluar estados Human-in-the-Loop (WAITING_APPROVAL) en Fase 0, Fase 1 y Fase 4
  const isPhase4Waiting =
    !running &&
    sessionStatus === SessionStatus.WAITING_APPROVAL &&
    (activePhase === 4 ||
      (explicitPhaseNum < 0 &&
        (msgHasP4 ||
          lastMsg.includes('Fase 4: Solicitud de Aprobación Formal') ||
          lastMsg.includes('Aprobación Formal de Negocio'))))

  const isPhase1_5WaitingStep =
    !running &&
    !isPhase4Waiting &&
    sessionStatus === SessionStatus.WAITING_APPROVAL &&
    currentPhase === '1_5_PROJECT_SCAFFOLDING'

  const isPhase1Waiting =
    !running &&
    !isPhase4Waiting &&
    !isPhase1_5WaitingStep &&
    sessionStatus === SessionStatus.WAITING_APPROVAL &&
    (activePhase === 1 ||
      (explicitPhaseNum < 0 &&
        (lastMsg.includes('Pausa de Fase 1') ||
          lastMsg.includes('Iteración con el Usuario (Fase 1') ||
          lastMsg.includes('Marco de Referencia del Desarrollo'))))

  const isPhase3Waiting =
    !running &&
    !isPhase4Waiting &&
    !isPhase1Waiting &&
    sessionStatus === SessionStatus.WAITING_APPROVAL &&
    (activePhase === 3 ||
      isPhase1_5WaitingStep ||
      lastMsg.includes('Asistencia Requerida en Verificación Unitaria') ||
      lastMsg.includes('Tether MCP Aún No Detectado'))

  const isPhase0Waiting =
    !running &&
    !isPhase4Waiting &&
    !isPhase3Waiting &&
    !isPhase1Waiting &&
    ((sessionStatus === SessionStatus.WAITING_APPROVAL && activePhase === 0) ||
      (turnsUsed === 0 && (lastMsg.includes('Fase 0') || messages.length <= 1)))

  if (isPhase0Waiting) activePhase = 0
  else if (isPhase1Waiting) activePhase = 1
  else if (isPhase3Waiting) activePhase = 3
  else if (isPhase4Waiting) activePhase = 4

  const phases: SdlcPhaseItem[] = [
    { id: 0, label: '0. Descubrimiento', sublabel: 'HITL 1', status: 'pending' },
    { id: 1, label: '1. Estrategia & Plan', sublabel: 'DAG / HITL', status: 'pending' },
    { id: 2, label: '2. Implementación', sublabel: 'Sub-Agentes', status: 'pending' },
    { id: 3, label: '3. QA & Builder', sublabel: 'Build + Unit', status: 'pending' },
    { id: 4, label: '4. Evaluación & E2E', sublabel: 'HITL', status: 'pending' },
    { id: 5, label: '5. RCA & Fix', sublabel: 'Resolución', status: 'pending' },
    { id: 6, label: '6. Cierre & Docs', sublabel: 'doc/ y src/', status: 'completed' === (currentPhase as string) ? 'completed' : 'pending' },
  ]

  for (let i = 0; i <= 6; i++) {
    const hasPriorEvidence =
      (i === 0 && msgHasP0) ||
      (i === 1 && msgHasP1) ||
      (i === 2 && msgHasP2) ||
      (i === 3 && msgHasP3) ||
      (i === 4 && msgHasP4) ||
      (i === 5 && msgHasP5) ||
      (i === 6 && msgHasP6)

    if (hasUnimplementedComponents && i >= 2) {
      if (i === 2) {
        phases[i].status = running ? 'active' : 'pending'
      } else if (i === 5 && activePhase === 5 && running) {
        phases[i].status = 'active'
      } else {
        phases[i].status = 'pending'
      }
      continue
    }

    if (i === activePhase) {
      if (i === 0 && isPhase0Waiting) {
        phases[i].status = 'waiting'
      } else if (i === 1 && isPhase1Waiting) {
        phases[i].status = 'waiting'
      } else if (i === 3 && isPhase3Waiting) {
        phases[i].status = 'waiting'
      } else if (i === 4 && isPhase4Waiting) {
        phases[i].status = 'waiting'
      } else if (running) {
        phases[i].status = 'active'
      } else {
        phases[i].status = hasPriorEvidence ? 'completed' : 'pending'
      }
    } else if (i < activePhase || hasPriorEvidence) {
      phases[i].status = 'completed'
    } else {
      phases[i].status = 'pending'
    }
  }

  return phases
}

export function renderLifecycleStepperHtml(phases: SdlcPhaseItem[]): string {
  return phases
    .map((p, idx) => {
      let badgeStyle = ''
      let icon = ''
      switch (p.status) {
        case 'completed':
          badgeStyle =
            'border-emerald-500/50 bg-emerald-500/10 text-emerald-400 font-semibold shadow-sm'
          icon = heroIcon('check', 'h-3.5 w-3.5 text-emerald-400 shrink-0 inline-block mr-1')
          break
        case 'active':
          badgeStyle =
            'border-2 border-primary bg-primary/20 text-primary font-bold shadow-md shadow-primary/25 animate-pulse'
          icon =
            '<span class="inline-block h-2 w-2 rounded-full bg-primary animate-ping mr-1.5 shrink-0"></span>'
          break
        case 'waiting':
          badgeStyle =
            'border-2 border-amber-500 bg-amber-500/20 text-amber-300 font-bold shadow-md shadow-amber-500/30 animate-pulse'
          icon = heroIcon('exclamation-triangle', 'h-3.5 w-3.5 text-amber-300 shrink-0 inline-block mr-1')
          break
        case 'pending':
        default:
          badgeStyle = 'border-border-default/60 bg-bg-card/40 text-text-muted/60'
          icon = '<span class="inline-block h-1.5 w-1.5 rounded-full bg-text-muted/30 mr-1.5 shrink-0"></span>'
          break
      }

      const arrow =
        idx < phases.length - 1
          ? `<span class="shrink-0 text-xs ${p.status === 'completed'
            ? 'text-emerald-500/80 font-bold'
            : p.status === 'active'
              ? 'text-primary font-bold'
              : 'text-text-muted/30'
          }">→</span>`
          : ''

      return `
        <div class="flex items-center gap-2 shrink-0">
          <div class="inline-flex items-center rounded-lg border px-2.5 py-1 text-[11px] transition-all duration-300 ${badgeStyle}" title="${p.sublabel}">
            ${icon}
            <span class="whitespace-nowrap">${p.label}</span>
          </div>
          ${arrow}
        </div>
      `
    })
    .join('')
}

export function updateHeaderStatusInDom(root: HTMLElement, status: SessionStatusType): void {
  const statusStr = String(status)
  const statusBadge = root.querySelector<HTMLElement>('[data-session-status]')
  if (statusBadge && statusBadge.dataset.sessionStatus !== statusStr) {
    statusBadge.dataset.sessionStatus = statusStr
    statusBadge.className = `rounded-md px-2.5 py-0.5 text-[11px] font-semibold ${statusClass(status)}`
    statusBadge.textContent = translateStatus(status)
  }
  const stepper = root.querySelector<HTMLElement>('#sdlc-lifecycle-stepper')
  if (stepper && stepper.dataset.sessionStatus !== statusStr) {
    stepper.dataset.sessionStatus = statusStr
  }
}

export function updateLifecycleStepperInDom(
  root: HTMLElement,
  sessionId: number,
  livePhase?: string,
  sdlcPhase?: SdlcPhase | string,
): void {
  const container = root.querySelector<HTMLElement>('#sdlc-lifecycle-stepper')
  if (!container) return

  const running = isSessionRunning(sessionId)
  const thinkingState = getSessionThinkingState(sessionId)

  const messageNodes = root.querySelectorAll<HTMLElement>('[data-message-role]')
  const messageTexts: StoredChatMessage[] = Array.from(messageNodes).map((node) => ({
    role: (node.dataset.messageRole as any) || 'assistant',
    content: node.dataset.messageContent || node.textContent || '',
    sessionId,
    createdAt: new Date().toISOString(),
  }))

  const statusBadge = root.querySelector<HTMLElement>('[data-session-status]')
  const rawStatus = statusBadge?.dataset.sessionStatus || container.dataset.sessionStatus
  const storedStatus = rawStatus !== undefined && rawStatus !== '' ? (Number(rawStatus) as SessionStatusType) : undefined

  let sessionStatus: SessionStatusType = SessionStatus.IDLE
  if (running) {
    sessionStatus = SessionStatus.RUNNING
    if (statusBadge && statusBadge.dataset.sessionStatus !== String(SessionStatus.RUNNING)) {
      statusBadge.dataset.sessionStatus = String(SessionStatus.RUNNING)
      statusBadge.className = `rounded-md px-2.5 py-0.5 text-[11px] font-semibold ${statusClass(SessionStatus.RUNNING)}`
      statusBadge.textContent = translateStatus(SessionStatus.RUNNING)
    }
  } else if (storedStatus === SessionStatus.COMPLETED) {
    sessionStatus = SessionStatus.COMPLETED
  } else if (storedStatus === SessionStatus.WAITING_APPROVAL) {
    sessionStatus = SessionStatus.WAITING_APPROVAL
  } else if (storedStatus !== undefined) {
    sessionStatus = storedStatus
  }

  const currentPhase =
    (sdlcPhase as SdlcPhase) ||
    (thinkingState?.sdlcPhase as SdlcPhase) ||
    (container.dataset.currentPhase as SdlcPhase) ||
    undefined

  if (currentPhase) {
    container.dataset.currentPhase = currentPhase
  }
  if (storedStatus !== undefined) {
    container.dataset.sessionStatus = String(storedStatus)
  }

  const phases = computeSdlcPhasesState({
    sessionStatus,
    currentPhase,
    turnsUsed: messageTexts.length,
    messages: messageTexts,
    running,
    isThinking: Boolean(thinkingState?.isThinking),
    thinkingPhase: thinkingState?.phase,
    thinkingThought: thinkingState?.thought,
    liveStreamPhase: livePhase,
  })

  const nextStepperHtml = renderLifecycleStepperHtml(phases)
  if (container.innerHTML !== nextStepperHtml) {
    container.innerHTML = nextStepperHtml
  }
}

interface QueuedChunk {
  sessionId: number
  contentSoFar: string
  delta: string
  thought?: string
  phase?: string
  sdlcPhase?: string
  tokenUsage?: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }
  isFinal?: boolean
  receivedAt: number
}

/**
 * Normaliza la clave lógica de una fase en streaming para evitar que variaciones cosméticas
 * entre `streamLlmPhase` (p. ej. sufijo `[Skill: ...]`, guiones o paréntesis alrededor del componente)
 * y `emitSDLCProgress` (p. ej. sufijo `— Ajuste Requerido` / `— HITL`) sellen y dupliquen
 * la misma tarjeta en pantalla.
 */
export function normalizeStreamingPhaseKey(phase?: string, sdlcPhase?: string): string {
  const raw = (phase || sdlcPhase || '').trim()
  if (!raw) return ''
  return raw
    .replace(/(?:\s*[—–-]\s*)?\[Skill:[^\]]*\]/gi, '')
    .replace(/\s*[—–-]\s*(?:ajuste requerido|hitl|completado|aprobado|rechazado)\s*$/gi, '')
    .replace(/[()—–]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * Acumulador en memoria de respuestas en streaming que evita todo pintado intermedio:
 * los chunks parciales solo se retienen en memoria y el DOM se actualiza una única vez
 * cuando la fase/streaming finaliza (`isFinal: true` o al invocar `stop()`/`flush()`).
 */
export class StreamingQueueBatcher {
  private latestChunk: QueuedChunk | null = null
  private root: HTMLElement | null = null
  private sessionId = 0
  private isDirty = false
  private currentPhaseKey = ''
  private lastRenderedCard: HTMLElement | null = null

  start(sessionId: number, root: HTMLElement) {
    const isSameSession = this.sessionId === sessionId
    const pendingChunk = isSameSession && this.isDirty ? this.latestChunk : null
    this.sessionId = sessionId
    this.root = root
    this.latestChunk = pendingChunk
    this.isDirty = Boolean(pendingChunk)
    this.lastRenderedCard = null
    if (!isSameSession) {
      this.currentPhaseKey = ''
    }
  }

  enqueue(chunk: AgentStreamChunkEvent) {
    if (chunk.sessionId !== this.sessionId) return
    this.latestChunk = {
      ...chunk,
      receivedAt: Date.now(),
    }
    this.isDirty = true

    // Solo pintar en pantalla cuando la respuesta/fase ha finalizado por completo.
    // Los mensajes intermedios únicamente se acumulan en memoria.
    if (chunk.isFinal) {
      this.flush()
    }
  }

  flush() {
    if (!this.isDirty || !this.latestChunk || !this.root) return
    const chunk = this.latestChunk
    this.latestChunk = null
    this.isDirty = false
    this.applyCompletedDomUpdate(chunk)
  }

  private hasVisibleChunkContent(chunk: QueuedChunk, renderThinking: boolean): boolean {
    if (chunk.contentSoFar && chunk.contentSoFar.trim().length > 0) {
      return true
    }
    if (renderThinking && chunk.thought && chunk.thought.trim().length > 0) {
      return true
    }
    return false
  }

  private applyCompletedDomUpdate(chunk: QueuedChunk) {
    if (!this.root) return
    const scrollContainer = this.root.querySelector<HTMLElement>('#chat-messages-scroll')
    if (!scrollContainer) return

    const config = getLlmConfig()
    if (!this.hasVisibleChunkContent(chunk, config.renderThinking)) {
      if (chunk.phase || chunk.sdlcPhase) {
        updateLifecycleStepperInDom(this.root, this.sessionId, chunk.phase, chunk.sdlcPhase)
      }
      return
    }

    const newPhaseKey = normalizeStreamingPhaseKey(chunk.phase, chunk.sdlcPhase)
    const sealedCards = scrollContainer.querySelectorAll<HTMLElement>('[data-sealed-phase="true"]')
    const canReuseLastCard =
      Boolean(this.lastRenderedCard) &&
      Boolean(newPhaseKey) &&
      this.currentPhaseKey === newPhaseKey &&
      Array.from(sealedCards).includes(this.lastRenderedCard!)

    let card = canReuseLastCard ? this.lastRenderedCard! : null
    if (!card) {
      card = document.createElement('div')
      card.setAttribute('data-sealed-phase', 'true')
      card.setAttribute('data-message-role', 'assistant')
      card.className =
        'max-w-3xl w-full rounded-2xl border border-border-default bg-bg-card p-6 text-xs text-text-primary shadow-sm space-y-3 transition-all'
      const thinkingPill = scrollContainer.querySelector(`[data-thinking-pill="${this.sessionId}"]`)
      if (thinkingPill) {
        scrollContainer.insertBefore(card, thinkingPill)
      } else {
        scrollContainer.appendChild(card)
      }
    }

    if (newPhaseKey) {
      this.currentPhaseKey = newPhaseKey
      card.setAttribute('data-phase-key', newPhaseKey)
    }
    card.setAttribute('data-message-content', chunk.contentSoFar || '')

    const phaseTitle = chunk.phase ? escapeHtml(chunk.phase) : 'LocalLoop (SDLC Agent)'
    const tokensPillHtml = chunk.tokenUsage
      ? `<span id="stream-tokens-pill" class="rounded bg-bg-app border border-border-default px-2 py-0.5 text-[10px] font-mono text-text-muted">Contexto: <strong class="text-text-primary">${chunk.tokenUsage.promptTokens.toLocaleString()}</strong> | Salida: <strong class="text-text-primary">${chunk.tokenUsage.completionTokens.toLocaleString()}</strong></span>`
      : ''
    const thoughtHtml =
      config.renderThinking && chunk.thought && chunk.thought.trim()
        ? `
        <details id="stream-thought-box" class="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-[11px] text-text-secondary">
          <summary class="cursor-pointer font-semibold text-primary select-none">Razonamiento del Agente (&lt;think&gt;)</summary>
          <pre class="mt-2 font-mono text-[10px] text-text-muted whitespace-pre-wrap">${escapeHtml(chunk.thought)}</pre>
        </details>`
        : ''
    const renderedContent =
      chunk.contentSoFar && chunk.contentSoFar.trim().length > 0
        ? renderFormattedMarkdown(chunk.contentSoFar)
        : ''

    card.innerHTML = `
      <div class="flex items-center justify-between border-b border-border-default pb-2.5">
        <div class="flex items-center gap-2">
          <span id="stream-phase-title" class="font-display text-xs font-bold text-primary">${phaseTitle}</span>
        </div>
        <div class="flex items-center gap-2">
          ${tokensPillHtml}
          <span id="stream-status-badge" class="rounded bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-400">Completado</span>
        </div>
      </div>
      ${thoughtHtml}
      <div id="stream-content-box" class="leading-relaxed space-y-2 text-text-secondary">${renderedContent}</div>
    `

    this.lastRenderedCard = card

    if (card.querySelector('.mermaid:not([data-processed="true"])')) {
      void renderMermaidInDom(card)
    }

    // Scroll suave solo si el usuario no ha subido intencionalmente
    const isNearBottom =
      scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight < 180
    if (isNearBottom) {
      scrollContainer.scrollTop = scrollContainer.scrollHeight
    }

    if (chunk.phase || chunk.sdlcPhase) {
      updateLifecycleStepperInDom(this.root, this.sessionId, chunk.phase, chunk.sdlcPhase)
    }
  }

  stop() {
    if (this.isDirty && this.latestChunk && this.root) {
      this.flush()
    }
    if (this.root && this.root.querySelector('.mermaid:not([data-processed="true"])')) {
      void renderMermaidInDom(this.root)
    }
    this.latestChunk = null
    this.isDirty = false
    this.currentPhaseKey = ''
    this.lastRenderedCard = null
  }
}

export async function renderWorkspaceScreen(
  root: HTMLElement,
  sessionId: number,
  rerender?: () => void,
): Promise<void> {
  if (workspaceRenderInFlight) {
    workspaceRenderPending = { root, sessionId, rerender }
    return
  }
  workspaceRenderInFlight = true
  try {
    await renderWorkspaceScreenImpl(root, sessionId, rerender)
  } finally {
    workspaceRenderInFlight = false
    if (workspaceRenderPending) {
      const next = workspaceRenderPending
      workspaceRenderPending = null
      void renderWorkspaceScreen(next.root, next.sessionId, next.rerender)
    }
  }
}

async function renderWorkspaceScreenImpl(
  root: HTMLElement,
  sessionId: number,
  rerender?: () => void,
): Promise<void> {
  // Capturar posición de scroll y presencia de pastilla viva antes de repintar el DOM
  const prevScrollEl = root.querySelector<HTMLElement>('#chat-messages-scroll')
  const prevScrollTop = prevScrollEl ? prevScrollEl.scrollTop : 0
  const hadLiveBubble = Boolean(
    root.querySelector(`#live-streaming-bubble-${sessionId}`) ||
    root.querySelector('[data-sealed-phase="true"]'),
  )
  const wasNearBottom = prevScrollEl
    ? prevScrollEl.scrollHeight - prevScrollEl.scrollTop - prevScrollEl.clientHeight < 240
    : true

  await restoreSavedWorkspaceDirectory()

  const [session, messages, files] = await Promise.all([
    getSessionById(sessionId),
    listSessionMessages(sessionId),
    listWorkspaceFiles(),
  ])

  const i18n = t()
  if (!session) {
    window.location.hash = '#/sessions'
    return
  }

  // Restaurar automáticamente la definición de negocio si fue previamente guardada
  if (session.phase0Data) {
    restoreP0StateFromData(session.phase0Data)
  }

  if (session.workspacePath && isAbsoluteOsPath(session.workspacePath)) {
    setActiveWorkspacePath(session.workspacePath)
    syncWorkerEnvironment()
  } else if (!session.workspacePath && getActiveWorkspacePath()) {
    session.workspacePath = getActiveWorkspacePath()
    await updateSessionMetrics(sessionId, { workspacePath: session.workspacePath })
    syncWorkerEnvironment()
  }
  const activeFsPath = session.workspacePath || getActiveWorkspacePath()

  const handle = getWorkspaceDirectoryHandle()
  const config = getLlmConfig()
  const isVisionAvailable = isVisionSupported(config)
  const running = isSessionRunning(sessionId)
  const thinkingState = getSessionThinkingState(sessionId)
  const isInterruptedMidRun = !running && session.status === SessionStatus.RUNNING
  const effectiveStatus: SessionStatusType = running
    ? SessionStatus.RUNNING
    : isInterruptedMidRun
      ? SessionStatus.IDLE
      : session.status

  let timelineUiState = timelineUiStateBySession.get(sessionId)
  if (!timelineUiState) {
    timelineUiState = createDefaultTimelineUiState()
    timelineUiStateBySession.set(sessionId, timelineUiState)
  }
  const timelineModel = await import('../worker/session-runner')
    .then(({ getLiveSdlcTimelineForThread }) =>
      getLiveSdlcTimelineForThread(session.threadId, {
        fallbackPhase: session.currentPhase,
        phase0Data: session.phase0Data,
        sessionCreatedAt: session.createdAt,
      }),
    )
    .catch(() => null)
  const effectiveCurrentPhase = timelineModel?.currentPhase || session.currentPhase
  const hasUnimplementedComponents = Boolean(
    timelineModel &&
      timelineModel.summary.componentsTotal > 0 &&
      timelineModel.summary.componentsVerified < timelineModel.summary.componentsTotal,
  )

  // Filtrar mensajes plantilla y deduplicar mensajes repetidos (asistente y Definición Formal de Fase 0)
  const visibleMessages = filterVisibleSessionMessages(messages)

  // Identificar si estamos en una fase Human-in-the-Loop sincronizado con session.currentPhase
  const lastMessage = messages[messages.length - 1]?.content ?? ''
  const pendingManualHitl = timelineModel?.pendingManualResolutionHitl ?? null
  const isManualResolutionHitlWaiting =
    !running &&
    !isInterruptedMidRun &&
    effectiveStatus !== SessionStatus.ERROR &&
    !hasUnimplementedComponents &&
    Boolean(pendingManualHitl)

  const isPhase4Waiting =
    !running &&
    !isInterruptedMidRun &&
    !isManualResolutionHitlWaiting &&
    effectiveStatus !== SessionStatus.ERROR &&
    !hasUnimplementedComponents &&
    (effectiveCurrentPhase === '4_E2E_BUSINESS_AUDIT' ||
      (!effectiveCurrentPhase &&
        effectiveStatus === SessionStatus.WAITING_APPROVAL &&
        (lastMessage.includes('Fase 4: Solicitud de Aprobación Formal de Negocio') ||
          lastMessage.includes('Aprobación Formal de Negocio'))))

  const isPhase1_5Waiting =
    !running &&
    !isPhase4Waiting &&
    effectiveStatus !== SessionStatus.ERROR &&
    (effectiveCurrentPhase === '1_5_PROJECT_SCAFFOLDING' ||
      session.currentPhase === '1_5_PROJECT_SCAFFOLDING' ||
      (effectiveStatus === SessionStatus.WAITING_APPROVAL &&
        (lastMessage.includes('Fase 1.5 —') ||
          lastMessage.includes('Fase 1.5: Tether CLI Requerido'))))

  const isPhase1Waiting =
    !running &&
    !isPhase4Waiting &&
    !isPhase1_5Waiting &&
    effectiveStatus !== SessionStatus.ERROR &&
    (session.currentPhase === '1_STRATEGY_AND_PLAN' ||
      (!session.currentPhase &&
        effectiveStatus === SessionStatus.WAITING_APPROVAL &&
        (lastMessage.includes('Iteración con el Usuario (Fase 1') ||
          lastMessage.includes('Pausa de Fase 1') ||
          lastMessage.includes('Fase 1: Planificación') ||
          lastMessage.includes('Marco de Referencia del Desarrollo'))))

  const pendingPhase2BuildHitl = timelineModel?.pendingPhase2BuildHitl ?? null
  const isPhase2BuildHitlWaiting =
    !running &&
    !isPhase4Waiting &&
    !isPhase1_5Waiting &&
    !isPhase1Waiting &&
    effectiveStatus === SessionStatus.WAITING_APPROVAL &&
    Boolean(pendingPhase2BuildHitl)

  const pendingPhase2Hitl = timelineModel?.pendingPhase2GatekeeperHitl ?? null
  const isPhase2GatekeeperWaiting =
    !running &&
    !isPhase4Waiting &&
    !isPhase1_5Waiting &&
    !isPhase1Waiting &&
    !isPhase2BuildHitlWaiting &&
    effectiveStatus === SessionStatus.WAITING_APPROVAL &&
    (Boolean(pendingPhase2Hitl) ||
      (effectiveCurrentPhase === '2_TECHNICAL_DESIGN_GATE' &&
        lastMessage.includes('Decisión Gatekeeper Requerida (HITL)')))

  const isPhase3Waiting =
    !running &&
    !isManualResolutionHitlWaiting &&
    !isPhase4Waiting &&
    !isPhase1Waiting &&
    !isPhase1_5Waiting &&
    !isPhase2BuildHitlWaiting &&
    !isPhase2GatekeeperWaiting &&
    effectiveStatus === SessionStatus.WAITING_APPROVAL &&
    (session.currentPhase === '3_COMPONENT_CONSTRUCTION' ||
      lastMessage.includes('Asistencia Requerida en Verificación Unitaria') ||
      lastMessage.includes('Tether MCP Aún No Detectado'))

  const isAssistedHitlWaiting = isPhase1_5Waiting || isPhase3Waiting
  const isPhase1_5TetherOnly =
    isPhase1_5Waiting && lastMessage.includes('Tether CLI Requerido')

  const latestPhase3AssistMsg =
    [...messages]
      .reverse()
      .find(
        (m) =>
          m.role === 'assistant' &&
          (m.content.includes('Asistencia Requerida en Verificación Unitaria') ||
            m.content.includes('Fase 1.5 —') ||
            m.content.includes('Fase 1.5: Tether CLI Requerido')),
      )?.content ?? lastMessage
  const phase3RequestedCmd =
    latestPhase3AssistMsg.match(/\*\s*\*\*Comando(?:\s+(?:Solicitado|ejecutado|intentado))?(?:\s*\([^)]+\))?:\*\*\s*`([^`]+)`/i)?.[1]?.trim() ||
    latestPhase3AssistMsg.match(/```(?:powershell|bash|cmd|sh|shell)?\s*\n([^\n`]+)/i)?.[1]?.trim() ||
    (isPhase1_5Waiting ? '' : 'npx tsc --noEmit')
  const phase3RequestedCompId =
    latestPhase3AssistMsg
      .match(/\*\s*\*\*Componente en Verificación:\*\*\s*`([^`]+)`/i)?.[1]
      ?.trim() || ''

  const isPhase0Waiting =
    !running &&
    !isPhase4Waiting &&
    !isAssistedHitlWaiting &&
    !isPhase2BuildHitlWaiting &&
    !isPhase2GatekeeperWaiting &&
    !isPhase1Waiting &&
    (effectiveCurrentPhase === '0_DISCOVERY_RIGOR' ||
      (!effectiveCurrentPhase &&
        (lastMessage.includes('Fase 0: Descubrimiento') ||
          messages.length <= 1 ||
          session.title.includes('Nueva sesión'))))

  const canResumeSdlc =
    !running &&
    !isPhase0Waiting &&
    !isPhase1Waiting &&
    !isAssistedHitlWaiting &&
    !isPhase2BuildHitlWaiting &&
    !isPhase2GatekeeperWaiting &&
    !isManualResolutionHitlWaiting &&
    !isPhase4Waiting &&
    messages.length > 0 &&
    (effectiveCurrentPhase !== 'COMPLETED' || hasUnimplementedComponents) &&
    (effectiveStatus === SessionStatus.IDLE ||
      effectiveStatus === SessionStatus.ERROR ||
      isInterruptedMidRun ||
      hasUnimplementedComponents)

  root.innerHTML = `
    <div class="flex h-screen overflow-hidden bg-bg-app text-text-primary">
      ${renderSidebar('sessions')}

      <div class="flex flex-1 flex-col overflow-hidden relative">
        <!-- Barra Superior de Navegación -->
        <header class="flex shrink-0 items-center justify-between border-b border-border-default bg-bg-app/95 px-8 py-3.5 backdrop-blur z-10">
          <div class="flex items-center gap-3.5 min-w-0">
            <a href="#/sessions" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs font-medium text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary">
              ${heroIcon('arrow-left', 'h-3.5 w-3.5')}
              <span>Dashboard</span>
            </a>

            <div class="flex items-center gap-2.5 min-w-0">
              <h1 id="session-title-header" class="truncate font-display text-base font-bold text-text-primary" title="${escapeHtml(session.title)}">
                ${escapeHtml(session.title)}
              </h1>
              <span data-session-status="${effectiveStatus}" class="rounded-md px-2.5 py-0.5 text-[11px] font-semibold ${statusClass(effectiveStatus)}">
                ${translateStatus(effectiveStatus)}
              </span>
              <span class="inline-flex items-center gap-1.5 rounded-md border border-border-default bg-bg-card px-2.5 py-0.5 text-[11px] text-text-secondary" title="${session.workspacePath || 'Ruta física en anfitrión no definida'}">
                ${heroIcon('folder-open', 'h-3.5 w-3.5 text-primary')}
                <span class="font-semibold">${escapeHtml(session.workspaceName || handle?.name || 'Workspace')}</span>
                ${session.workspacePath ? `<span class="font-mono text-text-muted text-[10px]">(${escapeHtml(session.workspacePath)})</span>` : '<span class="text-amber-400 text-[10px] font-bold">⚠️ Sin ruta de anfitrión</span>'}
              </span>
              <span class="rounded-md border border-border-default bg-bg-card px-2.5 py-0.5 font-mono text-[11px] text-text-muted" title="Thread GUID">
                ${escapeHtml(session.threadId.slice(0, 18))}...
              </span>
            </div>
          </div>

          <div class="flex items-center gap-2.5">
            ${canResumeSdlc
      ? `
                <button id="header-resume-sdlc-btn" type="button" class="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-400 transition hover:bg-emerald-500/25" title="Reanudar la ejecución SDLC desde el último checkpoint sin perder los componentes ya verificados">
                  <span>▶ Reanudar ejecución</span>
                </button>
              `
      : ''
    }
            ${!running &&
      !hasUnimplementedComponents &&
      (effectiveCurrentPhase === '4_E2E_BUSINESS_AUDIT' ||
        effectiveCurrentPhase === '5_STRATEGIC_RESILIENCE' ||
        effectiveCurrentPhase === '6_DOCUMENTATION_PROJECTION' ||
        effectiveCurrentPhase === 'COMPLETED' ||
        (effectiveCurrentPhase === '3_COMPONENT_CONSTRUCTION' &&
          Boolean(timelineModel && timelineModel.summary.componentsVerified > 0)))
      ? `
                <button id="header-rerun-phase4-btn" type="button" class="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary transition hover:bg-primary/20" title="Forzar relanzamiento completo de Fase 4 (E2E + Gate de Calidad para Producción)">
                  ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
                  <span>Relanzar Fase 4</span>
                </button>
              `
      : ''
    }
            <button id="reset-session-from-scratch-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-400 transition hover:bg-red-500/20 hover:text-red-300 hover:border-red-500/50" title="${i18n.common.resetProcess}">
              ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
              <span>${i18n.common.restartFromScratch}</span>
            </button>

            <button id="toggle-files-drawer-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs font-medium text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary">
              ${heroIcon('folder-open', 'h-3.5 w-3.5 text-primary')}
              <span>Archivos</span>
              <span class="rounded bg-bg-app px-1.5 py-0.2 font-mono text-[10px] text-text-muted">${files.length}</span>
            </button>

            ${renderLangToggle()}
            <button id="theme-toggle" class="rounded-lg border border-border-default bg-bg-card p-2 text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary" title="${i18n.common.toggleTheme}">
              ${heroIcon('sun-moon', 'h-4 w-4')}
            </button>
          </div>
        </header>

        <!-- Sub-header: Contexto & Stepper de Fases SDLC Progresivo Dinámico -->
        <div class="border-b border-border-default bg-bg-app px-8 py-3 space-y-2">
          ${renderMissingApiKeyBanner()}
          <div class="flex flex-wrap items-center justify-between gap-3">
            <p class="text-xs text-text-muted font-medium truncate">
              ${escapeHtml(session.goal || 'Ciclo de Vida de Software Guiado por Árbol de Habilidades y Arquitectura Empresarial')}
            </p>
            <div role="tablist" aria-label="Vistas de la sesión" class="inline-flex items-center rounded-lg border border-border-default bg-bg-card p-0.5 text-[11px] shrink-0">
              <button
                type="button"
                role="tab"
                data-workspace-tab="chat"
                aria-selected="${activeWorkspaceTab === 'chat' ? 'true' : 'false'}"
                class="inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${activeWorkspaceTab === 'chat' ? 'bg-primary text-white shadow-sm' : 'text-text-secondary hover:text-text-primary'}"
              >
                <span>💬 Conversación</span>
              </button>
              <button
                type="button"
                role="tab"
                data-workspace-tab="timeline"
                aria-selected="${activeWorkspaceTab === 'timeline' ? 'true' : 'false'}"
                class="inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${activeWorkspaceTab === 'timeline' ? 'bg-primary text-white shadow-sm' : 'text-text-secondary hover:text-text-primary'}"
              >
                <span>🗺️ Mapa &amp; Timeline</span>
                ${timelineModel
      ? `<span class="rounded px-1.5 py-0.2 font-mono text-[10px] ${activeWorkspaceTab === 'timeline' ? 'bg-white/20 text-white' : 'bg-bg-app text-text-muted'}">${timelineModel.summary.completedActivities}/${timelineModel.summary.totalPlannedActivities}</span>`
      : ''
    }
                ${timelineModel && timelineModel.summary.remediationActivities > 0
      ? `<span class="rounded bg-orange-500/20 px-1.5 py-0.2 font-mono text-[10px] font-bold text-orange-400" title="Auto-remediaciones / RCA">↻ ${timelineModel.summary.remediationActivities}</span>`
      : ''
    }
              </button>
            </div>
          </div>
          <div id="sdlc-lifecycle-stepper"
               data-session-status="${effectiveStatus}"
               data-current-phase="${session.currentPhase || ''}"
               class="flex items-center gap-2 overflow-x-auto text-[11px] font-medium py-1 scrollbar-none">
            ${renderLifecycleStepperHtml(
      computeSdlcPhasesState({
        sessionStatus: effectiveStatus,
        currentPhase: effectiveCurrentPhase,
        turnsUsed: session.turnsUsed,
        messages: visibleMessages,
        running,
        isThinking: Boolean(thinkingState?.isThinking),
        thinkingPhase: thinkingState?.phase,
        thinkingThought: thinkingState?.thought,
        hasUnimplementedComponents,
      }),
    )}
          </div>
        </div>

        <!-- Canvas Principal de Conversación / Mapa & Timeline SDLC -->
        <main class="flex flex-1 flex-col overflow-hidden bg-bg-app">
          <div id="workspace-timeline-panel" class="${activeWorkspaceTab === 'timeline' ? 'flex flex-1 flex-col overflow-hidden' : 'hidden'}">
            ${timelineModel ? renderSdlcTimelineView(timelineModel, timelineUiState) : ''}
          </div>
          <div id="chat-messages-scroll" class="${activeWorkspaceTab === 'timeline' ? 'hidden' : 'flex-1 overflow-y-auto px-8 py-6 space-y-5'}">
            ${!handle || !session.workspacePath
      ? `
                  <div class="max-w-3xl w-full rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 shadow-sm space-y-3">
                    <div class="flex items-center justify-between gap-4">
                      <div class="flex items-center gap-3">
                        <span class="text-amber-500 text-lg">📁</span>
                        <div>
                          <h4 class="font-bold text-xs text-text-primary">
                            ${!handle ? 'Carpeta física del Workspace no vinculada' : 'Ruta física del Workspace en el anfitrión no definida'}
                          </h4>
                          <p class="text-[11px] text-text-secondary mt-0.5">
                            Para que Tether MCP, la compilación y los scripts operen en tu equipo, vincula la carpeta y confirma su ruta física absoluta.
                          </p>
                        </div>
                      </div>
                      <button id="btn-banner-link-workspace" class="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-bg-card px-4 py-2 text-xs font-bold text-text-primary hover:bg-bg-elevated transition shadow-sm">
                        ${heroIcon('folder-open', 'h-4 w-4 text-primary')}
                        <span>${handle ? 'Cambiar Carpeta' : 'Vincular Carpeta'}</span>
                      </button>
                    </div>
                    <div class="flex items-center gap-2 pt-2 border-t border-amber-500/20">
                      <label class="text-[11px] font-semibold text-text-secondary shrink-0" for="banner-workspace-path-input">Ruta absoluta anfitrión:</label>
                      <input id="banner-workspace-path-input" type="text" value="${escapeHtml(session.workspacePath || activeFsPath || '')}" placeholder="c:/Users/alvar/git/mi-proyecto" class="flex-1 rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs font-mono text-text-primary outline-none focus:border-primary" />
                      <button id="btn-banner-save-path" class="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 transition">Guardar Ruta</button>
                    </div>
                  </div>
                `
      : ''
    }

            ${visibleMessages.map((m) => renderMessageItem(m)).join('')}

            ${effectiveStatus === SessionStatus.ERROR
      ? `
                <div class="max-w-3xl w-full rounded-2xl border border-red-500/40 bg-red-500/10 p-5 shadow-sm space-y-3 animate-in fade-in">
                  <div class="flex items-center gap-2.5 text-red-400 font-bold text-sm">
                    <span>⚠️</span>
                    <span>El proceso se ha detenido por un error o invalidación de viabilidad técnica.</span>
                  </div>
                  <p class="text-xs text-text-secondary">
                    Puedes <strong>reanudar desde el último checkpoint</strong> (se conservarán los componentes ya verificados y se reintentarán los pendientes/fallidos) o iniciar el proceso desde cero.
                  </p>
                  <div class="flex flex-wrap items-center gap-2.5">
                    ${canResumeSdlc
          ? `
                      <button id="btn-error-resume-sdlc" type="button" class="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/45 bg-emerald-500/15 px-4 py-2 text-xs font-bold text-emerald-400 hover:bg-emerald-500/25 transition shadow-sm">
                        <span>▶ Reanudar desde el último checkpoint</span>
                      </button>
                    `
          : ''
        }
                    <button id="btn-error-reset-from-scratch" class="inline-flex items-center gap-1.5 rounded-xl border border-red-500/40 bg-bg-card px-4 py-2 text-xs font-bold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition shadow-sm">
                      ${heroIcon('arrow-path', 'h-4 w-4')}
                      <span>${i18n.common.restartFromScratch}</span>
                    </button>
                  </div>
                </div>
              `
      : ''
    }

            <!-- WIDGET INTERACTIVO HITL 1: FASE 0 EN 3 PASOS RIGUROSOS -->
            ${isPhase0Waiting
      ? `
                  <div class="max-w-3xl w-full rounded-2xl border border-border-default bg-bg-card p-6 shadow-sm space-y-5">
                    <!-- Cabecera del Wizard con botón para cargar plantilla de ejemplo y toggle Markdown -->
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between border-b border-border-default pb-3.5 gap-3">
                      <div class="flex items-center gap-2.5">
                        <div class="text-primary">${heroIcon('sparkles', 'h-5 w-5')}</div>
                        <div>
                          <h3 class="font-display text-sm font-bold text-text-primary">Definición de Fase 0 (Marco en 3 Pasos)</h3>
                          <p class="text-xs text-text-muted mt-0.5">Visión de Negocio → Arquitectura Empresarial (As-Is / To-Be) → Arquitectura de Soluciones</p>
                        </div>
                      </div>
                      <div class="flex items-center gap-2 shrink-0">
                        <button type="button" id="toggle-p0-view-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-xs font-semibold ${isMarkdownView ? 'text-primary border-primary/40 bg-primary/10' : 'text-text-secondary hover:bg-bg-elevated'} transition">
                          <span>${isMarkdownView ? '📝 Ver Formulario' : '📄 Ver Markdown'}</span>
                        </button>
                        <button type="button" id="load-p0-example-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-xs font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition" title="Pre-llenar con una especificación empresarial completa">
                          <span>✨ Cargar Ejemplo</span>
                        </button>
                        <button type="button" id="clear-p0-form-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-xs font-semibold text-text-muted hover:bg-bg-elevated hover:text-red-400 transition" title="Vaciar todos los campos del formulario">
                          <span>🗑️ Limpiar Campos</span>
                        </button>
                      </div>
                    </div>

                    ${isMarkdownView
        ? `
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

                            <textarea id="p0-markdown-textarea" rows="16" class="w-full rounded-xl border border-border-default bg-bg-app p-3 font-mono text-xs text-text-primary outline-none focus:border-primary leading-relaxed">${escapeHtml(generateP0Markdown(p0State))}</textarea>

                            <div class="flex items-center justify-between pt-3 border-t border-border-default">
                              <button type="button" id="btn-back-to-form" class="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-bg-card px-4 py-2 text-xs font-semibold text-text-secondary hover:bg-bg-elevated transition">
                                <span>Volver a Formulario Guiado</span>
                              </button>
                              <button type="button" id="btn-complete-phase0-from-md" class="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-bg-card px-5 py-2.5 text-xs font-bold text-text-primary hover:bg-bg-elevated transition shadow-md">
                                <span>&gt; Iniciar Fase 1 desde Markdown</span>
                              </button>
                            </div>
                          </div>
                        `
        : `
                          <!-- Navegador de Sub-Pasos (Stepper Interno) -->
                          <div class="grid grid-cols-3 gap-2 text-center text-xs font-semibold">
                            <button type="button" id="tab-p0-step-1" class="py-2 px-2.5 rounded-xl transition ${phase0SubStep === 1 ? 'bg-primary/15 text-primary border border-primary/30' : 'bg-bg-app text-text-muted hover:text-text-secondary'}">
                              1. Necesidades de Negocio
                            </button>
                            <button type="button" id="tab-p0-step-2" class="py-2 px-2.5 rounded-xl transition ${phase0SubStep === 2 ? 'bg-primary/15 text-primary border border-primary/30' : 'bg-bg-app text-text-muted hover:text-text-secondary'}">
                              2. Arq. Empresarial (As-Is / To-Be)
                            </button>
                            <button type="button" id="tab-p0-step-3" class="py-2 px-2.5 rounded-xl transition ${phase0SubStep === 3 ? 'bg-primary/15 text-primary border border-primary/30' : 'bg-bg-app text-text-muted hover:text-text-secondary'}">
                              3. Arq. de Soluciones & Componentes
                            </button>
                          </div>

                          <!-- ================= SUB-PASO 1: NECESIDADES DE NEGOCIO ================= -->
                          ${phase0SubStep === 1
          ? `
                                <div class="space-y-4 pt-1 animate-in fade-in duration-200">
                                  <div>
                                    <label class="block text-xs font-semibold text-text-primary mb-1.5">Nombre / Título de la Funcionalidad (Etiqueta de Sesión)</label>
                                    <input id="step1-title-input" value="${escapeHtml(p0State.featureTitle)}" required placeholder="ej. Emisión de Facturación Electrónica B2B" class="w-full rounded-xl border border-border-default bg-bg-app px-3.5 py-2 text-xs text-text-primary outline-none focus:border-primary" />
                                  </div>

                                  <div>
                                    <label class="block text-xs font-semibold text-text-primary mb-1.5">Narrativa en Lenguaje de Negocio (Texto multilínea)</label>
                                    <textarea id="step1-raw-text-input" rows="3" placeholder="Pega aquí la descripción en lenguaje de negocio con las necesidades, dolores operativos y objetivos..." class="w-full rounded-xl border border-border-default bg-bg-app px-3.5 py-2 text-xs text-text-primary outline-none focus:border-primary">${escapeHtml(p0State.rawBusinessLanguageText)}</textarea>
                                  </div>

                                  ${isVisionAvailable
            ? `
                                        <div id="step1-design-upload-section" class="rounded-xl border border-border-default bg-bg-app p-3 space-y-2.5">
                                          <div class="flex items-center justify-between">
                                            <label class="block text-xs font-semibold text-text-primary flex items-center gap-1.5">
                                              ${heroIcon('photo', 'h-4 w-4 text-primary')}
                                              <span>Diseño Gráfico Conceptual o Sistema de Diseño (Opcional)</span>
                                            </label>
                                            <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-primary/10 text-primary border border-primary/20">
                                              Multimodal LLM Activo
                                            </span>
                                          </div>
                                          <p class="text-[11px] text-text-muted">
                                            Carga un diagrama conceptual, wireframe, captura de pantalla o guía del sistema de diseño (PNG, JPG, SVG, WebP). Este documento y la narrativa de negocio serán parte del contexto base del workflow.
                                          </p>

                                          ${p0State.designDocument
              ? `
                                              <div class="flex items-start gap-3 rounded-xl border border-border-default bg-bg-card p-2.5">
                                                <div class="shrink-0 relative group">
                                                  <img src="${p0State.designDocument.dataUrl}" alt="Diseño conceptual" class="h-20 w-28 object-cover rounded-lg border border-border-default shadow-sm" />
                                                </div>
                                                <div class="flex-1 space-y-1.5 min-w-0">
                                                  <div class="flex items-center justify-between gap-2">
                                                    <div class="truncate">
                                                      <span class="text-xs font-semibold text-text-primary truncate block" title="${escapeHtml(p0State.designDocument.name)}">${escapeHtml(p0State.designDocument.name)}</span>
                                                      <span class="text-[10px] text-text-muted">${p0State.designDocument.mimeType} • ${p0State.designDocument.size ? Math.round(p0State.designDocument.size / 1024) + ' KB' : 'Cargado'}</span>
                                                    </div>
                                                    <button type="button" id="step1-remove-design-btn" class="p-1.5 text-text-muted hover:text-red-400 hover:bg-bg-elevated rounded-lg transition" title="Eliminar diseño">
                                                      ${heroIcon('trash', 'h-4 w-4')}
                                                    </button>
                                                  </div>
                                                  <input id="step1-design-desc-input" value="${escapeHtml(p0State.designDocument.description || '')}" placeholder="Nota opcional del diseño (ej. Guía Tailwind, vista mobile, pantalla principal)..." class="w-full rounded-lg border border-border-default bg-bg-app px-2.5 py-1 text-xs text-text-primary outline-none focus:border-primary" />
                                                </div>
                                              </div>
                                            `
              : `
                                              <input type="file" id="step1-design-file-input" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/*" class="hidden" />
                                              <div id="step1-design-dropzone" class="flex flex-col items-center justify-center border-2 border-dashed border-border-default hover:border-primary/60 rounded-xl p-4 cursor-pointer transition bg-bg-card hover:bg-bg-elevated text-center group">
                                                <div class="p-2 rounded-full bg-primary/10 text-primary mb-1.5 group-hover:scale-105 transition-transform">
                                                  ${heroIcon('arrow-up-tray', 'h-5 w-5')}
                                                </div>
                                                <span class="text-xs font-medium text-text-primary">Arrastra un diseño gráfico conceptual o <span class="text-primary underline">explora tus archivos</span></span>
                                                <span class="text-[10px] text-text-muted mt-0.5">Formatos admitidos: PNG, JPG, WebP, SVG (No obligatorio)</span>
                                              </div>
                                            `
            }
                                        </div>
                                      `
            : ''
          }

                                  <div>
                                    <div class="flex items-center justify-between mb-1.5">
                                      <label class="text-xs font-semibold text-text-primary">Lista de Necesidades de Negocio & Impacto Esperado</label>
                                      <button type="button" id="add-need-btn" class="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline">
                                        <span>+ Añadir Necesidad</span>
                                      </button>
                                    </div>
                                    <div id="needs-list-container" class="space-y-2">
                                      ${p0State.needsList
            .map(
              (need, idx) => `
                                          <div class="flex items-start gap-2 rounded-xl border border-border-default bg-bg-app p-2.5">
                                            <div class="flex-1 space-y-1.5">
                                              <input data-need-desc="${idx}" value="${escapeHtml(need.description)}" placeholder="Descripción de la necesidad de negocio..." class="w-full rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs text-text-primary outline-none focus:border-primary" />
                                              <input data-need-impact="${idx}" value="${escapeHtml(need.expectedImpact)}" placeholder="Impacto u objetivo cuantificable..." class="w-full rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-[11px] text-text-muted outline-none focus:border-primary" />
                                            </div>
                                            <button type="button" data-remove-need="${idx}" class="p-1 text-text-muted hover:text-red-400">
                                              ${heroIcon('trash', 'h-4 w-4')}
                                            </button>
                                          </div>
                                        `,
            )
            .join('')}
                                    </div>
                                  </div>

                                  <div class="flex items-center justify-end pt-3 border-t border-border-default">
                                    <button type="button" id="btn-goto-step-2" class="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-bg-card px-4 py-2 text-xs font-semibold text-text-primary hover:bg-bg-elevated transition shadow-sm">
                                      <span>Siguiente: 2. Arquitectura Empresarial &gt;</span>
                                    </button>
                                  </div>
                                </div>
                              `
          : ''
        }

                          <!-- ================= SUB-PASO 2: ARQUITECTURA EMPRESARIAL ================= -->
                          ${phase0SubStep === 2
          ? `
                                <div class="space-y-4 pt-1 animate-in fade-in duration-200">
                                  <fieldset class="rounded-xl border border-border-default bg-bg-app/50 p-3.5 space-y-3">
                                    <legend class="px-1.5 text-xs font-semibold text-text-primary">Origen de la Arquitectura</legend>
                                    <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                      <label for="step2-source-standard" class="flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition ${
                                        p0State.architectureSource !== 'TOGAF_MCP'
                                          ? 'border-primary bg-primary/10 text-text-primary'
                                          : 'border-border-default bg-bg-card/70 text-text-secondary hover:border-primary/50'
                                      }">
                                        <input
                                          id="step2-source-standard"
                                          type="radio"
                                          name="step2-arch-source"
                                          value="STANDARD"
                                          ${p0State.architectureSource !== 'TOGAF_MCP' ? 'checked' : ''}
                                          class="mt-0.5 h-4 w-4 shrink-0 accent-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                                        />
                                        <span class="block">
                                          <span class="block text-xs font-semibold text-text-primary">Estándar de Arquitectura</span>
                                          <span class="block text-[11px] text-text-muted mt-0.5">Elige un marco predefinido (de sencillo a complejo).</span>
                                        </span>
                                      </label>
                                      <label for="step2-source-mcp" class="flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition ${
                                        p0State.architectureSource === 'TOGAF_MCP'
                                          ? 'border-primary bg-primary/10 text-text-primary'
                                          : 'border-border-default bg-bg-card/70 text-text-secondary hover:border-primary/50'
                                      }">
                                        <input
                                          id="step2-source-mcp"
                                          type="radio"
                                          name="step2-arch-source"
                                          value="TOGAF_MCP"
                                          ${p0State.architectureSource === 'TOGAF_MCP' ? 'checked' : ''}
                                          class="mt-0.5 h-4 w-4 shrink-0 accent-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                                        />
                                        <span class="block">
                                          <span class="block text-xs font-semibold text-text-primary">MCP Arquitectura TOGAF</span>
                                          <span class="block text-[11px] text-text-muted mt-0.5">Descarga principios y artefactos desde tu servidor MCP.</span>
                                        </span>
                                      </label>
                                    </div>

                                    ${
                                      p0State.architectureSource === 'TOGAF_MCP'
                                        ? `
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
                                          value="${escapeHtml(p0State.mcpUrl)}"
                                          placeholder="http://localhost:3000/sse"
                                          class="w-full rounded-xl border border-border-default bg-bg-app px-3.5 py-2 text-xs text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary focus:border-primary"
                                        />
                                        <div id="step2-mcp-help" class="rounded-lg border border-border-default/80 bg-bg-card/70 px-3 py-2.5 text-[11px] leading-relaxed text-text-secondary">
                                          ${escapeHtml(TOGAF_MCP_HELP_DESCRIPTION)}
                                        </div>
                                      </div>
                                    `
                                        : `
                                      <div class="pt-1 space-y-2">
                                        <label for="step2-standard-select" class="block text-xs font-semibold text-text-primary">Marco de Arquitectura Estándar</label>
                                        <select
                                          id="step2-standard-select"
                                          name="marketStandard"
                                          aria-describedby="step2-standard-help"
                                          class="w-full rounded-xl border border-border-default bg-bg-app px-3.5 py-2 text-xs text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary focus:border-primary"
                                        >
                                          <optgroup label="Sencillas y Pragmáticas">
                                            ${ARCHITECTURE_STANDARDS.filter((s) => s.group === 'simple')
                                              .map(
                                                (s) =>
                                                  `<option value="${s.id}" ${p0State.marketStandard === s.id ? 'selected' : ''}>${escapeHtml(s.shortLabel)}</option>`,
                                              )
                                              .join('')}
                                          </optgroup>
                                          <optgroup label="Empresariales y Avanzadas">
                                            ${ARCHITECTURE_STANDARDS.filter((s) => s.group === 'enterprise')
                                              .map(
                                                (s) =>
                                                  `<option value="${s.id}" ${p0State.marketStandard === s.id ? 'selected' : ''}>${escapeHtml(s.shortLabel)}</option>`,
                                              )
                                              .join('')}
                                          </optgroup>
                                        </select>
                                        <div id="step2-standard-help" role="status" aria-live="polite" class="rounded-lg border border-border-default/80 bg-bg-card/70 px-3 py-2.5">
                                          ${renderArchitectureStandardHelpHtml(p0State.marketStandard)}
                                        </div>
                                      </div>
                                    `
                                    }
                                  </fieldset>

                                  <!-- Caso de Negocio: Situación Actual (As-Is) -->
                                  <div class="rounded-xl border border-border-default bg-bg-app/50 p-3.5 space-y-2">
                                    <div class="flex items-center justify-between">
                                      <label class="text-xs font-bold text-text-primary">1. Situación Actual (As-Is)</label>
                                      <button type="button" id="add-cur-limit-btn" class="text-[11px] font-semibold text-primary hover:underline">+ Añadir Limitación</button>
                                    </div>
                                    <input id="step2-cur-title" value="${escapeHtml(p0State.currentSituationTitle)}" placeholder="Descripción de las soluciones actuales..." class="w-full rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs text-text-primary outline-none focus:border-primary" />
                                    <div id="cur-limits-container" class="space-y-1.5">
                                      ${p0State.currentSituationLimitations
            .map(
              (lim, idx) => `
                                          <div class="flex items-center gap-2">
                                            <span class="text-text-muted text-xs">•</span>
                                            <input data-cur-limit="${idx}" value="${escapeHtml(lim)}" placeholder="Limitación que impone al negocio..." class="flex-1 rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs text-text-primary outline-none focus:border-primary" />
                                            <button type="button" data-remove-cur-limit="${idx}" class="p-1 text-text-muted hover:text-red-400">${heroIcon('x-mark', 'h-3.5 w-3.5')}</button>
                                          </div>
                                        `,
            )
            .join('')}
                                    </div>
                                  </div>

                                  <!-- Caso de Negocio: Situación Deseada (To-Be) -->
                                  <div class="rounded-xl border border-border-default bg-bg-app/50 p-3.5 space-y-2">
                                    <div class="flex items-center justify-between">
                                      <label class="text-xs font-bold text-text-primary">2. Situación Deseada (To-Be)</label>
                                      <button type="button" id="add-des-cap-btn" class="text-[11px] font-semibold text-primary hover:underline">+ Añadir Capacidad</button>
                                    </div>
                                    <input id="step2-des-title" value="${escapeHtml(p0State.desiredSituationTitle)}" placeholder="Descripción de las soluciones futuras deseadas..." class="w-full rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs text-text-primary outline-none focus:border-primary" />
                                    <div id="des-caps-container" class="space-y-1.5">
                                      ${p0State.desiredSituationCapabilities
            .map(
              (cap, idx) => `
                                          <div class="flex items-center gap-2">
                                            <span class="text-text-muted text-xs">•</span>
                                            <input data-des-cap="${idx}" value="${escapeHtml(cap)}" placeholder="Capacidad objetivo a habilitar..." class="flex-1 rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs text-text-primary outline-none focus:border-primary" />
                                            <button type="button" data-remove-des-cap="${idx}" class="p-1 text-text-muted hover:text-red-400">${heroIcon('x-mark', 'h-3.5 w-3.5')}</button>
                                          </div>
                                        `,
            )
            .join('')}
                                    </div>
                                  </div>

                                  <!-- Caso de Negocio: Situación de Transición (Opcional) -->
                                  <div class="rounded-xl border border-border-default bg-bg-app/50 p-3.5 space-y-2">
                                    <div class="flex items-center justify-between">
                                      <label class="text-xs font-bold text-text-primary">3. Situación de Transición (Estadio Intermedio)</label>
                                      <button type="button" id="add-trans-mile-btn" class="text-[11px] font-semibold text-primary hover:underline">+ Añadir Hito</button>
                                    </div>
                                    <input id="step2-trans-title" value="${escapeHtml(p0State.transitionSituationTitle)}" placeholder="Estadio intermedio de adaptación (opcional)..." class="w-full rounded-lg border border-border-default bg-bg-card px-3 py-1.5 text-xs text-text-primary outline-none focus:border-primary" />
                                    <div id="trans-miles-container" class="space-y-1.5">
                                      ${p0State.transitionMilestones
            .map(
              (mile, idx) => `
                                          <div class="flex items-center gap-2">
                                            <span class="text-text-muted text-xs">•</span>
                                            <input data-trans-mile="${idx}" value="${escapeHtml(mile)}" placeholder="Hito o convivencia intermedia..." class="flex-1 rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs text-text-primary outline-none focus:border-primary" />
                                            <button type="button" data-remove-trans-mile="${idx}" class="p-1 text-text-muted hover:text-red-400">${heroIcon('x-mark', 'h-3.5 w-3.5')}</button>
                                          </div>
                                        `,
            )
            .join('')}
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
                              `
          : ''
        }

                          <!-- ================= SUB-PASO 3: ARQUITECTURA DE SOLUCIONES ================= -->
                          ${phase0SubStep === 3
          ? `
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
                                      ${p0State.components
            .map(
              (comp, idx) => `
                                          <div class="rounded-xl border border-border-default bg-bg-app p-3 space-y-2">
                                            <div class="flex items-center justify-between gap-2">
                                              <input data-comp-name="${idx}" value="${escapeHtml(comp.name)}" placeholder="Nombre del componente..." class="flex-1 rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs font-semibold text-text-primary outline-none focus:border-primary" />
                                              <select data-comp-action="${idx}" class="rounded-lg border border-border-default bg-bg-card px-2 py-1 text-[11px] text-text-primary outline-none">
                                                <option value="CREATE" ${comp.action === 'CREATE' ? 'selected' : ''}>Crear</option>
                                                <option value="EVOLVE" ${comp.action === 'EVOLVE' ? 'selected' : ''}>Evolucionar</option>
                                              </select>
                                              <select data-comp-state="${idx}" class="rounded-lg border border-border-default bg-bg-card px-2 py-1 text-[11px] text-text-primary outline-none">
                                                <option value="DESIRED" ${comp.targetState === 'DESIRED' ? 'selected' : ''}>Deseado (To-Be)</option>
                                                <option value="TRANSITION" ${comp.targetState === 'TRANSITION' ? 'selected' : ''}>Transición</option>
                                              </select>
                                              <button type="button" data-remove-comp="${idx}" class="p-1 text-text-muted hover:text-red-400">
                                                ${heroIcon('trash', 'h-4 w-4')}
                                              </button>
                                            </div>
                                            <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                                              <input data-comp-id="${idx}" value="${escapeHtml(comp.componentId)}" placeholder="ID (ej. comp_billing_core)..." class="rounded-lg border border-border-default bg-bg-card px-2.5 py-1 font-mono text-[11px] text-text-secondary outline-none" />
                                              <input data-comp-deps="${idx}" value="${escapeHtml(comp.dependsOn.join(', '))}" placeholder="Dependencias Fin-Inicio (ej. comp_billing_core)..." class="rounded-lg border border-border-default bg-bg-card px-2.5 py-1 font-mono text-[11px] text-text-secondary outline-none" />
                                            </div>
                                            <input data-comp-desc="${idx}" value="${escapeHtml(comp.description)}" placeholder="Descripción técnica y responsabilidades..." class="w-full rounded-lg border border-border-default bg-bg-card px-2.5 py-1 text-xs text-text-muted outline-none" />
                                          </div>
                                        `,
            )
            .join('')}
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
                              `
          : ''
        }
                        `
      }
                  </div>
                `
      : ''
    }

            <!-- NOTIFICACIÓN HITL: FASE 1 (APROBACIÓN FORMAL DE PLANIFICACIÓN) -->
            ${isPhase1Waiting
      ? `
                  <div class="max-w-3xl w-full rounded-2xl border border-primary/40 bg-bg-card p-5 shadow-sm space-y-3">
                    <div class="flex items-start gap-3">
                      <div class="text-primary mt-0.5">
                        ${heroIcon('chat-bubble-left-right', 'h-5 w-5')}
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
                      <button id="hitl-phase1-reset-btn" type="button" class="inline-flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${i18n.common.resetProcess}">
                        ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
                        <span>${i18n.common.restartFromScratch}</span>
                      </button>
                      <button id="hitl-phase1-approve-btn" type="button" class="inline-flex items-center justify-center gap-2 rounded-xl border border-primary/40 bg-primary/10 px-4 py-2 text-xs font-semibold text-primary hover:bg-primary/20 transition shadow-sm">
                        <span>&gt; Aprobar Formalmente (Solución Coherente y Completa)</span>
                      </button>
                    </div>
                  </div>
                `
      : ''
    }

            <!-- WIDGET INTERACTIVO HITL FASE 2.3: CONSTRUCCIÓN DE COMPONENTE (DISEÑO INMUTABLE) -->
            ${isPhase2BuildHitlWaiting && pendingPhase2BuildHitl
      ? (() => {
          const buildCompId = pendingPhase2BuildHitl.componentId
          const buildCompName = pendingPhase2BuildHitl.componentName || buildCompId
          const errorEntries = Object.entries(pendingPhase2BuildHitl.errorsByFile || {})
          return `
                  <div id="hitl-phase2-build-card" data-component-id="${escapeHtmlAttr(buildCompId)}" class="max-w-3xl w-full rounded-2xl border border-amber-500/50 bg-amber-500/5 p-6 shadow-sm space-y-4">
                    <div class="flex items-center gap-3">
                      <div class="text-amber-400">
                        ${heroIcon('exclamation-triangle', 'h-5 w-5')}
                      </div>
                      <div>
                        <h3 class="font-display text-sm font-bold text-text-primary">Construcción Detenida — Fase 2.3 (HITL)</h3>
                        <p class="text-xs text-text-muted mt-0.5">
                          Se agotaron las rondas automáticas de traducción para <code class="font-mono text-text-primary">${escapeHtml(buildCompName)}</code> (<code class="font-mono">${escapeHtml(buildCompId)}</code>). El diseño certificado (<code class="font-mono">${escapeHtml(pendingPhase2BuildHitl.specFilePath)}</code>) es <strong>inmutable</strong>.
                        </p>
                      </div>
                    </div>

                    ${
                      errorEntries.length > 0
                        ? `<div class="space-y-2">
                            ${errorEntries
                              .map(
                                ([fp, errs]) => `
                              <div class="rounded-xl border border-border-default bg-bg-app p-3 space-y-1">
                                <div class="font-mono text-[11px] font-semibold text-amber-300">${escapeHtml(fp)}</div>
                                <ul class="list-disc pl-4 space-y-0.5 text-[11px] text-text-secondary">
                                  ${errs.slice(0, 6).map((e) => `<li>${escapeHtml(e)}</li>`).join('')}
                                </ul>
                              </div>
                            `,
                              )
                              .join('')}
                          </div>`
                        : pendingPhase2BuildHitl.failureReasons.length > 0
                          ? `<div class="rounded-xl border border-border-default bg-bg-app p-3 space-y-1">
                              <ul class="list-disc pl-4 space-y-0.5 text-[11px] text-text-secondary">
                                ${pendingPhase2BuildHitl.failureReasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}
                              </ul>
                            </div>`
                          : ''
                    }

                    <div class="space-y-1.5">
                      <label for="hitl-phase2-build-notes-input" class="block text-[11px] font-medium text-text-secondary">Notas de implementación (opcional — nunca modifica el diseño .spec.json):</label>
                      <input id="hitl-phase2-build-notes-input" type="text" class="w-full rounded-lg border border-border-default bg-bg-card px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-primary focus:outline-none" placeholder="Ej. Pista técnica de implementación o resumen de la corrección manual realizada en disco..." />
                    </div>

                    <div class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                      <button id="hitl-phase2-build-reset-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${i18n.common.resetProcess}">
                        ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
                        <span>${i18n.common.restartFromScratch}</span>
                      </button>
                      <div class="flex flex-col sm:flex-row items-center gap-2.5 w-full sm:w-auto">
                        <button id="hitl-phase2-build-revalidate-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition shadow-sm">
                          <span>1) Corregido manualmente → Revalidar Fase 2.3</span>
                        </button>
                        <button id="hitl-phase2-build-reimplement-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-primary/50 bg-primary/15 px-4 py-2 text-xs font-semibold text-primary hover:bg-primary/25 transition shadow-sm">
                          <span>2) Purgar y Re-implementar desde cero</span>
                        </button>
                      </div>
                    </div>
                  </div>
                `
        })()
      : ''
    }

            <!-- WIDGET INTERACTIVO HITL FASE 2.2: DECISIÓN GATEKEEPER (DEUDA TÉCNICA O INSTRUCCIONES POR PUNTO) -->
            ${isPhase2GatekeeperWaiting
      ? (() => {
          const hitlCompId = pendingPhase2Hitl?.componentId || timelineModel?.activeComponentId || 'componente'
          const hitlCompName = pendingPhase2Hitl?.componentName || hitlCompId
          const conflicts =
            pendingPhase2Hitl?.conflicts && pendingPhase2Hitl.conflicts.length > 0
              ? pendingPhase2Hitl.conflicts
              : [
                  {
                    id: 'CONFLICT-1',
                    point: 'Incumplimiento señalado por el Gatekeeper en la validación de Fase 2.2.',
                    expectedImpact: 'Riesgo de desalineación arquitectónica o integración en Fase 3.',
                  },
                ]
          const isPhase21DesignHitl =
            pendingPhase2Hitl?.origin === 'phase2_1_design' ||
            conflicts.some((c) => c.id.startsWith('SPEC-L1-'))
          const canAcceptWithDebt =
            !isPhase21DesignHitl || pendingPhase2Hitl?.hasRecoverableDraft !== false
          const hitlCardTitle = isPhase21DesignHitl
            ? 'Validación de Contrato Técnico (Fase 2.1 - HITL)'
            : 'Decisión Gatekeeper de Arquitectura (Fase 2.2 - HITL)'
          const hitlCardSubtitle = isPhase21DesignHitl
            ? `El contrato JSON técnico de <code class="font-mono text-text-primary">${escapeHtml(hitlCompName)}</code> (<code class="font-mono">${escapeHtml(hitlCompId)}</code>) mantiene ${conflicts.length} error(es) deterministas tras ${pendingPhase2Hitl?.attemptsUsed || 3} intentos.`
            : `El diseño técnico de <code class="font-mono text-text-primary">${escapeHtml(hitlCompName)}</code> (<code class="font-mono">${escapeHtml(hitlCompId)}</code>) mantiene ${conflicts.length} punto(s) sin cumplir tras ${pendingPhase2Hitl?.attemptsUsed || 2} validaciones.`
          const revalidateBtnLabel = isPhase21DesignHitl ? 'Reintentar Fase 2.1' : 'Re-validar Fase 2.2'
          const revalidateBtnTitle = isPhase21DesignHitl
            ? 'Vuelve a ejecutar el diseño técnico de Fase 2.1 para este componente'
            : 'Vuelve a ejecutar la validación determinista de Fase 2.2 leyendo los .spec.json actuales en disco'
          return `
                  <div id="hitl-phase2-gatekeeper-card" data-component-id="${escapeHtmlAttr(hitlCompId)}" data-hitl-origin="${isPhase21DesignHitl ? 'phase2_1_design' : 'phase2_2_coordination'}" class="max-w-3xl w-full rounded-2xl border border-amber-500/50 bg-amber-500/5 p-6 shadow-sm space-y-4">
                    <div class="flex items-center gap-3">
                      <div class="text-amber-400">
                        ${heroIcon('exclamation-triangle', 'h-5 w-5')}
                      </div>
                      <div>
                        <h3 class="font-display text-sm font-bold text-text-primary">${hitlCardTitle}</h3>
                        <p class="text-xs text-text-muted mt-0.5">${hitlCardSubtitle}</p>
                      </div>
                    </div>

                    <div class="space-y-3">
                      ${conflicts
                        .map(
                          (c, idx) => `
                        <div class="rounded-xl border border-border-default bg-bg-app p-3.5 space-y-2">
                          <div class="flex items-start justify-between gap-2">
                            <span class="inline-flex items-center rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-mono font-semibold text-amber-300">${escapeHtml(c.id)}</span>
                            <span class="text-[11px] text-text-muted">Punto #${idx + 1}</span>
                          </div>
                          <p class="text-xs text-text-primary font-medium">${escapeHtml(c.point)}</p>
                          <p class="text-[11px] text-amber-300/90"><strong>Impacto previsto en el desarrollo:</strong> ${escapeHtml(c.expectedImpact)}</p>
                          <div class="pt-1">
                            <label class="block text-[11px] font-medium text-text-secondary mb-1">Instrucciones para solventar ${escapeHtml(c.id)} (solo si eliges actualizar Fase 2.1):</label>
                            <textarea
                              class="hitl-phase2-conflict-input w-full rounded-lg border border-border-default bg-bg-card px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-primary focus:outline-none"
                              rows="2"
                              data-conflict-id="${escapeHtmlAttr(c.id)}"
                              data-conflict-point="${escapeHtmlAttr(c.point)}"
                              placeholder="Indica cómo debe ajustarse el diseño de ${escapeHtmlAttr(hitlCompId)} para resolver este punto..."
                            ></textarea>
                          </div>
                        </div>
                      `,
                        )
                        .join('')}
                    </div>

                    <div class="space-y-1.5">
                      <label for="hitl-phase2-notes-input" class="block text-[11px] font-medium text-text-secondary">Notas o plan de mitigación (opcional):</label>
                      <input id="hitl-phase2-notes-input" type="text" class="w-full rounded-lg border border-border-default bg-bg-card px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-primary focus:outline-none" placeholder="Ej. Se abordará en el siguiente sprint o criterio adicional para Fase 2.1..." />
                    </div>

                    <p id="hitl-phase2-error-msg" class="hidden text-xs font-medium text-red-400"></p>

                    <div class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                      <button id="hitl-phase2-reset-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${i18n.common.resetProcess}">
                        ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
                        <span>${i18n.common.restartFromScratch}</span>
                      </button>
                      <div class="flex flex-col sm:flex-row items-center gap-2.5 w-full sm:w-auto">
                        <button id="hitl-phase2-revalidate-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition shadow-sm" title="${escapeHtmlAttr(revalidateBtnTitle)}">
                          ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
                          <span>${revalidateBtnLabel}</span>
                        </button>
                        ${
                          canAcceptWithDebt
                            ? `<button id="hitl-phase2-accept-debt-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 transition shadow-sm">
                          <span>1) Anotar Deuda Técnica y Aceptar</span>
                        </button>`
                            : ''
                        }
                        <button id="hitl-phase2-send-instructions-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-primary/50 bg-primary/15 px-4 py-2 text-xs font-semibold text-primary hover:bg-primary/25 transition shadow-sm">
                          <span>${canAcceptWithDebt ? '2) Enviar Instrucciones a Fase 2.1' : 'Enviar Instrucciones a Fase 2.1'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                `
        })()
      : ''
    }

            <!-- WIDGET INTERACTIVO HITL FASE 1.5 / FASE 3: EJECUCIÓN MANUAL ASISTIDA O CONEXIÓN TETHER MCP -->
            ${isAssistedHitlWaiting
      ? `
                  <div id="hitl-phase3-card" class="max-w-3xl w-full rounded-2xl border border-amber-500/50 bg-amber-500/5 p-6 shadow-sm space-y-4">
                    <div class="flex items-start gap-3">
                      <div class="text-amber-400 mt-0.5">
                        ${heroIcon('command-line', 'h-5 w-5')}
                      </div>
                      <div class="space-y-1">
                        <h3 class="font-display text-sm font-bold text-text-primary">
                          ${isPhase1_5Waiting
                            ? isPhase1_5TetherOnly
                              ? 'Tether CLI Requerido (Fase 1.5 - HITL)'
                              : 'Scaffolding Asistido — Ejecución Manual y Salida de Consola (Fase 1.5 - HITL)'
                            : `Asistencia en Verificación Unitaria${phase3RequestedCompId ? ` — <code>${escapeHtml(phase3RequestedCompId)}</code>` : ''} (Fase 3 - HITL)`}
                        </h3>
                        <p class="text-xs text-text-muted">
                          ${isPhase1_5Waiting
                            ? isPhase1_5TetherOnly
                              ? 'Fase 1.5 depende al 100% de <strong>Tether CLI</strong>. Conecta y autoriza Tether MCP en Configuración y pulsa <strong>Reanudar con Tether MCP</strong>.'
                              : 'Ejecuta el comando en tu terminal dentro de la carpeta del proyecto indicada arriba y <strong>pega aquí toda la salida generada en consola</strong>. El agente la analizará para dar por OK el paso y guardar lecciones aprendidas en Engram.'
                            : 'La prueba unitaria por el método por defecto en el <strong>Sandbox del Navegador</strong> no es viable para este código TypeScript/modular y se ha confirmado que <strong>Tether MCP no está activo</strong>. Conecta Tether como método alternativo o confirma la ejecución manual aportando su salida.'}
                        </p>
                      </div>
                    </div>

                    ${!isPhase1_5Waiting || isPhase1_5TetherOnly
                      ? `<!-- Opción 1: Conectar Tether MCP -->
                    <div class="rounded-xl border border-border-default bg-bg-card p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div class="space-y-0.5">
                        <div class="text-xs font-bold text-text-primary flex items-center gap-1.5">
                          ${heroIcon('bolt', 'h-4 w-4 text-primary')}
                          <span>${isPhase1_5TetherOnly ? 'Conectar Tether MCP (Obligatorio en Fase 1.5)' : 'Opción 1 — Conectar Tether MCP (Método Alternativo Automático)'}</span>
                        </div>
                        <p class="text-[11px] text-text-muted">
                          Autoriza Tether en Configuración y pulsa reanudar para continuar la ejecución automática.
                        </p>
                      </div>
                      <div class="flex items-center gap-2 shrink-0">
                        <a href="#/settings" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
                          ${heroIcon('cog-6-tooth', 'h-3.5 w-3.5')}
                          <span>Configurar Tether</span>
                        </a>
                        <button id="hitl-phase3-tether-btn" type="button" class="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/15 px-3.5 py-1.5 text-xs font-semibold text-primary hover:bg-primary/25 transition">
                          <span>⚡ Reanudar con Tether MCP</span>
                        </button>
                      </div>
                    </div>`
                      : ''}

                    ${!isPhase1_5TetherOnly
                      ? `<!-- Opción 2: Ejecución Manual Asistida (Herramienta HITL) -->
                    <div class="rounded-xl border border-amber-500/30 bg-bg-card p-4 space-y-3">
                      <div class="text-xs font-bold text-text-primary flex items-center gap-1.5">
                        ${heroIcon('wrench-screwdriver', 'h-4 w-4 text-amber-400')}
                        <span>${isPhase1_5Waiting ? 'Ejecución Manual Asistida (HITL) — Pega la Salida Completa de Consola' : 'Opción 2 — Ejecución Manual Asistida (Herramienta HITL Equivalente a Tether)'}</span>
                      </div>

                      <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div class="md:col-span-2 space-y-1">
                          <label for="hitl-phase3-cmd-input" class="block text-[11px] font-semibold text-text-secondary">
                            Comando ejecutado en tu terminal local
                          </label>
                          <div class="flex items-center gap-1.5">
                            <input id="hitl-phase3-cmd-input" type="text" value="${escapeHtml(phase3RequestedCmd)}" placeholder="Introduce el comando ejecutado..." class="flex-1 rounded-lg border border-border-default bg-bg-app px-3 py-1.5 font-mono text-xs text-text-primary outline-none focus:border-primary" />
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
                        <textarea id="hitl-phase3-output-textarea" rows="6" placeholder="${isPhase1_5Waiting ? 'Pega aquí TODA la salida generada en la línea de comandos para que el agente la analice, valide el paso y registre las lecciones aprendidas en Engram...' : 'Pega aquí la salida completa de la ejecución en tu terminal (ej. resumen PASS de Vitest/tsc o traza del error para que el agente lo repare)...'}" class="w-full rounded-xl border border-border-default bg-bg-app p-3 font-mono text-xs text-text-primary outline-none focus:border-primary leading-relaxed"></textarea>
                      </div>

                      <label for="hitl-phase3-confirm-check" class="flex items-center gap-2 text-xs text-text-secondary cursor-pointer select-none">
                        <input id="hitl-phase3-confirm-check" type="checkbox" checked class="rounded border-border-default text-primary focus:ring-primary" />
                        <span>Confirmo haber ejecutado el comando en la carpeta del proyecto y adjunto su salida completa.</span>
                      </label>

                      <p id="hitl-phase3-error-msg" role="alert" class="hidden text-xs font-semibold text-red-400"></p>

                      <div class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-border-default">
                        <button id="hitl-phase3-reset-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${i18n.common.resetProcess}">
                          ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
                          <span>${i18n.common.restartFromScratch}</span>
                        </button>
                        <button id="hitl-phase3-submit-output-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 transition shadow-sm">
                          <span>&gt; Confirmar Ejecución Manual y Enviar Salida</span>
                        </button>
                      </div>
                    </div>`
                      : ''}
                  </div>
                `
      : ''
    }

            <!-- WIDGET INTERACTIVO HITL RESOLUCIÓN MANUAL (FASE 3 QA & BUILD / ESTANCAMIENTO) -->
            ${isManualResolutionHitlWaiting && pendingManualHitl
      ? `
                  <div id="hitl-manual-resolution-card" class="max-w-3xl w-full rounded-2xl border border-amber-500/50 bg-amber-500/5 p-6 shadow-sm space-y-4">
                    <div class="flex items-start gap-3">
                      <div class="text-amber-400 mt-0.5">
                        ${heroIcon('wrench-screwdriver', 'h-5 w-5')}
                      </div>
                      <div class="space-y-1">
                        <h3 class="font-display text-sm font-bold text-text-primary">Resolución Manual Requerida (Fase 3 · QA &amp; Build — HITL)</h3>
                        <p class="text-xs text-text-muted">${escapeHtml(pendingManualHitl.reason)}</p>
                      </div>
                    </div>

                    ${pendingManualHitl.repairHistorySummary && pendingManualHitl.repairHistorySummary.length > 0
          ? `
                      <div class="rounded-xl border border-border-default bg-bg-card p-3.5 text-xs text-text-secondary space-y-1">
                        <p class="font-bold text-text-primary">Progresión del bucle de auto-reparación:</p>
                        ${pendingManualHitl.repairHistorySummary.map((line) => `<p class="font-mono text-[11px]">• ${escapeHtml(line)}</p>`).join('')}
                      </div>
                    `
          : ''
        }

                    ${pendingManualHitl.implicatedPaths.length > 0
          ? `
                      <div class="rounded-xl border border-border-default bg-bg-app p-3 text-xs text-text-secondary space-y-1">
                        <p class="font-bold text-text-primary">Ficheros implicados:</p>
                        <div class="flex flex-wrap gap-1.5">
                          ${pendingManualHitl.implicatedPaths.map((p) => `<code class="rounded border border-border-default bg-bg-card px-2 py-0.5 font-mono text-[11px] text-amber-300">${escapeHtml(p)}</code>`).join('')}
                        </div>
                      </div>
                    `
          : ''
        }

                    <div class="space-y-1">
                      <label for="hitl-manual-notes-textarea" class="block text-[11px] font-semibold text-text-secondary">
                        Notas de resolución o cambios aplicados (opcional)
                      </label>
                      <textarea id="hitl-manual-notes-textarea" rows="3" placeholder="Describe brevemente qué has corregido en el workspace (o deja vacío y pulsa Confirmar para relanzar build y tests)..." class="w-full rounded-xl border border-border-default bg-bg-app p-3 text-xs text-text-primary outline-none focus:border-primary"></textarea>
                    </div>

                    <div class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-border-default">
                      <button id="hitl-manual-reset-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${i18n.common.resetProcess}">
                        ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
                        <span>${i18n.common.restartFromScratch}</span>
                      </button>
                      <button id="hitl-manual-confirm-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition shadow-sm">
                        <span>✅ Errores resueltos — Revalidar Fase 3 (QA &amp; Build)</span>
                      </button>
                    </div>
                  </div>
                `
      : ''
    }

            <!-- WIDGET INTERACTIVO HITL 2: FASE 4 (APROBACIÓN FORMAL DE NEGOCIO) -->
            ${isPhase4Waiting
      ? `
                  <div class="max-w-3xl w-full rounded-2xl border border-border-default bg-bg-card p-6 shadow-sm space-y-4">
                    <div class="flex items-center gap-3">
                      <div class="text-warning">
                        ${heroIcon('check-circle', 'h-5 w-5')}
                      </div>
                      <div>
                        <h3 class="font-display text-sm font-bold text-text-primary">Aprobación Formal de Negocio (Fase 4 - HITL)</h3>
                        <p class="text-xs text-text-muted mt-0.5">Todos los componentes han sido construidos y verificados con pruebas unitarias y pruebas integradas E2E.</p>
                      </div>
                    </div>

                    <div class="rounded-xl border border-border-default bg-bg-app p-3.5 text-xs text-text-secondary space-y-1.5">
                      <p>✓ <strong>Integración entre Componentes:</strong> ${timelineModel
        ? `${timelineModel.summary.componentsVerified}/${timelineModel.summary.componentsTotal} componente(s) verificados y contratos de imports/exports auditados.`
        : 'Contratos de imports/exports auditados.'
      }</p>
                      <p>${lastMessage.includes('Compilación real superada') || lastMessage.includes('EXITOSA')
        ? '✓ <strong>Gate de Compilación &amp; Regresión (Producción):</strong> Validado en host real mediante Tether CLI con los comandos del proyecto.'
        : '⚠️ <strong>Gate de Compilación en Host:</strong> Validación estática superada; conecta Tether CLI o ejecuta los scripts generados (<code class="font-mono">start.cmd</code> / <code class="font-mono">start.sh</code>) para confirmar el artefacto de producción.'
      }</p>
                      <p>${lastMessage.includes('Simulación Registrada')
        ? '⚠️ <strong>Pruebas E2E de Casos de Uso:</strong> Simulación registrada — requiere verificación interactiva antes de aprobar traspaso a producción.'
        : '✓ <strong>Pruebas E2E de Casos de Uso:</strong> Aserciones verificadas.'
      }</p>
                    </div>

                    <div class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                      <button id="hitl-phase4-reset-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-400 hover:bg-red-500/20 hover:text-red-300 transition" title="${i18n.common.resetProcess}">
                        ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
                        <span>${i18n.common.restartFromScratch}</span>
                      </button>
                      <div class="flex flex-col sm:flex-row items-center gap-3">
                        <button id="hitl-phase4-rerun-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 transition" title="Volver a ejecutar Fase 4 completa (E2E + Gate de Calidad para Producción)">
                          ${heroIcon('arrow-path', 'h-3.5 w-3.5')}
                          <span>Relanzar Fase 4</span>
                        </button>
                        <button id="hitl-reject-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-border-default bg-bg-app px-4 py-2 text-xs font-semibold text-warning hover:bg-bg-elevated transition">
                          ${heroIcon('arrow-path', 'h-4 w-4')}
                          <span>Rechazar / Activar Resiliencia (RCA)</span>
                        </button>
                        <button id="hitl-approve-btn" type="button" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-border-default bg-bg-card px-4 py-2 text-xs font-semibold text-text-primary hover:bg-bg-elevated transition shadow-sm">
                          <span>&gt; Otorgar Aprobación Formal de Negocio</span>
                        </button>
                      </div>
                    </div>
                  </div>
                `
      : ''
    }

            <!-- WIDGET DE REANUDACIÓN: Sesión SDLC detenida, interrumpida o con componentes pendientes antes de COMPLETED -->
            ${canResumeSdlc
      ? `
                  <div id="sdlc-resume-card" class="max-w-3xl w-full rounded-2xl border border-primary/30 bg-bg-card p-4 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div class="space-y-0.5 min-w-0">
                      <div class="text-xs font-bold text-text-primary flex items-center gap-1.5">
                        ${heroIcon('arrow-path', 'h-4 w-4 text-primary shrink-0')}
                        <span>${hasUnimplementedComponents ? `Quedan ${(timelineModel?.summary.componentsTotal ?? 0) - (timelineModel?.summary.componentsVerified ?? 0)} componente(s) sin implementar en` : isInterruptedMidRun ? 'Ejecución SDLC interrumpida a medias (tras recarga) en' : 'Ejecución SDLC detenida en'} <code class="font-mono text-primary">${escapeHtml(hasUnimplementedComponents ? '2_TECHNICAL_DESIGN_GATE' : effectiveCurrentPhase || 'SDLC')}</code></span>
                      </div>
                      <p class="text-[11px] text-text-muted">
                        El último checkpoint está guardado. Al reanudar se conservarán los componentes ya verificados y se completarán los pendientes/fallidos antes de pasar a Fase 3 (QA &amp; Builder).
                      </p>
                    </div>
                    <button id="btn-resume-sdlc" type="button" class="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/15 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/25 transition">
                      <span>▶ Reanudar ejecución</span>
                    </button>
                  </div>
                `
      : ''
    }

            <!-- Banner de Feedback en Tiempo Real (Fases Autónomas) -->
            <div data-thinking-pill="${sessionId}" class="${thinkingState?.isThinking || running ? 'flex' : 'hidden'
    } max-w-3xl items-center gap-3 rounded-xl border border-primary/30 bg-primary/10 px-4 py-3 text-xs text-primary shadow-sm">
              <span class="h-2.5 w-2.5 rounded-full bg-primary animate-ping shrink-0"></span>
              <div class="min-w-0 flex-1">
                <span data-thinking-phase="${sessionId}" class="font-bold">Ejecutando ciclo agéntico SDLC...</span>
                <p data-thinking-text="${sessionId}" class="truncate font-mono text-[11px] text-text-secondary mt-0.5">
                  ${escapeHtml(
      thinkingState?.thought?.trim()
        ? (thinkingState.thought.trim().length > 180
          ? `${thinkingState.thought.trim().slice(0, 180)}…`
          : thinkingState.thought.trim())
        : (thinkingState?.phase === 'executing_tools' && thinkingState.activeTool
          ? `Ejecutando herramienta ${thinkingState.activeTool}...`
          : 'Procesando paso en LangGraph...')
    )}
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
                placeholder="${i18n.workspace.promptPlaceholder}"
                class="flex-1 bg-transparent text-xs text-text-primary placeholder:text-text-muted outline-none"
              />
              ${running
      ? `
                    <button type="button" id="stop-agent-btn" class="inline-flex items-center gap-1.5 text-xs font-semibold text-red-500 hover:text-red-400 transition shrink-0">
                      ${heroIcon('stop', 'h-4 w-4')}
                      <span>${i18n.common.stop}</span>
                    </button>
                  `
      : `
                    <button type="submit" class="inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary hover:text-text-primary transition shrink-0">
                      <span>▷</span>
                      <span>${i18n.common.send}</span>
                    </button>
                  `
    }
            </form>
          </footer>
        </main>

        <!-- Drawer Lateral Opcional de Archivos (Slide-Over) -->
        <aside id="workspace-files-drawer" class="absolute top-0 right-0 h-full w-80 max-w-[85vw] transform transition-transform duration-300 ease-in-out border-l border-border-default bg-bg-sidebar shadow-2xl z-20 flex flex-col ${isFileDrawerOpen ? 'translate-x-0' : 'translate-x-full'
    }">
          <div class="flex items-center justify-between border-b border-border-default px-4 py-3 bg-bg-card">
            <div class="flex items-center gap-2 min-w-0">
              ${heroIcon('folder-open', 'h-4 w-4 text-primary shrink-0')}
              <span class="truncate text-xs font-semibold text-text-primary">
                ${handle ? escapeHtml(handle.name) : 'Explorador de Archivos'}
              </span>
            </div>
            <div class="flex items-center gap-1.5">
              <button id="btn-link-workspace-dir" class="inline-flex items-center gap-1 rounded-md border border-border-default bg-bg-app px-2 py-1 text-[11px] font-medium text-text-secondary hover:text-text-primary hover:bg-bg-elevated transition" title="Vincular carpeta física del disco local">
                ${heroIcon('folder-open', 'h-3 w-3 text-primary')}
                <span>${handle ? 'Cambiar' : 'Vincular'}</span>
              </button>
              <button id="close-files-drawer-btn" class="rounded-lg p-1 text-text-muted hover:bg-bg-elevated hover:text-text-primary">
                ${heroIcon('x-mark', 'h-4 w-4')}
              </button>
            </div>
          </div>

          <div class="flex-1 overflow-y-auto p-3 space-y-1">
            ${files.length > 0
      ? files
        .map((f) => {
          const isLocalLoop = f.path.startsWith('.localloop/')
          const isDoc = !isLocalLoop && (f.path.startsWith('doc/') || f.path.endsWith('.md'))
          const isSrc = f.path.startsWith('src/')
          const icon = isLocalLoop
            ? heroIcon('check-circle', 'h-3.5 w-3.5 shrink-0 text-emerald-400')
            : isDoc
              ? heroIcon('book-open', 'h-3.5 w-3.5 shrink-0 text-amber-400')
              : isSrc
                ? heroIcon('code-bracket', 'h-3.5 w-3.5 shrink-0 text-cyan-400')
                : heroIcon('document-text', 'h-3.5 w-3.5 shrink-0 text-text-muted')
          const badge = isLocalLoop
            ? '<span class="ml-auto rounded px-1.5 py-0.5 text-[9px] font-mono font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">LOCALLOOP</span>'
            : isDoc
              ? '<span class="ml-auto rounded px-1.5 py-0.5 text-[9px] font-mono font-bold bg-amber-500/15 text-amber-400 border border-amber-500/30">DOC</span>'
              : isSrc
                ? '<span class="ml-auto rounded px-1.5 py-0.5 text-[9px] font-mono font-bold bg-cyan-500/15 text-cyan-400 border border-cyan-500/30">SRC</span>'
                : ''

          return `
                      <button
                        data-open-file="${escapeHtml(f.path)}"
                        class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-xs transition ${selectedFilePath === f.path
              ? 'bg-primary/15 text-primary font-semibold'
              : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
            }"
                      >
                        ${icon}
                        <span class="truncate">${escapeHtml(f.path)}</span>
                        ${badge}
                      </button>
                    `
        })
        .join('')
      : `
                  <div class="rounded-xl border border-dashed border-border-default p-4 text-center">
                    <p class="text-xs font-semibold text-text-primary">No hay archivos en workspace</p>
                    <p class="mt-1 text-[11px] text-text-muted">Los componentes y documentación generados aparecerán aquí.</p>
                  </div>
                `
    }
          </div>
        </aside>
      </div>
    </div>
  `

  const doRerender = rerender ?? (() => void renderWorkspaceScreen(root, sessionId, rerender))
  bindLangToggle(doRerender)
  root.querySelector<HTMLButtonElement>('#theme-toggle')?.addEventListener('click', toggleTheme)

  // Drawer Toggle
  root.querySelector<HTMLButtonElement>('#toggle-files-drawer-btn')?.addEventListener('click', () => {
    isFileDrawerOpen = !isFileDrawerOpen
    const drawer = root.querySelector('#workspace-files-drawer')
    if (drawer) {
      drawer.classList.toggle('translate-x-full', !isFileDrawerOpen)
      drawer.classList.toggle('translate-x-0', isFileDrawerOpen)
    }
  })

  root.querySelector<HTMLButtonElement>('#close-files-drawer-btn')?.addEventListener('click', () => {
    isFileDrawerOpen = false
    const drawer = root.querySelector('#workspace-files-drawer')
    if (drawer) {
      drawer.classList.add('translate-x-full')
      drawer.classList.remove('translate-x-0')
    }
  })

  // Vincular carpeta física del disco local desde el drawer
  root.querySelector<HTMLButtonElement>('#btn-link-workspace-dir')?.addEventListener('click', async () => {
    try {
      const handle = await pickWorkspaceDirectory()
      if (handle) {
        const hostPath = (handle as any).path || getActiveWorkspacePath()
        await updateSessionMetrics(sessionId, {
          workspaceName: handle.name,
          workspacePath: hostPath,
        })
        session.workspaceName = handle.name
        session.workspacePath = hostPath
        syncWorkerEnvironment()
        void renderWorkspaceScreen(root, sessionId, rerender)
      }
    } catch (err) {
      console.warn('Vincular carpeta cancelado o error:', err)
    }
  })

  // Visualizador e Inspector de Archivos del Workspace
  root.querySelectorAll<HTMLButtonElement>('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const path = btn.getAttribute('data-open-file')
      if (!path) return
      try {
        const fileData = await readWorkspaceFile(path)
        selectedFilePath = path

        let viewerDialog = document.getElementById('workspace-file-viewer-dialog') as HTMLDialogElement | null
        if (!viewerDialog) {
          viewerDialog = document.createElement('dialog')
          viewerDialog.id = 'workspace-file-viewer-dialog'
          viewerDialog.className =
            'fixed inset-0 z-50 m-auto max-w-4xl w-[90vw] max-h-[85vh] rounded-2xl border border-border-default bg-bg-card p-6 shadow-2xl backdrop:bg-black/60 text-text-primary flex flex-col'
          document.body.appendChild(viewerDialog)
        }

        const isMd = path.endsWith('.md')
        let isPreviewMode = isMd

        const renderViewerBody = () => {
          if (isPreviewMode) {
            return `<div class="leading-relaxed space-y-3 text-text-primary text-xs select-text">${renderFormattedMarkdown(fileData.content)}</div>`
          }
          return `<pre class="font-mono text-xs text-text-secondary whitespace-pre-wrap leading-relaxed select-text">${escapeHtml(fileData.numberedContent)}</pre>`
        }

        viewerDialog.innerHTML = `
          <div class="flex items-center justify-between border-b border-border-default pb-3 shrink-0">
            <div class="flex items-center gap-2.5 min-w-0">
              ${heroIcon('document-text', 'h-5 w-5 text-primary shrink-0')}
              <h3 class="font-mono text-sm font-bold truncate text-text-primary">${escapeHtml(path)}</h3>
              <span class="rounded bg-bg-app px-2 py-0.5 font-mono text-[10px] text-text-muted">${fileData.totalLines} líneas</span>
            </div>
            <div class="flex items-center gap-2">
              ${isMd
            ? `<button id="toggle-file-preview-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-semibold text-primary hover:bg-bg-elevated transition">
                      <span>${isPreviewMode ? '🔢 Ver Código' : '👁️ Vista Previa'}</span>
                    </button>`
            : ''
          }
              <button id="copy-file-content-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
                <span>📋 Copiar</span>
              </button>
              <button id="download-file-btn" class="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-bg-app px-3 py-1.5 text-xs font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition">
                <span>⬇️ Descargar</span>
              </button>
              <button id="close-file-viewer-btn" class="rounded-lg p-1 text-text-muted hover:bg-bg-elevated hover:text-text-primary">
                ${heroIcon('x-mark', 'h-4 w-4')}
              </button>
            </div>
          </div>
          <div id="file-viewer-body-container" class="flex-1 overflow-auto mt-4 rounded-xl border border-border-default bg-bg-app p-4">
            ${renderViewerBody()}
          </div>
        `

        const updateViewerBody = () => {
          const bodyContainer = viewerDialog!.querySelector('#file-viewer-body-container')
          if (!bodyContainer) return
          bodyContainer.innerHTML = renderViewerBody()
          if (isPreviewMode) {
            void renderMermaidInDom(bodyContainer)
          }
          const toggleBtn = viewerDialog!.querySelector<HTMLButtonElement>('#toggle-file-preview-btn')
          if (toggleBtn) {
            toggleBtn.innerHTML = `<span>${isPreviewMode ? '🔢 Ver Código' : '👁️ Vista Previa'}</span>`
          }
        }

        if (isMd && isPreviewMode) {
          const bodyContainer = viewerDialog.querySelector('#file-viewer-body-container')
          if (bodyContainer) {
            void renderMermaidInDom(bodyContainer)
          }
        }

        viewerDialog.querySelector('#toggle-file-preview-btn')?.addEventListener('click', () => {
          isPreviewMode = !isPreviewMode
          updateViewerBody()
        })

        viewerDialog.querySelector('#copy-file-content-btn')?.addEventListener('click', async () => {
          await navigator.clipboard.writeText(fileData.content)
          const copyBtn = viewerDialog!.querySelector('#copy-file-content-btn')!
          copyBtn.innerHTML = '<span>✓ Copiado</span>'
          setTimeout(() => {
            copyBtn.innerHTML = '<span>📋 Copiar</span>'
          }, 2000)
        })

        viewerDialog.querySelector('#download-file-btn')?.addEventListener('click', () => {
          const blob = new Blob([fileData.content], { type: 'text/plain' })
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = path.split('/').pop() || 'file.txt'
          a.click()
          URL.revokeObjectURL(url)
        })

        viewerDialog.querySelector('#close-file-viewer-btn')?.addEventListener('click', () => {
          viewerDialog!.close()
        })

        viewerDialog.showModal()
      } catch (err) {
        console.error('Error al abrir archivo:', err)
      }
    })
  })

  // -----------------------------------------------------------------------------------
  // HANDLERS DEL WIZARD EN 3 PASOS DE FASE 0 & MODO MARKDOWN
  // -----------------------------------------------------------------------------------

  // Toggle vista Formulario <-> Markdown
  root.querySelector<HTMLButtonElement>('#toggle-p0-view-btn')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    isMarkdownView = !isMarkdownView
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  root.querySelector<HTMLButtonElement>('#btn-back-to-form')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    isMarkdownView = false
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  // Copiar plantilla Markdown al portapapeles
  root.querySelector<HTMLButtonElement>('#copy-p0-md-btn')?.addEventListener('click', async () => {
    syncP0StateFromDom(root)
    const md = generateP0Markdown(p0State)
    try {
      await navigator.clipboard.writeText(md)
      const btn = root.querySelector<HTMLButtonElement>('#copy-p0-md-btn')
      if (btn) btn.innerHTML = `<span>✓ ¡Copiado!</span>`
      setTimeout(() => {
        if (btn) btn.innerHTML = `<span>📋 Copiar Plantilla</span>`
      }, 2000)
    } catch (err) {
      console.error('No se pudo copiar al portapapeles', err)
    }
  })

  // Botón cargar plantilla de ejemplo completa
  root.querySelector<HTMLButtonElement>('#load-p0-example-btn')?.addEventListener('click', () => {
    loadExampleTemplate()
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  // Botón vaciar todos los campos manualmente introducidos
  root.querySelector<HTMLButtonElement>('#clear-p0-form-btn')?.addEventListener('click', () => {
    resetP0State({ preserveBusinessDefinition: false, initiativeTitle: session.title })
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  // Tabs de navegación directa entre sub-pasos
  root.querySelector<HTMLButtonElement>('#tab-p0-step-1')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    phase0SubStep = 1
    void renderWorkspaceScreen(root, sessionId, rerender)
  })
  root.querySelector<HTMLButtonElement>('#tab-p0-step-2')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    phase0SubStep = 2
    void renderWorkspaceScreen(root, sessionId, rerender)
  })
  root.querySelector<HTMLButtonElement>('#tab-p0-step-3')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    phase0SubStep = 3
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  // Botones de avance y retroceso
  root.querySelector<HTMLButtonElement>('#btn-goto-step-2')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    phase0SubStep = 2
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  root.querySelector<HTMLButtonElement>('#btn-backto-step-1')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    phase0SubStep = 1
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  root.querySelector<HTMLButtonElement>('#btn-goto-step-3')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    phase0SubStep = 3
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  root.querySelector<HTMLButtonElement>('#btn-backto-step-2')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    phase0SubStep = 2
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  // Handlers para carga de diseño conceptual o sistema de diseño en Paso 1
  const designDropzone = root.querySelector<HTMLElement>('#step1-design-dropzone')
  const designFileInput = root.querySelector<HTMLInputElement>('#step1-design-file-input')

  const handleDesignFile = (file: File) => {
    if (!file) return
    if (!file.type.startsWith('image/') && !file.name.toLowerCase().endsWith('.svg')) {
      alert('Por favor selecciona un archivo de imagen válido (PNG, JPG, WebP, SVG).')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      syncP0StateFromDom(root)
      p0State.designDocument = {
        name: file.name,
        mimeType: file.type || 'image/png',
        dataUrl: reader.result as string,
        size: file.size,
        description: p0State.designDocument?.description || '',
      }
      void renderWorkspaceScreen(root, sessionId, rerender)
    }
    reader.readAsDataURL(file)
  }

  if (designDropzone && designFileInput) {
    designDropzone.addEventListener('click', () => {
      designFileInput.click()
    })
    designFileInput.addEventListener('change', () => {
      const file = designFileInput.files?.[0]
      if (file) handleDesignFile(file)
    })
    designDropzone.addEventListener('dragover', (e) => {
      e.preventDefault()
      designDropzone.classList.add('border-primary', 'bg-primary/5')
    })
    designDropzone.addEventListener('dragleave', () => {
      designDropzone.classList.remove('border-primary', 'bg-primary/5')
    })
    designDropzone.addEventListener('drop', (e) => {
      e.preventDefault()
      designDropzone.classList.remove('border-primary', 'bg-primary/5')
      const file = e.dataTransfer?.files?.[0]
      if (file) handleDesignFile(file)
    })
  }

  root.querySelector<HTMLButtonElement>('#step1-remove-design-btn')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    p0State.designDocument = null
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  root.querySelector<HTMLInputElement>('#step1-design-desc-input')?.addEventListener('input', (e) => {
    if (p0State.designDocument) {
      p0State.designDocument.description = (e.target as HTMLInputElement).value
    }
  })

  // Añadir / eliminar elementos en Paso 1 (Necesidades)
  root.querySelector<HTMLButtonElement>('#add-need-btn')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    p0State.needsList.push({
      id: `NEED-${p0State.needsList.length + 1}`,
      description: '',
      expectedImpact: '',
    })
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  root.querySelectorAll<HTMLButtonElement>('[data-remove-need]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncP0StateFromDom(root)
      const idx = Number(btn.dataset.removeNeed)
      p0State.needsList.splice(idx, 1)
      void renderWorkspaceScreen(root, sessionId, rerender)
    })
  })

  // Conmutar entre Estándar de Arquitectura y MCP TOGAF (Paso 2)
  root.querySelectorAll<HTMLInputElement>('input[name="step2-arch-source"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      syncP0StateFromDom(root)
      p0State.architectureSource = radio.value === 'TOGAF_MCP' ? 'TOGAF_MCP' : 'STANDARD'
      void renderWorkspaceScreen(root, sessionId, rerender)
    })
  })

  // Actualizar en vivo la ayuda extendida al cambiar el estándar seleccionado (Paso 2)
  const step2StandardSelect = root.querySelector<HTMLSelectElement>('#step2-standard-select')
  step2StandardSelect?.addEventListener('change', () => {
    p0State.marketStandard = step2StandardSelect.value
    const helpEl = root.querySelector<HTMLElement>('#step2-standard-help')
    if (helpEl) {
      helpEl.innerHTML = renderArchitectureStandardHelpHtml(p0State.marketStandard)
    }
  })

  // Añadir / eliminar limitaciones As-Is (Paso 2)
  root.querySelector<HTMLButtonElement>('#add-cur-limit-btn')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    p0State.currentSituationLimitations.push('')
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  root.querySelectorAll<HTMLButtonElement>('[data-remove-cur-limit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncP0StateFromDom(root)
      const idx = Number(btn.dataset.removeCurLimit)
      p0State.currentSituationLimitations.splice(idx, 1)
      void renderWorkspaceScreen(root, sessionId, rerender)
    })
  })

  // Añadir / eliminar capacidades To-Be (Paso 2)
  root.querySelector<HTMLButtonElement>('#add-des-cap-btn')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    p0State.desiredSituationCapabilities.push('')
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  root.querySelectorAll<HTMLButtonElement>('[data-remove-des-cap]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncP0StateFromDom(root)
      const idx = Number(btn.dataset.removeDesCap)
      p0State.desiredSituationCapabilities.splice(idx, 1)
      void renderWorkspaceScreen(root, sessionId, rerender)
    })
  })

  // Añadir / eliminar hitos de transición (Paso 2)
  root.querySelector<HTMLButtonElement>('#add-trans-mile-btn')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    p0State.transitionMilestones.push('')
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  root.querySelectorAll<HTMLButtonElement>('[data-remove-trans-mile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncP0StateFromDom(root)
      const idx = Number(btn.dataset.removeTransMile)
      p0State.transitionMilestones.splice(idx, 1)
      void renderWorkspaceScreen(root, sessionId, rerender)
    })
  })

  // Añadir / eliminar componentes (Paso 3)
  root.querySelector<HTMLButtonElement>('#add-component-btn')?.addEventListener('click', () => {
    syncP0StateFromDom(root)
    p0State.components.push({
      componentId: `comp_module_${p0State.components.length + 1}`,
      name: 'Nuevo Componente de Arquitectura',
      action: 'CREATE',
      targetState: 'DESIRED',
      description: 'Responsabilidad y contratos de interfaz.',
      dependsOn: [],
    })
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  root.querySelectorAll<HTMLButtonElement>('[data-remove-comp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncP0StateFromDom(root)
      const idx = Number(btn.dataset.removeComp)
      p0State.components.splice(idx, 1)
      void renderWorkspaceScreen(root, sessionId, rerender)
    })
  })

  // Función común de envío de Fase 0 (Formulario o Markdown)
  let isSubmittingPhase0 = false
  const submitPhase0 = async () => {
    if (isSubmittingPhase0 || isSessionRunning(sessionId)) {
      return
    }
    isSubmittingPhase0 = true
    try {
      await submitPhase0Impl()
    } finally {
      isSubmittingPhase0 = false
    }
  }

  const submitPhase0Impl = async () => {
    let activeDir = getWorkspaceDirectoryHandle()
    let activePath = session.workspacePath || getActiveWorkspacePath()
    if (!activeDir || !activePath) {
      try {
        activeDir = await pickWorkspaceDirectory()
        activePath = (activeDir as any)?.path || getActiveWorkspacePath()
        syncWorkerEnvironment()
      } catch (err) {
        console.warn('Vincular carpeta cancelado:', err)
      }
    }
    if (!activeDir || !activePath) {
      alert('Debes indicar y vincular la carpeta física del workspace y su ruta absoluta en el anfitrión antes de iniciar la Fase 1.')
      return
    }

    await updateSessionMetrics(sessionId, {
      workspaceName: activeDir.name,
      workspacePath: activePath,
    })
    session.workspaceName = activeDir.name
    session.workspacePath = activePath

    syncP0StateFromDom(root)

    if (p0State.architectureSource === 'TOGAF_MCP' && !p0State.mcpUrl.trim()) {
      phase0SubStep = 2
      await renderWorkspaceScreen(root, sessionId, rerender)
      const mcpInput = root.querySelector<HTMLInputElement>('#step2-mcp-input')
      if (mcpInput) {
        mcpInput.setAttribute('aria-invalid', 'true')
        mcpInput.focus()
      }
      alert('Debes indicar la URL del servidor MCP de Arquitectura Empresarial TOGAF o seleccionar un estándar de la lista.')
      return
    }

    // Si el usuario modificó la iniciativa (Paso 1) pero dejó los componentes de plantilla inicial en el Paso 3,
    // sincronizar automáticamente los componentes con la iniciativa del usuario
    const isDefaultComps =
      p0State.components.length === 3 &&
      p0State.components[0]?.componentId === 'comp_core' &&
      p0State.components[1]?.componentId === 'comp_service' &&
      p0State.components[2]?.componentId === 'comp_ui'
    if (isDefaultComps && p0State.featureTitle !== 'Plataforma Web Modular') {
      const slug =
        p0State.featureTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 18) || 'app'
      p0State.components = [
        {
          componentId: `comp_${slug}_core`,
          name: `Motor de Dominio y Lógica Principal (${p0State.featureTitle})`,
          action: 'CREATE',
          targetState: 'DESIRED',
          description: `Entidades, contratos, estado y reglas de negocio para: ${p0State.rawBusinessLanguageText.slice(0, 140)}`,
          dependsOn: [],
        },
        {
          componentId: `comp_${slug}_service`,
          name: `Servicio de Aplicación y Orquestación (${p0State.featureTitle})`,
          action: 'CREATE',
          targetState: 'DESIRED',
          description:
            p0State.needsList[0]?.description ||
            `Coordinación de casos de uso y persistencia para ${p0State.featureTitle}.`,
          dependsOn: [`comp_${slug}_core`],
        },
        {
          componentId: `comp_${slug}_ui`,
          name: `Interfaz Interactiva y Punto de Entrada (${p0State.featureTitle})`,
          action: 'CREATE',
          targetState: 'DESIRED',
          description:
            p0State.needsList[1]?.description ||
            `Interfaz de usuario interactiva, eventos y presentación para ${p0State.featureTitle}.`,
          dependsOn: [`comp_${slug}_core`, `comp_${slug}_service`],
        },
      ]
    }

    // 1. Construir objeto estructurado de los 3 pasos
    const phase0ThreeStepPayload: Phase0ThreeStepData = {
      step1: {
        featureTitle: p0State.featureTitle,
        rawBusinessLanguageText: p0State.rawBusinessLanguageText,
        designDocument: p0State.designDocument || undefined,
        needsList: p0State.needsList.filter((n) => n.description.trim().length > 0),
      },
      step2: {
        architectureSource: p0State.architectureSource,
        marketStandard:
          p0State.architectureSource === 'TOGAF_MCP' ? TOGAF_MCP_STANDARD_ID : p0State.marketStandard,
        mcpUrl: p0State.architectureSource === 'TOGAF_MCP' ? p0State.mcpUrl.trim() : undefined,
        currentSituation: {
          title: p0State.currentSituationTitle,
          description: p0State.currentSituationTitle,
          limitationsOrCapabilities: p0State.currentSituationLimitations.filter((l) => l.trim().length > 0),
        },
        desiredSituation: {
          title: p0State.desiredSituationTitle,
          description: p0State.desiredSituationTitle,
          limitationsOrCapabilities: p0State.desiredSituationCapabilities.filter((c) => c.trim().length > 0),
        },
        transitionSituation: p0State.transitionSituationTitle.trim()
          ? {
            title: p0State.transitionSituationTitle,
            description: p0State.transitionSituationTitle,
            limitationsOrCapabilities: p0State.transitionMilestones.filter((m) => m.trim().length > 0),
          }
          : undefined,
      },
      step3: {
        featureComponentMappings: p0State.components.filter((c) => c.name.trim().length > 0),
      },
    }

    // 2. Guardar título formal de sesión y persistir la definición de negocio de Fase 0
    await updateSessionMetrics(sessionId, {
      title: p0State.featureTitle,
      phase0Data: phase0ThreeStepPayload,
    })

    // 3. Crear el mensaje de resumen para LangGraph
    const promptMessage =
      `## Definición Formal de Fase 0 (3 Pasos Completados)\n\n` +
      `### 1. Necesidades de Negocio\n` +
      `* **Iniciativa:** ${p0State.featureTitle}\n` +
      `* **Narrativa:** ${p0State.rawBusinessLanguageText}\n` +
      (p0State.designDocument
        ? `* **Diseño Gráfico Conceptual / Sistema de Diseño:** Documento adjunto "${p0State.designDocument.name}" (${p0State.designDocument.mimeType}${p0State.designDocument.description ? ` - ${p0State.designDocument.description}` : ''}). Documento integrado en el contexto base del workflow.\n`
        : '') +
      p0State.needsList.map((n) => `  - **${n.id}:** ${n.description} (Impacto: ${n.expectedImpact})`).join('\n') +
      `\n\n### 2. Arquitectura Empresarial (As-Is / To-Be / Transición)\n` +
      (p0State.architectureSource === 'TOGAF_MCP'
        ? `* **Origen de Arquitectura:** MCP Arquitectura Empresarial (TOGAF) | URL: ${p0State.mcpUrl.trim()}\n`
        : `* **Marco:** ${getArchitectureStandardShortLabel(p0State.marketStandard)} (\`${p0State.marketStandard}\`)\n`) +
      `* **Situación Actual (As-Is):** ${p0State.currentSituationTitle}\n` +
      p0State.currentSituationLimitations.map((l) => `  - [Limitación]: ${l}`).join('\n') +
      `\n* **Situación Deseada (To-Be):** ${p0State.desiredSituationTitle}\n` +
      p0State.desiredSituationCapabilities.map((c) => `  - [Capacidad Objetivo]: ${c}`).join('\n') +
      (p0State.transitionSituationTitle
        ? `\n* **Situación de Transición:** ${p0State.transitionSituationTitle}\n` +
        p0State.transitionMilestones.map((m) => `  - [Hito]: ${m}`).join('\n')
        : '') +
      `\n\n### 3. Arquitectura de Soluciones & Componentes\n` +
      p0State.components
        .map(
          (c) =>
            `* **[${c.action}] ${c.name}** (\`${c.componentId}\` - Estado: ${c.targetState}): ${c.description} (Depende de: ${c.dependsOn.join(', ') || 'Ninguno'})`,
        )
        .join('\n')

    // 4. Mostrar inmediatamente la respuesta humana en la conversación antes de iniciar cualquier actividad del agente
    await dispatchHumanTurnAndRun(promptMessage, phase0ThreeStepPayload)
  }

  // Conmutar entre pestaña de Conversación y Mapa & Timeline SDLC
  root.querySelectorAll<HTMLButtonElement>('[data-workspace-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      const nextTab = tabBtn.dataset.workspaceTab as 'chat' | 'timeline'
      if ((nextTab === 'chat' || nextTab === 'timeline') && nextTab !== activeWorkspaceTab) {
        activeWorkspaceTab = nextTab
        void renderWorkspaceScreen(root, sessionId, rerender)
      }
    })
  })

  // Enlazar interactividad de pastillas expandibles, filtros y detalle en Mapa & Timeline
  const timelineContainer = root.querySelector('#workspace-timeline-panel')
  if (timelineContainer && timelineModel && activeWorkspaceTab === 'timeline') {
    const rebindTimeline = () => {
      timelineContainer.innerHTML = renderSdlcTimelineView(timelineModel, timelineUiState)
      attachSdlcTimelineListeners(timelineContainer, timelineModel, timelineUiState, rebindTimeline)
    }
    attachSdlcTimelineListeners(timelineContainer, timelineModel, timelineUiState, rebindTimeline)
  }

  // Recupera permiso de escritura sobre el FileSystemDirectoryHandle guardado en IndexedDB
  // aprovechando el gesto de usuario (click/submit) antes de lanzar o reanudar un turno en el Worker.
  const ensureWorkspaceHandleForUserAction = async () => {
    const restored = await ensureWorkspaceDirectoryPermission().catch(() => undefined)
    if (restored) {
      syncWorkerEnvironment()
    }
  }

  // Persiste la respuesta humana en IndexedDB y repinta la conversación inmediatamente
  // ANTES de despachar cualquier actividad al Web Worker o al grafo SDLC.
  const dispatchHumanTurnAndRun = async (
    userPrompt: string,
    phase0Payload?: Phase0ThreeStepData,
  ) => {
    await ensureWorkspaceHandleForUserAction()
    activeStreamBatcher?.stop()
    updateHeaderStatusInDom(root, SessionStatus.RUNNING)
    updateLifecycleStepperInDom(root, sessionId)
    void runAgentSessionTurn(sessionId, userPrompt, phase0Payload, {
      beforeDispatch: async () => {
        await renderWorkspaceScreen(root, sessionId, rerender)
      },
    })
  }

  // Reanudar ejecución SDLC desde el último checkpoint guardado (chat, error banner y cabecera)
  const handleResumeSdlcClick = async () => {
    await dispatchHumanTurnAndRun('/resume')
  }
  root.querySelector<HTMLButtonElement>('#btn-resume-sdlc')?.addEventListener('click', handleResumeSdlcClick)
  root.querySelector<HTMLButtonElement>('#header-resume-sdlc-btn')?.addEventListener('click', handleResumeSdlcClick)
  root.querySelector<HTMLButtonElement>('#btn-error-resume-sdlc')?.addEventListener('click', handleResumeSdlcClick)

  // HITL Resolución Manual (Fase 3 QA & Build): confirmar corrección manual y revalidar Fase 3
  root.querySelector<HTMLButtonElement>('#hitl-manual-confirm-btn')?.addEventListener('click', async () => {
    const notesEl = root.querySelector<HTMLTextAreaElement>('#hitl-manual-notes-textarea')
    const notes = notesEl?.value.trim() || 'Errores resueltos manualmente en el workspace. Revalidar Fase 3.'
    await dispatchHumanTurnAndRun(notes)
  })
  root.querySelector<HTMLButtonElement>('#hitl-manual-reset-btn')?.addEventListener('click', async () => {
    if (window.confirm(i18n.common.resetProcessConfirm)) {
      await dispatchHumanTurnAndRun('/reset')
    }
  })

  // Vincular carpeta desde el banner de advertencia si no estaba vinculada
  root.querySelector<HTMLButtonElement>('#btn-banner-link-workspace')?.addEventListener('click', async () => {
    try {
      const handle = await pickWorkspaceDirectory()
      if (handle) {
        const hostPath = (handle as any).path || getActiveWorkspacePath()
        const wasError = session.status === SessionStatus.ERROR
        await updateSessionMetrics(sessionId, {
          workspaceName: handle.name,
          workspacePath: hostPath,
          status: wasError ? SessionStatus.IDLE : undefined,
        })
        session.workspaceName = handle.name
        session.workspacePath = hostPath
        if (wasError) {
          session.status = SessionStatus.IDLE
        }
        syncWorkerEnvironment()
        if (wasError && hostPath) {
          void runAgentSessionTurn(sessionId)
        }
        void renderWorkspaceScreen(root, sessionId, rerender)
      }
    } catch (err) {
      console.warn('Vincular carpeta cancelado:', err)
    }
  })

  root.querySelector<HTMLButtonElement>('#btn-banner-save-path')?.addEventListener('click', async () => {
    const input = root.querySelector<HTMLInputElement>('#banner-workspace-path-input')
    const val = input?.value.trim()
    if (!val || !isAbsoluteOsPath(val)) {
      alert('Debes introducir una ruta física absoluta válida del sistema operativo (ej: C:/Users/alvar/git/mi-proyecto o /home/user/proyecto).')
      return
    }
    const normalized = val.replace(/\\/g, '/')
    setActiveWorkspacePath(normalized)
    const wasError = session.status === SessionStatus.ERROR
    await updateSessionMetrics(sessionId, {
      workspacePath: normalized,
      status: wasError ? SessionStatus.IDLE : undefined,
    })
    session.workspacePath = normalized
    if (wasError) {
      session.status = SessionStatus.IDLE
    }
    syncWorkerEnvironment()
    if (wasError) {
      void runAgentSessionTurn(sessionId)
    }
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  // Botones finales: Completar Fase 0 (desde Formulario o desde Markdown)
  root.querySelector<HTMLButtonElement>('#btn-complete-phase0')?.addEventListener('click', submitPhase0)
  root.querySelector<HTMLButtonElement>('#btn-complete-phase0-from-md')?.addEventListener('click', submitPhase0)

  // Reiniciar proceso desde cero en cualquier momento (Header, Errores, HITL 1 y HITL 2)
  const handleResetFromScratch = async () => {
    if (window.confirm(i18n.common.resetProcessConfirm)) {
      activeStreamBatcher?.stop()
      await resetAgentSessionFromScratch(sessionId)
      resetP0State()
      await renderWorkspaceScreen(root, sessionId, rerender)
    }
  }

  root.querySelector<HTMLButtonElement>('#reset-session-from-scratch-btn')?.addEventListener('click', handleResetFromScratch)
  root.querySelector<HTMLButtonElement>('#btn-error-reset-from-scratch')?.addEventListener('click', handleResetFromScratch)
  root.querySelector<HTMLButtonElement>('#hitl-phase1-reset-btn')?.addEventListener('click', handleResetFromScratch)
  root.querySelector<HTMLButtonElement>('#hitl-phase2-reset-btn')?.addEventListener('click', handleResetFromScratch)
  root.querySelector<HTMLButtonElement>('#hitl-phase2-build-reset-btn')?.addEventListener('click', handleResetFromScratch)
  root.querySelector<HTMLButtonElement>('#hitl-phase3-reset-btn')?.addEventListener('click', handleResetFromScratch)
  root.querySelector<HTMLButtonElement>('#hitl-phase4-reset-btn')?.addEventListener('click', handleResetFromScratch)

  // Handlers HITL Fase 2.3 (Construcción): 1) Corregido manualmente -> Revalidar 2.3, 2) Clean Slate + Re-implementar desde cero
  root.querySelector<HTMLButtonElement>('#hitl-phase2-build-revalidate-btn')?.addEventListener('click', async () => {
    const cardEl = root.querySelector<HTMLElement>('#hitl-phase2-build-card')
    const compId = cardEl?.getAttribute('data-component-id') || pendingPhase2BuildHitl?.componentId || 'componente'
    const notesVal = root.querySelector<HTMLInputElement>('#hitl-phase2-build-notes-input')?.value.trim() || ''
    const formatted = formatPhase2BuildHitlSubmission({
      decision: 'revalidate_manual',
      componentId: compId,
      implementationNotes: notesVal || undefined,
    })
    await dispatchHumanTurnAndRun(formatted)
  })

  root.querySelector<HTMLButtonElement>('#hitl-phase2-build-reimplement-btn')?.addEventListener('click', async () => {
    const cardEl = root.querySelector<HTMLElement>('#hitl-phase2-build-card')
    const compId = cardEl?.getAttribute('data-component-id') || pendingPhase2BuildHitl?.componentId || 'componente'
    const notesVal = root.querySelector<HTMLInputElement>('#hitl-phase2-build-notes-input')?.value.trim() || ''
    const formatted = formatPhase2BuildHitlSubmission({
      decision: 'reimplement_clean',
      componentId: compId,
      implementationNotes: notesVal || undefined,
    })
    await dispatchHumanTurnAndRun(formatted)
  })

  // Handlers HITL Fase 2.2 (Gatekeeper): Re-validar Fase 2.2, 1) Aceptar anotando deuda técnica, 2) Instrucciones por conflicto hacia Fase 2.1
  root.querySelector<HTMLButtonElement>('#hitl-phase2-revalidate-btn')?.addEventListener('click', async () => {
    const cardEl = root.querySelector<HTMLElement>('#hitl-phase2-gatekeeper-card')
    const compId = cardEl?.getAttribute('data-component-id') || pendingPhase2Hitl?.componentId || 'componente'
    const notesVal = root.querySelector<HTMLInputElement>('#hitl-phase2-notes-input')?.value.trim() || ''
    const formatted = formatPhase2GatekeeperHitlSubmission({
      decision: 'revalidate',
      componentId: compId,
      origin: pendingPhase2Hitl?.origin,
      generalNotes: notesVal || undefined,
    })
    await dispatchHumanTurnAndRun(formatted)
  })

  root.querySelector<HTMLButtonElement>('#hitl-phase2-accept-debt-btn')?.addEventListener('click', async () => {
    const cardEl = root.querySelector<HTMLElement>('#hitl-phase2-gatekeeper-card')
    const compId = cardEl?.getAttribute('data-component-id') || pendingPhase2Hitl?.componentId || 'componente'
    const notesVal = root.querySelector<HTMLInputElement>('#hitl-phase2-notes-input')?.value.trim() || ''
    const formatted = formatPhase2GatekeeperHitlSubmission({
      decision: 'accept_with_debt',
      componentId: compId,
      generalNotes: notesVal || undefined,
    })
    await dispatchHumanTurnAndRun(formatted)
  })

  root.querySelector<HTMLButtonElement>('#hitl-phase2-send-instructions-btn')?.addEventListener('click', async () => {
    const cardEl = root.querySelector<HTMLElement>('#hitl-phase2-gatekeeper-card')
    const compId = cardEl?.getAttribute('data-component-id') || pendingPhase2Hitl?.componentId || 'componente'
    const errEl = root.querySelector<HTMLElement>('#hitl-phase2-error-msg')
    const notesVal = root.querySelector<HTMLInputElement>('#hitl-phase2-notes-input')?.value.trim() || ''
    const inputs = Array.from(root.querySelectorAll<HTMLTextAreaElement>('.hitl-phase2-conflict-input'))
    const instructionsByConflict = inputs
      .map((el) => ({
        conflictId: el.getAttribute('data-conflict-id') || 'CONFLICT-1',
        point: el.getAttribute('data-conflict-point') || '',
        instruction: el.value.trim(),
      }))
      .filter((item) => item.instruction.length > 0)

    if (instructionsByConflict.length === 0) {
      if (errEl) {
        errEl.textContent = 'Indica al menos una instrucción en las cajas de los puntos conflictivos antes de relanzar Fase 2.1.'
        errEl.classList.remove('hidden')
      }
      inputs[0]?.focus()
      return
    }
    errEl?.classList.add('hidden')

    const formatted = formatPhase2GatekeeperHitlSubmission({
      decision: 'provide_instructions',
      componentId: compId,
      instructionsByConflict,
      generalNotes: notesVal || undefined,
    })
    await dispatchHumanTurnAndRun(formatted)
  })

  // Handlers HITL Fase 3: Conexión Tether alternativa o Ejecución Manual Asistida
  root.querySelector<HTMLButtonElement>('#hitl-phase3-copy-cmd-btn')?.addEventListener('click', async (ev) => {
    const cmdVal = root.querySelector<HTMLInputElement>('#hitl-phase3-cmd-input')?.value.trim() || ''
    const btn = ev.currentTarget as HTMLButtonElement
    if (cmdVal && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(cmdVal).catch(() => { })
      const orig = btn.textContent
      btn.textContent = 'Copiado ✓'
      setTimeout(() => {
        btn.textContent = orig
      }, 1400)
    }
  })

  root.querySelector<HTMLButtonElement>('#hitl-phase3-tether-btn')?.addEventListener('click', async () => {
    await dispatchHumanTurnAndRun(
      `${TETHER_CONNECTED_RETRY_MARKER}\nHe conectado y autorizado Tether MCP como método alternativo. Reanuda la validación unitaria automática.`,
    )
  })

  root.querySelector<HTMLButtonElement>('#hitl-phase3-submit-output-btn')?.addEventListener('click', async () => {
    const confirmEl = root.querySelector<HTMLInputElement>('#hitl-phase3-confirm-check')
    const cmdEl = root.querySelector<HTMLInputElement>('#hitl-phase3-cmd-input')
    const exitEl = root.querySelector<HTMLSelectElement>('#hitl-phase3-exitcode-select')
    const outEl = root.querySelector<HTMLTextAreaElement>('#hitl-phase3-output-textarea')
    const errEl = root.querySelector<HTMLElement>('#hitl-phase3-error-msg')

    const confirmed = Boolean(confirmEl?.checked)
    const command = cmdEl?.value.trim() || phase3RequestedCmd
    const exitCode = Number(exitEl?.value ?? '0')
    const output = outEl?.value.trim() || ''

    if (!confirmed) {
      if (errEl) {
        errEl.textContent = 'Debes confirmar que has ejecutado el comando solicitado antes de enviar el resultado.'
        errEl.classList.remove('hidden')
      }
      return
    }
    if (!output) {
      if (errEl) {
        errEl.textContent = 'Pega la salida obtenida en tu terminal para que el agente pueda validarla con rigor.'
        errEl.classList.remove('hidden')
      }
      outEl?.focus()
      return
    }
    errEl?.classList.add('hidden')

    const formattedSubmission = formatManualExecutionSubmissionPrompt({
      command,
      exitCode: Number.isFinite(exitCode) ? exitCode : 0,
      output,
      componentId: phase3RequestedCompId || undefined,
    })

    await dispatchHumanTurnAndRun(formattedSubmission)
  })

  // Submit interactivo HITL: FASE 1 (Aprobación formal de planificación)
  root.querySelector<HTMLButtonElement>('#hitl-phase1-approve-btn')?.addEventListener('click', async () => {
    const input = root.querySelector<HTMLInputElement>('#chat-prompt-input')
    const customText = input?.value.trim()
    if (input) input.value = ''
    await dispatchHumanTurnAndRun(
      customText && customText.length > 0 ? customText : PHASE1_DIRECT_APPROVAL_MARKER,
    )
  })

  // Relanzamiento forzado de Fase 4 (cabecera y tarjeta HITL de Fase 4)
  const handleForceRerunPhase4 = async () => {
    await dispatchHumanTurnAndRun('/rerun-phase4')
  }

  root.querySelector<HTMLButtonElement>('#header-rerun-phase4-btn')?.addEventListener('click', () => {
    void handleForceRerunPhase4()
  })

  root.querySelector<HTMLButtonElement>('#hitl-phase4-rerun-btn')?.addEventListener('click', () => {
    void handleForceRerunPhase4()
  })

  // Submit interactivo HITL 2: FASE 4 (Aprobación Formal)
  root.querySelector<HTMLButtonElement>('#hitl-approve-btn')?.addEventListener('click', async () => {
    await dispatchHumanTurnAndRun('Aprobación formal de negocio concedida.')
  })

  root.querySelector<HTMLButtonElement>('#hitl-reject-btn')?.addEventListener('click', async () => {
    await dispatchHumanTurnAndRun('Rechazo de negocio: Activar análisis de causa raíz (RCA).')
  })

  // Formulario libre de chat
  root.querySelector<HTMLFormElement>('#chat-prompt-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const input = root.querySelector<HTMLInputElement>('#chat-prompt-input')
    const text = input?.value.trim() ?? ''
    if (!text) return
    input!.value = ''

    if (
      /^\s*(\/reset|\/restart|reiniciar(\s+(el\s+)?(proceso|sesi[oó]n))?|iniciar(\s+(el\s+)?proceso)?\s+desde\s+cero|empezar\s+de\s+nuevo)\s*$/i.test(
        text,
      )
    ) {
      await handleResetFromScratch()
      return
    }

    activeStreamBatcher?.stop()
    updateHeaderStatusInDom(root, SessionStatus.RUNNING)
    updateLifecycleStepperInDom(root, sessionId)

    if (isPhase0Waiting) {
      syncP0StateFromDom(root)
      if (text.includes('**Iniciativa:**') || text.includes('## 1.')) {
        parseP0Markdown(text)
      } else {
        const firstLine = text.split(/\r?\n/)[0]?.replace(/^[#*\-\d\.\s]+/, '').trim() || ''
        const titleCandidate =
          firstLine.length > 4 && firstLine.length <= 80
            ? firstLine
            : text.slice(0, 60).trim()
        p0State.featureTitle = titleCandidate || p0State.featureTitle
        p0State.rawBusinessLanguageText = text
        const bulletLines = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => /^[-*\d]/.test(l))
        if (bulletLines.length > 0) {
          p0State.needsList = bulletLines.slice(0, 6).map((l, idx) => ({
            id: `NEED-${idx + 1}`,
            description: l.replace(/^[-*\d\.\)\s]+/, '').trim(),
            expectedImpact: 'Cumplimiento del requerimiento funcional solicitado por el usuario.',
          }))
        } else {
          p0State.needsList = [
            {
              id: 'NEED-1',
              description: text,
              expectedImpact: 'Entrega funcional completa conforme a la respuesta del usuario.',
            },
          ]
        }
      }

      const slug =
        p0State.featureTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 18) || 'app'
      const isDefaultComps =
        p0State.components.length === 3 &&
        p0State.components[0]?.componentId === 'comp_core' &&
        p0State.components[1]?.componentId === 'comp_service'
      if (isDefaultComps) {
        p0State.components = [
          {
            componentId: `comp_${slug}_core`,
            name: `Motor de Dominio y Lógica Principal (${p0State.featureTitle})`,
            action: 'CREATE',
            targetState: 'DESIRED',
            description: `Entidades, contratos y lógica principal para: ${text.slice(0, 140)}`,
            dependsOn: [],
          },
          {
            componentId: `comp_${slug}_service`,
            name: `Servicio de Aplicación y Estado (${p0State.featureTitle})`,
            action: 'CREATE',
            targetState: 'DESIRED',
            description: `Orquestación de casos de uso y gestión de datos para ${p0State.featureTitle}.`,
            dependsOn: [`comp_${slug}_core`],
          },
          {
            componentId: `comp_${slug}_ui`,
            name: `Interfaz Interactiva y Presentación (${p0State.featureTitle})`,
            action: 'CREATE',
            targetState: 'DESIRED',
            description: `Renderizado, controles interactivos y vista principal para ${p0State.featureTitle}.`,
            dependsOn: [`comp_${slug}_core`, `comp_${slug}_service`],
          },
        ]
      }

      await updateSessionTitle(sessionId, p0State.featureTitle)
      const chatPhase0Payload: Phase0ThreeStepData = {
        step1: {
          featureTitle: p0State.featureTitle,
          rawBusinessLanguageText: p0State.rawBusinessLanguageText,
          designDocument: p0State.designDocument || undefined,
          needsList: p0State.needsList.filter((n) => n.description.trim().length > 0),
        },
        step2: {
          architectureSource: p0State.architectureSource,
          marketStandard:
            p0State.architectureSource === 'TOGAF_MCP' ? TOGAF_MCP_STANDARD_ID : p0State.marketStandard,
          mcpUrl: p0State.architectureSource === 'TOGAF_MCP' ? p0State.mcpUrl.trim() : undefined,
          currentSituation: {
            title: p0State.currentSituationTitle,
            description: p0State.currentSituationTitle,
            limitationsOrCapabilities: p0State.currentSituationLimitations.filter((l) => l.trim().length > 0),
          },
          desiredSituation: {
            title: p0State.desiredSituationTitle,
            description: p0State.desiredSituationTitle,
            limitationsOrCapabilities: p0State.desiredSituationCapabilities.filter((c) => c.trim().length > 0),
          },
        },
        step3: {
          featureComponentMappings: p0State.components.filter((c) => c.name.trim().length > 0),
        },
      }
      await dispatchHumanTurnAndRun(text, chatPhase0Payload)
      return
    }

    await dispatchHumanTurnAndRun(text)
  })

  // Botón detener ejecución
  root.querySelector<HTMLButtonElement>('#stop-agent-btn')?.addEventListener('click', () => {
    activeStreamBatcher?.stop()
    cancelAgentSession(sessionId)
    void renderWorkspaceScreen(root, sessionId, rerender)
  })

  // Iniciar / reactivar acumulador en memoria (solo pinta al finalizar cada fase/streaming)
  if (!activeStreamBatcher) {
    activeStreamBatcher = new StreamingQueueBatcher()
  }
  activeStreamBatcher.start(sessionId, root)

  // Suscripción a eventos de streaming: acumula intermedios en memoria y pinta solo los finalizados
  activeStreamListener?.()
  activeStreamListener = onAgentStreamChunk((evt) => {
    if (evt.sessionId !== sessionId) return
    activeStreamBatcher?.enqueue(evt)
  })

  // Suscripción a avances y finalización de turnos para repintar la UI si cambia el estado (ej. pausa en WAITING_APPROVAL de Fase 1/4)
  activeProgressListener?.()
  activeProgressListener = onAgentProgress(async (sId) => {
    if (sId !== sessionId) return
    if (!isSessionRunning(sessionId)) {
      activeStreamBatcher?.stop()
      await renderWorkspaceScreen(root, sessionId, rerender)
    } else {
      updateHeaderStatusInDom(root, SessionStatus.RUNNING)
    }
  })

  // Suscripción a avisos discretos de estado del agente para actualizar el stepper y la pastilla de progreso
  activeThinkingListener?.()
  activeThinkingListener = onAgentThinking(async (state) => {
    if (state.sessionId !== sessionId) return
    if (state.isThinking || isSessionRunning(sessionId)) {
      updateHeaderStatusInDom(root, SessionStatus.RUNNING)
    }
    const pill = root.querySelector(`[data-thinking-pill="${sessionId}"]`)
    if (pill) {
      pill.classList.toggle('hidden', !state.isThinking)
      pill.classList.toggle('flex', state.isThinking)
    }
    const text = root.querySelector(`[data-thinking-text="${sessionId}"]`)
    if (text) {
      const discreteNotice = (state.thought || '').trim()
      text.textContent = discreteNotice
        ? (discreteNotice.length > 180 ? `${discreteNotice.slice(0, 180)}…` : discreteNotice)
        : state.phase === 'executing_tools' && state.activeTool
          ? `Ejecutando herramienta ${state.activeTool}...`
          : 'Procesando paso en LangGraph...'
    }
    updateLifecycleStepperInDom(root, sessionId, undefined, state.sdlcPhase)

    // Si el turno finalizó su procesamiento y la sesión ya no está corriendo, asegurar refresco completo
    if (!state.isThinking && !isSessionRunning(sessionId)) {
      activeStreamBatcher?.stop()
      await renderWorkspaceScreen(root, sessionId, rerender)
    }
  })

  // Renderizado de diagramas Mermaid en los mensajes existentes
  void renderMermaidInDom(root)

  // Restaurar scroll o enfocar la propuesta más reciente y el bloque HITL sin saltar arriba
  const newScrollEl = root.querySelector<HTMLElement>('#chat-messages-scroll')
  if (newScrollEl) {
    const lastVisibleIsUser = visibleMessages[visibleMessages.length - 1]?.role === 'user'
    if (running && lastVisibleIsUser) {
      newScrollEl.scrollTop = newScrollEl.scrollHeight
    } else if (hadLiveBubble || wasNearBottom || isPhase1Waiting || isPhase3Waiting || isPhase4Waiting) {
      // Mostrar el inicio de la última pastilla del agente si existe para que el usuario pueda revisarla antes de confirmar
      const assistantCards = newScrollEl.querySelectorAll<HTMLElement>('[data-message-role="assistant"]')
      const lastAssistantCard = assistantCards.length > 0 ? assistantCards[assistantCards.length - 1] : null
      if (hadLiveBubble && lastAssistantCard && (isPhase1Waiting || isPhase3Waiting || isPhase4Waiting)) {
        const cardTop = Math.max(0, lastAssistantCard.offsetTop - 24)
        newScrollEl.scrollTop = cardTop
      } else {
        newScrollEl.scrollTop = newScrollEl.scrollHeight
      }
    } else if (prevScrollTop > 0) {
      newScrollEl.scrollTop = prevScrollTop
    }
  }
}

export { renderWorkspaceScreen as renderAgentWorkspace }
