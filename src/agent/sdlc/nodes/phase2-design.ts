import { trace } from '../../../diagnostics'
import {
  getLatestScopedEngramArtifact,
  saveSdlcPhaseArtifact,
  upsertScopedEngramArtifact,
} from '../../../memory/engram-memory'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import {
  assemblePhaseContext,
  buildComponentScaffoldContract,
  formatComponentScaffoldContractMarkdown,
  formatE2eInterfaceAtlasMarkdown,
  formatPlatformScaffoldingRequirementsMarkdown,
} from '../../context/context-assembler'
import type {
  ComponentInterfaceDigest,
  ComponentNode,
  ComponentScaffoldContract,
  ExternalUiComponentSpec,
  FileImplementationSpec,
  GatekeeperDecision,
  PendingPhase2GatekeeperHitl,
  Phase2GatekeeperConflictItem,
  Phase2GatekeeperHitlResponse,
  SDLCStateType,
  TechnicalDebtRecord,
  TechnicalDesignProposal,
  TechnicalSpecArtifactRef,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { generateComponentDesign } from '../codegen/component-design'
import { generateComponentCode } from '../codegen/component-codegen'
import { extractComponentInterfaceDigest } from '../../context/interface-digest-extractor'
import {
  buildPhase2FileSpecDocPath,
  ComponentSubagentPool,
  getSubAgentToolSpecs,
  hasSubagentRunnerOverride,
  renderPartialFileSpecMarkdown,
  renderSubagentExecutionLogEntry,
  SUB_AGENT_TOOL_NAME,
  SUB_AGENT_WORKING_TOOL_NAME,
  type SubagentFileTaskInput,
} from '../execution/subagent-file-worker'
import { resolveLocalloopDocPath } from '../guardrails'
import { hasExplicitFileExtension, isTestFilePath, resolveComponentProjectContext, scopePathToProjectRoot } from '../project-paths'
import { readWorkspaceFile, writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import { extractAndPersistGatekeeperGuardrails } from '../../context/error-learning'

import {
  PHASE2_HITL_ACCEPT_DEBT_MARKER,
  PHASE2_HITL_INSTRUCTIONS_MARKER,
  formatPhase2GatekeeperHitlSubmission,
} from '../hitl-markers'
export {
  PHASE2_HITL_ACCEPT_DEBT_MARKER,
  PHASE2_HITL_INSTRUCTIONS_MARKER,
  formatPhase2GatekeeperHitlSubmission,
}

export const MAX_PHASE2_GATEKEEPER_AUTO_RETRIES = 2

export interface Phase2GatekeeperFeedbackContext {
  componentId: string
  attempt: number
  fromHumanHitl?: boolean
  summary: string
  conflicts: Phase2GatekeeperConflictItem[]
  humanInstructions?: Array<{
    conflictId: string
    point: string
    instruction: string
  }>
  generalNotes?: string
}

/**
 * Parsea la respuesta humana (desde el widget HITL o el chat libre) para `node_phase2_gatekeeper_hitl`.
 */
export function parsePhase2GatekeeperHitlUserResponse(
  rawText: string,
  pendingHitl: PendingPhase2GatekeeperHitl,
): Phase2GatekeeperHitlResponse | null {
  const text = (rawText || '').trim()
  if (!text) return null
  const nowIso = new Date().toISOString()

  if (text.includes(PHASE2_HITL_ACCEPT_DEBT_MARKER)) {
    const notesMatch = text.match(/Notas adicionales:\s*([\s\S]+)$/i)
    return {
      decision: 'accept_with_debt',
      generalNotes: notesMatch?.[1]?.trim(),
      submittedAt: nowIso,
    }
  }

  if (text.includes(PHASE2_HITL_INSTRUCTIONS_MARKER)) {
    const instructionsByConflict: Array<{ conflictId: string; point: string; instruction: string }> = []
    const lineRegex = /^\s*-\s*\[([^\]]+)\]\s*(?:\(([^)]*)\))?\s*:\s*(.+)$/gm
    let match: RegExpExecArray | null
    while ((match = lineRegex.exec(text)) !== null) {
      const conflictId = match[1].trim()
      const matchedConflict = pendingHitl.conflicts.find((c) => c.id === conflictId)
      instructionsByConflict.push({
        conflictId,
        point: matchedConflict?.point || match[2]?.trim() || conflictId,
        instruction: match[3].trim(),
      })
    }
    const notesMatch = text.match(/Notas adicionales:\s*([\s\S]+)$/i)
    return {
      decision: 'provide_instructions',
      instructionsByConflict,
      generalNotes: notesMatch?.[1]?.trim(),
      submittedAt: nowIso,
    }
  }

  // Fallback para respuesta en lenguaje natural desde el chat
  const lower = text.toLowerCase()
  const isAcceptDebt =
    /\b(deuda\s*t[eé]cnica|aceptar\s+con\s+deuda|aceptar\s+deuda|anotar\s+deuda|accept[_\s]+with[_\s]+debt|apruebo\s+con\s+deuda)\b/i.test(
      lower,
    )
  if (isAcceptDebt) {
    return {
      decision: 'accept_with_debt',
      generalNotes: text,
      submittedAt: nowIso,
    }
  }

  // Si el usuario escribe instrucciones concretas directamente, tratarlo como camino 2
  if (text.length >= 6) {
    const fallbackConflicts =
      pendingHitl.conflicts.length > 0
        ? pendingHitl.conflicts
        : [{ id: 'CONFLICT-1', point: pendingHitl.summary, expectedImpact: 'Impacto en integración/desarrollo' }]
    return {
      decision: 'provide_instructions',
      instructionsByConflict: fallbackConflicts.map((c) => ({
        conflictId: c.id,
        point: c.point,
        instruction: text,
      })),
      generalNotes: text,
      submittedAt: nowIso,
    }
  }

  return null
}

function normalizeGatekeeperConflicts(
  rawConflicts: Array<{ point?: unknown; expectedImpact?: unknown }> | undefined,
  rawReasons: unknown[] | undefined,
): Phase2GatekeeperConflictItem[] {
  const items: Phase2GatekeeperConflictItem[] = []
  if (Array.isArray(rawConflicts)) {
    rawConflicts.forEach((c, idx) => {
      const point = String(c?.point || '').trim()
      if (!point) return
      const expectedImpact =
        String(c?.expectedImpact || '').trim() ||
        'Riesgo de desalineación arquitectónica o errores de integración en Fase 3.'
      items.push({
        id: `CONFLICT-${idx + 1}`,
        point,
        expectedImpact,
      })
    })
  }
  if (items.length === 0 && Array.isArray(rawReasons)) {
    rawReasons.forEach((r, idx) => {
      const point = String(r || '').trim()
      if (!point) return
      items.push({
        id: `CONFLICT-${idx + 1}`,
        point,
        expectedImpact: 'Riesgo de incumplimiento funcional o desajuste en contratos con dependencias durante Fase 3.',
      })
    })
  }
  return items
}

function evaluateGatekeeperVerdict(params: {
  toolCalls: Array<{ name: string; args: Record<string, unknown> }>
  content: string
  usedFallback?: boolean
}): {
  rejected: boolean
  rationale?: string
  conflicts: Phase2GatekeeperConflictItem[]
} {
  const rejectCall = params.toolCalls.find((tc) => tc.name === 'reject_with_redesign')
  if (rejectCall) {
    const conflicts = normalizeGatekeeperConflicts(
      rejectCall.args.conflicts as Array<{ point?: unknown; expectedImpact?: unknown }> | undefined,
      rejectCall.args.rejectionReasons as unknown[] | undefined,
    )
    return {
      rejected: true,
      conflicts:
        conflicts.length > 0
          ? conflicts
          : [
              {
                id: 'CONFLICT-1',
                point: 'El diseño de Fase 2.1 requiere ajustes para alinearse con la arquitectura de solución y dependencias.',
                expectedImpact: 'Riesgo de retrabajo o fallos de integración en Fase 3.',
              },
            ],
    }
  }

  const approveCall = params.toolCalls.find((tc) => tc.name === 'approve_design')
  if (approveCall) {
    return {
      rejected: false,
      rationale: String(approveCall.args.rationale || '').trim() || undefined,
      conflicts: [],
    }
  }

  if (params.usedFallback) {
    return { rejected: false, conflicts: [] }
  }

  // Respaldo si el modelo respondió en texto sin invocar tool
  const verdictLine = params.content.match(/veredicto[^:\n]*:\s*([^\n]+)/i)?.[1] || ''
  const explicitReject =
    /\b(RECHAZADO|REJECTED_NEEDS_REDESIGN|NO\s+CUMPLE|REQUIERE\s+AJUSTE)\b/i.test(verdictLine) ||
    (/^\s*#{1,4}.*(RECHAZADO|NO\s+CUMPLE)/im.test(params.content) &&
      !/\bAPROBADO\b/i.test(verdictLine))

  if (explicitReject) {
    const bulletLines = params.content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^[-*]\s+/.test(l) && !/veredicto|estado|componente/i.test(l))
      .map((l) => l.replace(/^[-*]\s+/, '').trim())
      .filter((l) => l.length > 8)
      .slice(0, 6)
    const conflicts = normalizeGatekeeperConflicts(
      undefined,
      bulletLines.length > 0
        ? bulletLines
        : ['Incumplimiento detectado por el Gatekeeper en la validación de Fase 2.2.'],
    )
    return { rejected: true, conflicts }
  }

  return { rejected: false, conflicts: [] }
}

function formatDependencyPhase2ContextMarkdown(
  state: SDLCStateType,
  dependsOn: string[],
): string {
  if (!dependsOn || dependsOn.length === 0) return ''
  const blocks: string[] = []
  for (const depId of dependsOn) {
    const depComp = state.componentsGraph?.[depId]
    const depSpec = state.technicalSpecArtifacts?.[depId]
    const depDesign = state.technicalDesigns?.[depId]?.[0]
    if (!depComp && !depSpec && !depDesign) continue

    const parts: string[] = [
      `- Dependencia \`${depId}\`${depComp ? ` (${depComp.name}) [${depComp.status}]` : ''}:`,
    ]
    if (depDesign?.approachName) {
      parts.push(`  * Enfoque: ${depDesign.approachName}`)
    }
    if (depSpec?.fileInventory?.length) {
      parts.push(
        `  * Ficheros declarados: ${depSpec.fileInventory.map((f) => `\`${f.path}\` (${f.classesOrSymbols.join(', ')})`).join('; ')}`,
      )
    }
    if (depDesign?.contracts?.length) {
      parts.push(`  * Contratos: ${depDesign.contracts.map((c) => c.name).join(', ')}`)
    }
    if (depSpec?.specMarkdown) {
      parts.push(`  * Resumen especificación Fase 2.1:\n${depSpec.specMarkdown.slice(0, 900)}`)
    }
    blocks.push(parts.join('\n'))
  }
  if (blocks.length === 0) return ''
  return `[DISEÑOS TÉCNICOS DE DEPENDENCIAS (FASE 2)]\n${blocks.join('\n\n')}`
}

function resolveComponentSpecFilePath(comp: ComponentNode, state: SDLCStateType): string {
  if (comp.specFilePath?.trim()) return comp.specFilePath.trim()
  const existingArtifactPath = state.technicalSpecArtifacts?.[comp.id]?.specFilePath?.trim()
  if (existingArtifactPath) return existingArtifactPath
  const projectCtx = resolveComponentProjectContext(comp, state)
  return resolveLocalloopDocPath(
    `doc/fase-2-diseno-tecnico/${comp.id}.spec.md`,
    projectCtx.projectRootDir || comp.projectRootDir || projectCtx.ownerProject?.rootDir || comp.projectId,
  )
}

function resolveComponentFixSpecFilePath(comp: ComponentNode, state: SDLCStateType): string {
  if (comp.fixSpecFilePath?.trim()) return comp.fixSpecFilePath.trim()
  const projectCtx = resolveComponentProjectContext(comp, state)
  return resolveLocalloopDocPath(
    `doc/fase-2-diseno-tecnico/${comp.id}.fix.spec.md`,
    projectCtx.projectRootDir || comp.projectRootDir || projectCtx.ownerProject?.rootDir || comp.projectId,
  )
}

async function readWorkspaceFileSafe(filePath: string): Promise<string> {
  if (!filePath?.trim()) return ''
  try {
    const res = await readWorkspaceFile(filePath)
    return (res?.content || '').trim()
  } catch {
    return ''
  }
}

async function formatDependencySpecsFromDiskMarkdown(
  state: SDLCStateType,
  dependsOn: string[],
): Promise<string> {
  if (!dependsOn || dependsOn.length === 0) return ''
  const blocks: string[] = []
  for (const depId of dependsOn) {
    const depComp = state.componentsGraph?.[depId]
    const depSpecPath = depComp
      ? resolveComponentSpecFilePath(depComp, state)
      : state.technicalSpecArtifacts?.[depId]?.specFilePath || ''
    const diskSpec = depSpecPath ? await readWorkspaceFileSafe(depSpecPath) : ''
    const fallbackSpec = state.technicalSpecArtifacts?.[depId]?.specMarkdown || ''
    const specContent = diskSpec || fallbackSpec
    if (!depComp && !specContent) continue

    const parts: string[] = [
      `- Dependencia \`${depId}\`${depComp ? ` (${depComp.name}) [${depComp.status}]` : ''}${depSpecPath ? ` — fichero: \`${depSpecPath}\`` : ''}:`,
    ]
    if (specContent) {
      parts.push(specContent.slice(0, 1400))
    }
    blocks.push(parts.join('\n'))
  }
  if (blocks.length === 0) return ''
  return `[ESPECIFICACIONES EN DISCO DE DEPENDENCIAS (FASE 2.1)]\n${blocks.join('\n\n')}`
}

/**
 * NODO FASE 2.1: Diseño Técnico de Componente (Solo Especificación — Sin Sub-Agentes)
 * - Genera la especificación técnica del componente alineada con Fase 0/1 y los requisitos de
 *   plataforma del scaffolding de Fase 1.5, SIN invocar todavía sub-agentes de codificación.
 * - Persiste inmediatamente `<compId>.spec.md` en disco (o `<compId>.fix.spec.md` y
 *   `[file].fix.spec.md` en remediaciones de Fase 5, preservando el `.spec.md` original).
 * - Deja el componente en estado `DESIGN_PENDING_APPROVAL` a la espera del nodo de coordinación global.
 */
export async function node_phase2_design_component(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const compId = state.activeComponentId!
  const comp = state.componentsGraph[compId]
  const ephemeral = (state.phaseEphemeralContext as Record<string, any> | undefined) || {}

  const isCrossComponentRemediation = comp?.remediationScope === 'cross_component_integration'
  const phase5Plan = state.phase5RemediationPlan
  const phase5RemediationTask = phase5Plan?.componentTasks?.[compId]
  const isPhase5Remediation = Boolean(phase5RemediationTask)
  const phase4GateRemedy = ephemeral.phase4GateRemediation as
    | {
        crossComponentMode?: boolean
        implicatedPaths?: string[]
        formattedEvidenceMarkdown?: string
        diagnosticOutput?: string
      }
    | undefined

  trace(
    `[SDLCGraph] Fase 2.1 (Diseño Técnico): Generando especificación ${isPhase5Remediation ? 'de remediación (.fix.spec.md)' : '(.spec.md)'} para ${compId}...`,
  )

  const design = generateComponentDesign(comp, state.marketArchStandard)
  let proposals: TechnicalDesignProposal[] = [
    {
      componentId: compId,
      approachName: isCrossComponentRemediation
        ? 'Plan Quirúrgico de Remediación Transversal (Multi-Componente)'
        : isPhase5Remediation
          ? `Especificación Adicional de Remediación Fase 5 (Ciclo #${phase5Plan?.cycleNumber ?? 1})`
          : design.approachName,
      isChosen: true,
      description: isCrossComponentRemediation
        ? `Alineación coordinada de contratos, imports/exports e interfaces entre componentes para resolver los errores detectados en el Gate de Producción de Fase 4 (${(phase4GateRemedy?.implicatedPaths || comp.targetPaths || []).join(', ') || 'múltiples módulos'}).`
        : isPhase5Remediation
          ? `Corrección quirúrgica planificada desde Fase 5 para ${comp.name} preservando contratos y símbolos consumidos.`
          : design.description,
      contracts: design.contracts,
      dependencies: comp.dependsOn || [],
      tradeOffAnalysis: isCrossComponentRemediation
        ? 'Minimiza el riesgo de regresiones manteniendo el estado VERIFIED de componentes sanos y aplicando cambios quirúrgicos coordinados entre los archivos implicados.'
        : design.tradeOffAnalysis,
    },
  ]

  const isUiComp =
    comp.id.includes('ui') ||
    comp.name.toLowerCase().includes('interfaz') ||
    comp.name.toLowerCase().includes('visual') ||
    Boolean(state.projectScaffold?.hasUI && comp.id.includes('shell'))
  const pascalClass =
    compId
      .split(/[^a-zA-Z0-9]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join('') || 'Component'
  const projectCtx = resolveComponentProjectContext(comp, state)
  const ownerProject = projectCtx.ownerProject
  const scopedProjectRoot = projectCtx.projectRootDir
  const baseDir = projectCtx.sourceDir
  const testDir = projectCtx.testDir
  const rawExt = state.projectScaffold?.fileExtension || 'ts'
  const ext = rawExt.startsWith('.') ? rawExt : `.${rawExt}`
  const primaryPath =
    comp.targetPath && hasExplicitFileExtension(comp.targetPath)
      ? comp.targetPath
      : `${baseDir}/${compId}${ext}`
  const testPath = `${testDir}/${compId}.test${ext}`

  const fileInventory: FileImplementationSpec[] = [
    {
      path: primaryPath,
      projectId: comp.projectId,
      moduleOrPackage: baseDir,
      classesOrSymbols: [`${pascalClass}Service`, `${pascalClass}Entity`],
      responsibility: comp.description,
      dddLayer: isUiComp ? 'presentation' : 'domain',
      internalDependencies: comp.dependsOn || [],
      externalApiDependencies: [],
    },
    {
      path: testPath,
      projectId: comp.projectId,
      moduleOrPackage: testDir,
      classesOrSymbols: [`${pascalClass}UnitTests`],
      responsibility: `Suite de pruebas unitarias obligatorias para ${comp.name} (objetivo cobertura >85% por fichero, suelo duro 75%).`,
      dddLayer: 'test',
      internalDependencies: [primaryPath],
    },
  ]

  const externalUiComponents: ExternalUiComponentSpec[] | undefined = isUiComp
    ? [
        {
          componentName: `${pascalClass}View`,
          purpose: `Componente visual principal de ${comp.name}`,
          visualHierarchy: 'Contenedor Principal -> Cabecera -> Área Interactiva -> Panel de Estado',
          propsOrInputs: ['initialState', 'onAction'],
          states: ['idle', 'loading', 'ready', 'error'],
          eventsAndInteractions: ['onSubmit', 'onChange', 'onRetry'],
        },
      ]
    : undefined

  const specFilePath = resolveComponentSpecFilePath(comp, state)
  const fixSpecFilePath = isPhase5Remediation ? resolveComponentFixSpecFilePath(comp, state) : undefined

  const depsSequenceLines =
    (comp.dependsOn || []).length > 0
      ? comp.dependsOn
          .map((d) => `  ${compId}->>${d}: Invocar interfaz interna/externa\n  ${d}-->>${compId}: Resultado tipado`)
          .join('\n')
      : `  Actor->>${compId}: Solicitud de caso de uso\n  ${compId}-->>Actor: Respuesta validada`

  const buildFallbackSpecMarkdown = (proposal: TechnicalDesignProposal): string =>
    `### 📐 Fase 2.1: Diseño Técnico${isUiComp ? ' y Diseño Externo (UI)' : ''} — \`${compId}\`\n\n` +
    `- **Componente:** ${comp.name} (\`${compId}\`)\n` +
    `- **Proyecto:** \`${comp.projectId || 'default'}\`\n` +
    `- **Estándar Arquitectónico:** \`${state.marketArchStandard}\`\n` +
    `- **Enfoque de Diseño:** ${proposal.approachName || 'Diseño Modular'}\n` +
    `- **Dependencias Fin-Inicio:** ${comp.dependsOn.length > 0 ? comp.dependsOn.map((d) => `\`${d}\``).join(', ') : 'Ninguna (Raíz)'}\n` +
    `- **Especificación Revisable en Disco:** \`${specFilePath}\`\n\n` +
    `#### 1. Descripción y Alcance Funcional\n${proposal.description || comp.description}\n\n` +
    `#### 2. Inventario Cerrado de Carpetas, Ficheros y Símbolos a Implementar\n` +
    `| Fichero | Carpeta / Módulo | Rol / Capa | Símbolos / Clases | Funcionalidad a Codificar |\n` +
    `| :--- | :--- | :--- | :--- | :--- |\n` +
    fileInventory
      .map(
        (fi) =>
          `| \`${fi.path}\` | \`${fi.moduleOrPackage || '-'}\` | \`${fi.dddLayer || 'core'}\` | ${fi.classesOrSymbols.map((s) => `\`${s}\``).join(', ')} | ${fi.responsibility} |`,
      )
      .join('\n') +
    `\n\n#### 3. Contratos e Interfaces Estándar (YAML / JSON — 0 Código Fuente)\n` +
    `\`\`\`yaml\n${(proposal.contracts || []).map((c) => c.schema).join('\n---\n')}\n\`\`\`\n\n` +
    `#### 4. Diagrama de Secuencia y Relaciones de Componentes\n` +
    `\`\`\`mermaid\nsequenceDiagram\n  participant Actor\n  participant ${compId}\n${depsSequenceLines}\n\`\`\`\n` +
    (externalUiComponents
      ? `\n#### 5. Diseño Externo (Catálogo de Componentes Visuales UI)\n` +
        `| Componente Visual | Propósito | Jerarquía | Estados | Eventos / Interacciones |\n` +
        `| :--- | :--- | :--- | :--- | :--- |\n` +
        externalUiComponents
          .map(
            (ui) =>
              `| \`${ui.componentName}\` | ${ui.purpose} | ${ui.visualHierarchy} | ${ui.states.join(', ')} | ${ui.eventsAndInteractions.join(', ')} |`,
          )
          .join('\n') +
        `\n`
      : '')

  const buildFallbackFixSpecMarkdown = (): string => {
    const targets = phase5RemediationTask?.targetFiles || []
    return (
      `### 🛠️ Especificación Adicional de Remediación (Fase 5 → Fase 2.1) — \`${compId}\`\n\n` +
      `- **Componente:** ${comp.name} (\`${compId}\`)\n` +
      `- **Ciclo RCA Fase 5:** #${phase5Plan?.cycleNumber ?? 1}\n` +
      `- **Especificación Base Preservada:** \`${specFilePath}\`\n` +
      `- **Especificación de Remediación:** \`${fixSpecFilePath}\`\n` +
      `- **Ficheros Objetivo a Corregir:** ${targets.length > 0 ? targets.map((f) => `\`${f}\``).join(', ') : `\`${primaryPath}\``}\n\n` +
      `#### 1. Defectos Detectados y Causa Raíz\n${phase5RemediationTask?.defectsSummary || phase5Plan?.reason || 'Defectos reportados en Fase 5.'}\n\n` +
      `#### 2. Plan de Corrección Quirúrgica por Fichero\n${phase5RemediationTask?.remediationInstructions || 'Aplicar corrección preservando contratos.'}\n\n` +
      `#### 3. Contratos e Interfaces a Preservar\n` +
      `- Conservar íntegros todos los símbolos públicos y firmas consumidas por otros componentes del DAG.\n` +
      `- No modificar ni eliminar ficheros sanos del componente fuera del listado objetivo.\n`
    )
  }

  const designDoc = state.designDocument || state.phase0Data?.step1?.designDocument
  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'ComponentTechnical_Designer',
  })

  const storedScaffoldRec = await getLatestScopedEngramArtifact<ComponentScaffoldContract>({
    sessionId: state.sessionId,
    scope: `component_${compId}`,
    artifactType: 'component_scaffold_contract',
  }).catch(() => null)
  const scaffoldContract =
    storedScaffoldRec?.payload ??
    buildComponentScaffoldContract({
      component: comp,
      phaseOrigin: '1_STRATEGY_AND_PLAN',
      scaffold: state.projectScaffold,
      projects: state.projects,
      frameworkConfig: state.frameworkConfig,
      declaredDependencies: state.declaredDependencies,
      chosenDesign: proposals[0],
    })

  const depDigests: ComponentInterfaceDigest[] = []
  for (const depId of comp.dependsOn || []) {
    const fromState = state.componentInterfaceDigests?.[depId]
    if (fromState) {
      depDigests.push(fromState)
    } else {
      const fromEngram = await getLatestScopedEngramArtifact<ComponentInterfaceDigest>({
        sessionId: state.sessionId,
        scope: `component_${depId}`,
        artifactType: 'component_interface_digest',
      }).catch(() => null)
      if (fromEngram?.payload) depDigests.push(fromEngram.payload)
    }
  }

  const depDiskSpecsMd = await formatDependencySpecsFromDiskMarkdown(state, comp.dependsOn || [])
  const platformScaffoldingMd = formatPlatformScaffoldingRequirementsMarkdown(
    state,
    ownerProject?.projectId || comp.projectId,
  )
  const existingOriginalSpecMd = isPhase5Remediation ? await readWorkspaceFileSafe(specFilePath) : ''
  const fullSystemAtlasMd = isCrossComponentRemediation
    ? formatE2eInterfaceAtlasMarkdown({
        digests: state.componentInterfaceDigests || {},
        dagOrder: Object.keys(state.componentsGraph || {}),
        maxTokenBudget: 3200,
      })
    : ''

  const projectScopeInstruction = scopedProjectRoot
    ? ` VISIBILIDAD ACOTADA AL PROYECTO: este componente pertenece exclusivamente al proyecto "${ownerProject?.name || comp.projectId || scopedProjectRoot}" ubicado en \`${scopedProjectRoot}/\`. Todas las rutas de ficheros de código fuente (\`${baseDir}/\`) y de pruebas unitarias (\`${testDir}/\`) que diseñes DEBEN quedar acotadas dentro de \`${scopedProjectRoot}/\` e incluir explícitamente la extensión adecuada para cada fichero según su tecnología/rol, sin mezclar desarrollos de otros proyectos.`
    : ''

  const engramSliceParts = [
    isCrossComponentRemediation
      ? fullSystemAtlasMd || formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests)
      : formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests),
    platformScaffoldingMd,
    depDiskSpecsMd,
    existingOriginalSpecMd
      ? `[ESPECIFICACIÓN ORIGINAL EN DISCO (${specFilePath}) — NO SOBRESCRIBIR]\n${existingOriginalSpecMd.slice(0, 3200)}`
      : '',
  ].filter(Boolean)

  // En Fase 2.1 (solo especificación) NO se exponen herramientas de codificación ni sub-agentes
  const designOnlyTools = resolvedSkill.tools.filter(
    (t) =>
      t.function.name !== SUB_AGENT_TOOL_NAME &&
      t.function.name !== SUB_AGENT_WORKING_TOOL_NAME &&
      t.function.name !== 'fs_write_file',
  )

  const phase2DesignAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'ComponentTechnical_Designer',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: isPhase5Remediation
      ? `MODO FASE 2.1 — ESPECIFICACIÓN ADICIONAL DE REMEDIACIÓN (SIN SUB-AGENTES TODAVÍA):
1. Este componente fue replanificado desde Fase 5 (Ciclo #${phase5Plan?.cycleNumber ?? 1}). Tu ÚNICA tarea en este paso es redactar la especificación adicional de corrección (\`.fix.spec.md\`), que será auditada junto al resto de componentes afectados por el Nodo de Coordinación antes de lanzar sub-agentes en modo \`fix\`.
2. NO invoques sub-agentes ni escribas código fuente ejecutable.
3. Detalla con rigor por CADA fichero objetivo (\`${phase5RemediationTask!.targetFiles.join('`, `') || primaryPath}\`): (a) funcionalidad y comportamiento corregido, (b) interfaces/datos/métodos públicos a definir o preservar, (c) interfaces consumidas e integraciones con otros componentes, y (d) criterios de verificación unitaria.${projectScopeInstruction}`
      : `IMPORTANTE — FASE 2.1: DISEÑO TÉCNICO DEL COMPONENTE (SOLO ESPECIFICACIÓN — SIN SUB-AGENTES):
1. El usuario YA aprobó el alcance y el DAG en Fase 1. Esta fase es autónoma: redacta la especificación técnica completa del componente SIN hacer preguntas al usuario, SIN pegar código fuente en la conversación y SIN invocar sub-agentes de codificación todavía.
2. El fichero \`${specFilePath}\` se persistirá inmediatamente en disco y el componente quedará a la espera de aprobación por el Nodo de Coordinación Global de Diseños (Fase 2.2), que armonizará todos los componentes antes de iniciar la construcción.
3. Incluye obligatoriamente y con rigor: (a) alcance funcional, (b) inventario cerrado de carpetas y ficheros (funcionalidad + pruebas unitarias) con rutas exactas, símbolos exportados, métodos públicos e interfaces consumidas por cada fichero, (c) contratos e interfaces en YAML/JSON respetando los requisitos de plataforma del scaffolding de Fase 1.5, (d) diagrama Mermaid de secuencia/relaciones${isUiComp ? ', y (e) catálogo de Diseño Externo UI' : ''}.${projectScopeInstruction}`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: designOnlyTools.map((t) => t.function.name),
    componentId: compId,
    engramSliceMarkdown: engramSliceParts.join('\n\n'),
    ephemeralTaskPrompt: isPhase5Remediation
      ? `Remediación planificada desde Fase 5 (Fase 2.1 — Especificación Adicional) para componente: ${comp.name} (\`${compId}\`)
Motivo global del plan: ${phase5Plan?.reason || 'Múltiples defectos detectados en Fase 5'}
Ficheros objetivo a corregir: ${phase5RemediationTask!.targetFiles.length > 0 ? phase5RemediationTask!.targetFiles.join(', ') : primaryPath}
Ruta canónica de la especificación adicional: \`${fixSpecFilePath}\`

${phase5RemediationTask!.remediationInstructions}

Redacta la especificación adicional de corrección en Markdown (sin código fuente ni invocación de sub-agentes).`
      : `Componente objetivo (Fase 2.1 — Especificación): ${comp.name} (\`${compId}\`)
Descripción: ${comp.description}
Dependencias Fin-Inicio: ${comp.dependsOn.length > 0 ? comp.dependsOn.join(', ') : 'Ninguna (Raíz)'}
Directorio de código base: \`${baseDir}\` | Directorio de tests base: \`${testDir}\`
Ruta canónica de persistencia en disco: \`${specFilePath}\`

Redacta el Diseño Técnico${isUiComp ? ' y Diseño Externo (UI)' : ''} completo y riguroso del componente (sin código fuente ejecutable y sin lanzar sub-agentes todavía).`,
  })

  const designPhaseLabel = isPhase5Remediation
    ? `Fase 2.1: Especificación de Remediación (${compId})`
    : `Fase 2.1: Especificación Técnica (${compId})`

  const llmDesign = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: designPhaseLabel,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'ComponentTechnical_Designer',
    modelProfile: 'primary',
    projectRootDir: scopedProjectRoot || undefined,
    projectId: ownerProject?.projectId || comp.projectId,
    images:
      isUiComp && designDoc?.dataUrl
        ? [{ dataUrl: designDoc.dataUrl, mimeType: designDoc.mimeType }]
        : undefined,
    assembledContext: phase2DesignAssembled,
    systemPrompt: phase2DesignAssembled.systemPrompt,
    userPrompt: phase2DesignAssembled.userPrompt,
    tools: designOnlyTools,
    maxToolIterations: 6,
    unlimitedSubagentIterations: false,
    requireSubagentExecution: false,
    defaultFallback: () => ({
      content: isPhase5Remediation
        ? buildFallbackFixSpecMarkdown()
        : buildFallbackSpecMarkdown(proposals[0]),
      thought: `Generando especificación técnica de ${comp.name} en Fase 2.1...`,
    }),
  })

  const proposeCall = llmDesign.toolCalls.find((tc) => tc.name === 'propose_design_options')
  if (proposeCall && Array.isArray(proposeCall.args.approaches) && proposeCall.args.approaches.length > 0) {
    const firstApproach = proposeCall.args.approaches[0] as Record<string, unknown>
    proposals = [
      {
        componentId: compId,
        approachName: String(firstApproach.approachName || proposals[0].approachName),
        isChosen: true,
        description: String(firstApproach.description || proposals[0].description),
        contracts: design.contracts,
        dependencies: comp.dependsOn || [],
        tradeOffAnalysis: String(firstApproach.tradeOffs || proposals[0].tradeOffAnalysis),
      },
    ]
  } else if (!llmDesign.usedFallback && llmDesign.content.trim().length > 20) {
    proposals = [
      {
        ...proposals[0],
        description: llmDesign.content.trim().slice(0, 2600),
      },
    ]
  }

  const generatedSpecMarkdown =
    !llmDesign.usedFallback && llmDesign.content.trim().length > 40
      ? llmDesign.content.trim()
      : isPhase5Remediation
        ? buildFallbackFixSpecMarkdown()
        : buildFallbackSpecMarkdown(proposals[0])

  const fixSpecFilePaths: string[] = []
  if (isPhase5Remediation && fixSpecFilePath) {
    // Persistir especificación adicional del componente (`<compId>.fix.spec.md`) SIN sobrescribir `<compId>.spec.md`
    try {
      await writeWorkspaceFileDirect(fixSpecFilePath, generatedSpecMarkdown)
    } catch (fixWriteErr) {
      trace(`[SDLCGraph] Aviso guardando especificación fix (${fixSpecFilePath}): ${fixWriteErr}`)
    }
    // Persistir además ficheros separados `[file].fix.spec.md` por cada fichero objetivo afectado
    const targets = phase5RemediationTask?.targetFiles || []
    for (const targetFile of targets) {
      const perFileFixPath = buildPhase2FileSpecDocPath(targetFile, 'fix.spec.md', scopedProjectRoot)
      const fileDefects = phase5Plan?.fileDefectsByPath?.[targetFile] || []
      const existingTaskSpec = state.fileTaskSpecsByPath?.[targetFile]
      const perFileFixMd =
        `# Especificación Adicional de Corrección — \`${targetFile}\`\n\n` +
        `- **Componente:** \`${compId}\`\n` +
        `- **Ciclo RCA Fase 5:** #${phase5Plan?.cycleNumber ?? 1}\n` +
        `- **Especificación de componente base:** \`${specFilePath}\`\n` +
        `- **Especificación fix de componente:** \`${fixSpecFilePath}\`\n\n` +
        `## 1. Funcionalidad y Comportamiento a Corregir\n` +
        `${fileDefects.length > 0 ? fileDefects.map((d) => `- ${d}`).join('\n') : phase5RemediationTask?.defectsSummary || 'Corregir defectos detectados en Fase 5.'}\n\n` +
        `## 2. Interfaz a Preservar / Definir (Datos y Métodos Públicos)\n` +
        `${existingTaskSpec?.interfaces_exportadas ? `- Interfaces exportadas: ${Array.isArray(existingTaskSpec.interfaces_exportadas) ? existingTaskSpec.interfaces_exportadas.join(', ') : existingTaskSpec.interfaces_exportadas}\n` : ''}` +
        `${existingTaskSpec?.metodos_publicos ? `- Métodos públicos: ${Array.isArray(existingTaskSpec.metodos_publicos) ? existingTaskSpec.metodos_publicos.join(', ') : existingTaskSpec.metodos_publicos}\n` : ''}` +
        `- Preservar todos los contratos y símbolos consumidos por el resto de componentes.\n\n` +
        `## 3. Interfaces Consumidas y Directrices de Remediación\n` +
        `${existingTaskSpec?.depends_on_files?.length ? `- Dependencias de ficheros: ${existingTaskSpec.depends_on_files.map((d) => `\`${d}\``).join(', ')}\n` : ''}` +
        `${phase5RemediationTask?.remediationInstructions || ''}\n\n` +
        `## 4. Contexto del Diseño de Remediación\n${generatedSpecMarkdown.slice(0, 3000)}\n`
      try {
        await writeWorkspaceFileDirect(perFileFixPath, perFileFixMd)
        fixSpecFilePaths.push(perFileFixPath)
      } catch (pfErr) {
        trace(`[SDLCGraph] Aviso guardando ${perFileFixPath}: ${pfErr}`)
      }
    }
    // Asegurar que `<compId>.spec.md` existe en disco como referencia base si nunca se había escrito
    if (!existingOriginalSpecMd) {
      const baseFallback =
        state.technicalSpecArtifacts?.[compId]?.specMarkdown || buildFallbackSpecMarkdown(proposals[0])
      await writeWorkspaceFileDirect(specFilePath, baseFallback).catch(() => {})
    }
  } else {
    // Persistir inmediatamente `<compId>.spec.md` en disco ANTES de coordinación y sub-agentes
    try {
      await writeWorkspaceFileDirect(specFilePath, generatedSpecMarkdown)
    } catch (specWriteErr) {
      trace(`[SDLCGraph] Aviso guardando especificación técnica revisable (${specFilePath}): ${specWriteErr}`)
    }
  }

  const prevArtifact = state.technicalSpecArtifacts?.[compId]
  const specArtifactRef: TechnicalSpecArtifactRef = {
    ...(prevArtifact || {}),
    componentId: compId,
    projectId: comp.projectId,
    specFilePath,
    ...(fixSpecFilePath ? { fixSpecFilePath } : {}),
    ...(fixSpecFilePaths.length > 0 ? { fixSpecFilePaths } : {}),
    specMarkdown: isPhase5Remediation
      ? existingOriginalSpecMd || prevArtifact?.specMarkdown || generatedSpecMarkdown
      : generatedSpecMarkdown,
    fileInventory: prevArtifact?.fileInventory?.length ? prevArtifact.fileInventory : fileInventory,
    externalUiComponents: externalUiComponents || prevArtifact?.externalUiComponents,
    updatedAt: new Date().toISOString(),
  }

  const updatedCompNode: ComponentNode = {
    ...comp,
    status: 'DESIGN_PENDING_APPROVAL',
    specFilePath,
    ...(fixSpecFilePath ? { fixSpecFilePath } : {}),
    ...(fixSpecFilePaths.length > 0 ? { fixSpecFilePaths } : {}),
    fileInventory: specArtifactRef.fileInventory,
  }

  const updatedDesigns = { ...state.technicalDesigns, [compId]: proposals }
  const updatedComponentsGraph = {
    ...state.componentsGraph,
    [compId]: updatedCompNode,
  }

  const statusNotice = isPhase5Remediation
    ? `\n\n> ⏳ **Estado:** Especificación adicional de remediación persistida en \`${fixSpecFilePath}\`${fixSpecFilePaths.length > 0 ? ` (+ ${fixSpecFilePaths.length} fichero(s) \`[file].fix.spec.md\`)` : ''}. Componente en espera de coordinación y aprobación antes de lanzar sub-agentes en modo \`fix\`.`
    : `\n\n> ⏳ **Estado:** Especificación persistida en \`${specFilePath}\`. Componente en espera de aprobación por el **Nodo de Coordinación de Diseños (Fase 2.2)** antes de iniciar la construcción.`

  const designMsg = {
    role: 'assistant' as const,
    content: `${generatedSpecMarkdown}${statusNotice}`,
    thought: llmDesign.thought,
  }

  await emitSDLCProgress(
    state.sessionId,
    designMsg,
    `Especificación de ${compId} persistida en Fase 2.1 (esperando coordinación)`,
    '2_TECHNICAL_DESIGN_GATE',
    llmDesign.tokenUsage,
    designPhaseLabel,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: isPhase5Remediation ? '2_1_REMEDIATION_SPEC' : '2_1_TECHNICAL_SPEC',
        artifactTitle: `${isPhase5Remediation ? 'Especificación de Remediación' : 'Especificación Técnica'}: ${comp.name} (${compId})`,
        artifactType: 'technical_design',
        payload: {
          componentId: compId,
          specFilePath,
          ...(fixSpecFilePath ? { fixSpecFilePath, fixSpecFilePaths } : {}),
          fileInventory: specArtifactRef.fileInventory,
          externalUiComponents,
          proposals,
        },
        tags: [`comp:${compId}`, 'architecture_design', 'spec_pending_approval'],
      })
    } catch {
      // ignore
    }
  }

  const nextEphemeral: Record<string, unknown> = {}
  if (ephemeral.phase4GateRemediation) {
    nextEphemeral.phase4GateRemediation = ephemeral.phase4GateRemediation
  }

  return {
    componentsGraph: updatedComponentsGraph,
    technicalDesigns: updatedDesigns,
    technicalSpecArtifacts: {
      ...(state.technicalSpecArtifacts || {}),
      [compId]: specArtifactRef,
    },
    activeComponentId: null,
    activeSkill: 'ComponentTechnical_Designer',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext: nextEphemeral,
    messages: [...state.messages, designMsg],
  }
}

/**
 * NODO FASE 2.2: Coordinación Global (o Acotada en Remediación Fase 5) de Diseños Técnicos
 * - Se ejecuta automáticamente una vez que TODOS los componentes de la oleada han persistido
 *   su `.spec.md` (o `.fix.spec.md`) en disco y se encuentran en `DESIGN_PENDING_APPROVAL`.
 * - Contrasta todas las especificaciones frente a:
 *   1) Requisitos de arquitectura de solución (Fase 0 `[S3]` y Fase 1 `[S4]`, DAG, multi-proyecto),
 *   2) Requisitos de plataforma generados en el scaffolding (Fase 1.5 `projectCodingRules`, rutas, runner),
 *   3) Rigor de contratos, integraciones, símbolos exportados/consumidos y dependencias entre componentes.
 * - Utiliza herramientas de fichero acotadas a `.localloop/[proyecto/]doc/fase-2-diseno-tecnico/`
 *   para actualizar selectivamente solo las especificaciones que requieran cambios, emite el acta de
 *   coordinación y aprueba automáticamente (`DESIGN_APPROVED`) todos los componentes coordinados.
 */
export async function node_phase2_coordinate_designs(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const graph = { ...(state.componentsGraph || {}) }
  const dagOrder = Object.keys(graph)
  const pendingComps = dagOrder
    .map((id) => graph[id])
    .filter((c): c is ComponentNode => Boolean(c) && c.status === 'DESIGN_PENDING_APPROVAL')

  if (pendingComps.length === 0) {
    return {
      phase2CoordinationPending: false,
      phase2DesignApproved: true,
      activeComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  const phase5Plan = state.phase5RemediationPlan
  const isRemediationCoordination = Boolean(
    phase5Plan?.strategy === 'replan_phase2_then_phase3' ||
      pendingComps.every((c) => Boolean(c.fixSpecFilePath)),
  )

  trace(
    `[SDLCGraph] Fase 2.2 (Coordinación de Diseños): Auditando y armonizando ${pendingComps.length} componente(s)${isRemediationCoordination ? ' (remediación acotada Fase 5)' : ' (coordinación global)'}...`,
  )

  // Determinar ruta del acta de coordinación
  const distinctRoots = Array.from(
    new Set(
      pendingComps
        .map((c) => resolveComponentProjectContext(c, state).projectRootDir)
        .filter((r): r is string => Boolean(r && r !== '.')),
    ),
  )
  const reportProjectRoot = distinctRoots.length === 1 ? distinctRoots[0] : undefined
  const reportFileName = isRemediationCoordination
    ? `coordinacion-disenos-fix-ciclo-${phase5Plan?.cycleNumber ?? 1}.md`
    : 'coordinacion-disenos.md'
  const coordinationReportPath = resolveLocalloopDocPath(
    `doc/fase-2-diseno-tecnico/${reportFileName}`,
    reportProjectRoot,
  )

  // Leer TODAS las especificaciones desde disco
  const pendingSpecBlocks: string[] = []
  const specInventoryRows: Array<{
    compId: string
    name: string
    dependsOn: string[]
    specPath: string
    fixSpecPath?: string
    perFileFixPaths: string[]
    diskLength: number
  }> = []

  const perCompMaxInlineChars = pendingComps.length <= 4 ? 3200 : pendingComps.length <= 8 ? 1800 : 1100

  for (const comp of pendingComps) {
    const specPath = resolveComponentSpecFilePath(comp, state)
    const specContent =
      (await readWorkspaceFileSafe(specPath)) ||
      state.technicalSpecArtifacts?.[comp.id]?.specMarkdown ||
      ''
    const fixSpecPath = isRemediationCoordination ? resolveComponentFixSpecFilePath(comp, state) : undefined
    const fixSpecContent = fixSpecPath ? await readWorkspaceFileSafe(fixSpecPath) : ''
    const perFileFixPaths = comp.fixSpecFilePaths || state.technicalSpecArtifacts?.[comp.id]?.fixSpecFilePaths || []

    specInventoryRows.push({
      compId: comp.id,
      name: comp.name,
      dependsOn: comp.dependsOn || [],
      specPath,
      fixSpecPath,
      perFileFixPaths,
      diskLength: (fixSpecContent || specContent).length,
    })

    const blockLines: string[] = [
      `### Componente \`${comp.id}\` (${comp.name})`,
      `- **Dependencias Fin-Inicio:** ${comp.dependsOn.length > 0 ? comp.dependsOn.join(', ') : 'Ninguna'}`,
      `- **Ruta \`.spec.md\` en disco:** \`${specPath}\``,
    ]
    if (fixSpecPath) {
      blockLines.push(`- **Ruta \`.fix.spec.md\` en disco:** \`${fixSpecPath}\``)
    }
    if (perFileFixPaths.length > 0) {
      blockLines.push(
        `- **Especificaciones fix por fichero:** ${perFileFixPaths.map((p) => `\`${p}\``).join(', ')}`,
      )
    }
    if (isRemediationCoordination && fixSpecContent) {
      blockLines.push(
        `**Contenido de \`${fixSpecPath}\`:**\n${fixSpecContent.slice(0, perCompMaxInlineChars)}${fixSpecContent.length > perCompMaxInlineChars ? '\n...(truncado; usa `fs_read_file` si necesitas leerlo completo)' : ''}`,
      )
      if (specContent) {
        blockLines.push(`**Extracto de \`${specPath}\` (base):**\n${specContent.slice(0, 700)}`)
      }
    } else if (specContent) {
      blockLines.push(
        `**Contenido de \`${specPath}\`:**\n${specContent.slice(0, perCompMaxInlineChars)}${specContent.length > perCompMaxInlineChars ? '\n...(truncado; usa `fs_read_file` si necesitas leerlo completo)' : ''}`,
      )
    }
    pendingSpecBlocks.push(blockLines.join('\n'))
  }

  // En remediación acotada, incluir referencia de solo lectura de los componentes sanos (VERIFIED) para no romper consumidores
  const verifiedReferenceBlocks: string[] = []
  if (isRemediationCoordination) {
    const healthyComps = dagOrder
      .map((id) => graph[id])
      .filter((c): c is ComponentNode => Boolean(c) && c.status === 'VERIFIED')
    for (const hc of healthyComps) {
      const hcSpecPath = resolveComponentSpecFilePath(hc, state)
      const digest = state.componentInterfaceDigests?.[hc.id]
      const exportedSummary = digest?.files?.length
        ? digest.files
            .map((f) => `\`${f.path}\` (${(f.exports || []).slice(0, 8).join(', ')})`)
            .join('; ')
        : (hc.files || []).map((f) => `\`${f.path}\``).join(', ')
      verifiedReferenceBlocks.push(
        `- \`${hc.id}\` (${hc.name}) [VERIFIED — NO MODIFICAR]: spec=\`${hcSpecPath}\` | ficheros/exports: ${exportedSummary || 'N/A'}`,
      )
    }
  }

  const platformRequirementsMd = formatPlatformScaffoldingRequirementsMarkdown(state)
  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'Design_Coordinator',
  })

  const coordinatorAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'Design_Coordinator',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: `FASE 2.2 — NODO DE COORDINACIÓN DE DISEÑOS (${isRemediationCoordination ? 'REMEDIACIÓN ACOTADA FASE 5' : 'COORDINACIÓN GLOBAL PRE-CONSTRUCCIÓN'}):
1. Analiza TODAS las especificaciones listadas abajo frente a:
   - **Arquitectura de Solución (Fase 0 \`[S3]\` y Fase 1 \`[S4]\`):** separación de responsabilidades, estándar arquitectónico, límites entre proyectos y orden DAG Fin-Inicio.
   - **Requisitos de Plataforma del Scaffolding (Fase 1.5):** reglas de compilador/lenguaje, patrones prohibidos, convenciones de módulos/imports, estructura real de carpetas y requisitos del runner de pruebas unitarias.
   - **Rigor de Contratos, Integraciones y Dependencias:** verifica que cada interfaz, tipo, estructura de datos, método público, evento, endpoint y ruta relativa consumida por un componente coincida EXACTAMENTE con la definida en su componente proveedor, sin nombres discrepantes ni colisiones de ficheros.
2. **Herramientas de fichero acotadas a \`fase-2-diseno-tecnico/\`:**
   - Usa \`fs_read_file\` si necesitas consultar completo algún \`.spec.md\`, \`.fix.spec.md\` o archivo de configuración del scaffolding (\`tsconfig.json\`, \`package.json\`, etc.).
   - Usa \`fs_write_file\` **ÚNICAMENTE** sobre los ficheros \`.spec.md\`${isRemediationCoordination ? ' o `.fix.spec.md`' : ''} dentro de \`.localloop/[proyecto/]doc/fase-2-diseno-tecnico/\` que requieran correcciones o armonización. NO sobrescribas innecesariamente especificaciones que ya sean coherentes y completas.
   - TERMINANTEMENTE PROHIBIDO escribir código fuente ejecutable.
3. Al finalizar tus actualizaciones selectivas, redacta el **Acta de Coordinación de Diseños** en Markdown detallando: (a) matriz de contratos e integraciones verificados, (b) cumplimiento de requisitos de plataforma del scaffolding, (c) lista exacta de especificaciones actualizadas y motivos, y (d) veredicto formal de aprobación para iniciar la construcción en orden DAG.`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: resolvedSkill.tools.map((t) => t.function.name),
    engramSliceMarkdown: [
      platformRequirementsMd,
      `[INVENTARIO DE ESPECIFICACIONES EN DISCO A COORDINAR (${pendingComps.length} COMPONENTE(S))]\n${pendingSpecBlocks.join('\n\n---\n\n')}`,
      verifiedReferenceBlocks.length > 0
        ? `[COMPONENTES SANOS VERIFIED — SOLO REFERENCIA DE CONTRATOS A PRESERVAR]\n${verifiedReferenceBlocks.join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    ephemeralTaskPrompt: `Ejecuta la coordinación ${isRemediationCoordination ? 'acotada de remediación' : 'global'} para los siguientes ${pendingComps.length} componente(s) en orden DAG: ${pendingComps.map((c) => `\`${c.id}\``).join(' → ')}.
Ruta canónica del acta de coordinación: \`${coordinationReportPath}\`.

Pasos obligatorios:
1. Revisa la coherencia global de contratos, integraciones, dependencias, arquitectura de solución y requisitos de plataforma de Fase 1.5.
2. Si detectas discrepancias en algún componente, actualiza directamente su fichero en \`.localloop/[proyecto/]doc/fase-2-diseno-tecnico/\` con \`fs_write_file\`.
3. Emite el Acta de Coordinación de Diseños aprobando el conjunto para pasar a la construcción desde fichero mediante sub-agentes.`,
  })

  const buildFallbackCoordinationReport = (): string =>
    `### 🧭 Fase 2.2: Acta de Coordinación de Diseños${isRemediationCoordination ? ` (Remediación Ciclo #${phase5Plan?.cycleNumber ?? 1})` : ''}\n\n` +
    `- **Componentes coordinados (${pendingComps.length}):** ${pendingComps.map((c) => `\`${c.id}\``).join(' → ')}\n` +
    `- **Estándar Arquitectónico:** \`${state.marketArchStandard}\`\n` +
    `- **Veredicto:** ✅ **DISEÑOS COORDINADOS Y APROBADOS**\n` +
    `- **Acta persistida en disco:** \`${coordinationReportPath}\`\n\n` +
    `#### 1. Especificaciones Verificadas\n` +
    `| Componente | Dependencias Fin-Inicio | Especificación en Disco | Estado |\n` +
    `| :--- | :--- | :--- | :--- |\n` +
    specInventoryRows
      .map(
        (r) =>
          `| \`${r.compId}\` (${r.name}) | ${r.dependsOn.length > 0 ? r.dependsOn.map((d) => `\`${d}\``).join(', ') : 'Raíz'} | \`${r.fixSpecPath || r.specPath}\` | ✅ Aprobada |`,
      )
      .join('\n') +
    `\n\n#### 2. Cumplimiento de Arquitectura de Solución y Requisitos de Plataforma (Fase 1.5)\n` +
    `- Contratos, integraciones y dependencias del DAG contrastados entre componentes antes de planificar la construcción.\n` +
    `- Requisitos de plataforma y reglas de scaffolding de Fase 1.5 validados para los proyectos activos.\n\n` +
    `> 🚀 **Continuación planificada:** Se reanuda la Fase 2.3 en el mismo orden DAG (${pendingComps.map((c) => `\`${c.id}\``).join(' → ')}), generando \`[file].partial.spec.md\` desde cada especificación en disco para su ejecución por N sub-agentes.`

  const coordLabel = isRemediationCoordination
    ? `Fase 2.2: Coordinación de Diseños de Remediación (${pendingComps.length} comp.)`
    : `Fase 2.2: Coordinación Global de Diseños (${pendingComps.length} comp.)`

  const llmCoord = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: coordLabel,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'Design_Coordinator',
    modelProfile: 'primary',
    projectRootDir: reportProjectRoot,
    assembledContext: coordinatorAssembled,
    systemPrompt: coordinatorAssembled.systemPrompt,
    userPrompt: coordinatorAssembled.userPrompt,
    tools: resolvedSkill.tools,
    maxToolIterations: 14,
    unlimitedSubagentIterations: false,
    requireSubagentExecution: false,
    defaultFallback: () => ({
      content: buildFallbackCoordinationReport(),
      thought: `Coordinando coherencia de contratos, dependencias y requisitos de plataforma para ${pendingComps.length} componente(s)...`,
    }),
  })

  const updatedSpecPathsByTool = llmCoord.toolCalls
    .filter((tc) => tc.name === 'fs_write_file')
    .map((tc) => String(tc.args.path ?? tc.args.filePath ?? tc.args.file ?? '').trim())
    .filter(Boolean)

  const coordinationReportMarkdown =
    !llmCoord.usedFallback && llmCoord.content.trim().length > 40
      ? llmCoord.content.trim()
      : buildFallbackCoordinationReport()

  // Persistir acta de coordinación en disco
  try {
    await writeWorkspaceFileDirect(coordinationReportPath, coordinationReportMarkdown)
  } catch (repErr) {
    trace(`[SDLCGraph] Aviso guardando acta de coordinación (${coordinationReportPath}): ${repErr}`)
  }

  // Re-leer desde disco cada especificación (capturando las actualizaciones aplicadas por el coordinador)
  // y aprobar automáticamente todos los componentes coordinados -> DESIGN_APPROVED
  const nextArtifacts: Record<string, TechnicalSpecArtifactRef> = {
    ...(state.technicalSpecArtifacts || {}),
  }
  const updatedGraph: Record<string, ComponentNode> = { ...graph }

  for (const comp of pendingComps) {
    const specPath = resolveComponentSpecFilePath(comp, state)
    const refreshedDiskSpec = await readWorkspaceFileSafe(specPath)
    const prevArt = nextArtifacts[comp.id]
    nextArtifacts[comp.id] = {
      ...(prevArt || {
        componentId: comp.id,
        projectId: comp.projectId,
        specFilePath: specPath,
        fileInventory: comp.fileInventory || [],
      }),
      specFilePath: specPath,
      specMarkdown: refreshedDiskSpec || prevArt?.specMarkdown || '',
      updatedAt: new Date().toISOString(),
    }
    updatedGraph[comp.id] = {
      ...comp,
      specFilePath: specPath,
      status: 'DESIGN_APPROVED',
    }
  }

  const updatedFilesNotice =
    updatedSpecPathsByTool.length > 0
      ? `\n\n- **Especificaciones actualizadas en disco por el coordinador:** ${Array.from(new Set(updatedSpecPathsByTool)).map((p) => `\`${p}\``).join(', ')}`
      : ''

  const coordMsg = {
    role: 'assistant' as const,
    content: `${coordinationReportMarkdown}${updatedFilesNotice}`,
    thought: llmCoord.thought,
  }

  await emitSDLCProgress(
    state.sessionId,
    coordMsg,
    `Coordinación de ${pendingComps.length} diseño(s) completada y aprobada (Fase 2.2)`,
    '2_TECHNICAL_DESIGN_GATE',
    llmCoord.tokenUsage,
    coordLabel,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '2_2_DESIGN_COORDINATION',
        artifactTitle: `Coordinación de Diseños (${pendingComps.length} componentes)`,
        artifactType: 'design_coordination',
        payload: {
          coordinationReportPath,
          coordinatedComponentIds: pendingComps.map((c) => c.id),
          updatedSpecPaths: Array.from(new Set(updatedSpecPathsByTool)),
          isRemediationCoordination,
        },
        tags: ['design_coordination', 'contracts', 'phase2'],
      })
    } catch {
      // ignore
    }
  }

  return {
    componentsGraph: updatedGraph,
    technicalSpecArtifacts: nextArtifacts,
    phase2CoordinationPending: false,
    phase2DesignApproved: true,
    phase2CoordinationReportPath: coordinationReportPath,
    activeComponentId: null,
    activeSkill: 'ComponentTechnical_Designer',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    messages: [...state.messages, coordMsg],
  }
}

/**
 * NODO FASE 2.3: Construcción de Componente desde Fichero de Especificaciones (`.spec.md`)
 * - Lee la especificación técnica aprobada DIRECTAMENTE desde disco (`specFilePath`, y en remediación
 *   Fase 5 también `<compId>.fix.spec.md` y `[file].fix.spec.md`) en lugar de usar el diseño en memoria.
 * - Orquesta la generación y persistencia previa de `[file].partial.spec.md` por cada fichero
 *   (funcionalidad + prueba unitaria) con: (1) funcionalidad, (2) interfaz a definir (datos y métodos
 *   públicos), y (3) interfaces consumidas.
 * - Invoca N `sub_agent`s + `sub_agent_working` hasta `pending === 0`.
 * - Mantiene los ficheros `.spec.md` limpios (sin interacción con sub-agentes); toda la trazabilidad
 *   de ejecución se guarda en `[file].execution.logs.md`.
 * - Extrae determinísticamente el `ComponentInterfaceDigest` para componentes posteriores del DAG.
 */
export async function node_phase2_implement_component(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const compId = state.activeComponentId!
  const comp = state.componentsGraph[compId]
  const ephemeral = (state.phaseEphemeralContext as Record<string, any> | undefined) || {}

  trace(`[SDLCGraph] Fase 2.3 (Construcción desde .spec.md): Orquestando ${compId} vía sub-agentes...`)

  const isCrossComponentRemediation = comp?.remediationScope === 'cross_component_integration'
  const phase5Plan = state.phase5RemediationPlan
  const phase5RemediationTask = phase5Plan?.componentTasks?.[compId]
  const isPhase5Remediation = Boolean(phase5RemediationTask)
  const useSurgicalFixMode =
    isCrossComponentRemediation || Boolean(phase5RemediationTask?.preferFixMode)
  const phase4GateRemedy = ephemeral.phase4GateRemediation as
    | {
        crossComponentMode?: boolean
        implicatedPaths?: string[]
        formattedEvidenceMarkdown?: string
        diagnosticOutput?: string
      }
    | undefined

  const isUiComp =
    comp.id.includes('ui') ||
    comp.name.toLowerCase().includes('interfaz') ||
    comp.name.toLowerCase().includes('visual') ||
    Boolean(state.projectScaffold?.hasUI && comp.id.includes('shell'))
  const projectCtx = resolveComponentProjectContext(comp, state)
  const ownerProject = projectCtx.ownerProject
  const scopedProjectRoot = projectCtx.projectRootDir
  const baseDir = projectCtx.sourceDir
  const testDir = projectCtx.testDir
  const rawExt = state.projectScaffold?.fileExtension || 'ts'
  const ext = rawExt.startsWith('.') ? rawExt : `.${rawExt}`
  const primaryPath =
    comp.targetPath && hasExplicitFileExtension(comp.targetPath)
      ? comp.targetPath
      : `${baseDir}/${compId}${ext}`

  const specFilePath = resolveComponentSpecFilePath(comp, state)
  const fixSpecFilePath = isPhase5Remediation ? resolveComponentFixSpecFilePath(comp, state) : undefined

  // FUENTE DE VERDAD EN DISCO: leer `.spec.md` (y `.fix.spec.md` si es remediación) directamente desde disco
  const diskSpecMarkdown = await readWorkspaceFileSafe(specFilePath)
  const effectiveSpecMarkdown =
    diskSpecMarkdown ||
    state.technicalSpecArtifacts?.[compId]?.specMarkdown ||
    `Componente ${comp.name} (\`${compId}\`): ${comp.description}`

  const diskFixSpecMarkdown = fixSpecFilePath ? await readWorkspaceFileSafe(fixSpecFilePath) : ''
  const perFileFixBlocks: string[] = []
  const perFileFixPaths =
    comp.fixSpecFilePaths || state.technicalSpecArtifacts?.[compId]?.fixSpecFilePaths || []
  if (isPhase5Remediation) {
    for (const pfp of perFileFixPaths) {
      const content = await readWorkspaceFileSafe(pfp)
      if (content) {
        perFileFixBlocks.push(`### Especificación Fix de Fichero (\`${pfp}\`)\n${content}`)
      }
    }
  }

  const coordinationReportExcerpt = state.phase2CoordinationReportPath
    ? (await readWorkspaceFileSafe(state.phase2CoordinationReportPath)).slice(0, 1400)
    : ''

  const designDoc = state.designDocument || state.phase0Data?.step1?.designDocument
  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'ComponentTechnical_Designer',
  })

  const projectScopeInstruction = scopedProjectRoot
    ? ` VISIBILIDAD ACOTADA AL PROYECTO: este componente pertenece exclusivamente al proyecto "${ownerProject?.name || comp.projectId || scopedProjectRoot}" ubicado en \`${scopedProjectRoot}/\`. Todas las rutas de código fuente (\`${baseDir}/\`) y de pruebas unitarias (\`${testDir}/\`) DEBEN quedar acotadas dentro de \`${scopedProjectRoot}/\` con extensión explícita.`
    : ''

  const partialSpecDirHint = resolveLocalloopDocPath(
    'doc/fase-2-diseno-tecnico',
    scopedProjectRoot || comp.projectRootDir || ownerProject?.rootDir || comp.projectId,
  )

  const diskSpecSliceParts = [
    `[ESPECIFICACIÓN TÉCNICA APROBADA EN DISCO — FUENTE DE VERDAD (${specFilePath})]\n${effectiveSpecMarkdown}`,
    diskFixSpecMarkdown
      ? `[ESPECIFICACIÓN ADICIONAL DE REMEDIACIÓN EN DISCO (${fixSpecFilePath})]\n${diskFixSpecMarkdown}`
      : '',
    perFileFixBlocks.length > 0
      ? `[ESPECIFICACIONES FIX POR FICHERO EN DISCO]\n${perFileFixBlocks.join('\n\n')}`
      : '',
    coordinationReportExcerpt
      ? `[EXTRACTO DEL ACTA DE COORDINACIÓN (${state.phase2CoordinationReportPath})]\n${coordinationReportExcerpt}`
      : '',
  ].filter(Boolean)

  const codingRulesMap = state.projectCodingRules || {}
  const ownerCodingRules =
    (ownerProject?.projectId ? codingRulesMap[ownerProject.projectId] : undefined) ||
    (comp.projectId ? codingRulesMap[comp.projectId] : undefined) ||
    ownerProject?.codingRules ||
    Object.values(codingRulesMap)[0]

  const subagentToolSpecs = getSubAgentToolSpecs()
  const phase2BuildTools = [...resolvedSkill.tools]
  for (const spec of subagentToolSpecs) {
    if (!phase2BuildTools.some((t) => t.function.name === spec.function.name)) {
      phase2BuildTools.push(spec)
    }
  }

  const phase2BuildAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'ComponentTechnical_Designer',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: isCrossComponentRemediation
      ? `MODO REMEDIACIÓN TRANSVERSAL (FASE 2.3): Lee la especificación en disco, genera el encargo exacto (\`[file].partial.spec.md\`) y despacha \`sub_agent\` (\`mode: "fix"\`) sobre cada archivo implicado, esperando con \`sub_agent_working\` hasta \`pending === 0\`. NO pegues código fuente en la conversación ni modifiques el \`.spec.md\` original.`
      : isPhase5Remediation
        ? `MODO CONSTRUCCIÓN DE REMEDIACIÓN DESDE DISCO (FASE 2.3 — QUIRÚRGICO):
1. Usa las especificaciones en disco (\`${specFilePath}\` y \`${fixSpecFilePath || '[file].fix.spec.md'}\`) ya coordinadas en Fase 2.2 para corregir los defectos preservando todos los contratos existentes y símbolos consumidos.
2. Por CADA fichero objetivo (funcionalidad y prueba unitaria) listado en \`${phase5RemediationTask!.targetFiles.join('`, `') || primaryPath}\`, genera el encargo exacto con (1) funcionalidad a corregir, (2) interfaz a definir/preservar (datos y métodos públicos) y (3) interfaces consumidas — el harness persiste automáticamente \`[file].partial.spec.md\` bajo \`${partialSpecDirHint}/\` ANTES de invocar el sub-agente — e invoca \`sub_agent\` (\`mode: "${phase5RemediationTask!.preferFixMode ? 'fix' : 'create'}"\`) pasando \`id_componente: "${compId}"\`, \`interfaces_consumidas\`, \`errores_a_corregir\` e \`instrucciones_reparacion\`.
3. SINCRONIZACIÓN OBLIGATORIA: llama a \`sub_agent_working({ id_componente: "${compId}" })\` hasta \`pending === 0\`.
4. NO modifiques los ficheros \`.spec.md\` ni \`.fix.spec.md\` con resultados de sub-agentes (las trazas se guardan en \`[file].execution.logs.md\`) y NO pegues código fuente en la conversación.${projectScopeInstruction}`
        : `IMPORTANTE — FASE 2.3: CONSTRUCCIÓN DESDE FICHERO DE ESPECIFICACIONES (\`.spec.md\`) VÍA N SUB-AGENTES:
1. Usa EXCLUSIVAMENTE el fichero de especificaciones aprobado y leído desde disco (\`${specFilePath}\`) como fuente de verdad. NO rediseñes el componente ni hagas preguntas al usuario ni pegues código fuente en la conversación.
2. ESPECIFICACIÓN PARCIAL POR FICHERO (\`[file].partial.spec.md\`) + INVOCACIÓN OBLIGATORIA DE \`sub_agent\`: por CADA fichero del diseño (tanto los de **funcionalidad** como los de **prueba unitaria**), prepara el encargo exacto especificando:
   - (1) **Funcionalidad a implementar** (\`responsabilidad_e_invariantes\`),
   - (2) **Qué interfaz debe definir: datos y métodos públicos** (\`interfaces_exportadas\` y \`metodos_publicos\`),
   - (3) **Qué interfaces consume para implementar la funcionalidad** (\`interfaces_consumidas\`, \`importaciones\` y \`depends_on_files\`),
   - y \`casos_prueba_clave\` para las pruebas unitarias.
   El harness persiste automáticamente \`[file].partial.spec.md\` bajo \`${partialSpecDirHint}/\` ANTES de ejecutar cada sub-agente (o puedes escribirlo explícitamente con \`fs_write_file\` antes de invocar \`sub_agent\`). Puedes lanzar múltiples llamadas a \`sub_agent\` (\`mode: "create"\`) en paralelo en el mismo turno indicando \`id_componente: "${compId}"\`.
3. SINCRONIZACIÓN OBLIGATORIA CON \`sub_agent_working\`: una vez lanzadas todas las invocaciones de \`sub_agent\`, DEBES llamar a \`sub_agent_working({ id_componente: "${compId}" })\` hasta obtener \`pending === 0\`.
4. SIN CONTAMINAR ESPECIFICACIONES NI AUDITORÍA MANUAL FICHERO A FICHERO: NO sobrescribas \`${specFilePath}\` ni incluyas logs de interacción con sub-agentes en ficheros de especificaciones (el harness genera automáticamente \`[file].execution.logs.md\`). Cuando \`pending === 0\` y \`failedCount === 0\`, NO leas los ficheros generados con \`fs_read_file\`; cierra inmediatamente con un resumen conciso de la ejecución.${projectScopeInstruction}`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: phase2BuildTools.map((t) => t.function.name),
    componentId: compId,
    engramSliceMarkdown: diskSpecSliceParts.join('\n\n'),
    ephemeralTaskPrompt: isCrossComponentRemediation
      ? `Iteración transversal de remediación (Fase 2.3): ${comp.name} (\`${compId}\`)
Especificación en disco: \`${specFilePath}\`
${phase4GateRemedy?.formattedEvidenceMarkdown ? `\n${phase4GateRemedy.formattedEvidenceMarkdown}\n` : ''}
Genera el encargo exacto por fichero e invoca \`sub_agent\` (\`mode: "fix"\`), sincronizando con \`sub_agent_working\` hasta \`pending === 0\`.`
      : isPhase5Remediation
        ? `Construcción de remediación desde disco (Fase 2.3) para componente: ${comp.name} (\`${compId}\`)
Especificación base en disco: \`${specFilePath}\`
Especificación fix en disco: \`${fixSpecFilePath}\`
Ficheros objetivo a corregir: ${phase5RemediationTask!.targetFiles.length > 0 ? phase5RemediationTask!.targetFiles.join(', ') : primaryPath}

${phase5RemediationTask!.remediationInstructions}

Invoca obligatoriamente \`sub_agent\` (\`mode: "${phase5RemediationTask!.preferFixMode ? 'fix' : 'create'}"\`) sobre cada fichero objetivo (funcionalidad y test) y sincroniza con \`sub_agent_working({ id_componente: "${compId}" })\` hasta \`pending === 0\`.`
        : `Componente objetivo (Fase 2.3 — Construcción desde Especificación en Disco): ${comp.name} (\`${compId}\`)
Especificación aprobada leída desde disco: \`${specFilePath}\`
Directorio de código base: \`${baseDir}\` | Directorio de tests base: \`${testDir}\`
Carpeta de especificaciones parciales y logs: \`${partialSpecDirHint}/\`

Pasos obligatorios:
1. Descompón la especificación en disco en encargos atómicos por fichero (funcionalidad y pruebas unitarias) indicando (1) funcionalidad, (2) interfaz a definir (datos y métodos públicos) y (3) interfaces consumidas.
2. Invoca obligatoriamente \`sub_agent\` por CADA fichero del diseño (código + pruebas unitarias) sin límite de llamadas.
3. Llama a \`sub_agent_working({ id_componente: "${compId}" })\` hasta obtener \`pending === 0\` y verifica que todos los ficheros del diseño están implementados.`,
  })

  const buildPhaseLabel = isCrossComponentRemediation
    ? `Fase 2.3: Remediación Transversal (${compId})`
    : isPhase5Remediation
      ? `Fase 2.3: Construcción de Remediación (${compId})`
      : `Fase 2.3: Construcción desde .spec.md (${compId})`

  const llmBuild = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: buildPhaseLabel,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'ComponentTechnical_Designer',
    modelProfile: 'primary',
    projectRootDir: scopedProjectRoot || undefined,
    projectId: ownerProject?.projectId || comp.projectId,
    images:
      isUiComp && designDoc?.dataUrl
        ? [{ dataUrl: designDoc.dataUrl, mimeType: designDoc.mimeType }]
        : undefined,
    assembledContext: phase2BuildAssembled,
    systemPrompt: phase2BuildAssembled.systemPrompt,
    userPrompt: phase2BuildAssembled.userPrompt,
    tools: phase2BuildTools,
    maxToolIterations: 8,
    unlimitedSubagentIterations: true,
    requireSubagentExecution: true,
    subagentEnrichment: {
      sessionId: state.sessionId,
      defaultComponentId: compId,
      projectRootDir: scopedProjectRoot || undefined,
      sourceDir: baseDir || undefined,
      testDir: testDir || undefined,
      knownProjectRoots: (state.projects || []).map((p) => p.rootDir).filter(Boolean),
      projectId: ownerProject?.projectId || comp.projectId,
      codingRules: ownerCodingRules,
      learnedGuardrails: state.learnedGuardrails,
      persistedFileTaskSpecs: state.fileTaskSpecsByPath,
      projectFiles: Object.values(state.componentsGraph || {}).flatMap((c) => c.files || []),
      defaultMode: useSurgicalFixMode ? 'fix' : 'create',
    },
    defaultFallback: () => ({
      content:
        `### 🏗️ Fase 2.3: Construcción desde Especificación — \`${compId}\`\n\n` +
        `- **Especificación origen (disco):** \`${specFilePath}\`\n` +
        (fixSpecFilePath ? `- **Especificación fix (disco):** \`${fixSpecFilePath}\`\n` : '') +
        `- **Orquestación:** Ejecución de sub-agentes mediante \`[file].partial.spec.md\` y trazas en \`[file].execution.logs.md\`.`,
      thought: `Orquestando sub-agentes para ${comp.name} desde ${specFilePath}...`,
    }),
  })

  // Recolectar ficheros, parciales y logs generados por los sub-agentes
  let implementedFiles = [...(llmBuild.subagentFiles || [])]
  const summaryLines = [...(llmBuild.subagentSummaryLines || [])]
  const partialSpecPaths = new Set<string>(llmBuild.subagentPartialSpecPaths || [])
  const executionLogPaths = new Set<string>(llmBuild.subagentExecutionLogPaths || [])

  // Garantía anti-bucle en Remediación Planificada desde Fase 5:
  // si el LLM de Fase 2.3 no invocó `sub_agent` sobre alguno de los ficheros objetivo del plan,
  // los despachamos determinísticamente vía `ComponentSubagentPool` (mode: 'fix') para garantizar la modificación.
  if (
    isPhase5Remediation &&
    phase5RemediationTask &&
    phase5RemediationTask.targetFiles.length > 0 &&
    (!llmBuild.usedFallback || hasSubagentRunnerOverride())
  ) {
    const alreadyFixedLower = new Set(
      implementedFiles.map((f) => f.path.replace(/\\/g, '/').toLowerCase()),
    )
    const missedTargets = phase5RemediationTask.targetFiles.filter(
      (fp) => !alreadyFixedLower.has(fp.replace(/\\/g, '/').toLowerCase()),
    )
    if (missedTargets.length > 0) {
      trace(
        `[SDLCGraph] Fase 2.3 remediación planificada (${compId}): ejecutando sub-agentes deterministas para ${missedTargets.length} fichero(s) pendientes (${missedTargets.join(', ')})...`,
      )
      const fallbackPool = new ComponentSubagentPool({
        sessionId: state.sessionId,
        defaultComponentId: compId,
        projectRootDir: scopedProjectRoot || undefined,
        sourceDir: baseDir || undefined,
        testDir: testDir || undefined,
        knownProjectRoots: (state.projects || []).map((p) => p.rootDir).filter(Boolean),
        projectId: ownerProject?.projectId || comp.projectId,
        codingRules: ownerCodingRules,
        learnedGuardrails: state.learnedGuardrails,
        persistedFileTaskSpecs: state.fileTaskSpecsByPath,
        projectFiles: Object.values(state.componentsGraph || {}).flatMap((c) => c.files || []),
        defaultMode: phase5RemediationTask.preferFixMode ? 'fix' : 'create',
      })
      for (const targetFile of missedTargets) {
        const isTest = isTestFilePath(targetFile, testDir)
        const fileDefects = phase5Plan?.fileDefectsByPath?.[targetFile] || []
        const perFileFixPath = buildPhase2FileSpecDocPath(targetFile, 'fix.spec.md', scopedProjectRoot)
        const perFileFixText = await readWorkspaceFileSafe(perFileFixPath)
        const taskInput: SubagentFileTaskInput = {
          id_componente: compId,
          mode: phase5RemediationTask.preferFixMode ? 'fix' : 'create',
          ...(isTest ? { ruta_test: targetFile } : { ruta_codigo: targetFile }),
          errores_a_corregir:
            fileDefects.length > 0 ? fileDefects.join('\n') : phase5RemediationTask.defectsSummary,
          instrucciones_reparacion: perFileFixText || phase5RemediationTask.remediationInstructions,
        }
        fallbackPool.enqueue(taskInput)
      }
      const drainedFallback = await fallbackPool.drainAndCollectFiles(compId)
      for (const rf of drainedFallback.files) {
        const idx = implementedFiles.findIndex(
          (f) => f.path.replace(/\\/g, '/').toLowerCase() === rf.path.replace(/\\/g, '/').toLowerCase(),
        )
        if (idx >= 0) implementedFiles[idx] = rf
        else implementedFiles.push(rf)
      }
      for (const line of drainedFallback.summaryLines) {
        if (!summaryLines.includes(line)) summaryLines.push(line)
      }
      for (const p of drainedFallback.partialSpecPaths) partialSpecPaths.add(p)
      for (const l of drainedFallback.executionLogPaths) executionLogPaths.add(l)
    }
  }

  // Fallback determinista offline (tests sin LLM en vivo): persistir `[file].partial.spec.md` ANTES
  // de escribir cada fichero y `[file].execution.logs.md` DESPUÉS, sin contaminar `<compId>.spec.md`.
  if (implementedFiles.length === 0 && llmBuild.usedFallback) {
    const chosenProposal =
      (state.technicalDesigns?.[compId] || [])[0] || generateComponentDesign(comp, state.marketArchStandard)
    const defaultGen = generateComponentCode(comp, {
      frameworkConfig: state.frameworkConfig,
      projectScaffold: state.projectScaffold,
      marketArchStandard: state.marketArchStandard,
      contracts: chosenProposal?.contracts,
      targetPath: scopePathToProjectRoot(primaryPath, scopedProjectRoot),
      projectRootDir: scopedProjectRoot,
      testDir,
    })
    const fallbackFiles =
      defaultGen.files && defaultGen.files.length > 0
        ? defaultGen.files.map((f) => ({
            ...f,
            path: scopePathToProjectRoot(f.path, scopedProjectRoot),
          }))
        : [
            {
              path: scopePathToProjectRoot(primaryPath, scopedProjectRoot),
              content: defaultGen.code,
              description: comp.name,
            },
          ]

    for (const ff of fallbackFiles) {
      const kind: 'source' | 'test' = isTestFilePath(ff.path, testDir) ? 'test' : 'source'
      const partialPath = buildPhase2FileSpecDocPath(ff.path, 'partial.spec.md', scopedProjectRoot)
      const logPath = buildPhase2FileSpecDocPath(ff.path, 'execution.logs.md', scopedProjectRoot)
      const startedAt = Date.now()
      const partialMd = renderPartialFileSpecMarkdown({
        filePath: ff.path,
        kind,
        mode: useSurgicalFixMode ? 'fix' : 'create',
        sourcePath: kind === 'test' ? fallbackFiles.find((x) => !isTestFilePath(x.path, testDir))?.path : ff.path,
        task: {
          id_componente: compId,
          ...(kind === 'test' ? { ruta_test: ff.path } : { ruta_codigo: ff.path }),
          responsabilidad_e_invariantes: ff.description || comp.description,
          interfaces_consumidas:
            (comp.dependsOn || []).length > 0
              ? `Dependencias del componente: ${comp.dependsOn.join(', ')}`
              : undefined,
        },
      })
      try {
        await writeWorkspaceFileDirect(partialPath, partialMd)
        partialSpecPaths.add(partialPath)
      } catch {
        // ignore
      }
      try {
        await writeWorkspaceFileDirect(ff.path, ff.content)
      } catch (wErr) {
        trace(`[SDLCGraph] Aviso guardando archivo fallback de Fase 2.3 (${ff.path}): ${wErr}`)
      }
      const logMd =
        `# Logs de Ejecución de Sub-Agentes — \`${ff.path}\`\n\n` +
        renderSubagentExecutionLogEntry({
          jobId: `fallback_${compId}`,
          componentId: compId,
          filePath: ff.path,
          kind,
          mode: useSurgicalFixMode ? 'fix' : 'create',
          partialSpecPath: partialPath,
          status: 'completed',
          startedAt,
          finishedAt: Date.now(),
          dependsOnFiles: [],
          summaryLine: `Sub-agent tool ha generado el fichero ${ff.path}`,
        })
      try {
        await writeWorkspaceFileDirect(logPath, logMd)
        executionLogPaths.add(logPath)
      } catch {
        // ignore
      }
    }

    implementedFiles = fallbackFiles
    if (fallbackFiles.length === 1) {
      summaryLines.push(`Sub-agent tool ha generado el fichero ${fallbackFiles[0].path}`)
    } else if (fallbackFiles.length > 1) {
      const last = fallbackFiles[fallbackFiles.length - 1].path
      const rest = fallbackFiles.slice(0, -1).map((f) => f.path).join(', ')
      summaryLines.push(`Sub-agent tool ha generado los ficheros ${rest} y ${last}`)
    }
  }

  // IMPORTANTE: NO se sobrescribe `<compId>.spec.md` ni `<compId>.fix.spec.md` con interacción de sub-agentes.
  // Las trazas quedan aisladas en `[file].execution.logs.md`.
  const primaryImplFile =
    implementedFiles.find((f) => !isTestFilePath(f.path, testDir)) || implementedFiles[0]

  const finalFileInventory: FileImplementationSpec[] =
    implementedFiles.length > 0
      ? implementedFiles.map((f) => ({
          path: f.path,
          projectId: comp.projectId,
          moduleOrPackage: isTestFilePath(f.path, testDir) ? testDir : baseDir,
          classesOrSymbols: [],
          responsibility: f.description || comp.description,
          dddLayer: isTestFilePath(f.path, testDir) ? 'test' : isUiComp ? 'presentation' : 'domain',
          internalDependencies: comp.dependsOn || [],
        }))
      : state.technicalSpecArtifacts?.[compId]?.fileInventory || []

  const prevArtifact = state.technicalSpecArtifacts?.[compId]
  const specArtifactRef: TechnicalSpecArtifactRef = {
    ...(prevArtifact || {}),
    componentId: compId,
    projectId: comp.projectId,
    specFilePath,
    ...(fixSpecFilePath ? { fixSpecFilePath } : {}),
    specMarkdown: effectiveSpecMarkdown,
    fileInventory: finalFileInventory,
    partialSpecPaths: Array.from(
      new Set([...(prevArtifact?.partialSpecPaths || []), ...Array.from(partialSpecPaths)]),
    ),
    executionLogPaths: Array.from(
      new Set([...(prevArtifact?.executionLogPaths || []), ...Array.from(executionLogPaths)]),
    ),
    updatedAt: new Date().toISOString(),
  }

  // En modo remediación quirúrgica, fusionar los ficheros reparados con los ficheros existentes del componente
  // para nunca perder ficheros sanos del mismo componente que no requerían modificación.
  const mergedComponentFiles = (() => {
    if (!useSurgicalFixMode || !comp.files || comp.files.length === 0) {
      return implementedFiles.length > 0 ? implementedFiles : comp.files
    }
    const merged = comp.files.map((f) => ({ ...f }))
    for (const rf of implementedFiles) {
      const idx = merged.findIndex(
        (existing) => existing.path.replace(/\\/g, '/').toLowerCase() === rf.path.replace(/\\/g, '/').toLowerCase(),
      )
      if (idx >= 0) merged[idx] = rf
      else merged.push(rf)
    }
    return merged
  })()

  const componentImplementedOk = llmBuild.usedFallback || implementedFiles.length > 0
  const updatedCompNode: ComponentNode = {
    ...comp,
    status: (componentImplementedOk ? 'VERIFIED' : 'FAILED') as 'VERIFIED' | 'FAILED',
    specFilePath,
    fileInventory: finalFileInventory,
    targetPath: primaryImplFile?.path || comp.targetPath || primaryPath,
    targetPaths:
      mergedComponentFiles && mergedComponentFiles.length > 0
        ? Array.from(new Set(mergedComponentFiles.map((f) => f.path)))
        : comp.targetPaths,
    files: mergedComponentFiles,
  }

  // Actualizar el plan de remediación de Fase 5 eliminando el componente ya procesado y sus ficheros reparados
  let nextPhase5RemediationPlan = state.phase5RemediationPlan ?? null
  if (isPhase5Remediation && phase5Plan) {
    const remainingTasks = { ...(phase5Plan.componentTasks || {}) }
    delete remainingTasks[compId]
    const repairedPathsLower = new Set(
      implementedFiles.map((f) => f.path.replace(/\\/g, '/').toLowerCase()),
    )
    const remainingFileDefects: Record<string, string[]> = {}
    for (const [fp, errs] of Object.entries(phase5Plan.fileDefectsByPath || {})) {
      if (!repairedPathsLower.has(fp.replace(/\\/g, '/').toLowerCase())) {
        remainingFileDefects[fp] = errs
      }
    }
    const hasRemainingTasks = Object.keys(remainingTasks).length > 0
    const hasRemainingFiles = Object.keys(remainingFileDefects).length > 0
    nextPhase5RemediationPlan =
      hasRemainingTasks || hasRemainingFiles
        ? {
            ...phase5Plan,
            componentTasks: remainingTasks,
            affectedComponentIds: phase5Plan.affectedComponentIds.filter((id) => id !== compId),
            affectedFilePaths: Object.keys(remainingFileDefects),
            fileDefectsByPath: hasRemainingFiles ? remainingFileDefects : undefined,
          }
        : null
  }

  const updatedComponentsGraph = {
    ...state.componentsGraph,
    [compId]: updatedCompNode,
  }

  const chosenProposalForDigest =
    (state.technicalDesigns?.[compId] || [])[0] || generateComponentDesign(comp, state.marketArchStandard)

  // Extraer determinísticamente (0 LLM) el Digest de Interfaces reales para fases posteriores
  const componentDigest = extractComponentInterfaceDigest({
    component: updatedCompNode,
    approvedDesign: chosenProposalForDigest,
  })
  try {
    await upsertScopedEngramArtifact({
      sessionId: state.sessionId,
      scope: `component_${compId}`,
      artifactType: 'component_interface_digest',
      title: `Digest de Interfaces Implementadas: ${comp.name} (${compId})`,
      payload: componentDigest,
      tags: [`comp:${compId}`, 'interface_digest', 'implemented'],
    })
  } catch (digestErr) {
    trace(`[SDLCGraph] Aviso guardando component_interface_digest en Fase 2.3: ${digestErr}`)
  }

  const subagentSummarySection =
    summaryLines.length > 0
      ? `\n\n---\n### 🤖 Resultado de Implementación (Sub-Agentes)\n${summaryLines.map((l) => `- ${l}`).join('\n')}`
      : ''
  const logsSection =
    executionLogPaths.size > 0
      ? `\n\n- **Especificaciones parciales generadas:** ${Array.from(partialSpecPaths).map((p) => `\`${p}\``).join(', ')}\n- **Logs de ejecución de sub-agentes:** ${Array.from(executionLogPaths).map((p) => `\`${p}\``).join(', ')}`
      : ''

  const buildMsg = {
    role: 'assistant' as const,
    content: `${llmBuild.content}${subagentSummarySection}${logsSection}`,
    thought: llmBuild.thought,
  }

  await emitSDLCProgress(
    state.sessionId,
    buildMsg,
    `Construcción de ${compId} completada en Fase 2.3 (${implementedFiles.length} fichero(s))`,
    '2_TECHNICAL_DESIGN_GATE',
    llmBuild.tokenUsage,
    buildPhaseLabel,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '2_COMPONENT_IMPLEMENTATION',
        artifactTitle: `Construcción de ${comp.name} (${compId})`,
        artifactType: 'technical_design',
        payload: {
          componentId: compId,
          specFilePath,
          ...(fixSpecFilePath ? { fixSpecFilePath } : {}),
          partialSpecPaths: Array.from(partialSpecPaths),
          executionLogPaths: Array.from(executionLogPaths),
          fileInventory: finalFileInventory,
          implementedPaths: implementedFiles.map((f) => f.path),
        },
        tags: [`comp:${compId}`, 'implementation', 'from_spec_file'],
      })
    } catch {
      // ignore
    }
  }

  const nextEphemeral: Record<string, unknown> = {}
  if (ephemeral.phase4GateRemediation) {
    nextEphemeral.phase4GateRemediation = ephemeral.phase4GateRemediation
  }

  return {
    componentsGraph: updatedComponentsGraph,
    ...(isPhase5Remediation ? { phase5RemediationPlan: nextPhase5RemediationPlan } : {}),
    technicalSpecArtifacts: {
      ...(state.technicalSpecArtifacts || {}),
      [compId]: specArtifactRef,
    },
    componentInterfaceDigests: {
      ...(state.componentInterfaceDigests || {}),
      [compId]: componentDigest,
    },
    ...(llmBuild.subagentTaskSpecsByPath && Object.keys(llmBuild.subagentTaskSpecsByPath).length > 0
      ? { fileTaskSpecsByPath: llmBuild.subagentTaskSpecsByPath }
      : {}),
    activeComponentId: null,
    activeSkill: 'ComponentTechnical_Designer',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext: nextEphemeral,
    messages: [...state.messages, buildMsg],
  }
}

/** Alias retrocompatible para consumidores existentes (Fase 2.1: generación de especificación técnica). */
export const node_phase2_technical_design = node_phase2_design_component

/**
 * NODO 2.2: Gatekeeper de Arquitectura Empresarial (Validador Breve)
 * Valida alineación y completitud del diseño generado en Fase 2.1 frente a la arquitectura de solución
 * y las integraciones con sus dependencias. Si detecta incumplimientos, realimenta hacia Fase 2.1
 * hasta el tope de reintentos automáticos y luego escala a HITL.
 */
export async function node_phase2_gatekeeper(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const compId = state.activeComponentId!
  const comp = state.componentsGraph[compId]
  const currentRetries = state.phase2RedesignCounts?.[compId] ?? 0
  trace(`[SDLCGraph] Fase 2.2: Validando diseño técnico de ${compId} en Gatekeeper (intento ${currentRetries + 1})...`)

  const proposals = state.technicalDesigns[compId] || []
  const chosenProposal = proposals[0] || generateComponentDesign(comp, state.marketArchStandard)
  const specArtifact = state.technicalSpecArtifacts?.[compId]

  const isTransition =
    comp.targetState === 'TRANSITION' ||
    comp.id.includes('adapter') ||
    comp.name.toLowerCase().includes('adapter') ||
    comp.name.toLowerCase().includes('transic')

  let transitionalDebtRecord: TechnicalDebtRecord | undefined
  if (isTransition) {
    transitionalDebtRecord = {
      id: `DEBT-${compId.toUpperCase()}`,
      componentId: compId,
      title: `Deuda Técnica Transicional de Convivencia: ${comp.name}`,
      description: `Fachada temporal de adaptación. Introduce acoplamiento con la interfaz del sistema legado para evitar un despliegue Big-Bang.`,
      riskLevel: 'MEDIO',
      mitigationPlan: `Desviar el 100% de las transacciones al nuevo módulo core y desmantelar ${compId} al finalizar la transición.`,
      syncedToMcp: Boolean(state.mcpServerConfig?.connected),
      createdAt: new Date().toISOString(),
    }
  }

  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'EnterpriseArch_Gatekeeper',
  })

  const isCrossComponentRemediation = comp?.remediationScope === 'cross_component_integration'
  const existingPhase4Remedy = (state.phaseEphemeralContext as Record<string, any> | undefined)
    ?.phase4GateRemediation

  const depPhase2ContextMd = formatDependencyPhase2ContextMarkdown(state, comp.dependsOn || [])
  const gatekeeperAtlasMd = isCrossComponentRemediation
    ? formatE2eInterfaceAtlasMarkdown({
        digests: state.componentInterfaceDigests || {},
        dagOrder: Object.keys(state.componentsGraph || {}),
        maxTokenBudget: 2400,
      })
    : ''

  const specToValidate = (specArtifact?.specMarkdown || chosenProposal.description || comp.description).slice(0, 6000)
  const validationSliceParts = [
    `[DISEÑO TÉCNICO GENERADO EN FASE 2.1 PARA VALIDAR — \`${compId}\`]\n${specToValidate}`,
    gatekeeperAtlasMd,
    depPhase2ContextMd,
  ].filter(Boolean)

  const gatekeeperAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'EnterpriseArch_Gatekeeper',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: isCrossComponentRemediation
      ? `MODO VALIDADOR GATEKEEPER TRANSVERSAL (FASE 2.2): Verifica de forma BREVE que el plan de remediación de Fase 2.1 corrige los errores del Gate de Fase 4 sin romper contratos de otros componentes. NO rediseñes ni generes interfaces, diagramas ni preguntas al usuario.`
      : `RESTRICCIÓN ESTRICTA DE VALIDADOR (FASE 2.2): Tu respuesta debe ser BREVE (máximo ~12 líneas). NO redactes código, NO reescribas interfaces/esquemas YAML/JSON, NO generes diagramas de secuencia/flujo ni inventarios de ficheros. Limítate a validar si el diseño de Fase 2.1 cumple con la funcionalidad solicitada, la arquitectura de solución de Fase 1 y las integraciones con sus dependencias (\`${(comp.dependsOn || []).join(', ') || 'ninguna'}\`). Invoca \`approve_design\` si cumple, o \`reject_with_redesign\` con cada punto incumplido y su impacto previsto en el desarrollo si debe actualizarse en Fase 2.1.`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: resolvedSkill.tools.map((t) => t.function.name),
    componentId: compId,
    engramSliceMarkdown: validationSliceParts.join('\n\n'),
    ephemeralTaskPrompt: `Componente a validar: ${comp.name} (\`${compId}\`)
Estado Objetivo: ${comp.targetState === 'TRANSITION' ? 'TRANSITION (requiere registro de deuda técnica)' : 'DESIRED'}
Dependencias Fin-Inicio: ${comp.dependsOn.length > 0 ? comp.dependsOn.join(', ') : 'Ninguna (Raíz)'}
Ruta esperada de la especificación técnica en disco: \`${specArtifact?.specFilePath || comp.specFilePath || 'N/A'}\`
${existingPhase4Remedy?.formattedEvidenceMarkdown ? `\n${existingPhase4Remedy.formattedEvidenceMarkdown}\n` : ''}
Emite un dictamen BREVE de validación:
1. **Veredicto:** \`APROBADO\` | \`APROBADO CON DEUDA TÉCNICA\` | \`RECHAZADO (ACTUALIZAR FASE 2.1)\`
2. **Alineación Funcional y Arquitectura de Solución:** Cumple / No cumple (1 frase).
3. **Integración con Dependencias:** Cumple / No cumple (1 frase).
4. **Acción para Fase 2.1** (solo si RECHAZADO): lista concisa de cada punto a actualizar y su impacto previsto en el desarrollo.`,
  })

  const gatekeeperPhaseLabel =
    currentRetries > 0
      ? `Fase 2.2: Validación Gatekeeper #${currentRetries + 1} (${compId})`
      : `Fase 2.2: Validación Gatekeeper (${compId})`

  const llmGatekeeper = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: gatekeeperPhaseLabel,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'EnterpriseArch_Gatekeeper',
    assembledContext: gatekeeperAssembled,
    systemPrompt: gatekeeperAssembled.systemPrompt,
    userPrompt: gatekeeperAssembled.userPrompt,
    tools: resolvedSkill.tools,
    defaultFallback: () => ({
      content:
        `### 🛡️ Fase 2.2: Validación Gatekeeper — \`${compId}\`\n\n` +
        `- **Veredicto:** ${isTransition ? '⚠️ **APROBADO CON DEUDA TÉCNICA**' : '✅ **APROBADO**'}\n` +
        `- **Alineación Funcional y Arquitectura de Solución:** Cumple con los requisitos y el estándar \`${state.marketArchStandard}\`.\n` +
        `- **Integración con Dependencias:** ${comp.dependsOn.length > 0 ? `Contratos coherentes con ${comp.dependsOn.map((d) => `\`${d}\``).join(', ')}.` : 'Componente raíz sin dependencias previas.'}\n` +
        (transitionalDebtRecord
          ? `- **Deuda Técnica Transicional:** \`${transitionalDebtRecord.id}\` (${transitionalDebtRecord.riskLevel}) — ${transitionalDebtRecord.mitigationPlan}\n`
          : '- **Deuda Técnica:** Ninguna.\n'),
      thought: `Validando alineación y completitud del diseño de Fase 2.1 para ${comp.name}...`,
    }),
  })

  const verdict = evaluateGatekeeperVerdict({
    toolCalls: llmGatekeeper.toolCalls,
    content: llmGatekeeper.content,
    usedFallback: llmGatekeeper.usedFallback,
  })

  const compGraph = { ...state.componentsGraph }

  // CASO A: RECHAZADO POR EL GATEKEEPER
  if (verdict.rejected) {
    const conflicts = verdict.conflicts
    const rejectionSummary = conflicts.map((c) => `${c.id}: ${c.point}`).join(' | ')
    const rejectedDecision: GatekeeperDecision = {
      componentId: compId,
      status: 'REJECTED_NEEDS_REDESIGN',
      chosenApproachName: chosenProposal.approachName,
      feedback: rejectionSummary,
      conflicts,
    }

    // A1: Aún hay margen para bucle automático 2.2 -> 2.1
    if (currentRetries < MAX_PHASE2_GATEKEEPER_AUTO_RETRIES) {
      const nextRetries = currentRetries + 1
      compGraph[compId] = { ...comp, status: 'IN_DESIGN' }

      const feedbackMarkdown =
        `### ⚠️ Fase 2.2: Validación Gatekeeper — \`${compId}\` (Ajuste Requerido ${nextRetries}/${MAX_PHASE2_GATEKEEPER_AUTO_RETRIES})\n\n` +
        `- **Veredicto:** ❌ **NO CUMPLE — Realimentando a Fase 2.1**\n` +
        `- **Puntos a actualizar en el diseño de \`${compId}\`:**\n` +
        conflicts
          .map((c) => `  - **${c.id}:** ${c.point} _(Impacto previsto: ${c.expectedImpact})_`)
          .join('\n') +
        `\n\n> 🔁 Reenviando realimentación a **Fase 2.1** para actualizar el diseño técnico de \`${compId}\`.`

      const rejectMsg = {
        role: 'assistant' as const,
        content: feedbackMarkdown,
        thought: llmGatekeeper.thought,
      }

      await emitSDLCProgress(
        state.sessionId,
        rejectMsg,
        `Gatekeeper solicita ajuste en Fase 2.1 para ${compId} (${nextRetries}/${MAX_PHASE2_GATEKEEPER_AUTO_RETRIES})`,
        '2_TECHNICAL_DESIGN_GATE',
        llmGatekeeper.tokenUsage,
        `${gatekeeperPhaseLabel} — Ajuste Requerido`,
      )

      const feedbackContext: Phase2GatekeeperFeedbackContext = {
        componentId: compId,
        attempt: nextRetries,
        summary: rejectionSummary,
        conflicts,
      }

      return {
        componentsGraph: compGraph,
        gatekeeperDecisions: { ...state.gatekeeperDecisions, [compId]: rejectedDecision },
        phase2RedesignCounts: { ...(state.phase2RedesignCounts || {}), [compId]: nextRetries },
        pendingPhase2GatekeeperHitl: null,
        phase2GatekeeperHitlResponse: null,
        activeSkill: 'ComponentTechnical_Designer',
        currentPhase: '2_TECHNICAL_DESIGN_GATE',
        phaseEphemeralContext: {
          ...(existingPhase4Remedy ? { phase4GateRemediation: existingPhase4Remedy } : {}),
          phase2GatekeeperFeedback: feedbackContext,
        },
        messages: [...state.messages, rejectMsg],
      }
    }

    // A2: Se alcanzó el límite de reintentos automáticos -> ESCALADO A HITL
    compGraph[compId] = { ...comp, status: 'IN_DESIGN' }
    const pendingHitl: PendingPhase2GatekeeperHitl = {
      componentId: compId,
      componentName: comp.name,
      attemptsUsed: currentRetries + 1,
      conflicts,
      summary: `El diseño técnico de ${comp.name} (${compId}) mantiene ${conflicts.length} punto(s) sin cumplir tras ${currentRetries + 1} validación(es) del Gatekeeper.`,
      createdAt: new Date().toISOString(),
    }

    const hitlMarkdown =
      `### 🛑 Fase 2.2: Decisión Gatekeeper Requerida (HITL) — \`${compId}\`\n\n` +
      `Tras **${pendingHitl.attemptsUsed} validación(es)** entre Fase 2.1 y Fase 2.2, persisten puntos de incumplimiento en el diseño técnico de **${comp.name}** (\`${compId}\`):\n\n` +
      `| ID | Punto No Cumplido | Impacto Previsto en el Desarrollo |\n` +
      `| :--- | :--- | :--- |\n` +
      conflicts.map((c) => `| \`${c.id}\` | ${c.point} | ${c.expectedImpact} |`).join('\n') +
      `\n\n> ⚙️ **Asistencia Humana Requerida (HITL):** Selecciona cómo proceder en el panel inferior:\n` +
      `> 1. **Anotar como Deuda Técnica y Aceptar:** se registra formalmente la deuda técnica con los puntos pendientes y el diseño pasa a construcción.\n` +
      `> 2. **Indicar Instrucciones por Punto Conflictivo:** aporta directrices concretas para cada punto y Fase 2.1 actualizará el diseño técnico.`

    const hitlMsg = {
      role: 'assistant' as const,
      content: hitlMarkdown,
      thought: llmGatekeeper.thought,
    }

    await emitSDLCProgress(
      state.sessionId,
      hitlMsg,
      `Esperando decisión HITL de Fase 2.2 para ${compId}`,
      '2_TECHNICAL_DESIGN_GATE',
      llmGatekeeper.tokenUsage,
      `${gatekeeperPhaseLabel} — HITL`,
    )

    return {
      componentsGraph: compGraph,
      gatekeeperDecisions: { ...state.gatekeeperDecisions, [compId]: rejectedDecision },
      pendingPhase2GatekeeperHitl: pendingHitl,
      phase2GatekeeperHitlResponse: null,
      activeSkill: 'EnterpriseArch_Gatekeeper',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      messages: [...state.messages, hitlMsg],
    }
  }

  // CASO B: APROBADO (O APROBADO CON DEUDA TÉCNICA TRANSICIONAL)
  const decision: GatekeeperDecision = {
    componentId: compId,
    status: isTransition ? 'APPROVED_WITH_DEBT' : 'APPROVED',
    chosenApproachName: chosenProposal.approachName,
    feedback:
      verdict.rationale ||
      (isTransition
        ? 'Aprobado con registro formal de deuda técnica debido al estadio intermedio de transición.'
        : `Diseño conforme a los requisitos funcionales, dependencias y estándar (${state.marketArchStandard}).`),
    debtRecord: transitionalDebtRecord,
  }

  compGraph[compId] = { ...comp, status: 'DESIGN_APPROVED' }

  const refinedScaffoldContract = buildComponentScaffoldContract({
    component: comp,
    phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
    scaffold: state.projectScaffold,
    projects: state.projects,
    frameworkConfig: state.frameworkConfig,
    declaredDependencies: state.declaredDependencies,
    chosenDesign: chosenProposal,
    gatekeeperDecision: decision,
    debtRecord: transitionalDebtRecord,
  })

  const trimmedLlmGatekeeperContent = llmGatekeeper.content.trim()
  const hasSubstantiveGatekeeperText =
    !llmGatekeeper.usedFallback &&
    trimmedLlmGatekeeperContent.length > 0 &&
    !trimmedLlmGatekeeperContent.startsWith('Herramientas ejecutadas:')

  const approvedGatekeeperContent = hasSubstantiveGatekeeperText
    ? trimmedLlmGatekeeperContent
    : `### 🛡️ Fase 2.2: Validación Gatekeeper — \`${compId}\`\n\n` +
      `- **Veredicto:** ${isTransition ? '⚠️ **APROBADO CON DEUDA TÉCNICA**' : '✅ **APROBADO**'}\n` +
      `- **Alineación Funcional y Arquitectura de Solución:** ${decision.feedback}\n` +
      `- **Integración con Dependencias:** ${comp.dependsOn.length > 0 ? `Contratos coherentes con ${comp.dependsOn.map((d) => `\`${d}\``).join(', ')}.` : 'Componente raíz sin dependencias previas.'}\n` +
      (transitionalDebtRecord
        ? `- **Deuda Técnica Transicional:** \`${transitionalDebtRecord.id}\` (${transitionalDebtRecord.riskLevel}) — ${transitionalDebtRecord.mitigationPlan}\n`
        : '- **Deuda Técnica:** Ninguna.\n')

  const gatekeeperMsg = {
    role: 'assistant' as const,
    content: approvedGatekeeperContent,
    thought: llmGatekeeper.thought,
  }

  await emitSDLCProgress(
    state.sessionId,
    gatekeeperMsg,
    `Diseño de ${compId} validado en Fase 2.2`,
    '2_TECHNICAL_DESIGN_GATE',
    llmGatekeeper.tokenUsage,
    gatekeeperPhaseLabel,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '2_GATEKEEPER',
        artifactTitle: `Validación Gatekeeper: ${comp.name} (${compId})`,
        artifactType: 'gatekeeper_decision',
        payload: {
          componentId: compId,
          decision,
          debtRecord: transitionalDebtRecord,
        },
        tags: [`comp:${compId}`, 'gatekeeper_audit'],
      })
    } catch {
      // ignore
    }
  }

  try {
    await upsertScopedEngramArtifact({
      sessionId: state.sessionId,
      scope: `component_${compId}`,
      artifactType: 'component_scaffold_contract',
      title: `Scaffolding y Contratos Aprobados (Fase 2): ${comp.name} (${compId})`,
      payload: refinedScaffoldContract,
      tags: [`comp:${compId}`, 'scaffold_constraints', 'approved_design', 'phase:2_TECHNICAL_DESIGN_GATE'],
    })
  } catch (engramErr) {
    trace(`[SDLCGraph] Aviso actualizando component_scaffold_contract en Engram: ${engramErr}`)
  }

  const gatekeeperGuardrails = await extractAndPersistGatekeeperGuardrails({
    sessionId: state.sessionId,
    componentId: compId,
    gatekeeperMarkdown: approvedGatekeeperContent,
    feedback: decision.feedback,
    debtMitigationPlan: transitionalDebtRecord?.mitigationPlan,
  }).catch(() => [])

  return {
    componentsGraph: compGraph,
    gatekeeperDecisions: { ...state.gatekeeperDecisions, [compId]: decision },
    technicalDebtList: transitionalDebtRecord
      ? [...state.technicalDebtList, transitionalDebtRecord]
      : state.technicalDebtList,
    pendingPhase2GatekeeperHitl: null,
    phase2GatekeeperHitlResponse: null,
    ...(gatekeeperGuardrails.length > 0 ? { learnedGuardrails: gatekeeperGuardrails } : {}),
    activeSkill: isCrossComponentRemediation ? 'Component_Implementer' : 'ComponentTechnical_Designer',
    currentPhase: isCrossComponentRemediation ? '3_COMPONENT_CONSTRUCTION' : '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext:
      isCrossComponentRemediation && existingPhase4Remedy
        ? {
            phase4GateRemediation: {
              ...existingPhase4Remedy,
              approvedRemediationPlan: chosenProposal.description,
            },
          }
        : {},
    messages: [...state.messages, gatekeeperMsg],
  }
}

/**
 * NODO 2.2-HITL: Resolución Humana de Conflictos del Gatekeeper
 * Procesa la decisión humana tras alcanzar el límite de reintentos 2.2 -> 2.1:
 *  1) Aceptar el diseño anotando formalmente la deuda técnica con los puntos incumplidos e impacto.
 *  2) Proveer instrucciones específicas por cada punto conflictivo para realimentar Fase 2.1.
 */
export async function node_phase2_gatekeeper_hitl(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const pendingHitl = state.pendingPhase2GatekeeperHitl
  const compId = pendingHitl?.componentId || state.activeComponentId
  if (!pendingHitl || !compId || !state.componentsGraph?.[compId]) {
    return {
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
    }
  }

  const comp = state.componentsGraph[compId]
  let response = state.phase2GatekeeperHitlResponse
  if (!response) {
    const lastUserMsg = [...(state.messages || [])].reverse().find((m) => m.role === 'user')
    const rawContent = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : ''
    response = parsePhase2GatekeeperHitlUserResponse(rawContent, pendingHitl)
  }

  if (!response) {
    // Mantener pausa HITL hasta recibir una decisión clara
    return {
      pendingPhase2GatekeeperHitl: pendingHitl,
      phase2GatekeeperHitlResponse: null,
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  const compGraph = { ...state.componentsGraph }
  const isCrossComponentRemediation = comp?.remediationScope === 'cross_component_integration'
  const existingPhase4Remedy = (state.phaseEphemeralContext as Record<string, any> | undefined)
    ?.phase4GateRemediation
  const chosenProposal =
    (state.technicalDesigns?.[compId] || [])[0] || generateComponentDesign(comp, state.marketArchStandard)

  // CAMINO 1: Anotar deuda técnica y aceptar el diseño
  if (response.decision === 'accept_with_debt') {
    const conflictsSummary = pendingHitl.conflicts
      .map((c) => `[${c.id}] ${c.point} (Impacto: ${c.expectedImpact})`)
      .join('; ')
    const debtRecord: TechnicalDebtRecord = {
      id: `DEBT-GK-${compId.toUpperCase()}-${Date.now().toString(36).slice(-4).toUpperCase()}`,
      componentId: compId,
      title: `Deuda Técnica Aceptada en Gatekeeper (Fase 2.2 HITL): ${comp.name}`,
      description: conflictsSummary || pendingHitl.summary,
      riskLevel: 'ALTO',
      mitigationPlan:
        response.generalNotes?.trim() ||
        'Mitigar los puntos de incumplimiento documentados durante el desarrollo o en una iteración correctiva posterior.',
      syncedToMcp: Boolean(state.mcpServerConfig?.connected),
      createdAt: new Date().toISOString(),
    }

    const decision: GatekeeperDecision = {
      componentId: compId,
      status: 'APPROVED_WITH_DEBT',
      chosenApproachName: chosenProposal.approachName,
      feedback: `Aprobado por decisión humana (HITL) anotando deuda técnica: ${conflictsSummary}`,
      conflicts: pendingHitl.conflicts,
      debtRecord,
    }

    compGraph[compId] = { ...comp, status: 'DESIGN_APPROVED' }

    const refinedScaffoldContract = buildComponentScaffoldContract({
      component: comp,
      phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
      scaffold: state.projectScaffold,
      projects: state.projects,
      frameworkConfig: state.frameworkConfig,
      declaredDependencies: state.declaredDependencies,
      chosenDesign: chosenProposal,
      gatekeeperDecision: decision,
      debtRecord,
    })

    const confirmMarkdown =
      `### ✅ Fase 2.2 (HITL): Diseño Aceptado con Deuda Técnica — \`${compId}\`\n\n` +
      `- **Decisión Humana:** Se acepta el diseño técnico de **${comp.name}** registrando deuda técnica formal.\n` +
      `- **ID Deuda Técnica:** \`${debtRecord.id}\` (Riesgo: \`${debtRecord.riskLevel}\`)\n` +
      `- **Puntos registrados:**\n` +
      pendingHitl.conflicts
        .map((c) => `  - **${c.id}:** ${c.point} _(Impacto: ${c.expectedImpact})_`)
        .join('\n') +
      (response.generalNotes ? `\n- **Notas:** ${response.generalNotes}` : '')

    const confirmMsg = {
      role: 'assistant' as const,
      content: confirmMarkdown,
    }

    await emitSDLCProgress(
      state.sessionId,
      confirmMsg,
      `Deuda técnica registrada y diseño de ${compId} aceptado (HITL)`,
      '2_TECHNICAL_DESIGN_GATE',
      undefined,
      `Fase 2.2: Deuda Técnica Aceptada (${compId})`,
    )

    if (state.sessionId) {
      try {
        await saveSdlcPhaseArtifact({
          sessionId: state.sessionId,
          phaseName: '2_GATEKEEPER',
          artifactTitle: `Deuda Técnica HITL Aceptada: ${comp.name} (${compId})`,
          artifactType: 'gatekeeper_decision',
          payload: {
            componentId: compId,
            decision,
            debtRecord,
          },
          tags: [`comp:${compId}`, 'gatekeeper_audit', 'hitl_accepted_debt'],
        })
      } catch {
        // ignore
      }
    }

    try {
      await upsertScopedEngramArtifact({
        sessionId: state.sessionId,
        scope: `component_${compId}`,
        artifactType: 'component_scaffold_contract',
        title: `Scaffolding y Contratos Aprobados con Deuda HITL (Fase 2): ${comp.name} (${compId})`,
        payload: refinedScaffoldContract,
        tags: [`comp:${compId}`, 'scaffold_constraints', 'approved_design', 'phase:2_TECHNICAL_DESIGN_GATE'],
      })
    } catch {
      // ignore
    }

    return {
      componentsGraph: compGraph,
      gatekeeperDecisions: { ...state.gatekeeperDecisions, [compId]: decision },
      technicalDebtList: [...state.technicalDebtList, debtRecord],
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
      activeSkill: isCrossComponentRemediation ? 'Component_Implementer' : 'ComponentTechnical_Designer',
      currentPhase: isCrossComponentRemediation ? '3_COMPONENT_CONSTRUCTION' : '2_TECHNICAL_DESIGN_GATE',
      phaseEphemeralContext:
        isCrossComponentRemediation && existingPhase4Remedy
          ? {
              phase4GateRemediation: {
                ...existingPhase4Remedy,
                approvedRemediationPlan: chosenProposal.description,
              },
            }
          : {},
      messages: [...state.messages, confirmMsg],
    }
  }

  // CAMINO 2: Instrucciones humanas por cada punto conflictivo -> realimentar Fase 2.1
  compGraph[compId] = { ...comp, status: 'IN_DESIGN' }
  const humanInstructions = response.instructionsByConflict || []
  const feedbackContext: Phase2GatekeeperFeedbackContext = {
    componentId: compId,
    attempt: 1,
    fromHumanHitl: true,
    summary: `Instrucciones humanas HITL para resolver ${pendingHitl.conflicts.length} punto(s) conflictivo(s).`,
    conflicts: pendingHitl.conflicts,
    humanInstructions,
    generalNotes: response.generalNotes,
  }

  const instructionsMarkdown =
    `### 🔁 Fase 2.2 (HITL): Instrucciones Enviadas a Fase 2.1 — \`${compId}\`\n\n` +
    `Se relanza **Fase 2.1 (Diseño Técnico)** para actualizar **${comp.name}** (\`${compId}\`) aplicando las instrucciones recibidas:\n` +
    (humanInstructions.length > 0
      ? humanInstructions.map((h) => `- **${h.conflictId} (${h.point}):** ${h.instruction}`).join('\n')
      : `- **Directriz:** ${response.generalNotes || 'Resolver los puntos conflictivos señalados.'}`)

  const instrMsg = {
    role: 'assistant' as const,
    content: instructionsMarkdown,
  }

  await emitSDLCProgress(
    state.sessionId,
    instrMsg,
    `Relanzando Fase 2.1 para ${compId} con instrucciones HITL`,
    '2_TECHNICAL_DESIGN_GATE',
    undefined,
    `Fase 2.2: Instrucciones HITL → Fase 2.1 (${compId})`,
  )

  return {
    componentsGraph: compGraph,
    phase2RedesignCounts: { ...(state.phase2RedesignCounts || {}), [compId]: 0 },
    pendingPhase2GatekeeperHitl: null,
    phase2GatekeeperHitlResponse: null,
    activeSkill: 'ComponentTechnical_Designer',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext: {
      ...(existingPhase4Remedy ? { phase4GateRemediation: existingPhase4Remedy } : {}),
      phase2GatekeeperFeedback: feedbackContext,
    },
    messages: [...state.messages, instrMsg],
  }
}
