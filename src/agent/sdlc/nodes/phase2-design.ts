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
  PendingPhase2BuildHitl,
  PendingPhase2GatekeeperHitl,
  PersistedFileBuildSpec,
  Phase2BuildHitlResponse,
  Phase2GatekeeperConflictItem,
  Phase2GatekeeperHitlResponse,
  SDLCStateType,
  TechnicalDebtRecord,
  TechnicalDesignProposal,
  TechnicalSpecArtifactRef,
} from '../../sdlc-state'
import { getSessionCallbacks } from '../../agent-graph'
import { getRequireLiveLlm, streamLlmPhase } from '../execution/llm-phase-streamer'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { generateComponentDesign } from '../codegen/component-design'
import { generateComponentCode } from '../codegen/component-codegen'
import { extractComponentInterfaceDigest } from '../../context/interface-digest-extractor'
import {
  buildPhase2FileSpecDocPath,
  ComponentSubagentPool,
  getSubAgentToolSpecs,
  hasSubagentRunnerOverride,
  renderSubagentExecutionLogEntry,
  SUB_AGENT_TOOL_NAME,
  SUB_AGENT_WORKING_TOOL_NAME,
  type SubagentFileTaskInput,
} from '../execution/subagent-file-worker'
import { purgeComponentGeneratedArtifacts } from '../execution/component-clean-slate'
import { messageContentToString } from '../../../llm/llm-client'
import {
  PHASE1_PLAN_JSON_RELATIVE_PATH,
  applyFixSpecPatchesToComponentSpec,
  autoCompleteRedundantSpecFields,
  autoCorrectTestToCodeSpecPaths,
  autoRelocateMovedExportImports,
  buildDefaultComponentFixSpec,
  buildDefaultComponentTechnicalSpec,
  buildPhase1ComponentTaskSlice,
  collectClosedErrorCatalogFromFiles,
  compilePartialFileSpecJson,
  deepUnwrapStringifiedJson,
  deriveFileInventoryFromSpec,
  FINALIZE_COMPONENT_SPEC_TOOL_NAME,
  FINALIZE_FIX_SPEC_TOOL_NAME,
  formatMalformedJsonDiagnostics,
  formatPhase1ComponentTaskSliceMarkdown,
  getPhase2DesignToolSpecs,
  getPhase2IncrementalDesignToolSpecs,
  getPhase2IncrementalFixToolSpecs,
  hasPhase2ReconcilerRunnerOverride,
  measureSourceFileSpecOversize,
  parseComponentFixSpec,
  parseComponentTechnicalSpec,
  parseFixFilePatches,
  parsePhase1SolutionPlan,
  parseSpecFileContract,
  reconcileCoherenceIssuesWithSubagent,
  renderComponentSpecToMarkdown,
  renderCoordinationReportToMarkdown,
  renderFixSpecToMarkdown,
  requiresPersistenceStorageContract,
  sanitizeAndEnrichFixSpecPreservedContracts,
  SPEC_SCHEMA_VERSION,
  SUBMIT_COMPONENT_SPEC_TOOL_NAME,
  SUBMIT_FIX_SPEC_TOOL_NAME,
  topologicalSortSpecFiles,
  UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME,
  UPSERT_FIX_FILE_PATCH_TOOL_NAME,
  validateComponentSpecLevel1,
  validateFixSpecAgainstBaseSpec,
  validateGlobalSpecsCoherence,
  validateSpecAntiRegression,
  validateStagedFileAgainstDraft,
  type ComponentFixSpec,
  type ComponentTechnicalSpec,
  type DesignCoordinationReportJson,
  type FixFilePatch,
  type Phase1SolutionPlan,
  type PreservedContractRef,
  type SpecFileContract,
  type SpecSharedConvention,
} from '../contracts'
import { estimateToolsTokens } from '../../../llm/llm-client'
import { resolveEffectiveLlmConfig } from '../../../llm/llm-config'
import { resolveLocalloopDocPath } from '../guardrails'
import {
  hasExplicitFileExtension,
  isTestFilePath,
  normalizePosixDir,
  resolveComponentProjectContext,
  resolveInternalSpecPath,
  scopePathToProjectRoot,
} from '../project-paths'
import { getActiveWorkspacePath, readWorkspaceFile, writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import {
  executeCliViaMcp,
  findCliExecutionTool,
  isTetherAvailable,
  type McpAuthConnectContext,
} from '../../../mcp/mcp-client'
import { detectHostInterpreter, wrapCommandInProjectDir } from '../scaffold/phase1-5-runner'
import {
  classifyBuildDiagnostics,
  parseBuildAndTestErrorsByFile,
} from './phase3-qa-builder'
import { extractAndPersistGatekeeperGuardrails } from '../../context/error-learning'

import {
  PHASE2_HITL_ACCEPT_DEBT_MARKER,
  PHASE2_HITL_INSTRUCTIONS_MARKER,
  PHASE2_HITL_REVALIDATE_MARKER,
  PHASE2_BUILD_HITL_REVALIDATE_MARKER,
  PHASE2_BUILD_HITL_REIMPLEMENT_MARKER,
  formatPhase2GatekeeperHitlSubmission,
  formatPhase2BuildHitlSubmission,
} from '../hitl-markers'
export {
  PHASE2_HITL_ACCEPT_DEBT_MARKER,
  PHASE2_HITL_INSTRUCTIONS_MARKER,
  PHASE2_HITL_REVALIDATE_MARKER,
  PHASE2_BUILD_HITL_REVALIDATE_MARKER,
  PHASE2_BUILD_HITL_REIMPLEMENT_MARKER,
  formatPhase2GatekeeperHitlSubmission,
  formatPhase2BuildHitlSubmission,
}

export const MAX_PHASE2_GATEKEEPER_AUTO_RETRIES = 2
export const MAX_PHASE2_COORDINATION_REDESIGN_ROUNDS = 2
export const MAX_PHASE2_INCREMENTAL_CHECK_REPAIRS = 2
export const MAX_PHASE21_CONVERGENCE_BONUS_ATTEMPTS = 1

/**
 * Calcula dinámicamente el presupuesto de iteraciones de herramientas de Fase 2.1
 * (100 % agnóstico a tecnología) en función de la complejidad funcional declarada en Fase 1
 * o del número de ficheros objetivo en una remediación de Fase 5.
 */
export function computePhase21MaxToolIterations(
  expectedFeaturesCount: number,
  isPhase5Remediation: boolean,
  remediationTargetFilesCount = 0,
): number {
  if (isPhase5Remediation) {
    if (remediationTargetFilesCount > 0) {
      return Math.min(18, Math.max(8, remediationTargetFilesCount * 2 + 4))
    }
    return 8
  }
  return Math.min(30, Math.max(20, expectedFeaturesCount * 4 + 4))
}

/**
 * Determina si corresponde conceder 1 intento adicional acotado de convergencia en Fase 2.1
 * (tanto en diseño inicial como en remediación Fase 5) cuando el último intento base
 * demostró progreso verificable (reducción estricta de errores o alcance residual acotado).
 */
export function shouldGrantPhase21ConvergenceBonus(params: {
  isPhase5Remediation: boolean
  bonusAlreadyUsed: boolean
  prevBlockingErrorCount: number | null
  currentBlockingErrorCount: number
  currentAffectedFilesCount: number
  hasUncoveredPhase1Features: boolean
  hasZodValidSpec: boolean
}): boolean {
  if (params.bonusAlreadyUsed || params.currentBlockingErrorCount <= 0) return false
  const narrowAffectedScope =
    params.currentAffectedFilesCount > 0 && params.currentAffectedFilesCount <= 2
  const reducedErrors =
    params.prevBlockingErrorCount !== null &&
    params.currentBlockingErrorCount < params.prevBlockingErrorCount

  if (params.isPhase5Remediation) {
    return reducedErrors || narrowAffectedScope || params.currentBlockingErrorCount <= 3
  }
  if (!params.hasZodValidSpec) return false
  if (params.hasUncoveredPhase1Features) return false
  return narrowAffectedScope || reducedErrors
}

export type Phase2IncrementalCheckRunnerOverride = (params: {
  componentId: string
  projectRootDir: string
  command: string
  attempt: number
}) => Promise<{ ok: boolean; exitCode: number; output: string }>

let phase2IncrementalCheckRunnerOverride: Phase2IncrementalCheckRunnerOverride | null = null

export function setPhase2IncrementalCheckRunnerOverride(
  runner: Phase2IncrementalCheckRunnerOverride | null,
): void {
  phase2IncrementalCheckRunnerOverride = runner
}

export interface Phase2CoordinationComponentFeedback {
  componentId: string
  round: number
  maxRounds: number
  issues: Array<{
    id: string
    code: string
    severity: string
    filePath?: string
    targetComponentId?: string
    symbolName?: string
    message: string
    expected?: string
    actual?: string
    expectedImpact?: string
  }>
  providerExports: Array<{
    componentId: string
    filePath: string
    exports: Array<{ name: string; kind: string; signature: string }>
  }>
  humanInstructions?: Array<{
    conflictId: string
    point: string
    instruction: string
  }>
  generalNotes?: string
}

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

  if (text.includes(PHASE2_HITL_REVALIDATE_MARKER)) {
    const notesMatch = text.match(/Notas adicionales:\s*([\s\S]+)$/i)
    return {
      decision: 'revalidate',
      generalNotes: notesMatch?.[1]?.trim(),
      submittedAt: nowIso,
    }
  }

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
  const isRevalidate =
    /^\s*(?:\/?re-?validar|re-?ejecutar(?:\s+fase\s*2\.2)?|volver\s+a\s+validar(?:\s+fase\s*2\.2)?|revalidate|re-?run\s+phase\s*2\.2)\s*$/i.test(
      lower,
    )
  if (isRevalidate) {
    return {
      decision: 'revalidate',
      generalNotes: text,
      submittedAt: nowIso,
    }
  }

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

/**
 * Parsea la respuesta humana (desde el widget HITL o chat libre) para `node_phase2_build_hitl`.
 * El diseño cerrado de Fase 2.1/2.2 es inmutable: solo admite revalidar cambios manuales en disco
 * o purgar todo lo generado del componente y re-implementarlo desde cero contra el mismo `.spec.json`.
 */
export function parsePhase2BuildHitlUserResponse(
  rawText: string,
  _pendingHitl?: PendingPhase2BuildHitl | null,
): Phase2BuildHitlResponse | null {
  const text = (rawText || '').trim()
  if (!text) return null
  const nowIso = new Date().toISOString()

  if (text.includes(PHASE2_BUILD_HITL_REVALIDATE_MARKER)) {
    const notesMatch = text.match(/Notas de implementaci[oó]n:\s*([\s\S]+)$/i)
    return {
      decision: 'revalidate_manual',
      implementationNotes: notesMatch?.[1]?.trim(),
      submittedAt: nowIso,
    }
  }

  if (text.includes(PHASE2_BUILD_HITL_REIMPLEMENT_MARKER)) {
    const notesMatch = text.match(/Notas de implementaci[oó]n:\s*([\s\S]+)$/i)
    return {
      decision: 'reimplement_clean',
      implementationNotes: notesMatch?.[1]?.trim(),
      submittedAt: nowIso,
    }
  }

  const lower = text.toLowerCase()
  if (
    /\b(re-?implementar|reconstruir|desde\s+cero|borrar\s+y|clean\s+slate|reimplement_clean|volver\s+a\s+generar)\b/i.test(
      lower,
    )
  ) {
    return {
      decision: 'reimplement_clean',
      implementationNotes: text,
      submittedAt: nowIso,
    }
  }

  if (
    /\b(re-?validar|corregid[oa]|arreglad[oa]|resuelt[oa]|manual|listo|revalidate_manual|ya\s+est[aá]|comprobar)\b/i.test(
      lower,
    )
  ) {
    return {
      decision: 'revalidate_manual',
      implementationNotes: text,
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
    `doc/fase-2-diseno-tecnico/${comp.id}.spec.json`,
    projectCtx.projectRootDir || comp.projectRootDir || projectCtx.ownerProject?.rootDir || comp.projectId,
  )
}

function resolveComponentFixSpecFilePath(comp: ComponentNode, state: SDLCStateType): string {
  if (comp.fixSpecFilePath?.trim()) return comp.fixSpecFilePath.trim()
  const projectCtx = resolveComponentProjectContext(comp, state)
  return resolveLocalloopDocPath(
    `doc/fase-2-diseno-tecnico/${comp.id}.fix.spec.json`,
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

async function loadComponentSpecFromDiskOrState(
  comp: ComponentNode,
  state: SDLCStateType,
): Promise<{
  specPath: string
  specJson: ComponentTechnicalSpec | null
  legacyMarkdown: string
  isLegacyMd: boolean
  normalizedDiffersFromDisk?: boolean
}> {
  const specPath = resolveComponentSpecFilePath(comp, state)
  const artifact = state.technicalSpecArtifacts?.[comp.id]

  // 1. Intentar leer JSON canónico desde disco
  const jsonCandidatePath = specPath.toLowerCase().endsWith('.json')
    ? specPath
    : specPath.replace(/\.spec\.md$/i, '.spec.json')

  const rawJsonText = await readWorkspaceFileSafe(jsonCandidatePath)
  if (rawJsonText) {
    const projectCtx = resolveComponentProjectContext(comp, state)
    const parsed = parseComponentTechnicalSpec(rawJsonText, {
      componentId: comp.id,
      projectRootDir: projectCtx.projectRootDir || comp.projectRootDir,
      sourceDir: projectCtx.sourceDir,
      dependsOnComponents: comp.dependsOn || [],
    })
    if (parsed.ok) {
      let normalizedDiffersFromDisk = false
      try {
        normalizedDiffersFromDisk =
          JSON.stringify(JSON.parse(rawJsonText)) !== JSON.stringify(parsed.data)
      } catch {
        normalizedDiffersFromDisk = true
      }
      return {
        specPath: jsonCandidatePath,
        specJson: parsed.data,
        legacyMarkdown: renderComponentSpecToMarkdown(parsed.data, jsonCandidatePath),
        isLegacyMd: false,
        normalizedDiffersFromDisk,
      }
    }
  }

  // 2. Fallback a specJson en estado en memoria (IndexedDB)
  if (artifact?.specJson) {
    return {
      specPath: jsonCandidatePath,
      specJson: artifact.specJson,
      legacyMarkdown: renderComponentSpecToMarkdown(artifact.specJson, jsonCandidatePath),
      isLegacyMd: false,
    }
  }

  // 3. Retrocompatibilidad con sesiones legacy basadas en `.spec.md`
  const mdCandidatePath = specPath.toLowerCase().endsWith('.md')
    ? specPath
    : specPath.replace(/\.spec\.json$/i, '.spec.md')
  const diskMd = (await readWorkspaceFileSafe(mdCandidatePath)) || artifact?.specMarkdown || ''
  return {
    specPath: diskMd ? mdCandidatePath : specPath,
    specJson: null,
    legacyMarkdown: diskMd,
    isLegacyMd: Boolean(diskMd),
  }
}

async function loadComponentFixSpecFromDiskOrState(
  comp: ComponentNode,
  state: SDLCStateType,
): Promise<{
  fixSpecPath: string
  fixSpecJson: ComponentFixSpec | null
  legacyMarkdown: string
}> {
  const fixSpecPath = resolveComponentFixSpecFilePath(comp, state)
  const artifact = state.technicalSpecArtifacts?.[comp.id]
  const jsonCandidatePath = fixSpecPath.toLowerCase().endsWith('.json')
    ? fixSpecPath
    : fixSpecPath.replace(/\.fix\.spec\.md$/i, '.fix.spec.json')

  const rawJsonText = await readWorkspaceFileSafe(jsonCandidatePath)
  if (rawJsonText) {
    const parsed = parseComponentFixSpec(rawJsonText, { componentId: comp.id })
    if (parsed.ok) {
      return {
        fixSpecPath: jsonCandidatePath,
        fixSpecJson: parsed.data,
        legacyMarkdown: renderFixSpecToMarkdown(parsed.data, jsonCandidatePath),
      }
    }
  }

  if (artifact?.fixSpecJson) {
    return {
      fixSpecPath: jsonCandidatePath,
      fixSpecJson: artifact.fixSpecJson,
      legacyMarkdown: renderFixSpecToMarkdown(artifact.fixSpecJson, jsonCandidatePath),
    }
  }

  const mdCandidatePath = fixSpecPath.toLowerCase().endsWith('.md')
    ? fixSpecPath
    : fixSpecPath.replace(/\.fix\.spec\.json$/i, '.fix.spec.md')
  const diskMd = await readWorkspaceFileSafe(mdCandidatePath)
  return {
    fixSpecPath: diskMd ? mdCandidatePath : fixSpecPath,
    fixSpecJson: null,
    legacyMarkdown: diskMd,
  }
}

async function formatDependencySpecsFromDiskMarkdown(
  state: SDLCStateType,
  dependsOn: string[],
): Promise<{ contextBlock: string; dependencySpecs: ComponentTechnicalSpec[] }> {
  if (!dependsOn || dependsOn.length === 0) {
    return { contextBlock: '', dependencySpecs: [] }
  }
  const MAX_TOTAL_DEP_CHARS = 14_000
  const maxCharsPerDep = Math.max(2000, Math.min(5000, Math.floor(MAX_TOTAL_DEP_CHARS / dependsOn.length)))
  const blocks: string[] = []
  const dependencySpecs: ComponentTechnicalSpec[] = []
  for (const depId of dependsOn) {
    const depComp = state.componentsGraph?.[depId]
    if (!depComp) continue
    const loaded = await loadComponentSpecFromDiskOrState(depComp, state)
    if (loaded.specJson) {
      dependencySpecs.push(loaded.specJson)
      // Superficie pública estricta del proveedor para consumidores (sin lógica interna ajena)
      // y acotada por presupuesto para evitar saturar [U3] en componentes con múltiples dependencias.
      const nonTestFiles = loaded.specJson.files.filter((f) => f.kind !== 'test')
      const buildCompactContract = (ultraCompact: boolean) => ({
        componentId: loaded.specJson!.componentId,
        projectRootDir: loaded.specJson!.projectRootDir,
        ...(loaded.specJson!.summary.sharedConventions &&
        loaded.specJson!.summary.sharedConventions.length > 0
          ? { sharedConventions: loaded.specJson!.summary.sharedConventions }
          : {}),
        files: nonTestFiles.map((f) => {
          const constExports = f.exports.filter((e) => e.kind === 'const')
          const nonConstExports = f.exports.filter((e) => e.kind !== 'const')
          const groupConsts = ultraCompact || constExports.length >= 5
          const detailedList = groupConsts ? nonConstExports : f.exports
          return {
            path: f.path,
            kind: f.kind,
            ...(ultraCompact
              ? {
                  exports: detailedList.map(
                    (exp) =>
                      `${exp.kind} ${exp.name}: ${exp.signature}${exp.allowedValues?.length ? ` [allowedValues: ${exp.allowedValues.join(', ')}]` : ''}`,
                  ),
                }
              : {
                  layer: f.layer,
                  exports: detailedList.map((exp) => ({
                    name: exp.name,
                    kind: exp.kind,
                    ...(exp.dataRole ? { dataRole: exp.dataRole } : {}),
                    signature: exp.signature,
                    ...(exp.allowedValues && exp.allowedValues.length > 0
                      ? { allowedValues: exp.allowedValues }
                      : {}),
                    ...(exp.fields && exp.fields.length > 0
                      ? {
                          fields: exp.fields.map((fl) => `${fl.name}${fl.required === false ? '?' : ''}: ${fl.type}`),
                        }
                      : {}),
                    ...(exp.methods && exp.methods.length > 0
                      ? {
                          methods: exp.methods.map(
                            (m) =>
                              `${m.async ? 'async ' : ''}${m.name}(${(m.params || []).map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ')}): ${m.returnType}`,
                          ),
                        }
                      : {}),
                  })),
                }),
            ...(groupConsts && constExports.length > 0
              ? { exportedConstants: constExports.map((c) => c.name) }
              : {}),
          }
        }),
      })

      let serialized = JSON.stringify(buildCompactContract(false))
      if (serialized.length > maxCharsPerDep) {
        serialized = JSON.stringify(buildCompactContract(true))
      }
      if (serialized.length > maxCharsPerDep) {
        // Fallback de máxima densidad: preservar TODAS las rutas y nombres exactos de símbolos exportados
        const symbolIndex = {
          componentId: loaded.specJson.componentId,
          projectRootDir: loaded.specJson.projectRootDir,
          files: nonTestFiles.map((f) => ({
            path: f.path,
            kind: f.kind,
            exports: f.exports.map((e) => `${e.name} (${e.kind})`),
          })),
          note: `Superficie compactada por presupuesto; usa fs_read_file("${loaded.specPath}") si necesitas firmas detalladas.`,
        }
        serialized = JSON.stringify(symbolIndex).slice(0, maxCharsPerDep)
      }
      blocks.push(
        `### Superficie Pública de Dependencia \`${depId}\` (${loaded.specPath})\n\`\`\`json\n${serialized}\n\`\`\``,
      )
    } else if (loaded.legacyMarkdown) {
      blocks.push(
        `### Especificación Legacy de Dependencia \`${depId}\` (${loaded.specPath})\n${loaded.legacyMarkdown.slice(0, 1400)}`,
      )
    }
  }
  return {
    contextBlock:
      blocks.length > 0
        ? `[CONTRATOS EXACTOS DE DEPENDENCIAS EN DISCO (FASE 2.1)]\n${blocks.join('\n\n')}`
        : '',
    dependencySpecs,
  }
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

  const { contextBlock: depDiskSpecsMd, dependencySpecs } = await formatDependencySpecsFromDiskMarkdown(
    state,
    comp.dependsOn || [],
  )
  const platformScaffoldingMd = formatPlatformScaffoldingRequirementsMarkdown(
    state,
    ownerProject?.projectId || comp.projectId,
  )
  const coordinationFeedbackMap = ephemeral.phase2CoordinationFeedbackByComponent as
    | Record<string, Phase2CoordinationComponentFeedback>
    | undefined
  const coordinationFeedback = coordinationFeedbackMap?.[compId]
  const isCoordinationRedesign = Boolean(coordinationFeedback)

  const existingLoadedSpec =
    isPhase5Remediation || isCoordinationRedesign
      ? await loadComponentSpecFromDiskOrState(comp, state)
      : null
  const existingOriginalSpecMd = existingLoadedSpec?.legacyMarkdown || ''
  const fullSystemAtlasMd = isCrossComponentRemediation
    ? formatE2eInterfaceAtlasMarkdown({
        digests: state.componentInterfaceDigests || {},
        dagOrder: Object.keys(state.componentsGraph || {}),
        maxTokenBudget: 3200,
      })
    : ''

  const compactProviderExportsMd = (() => {
    if (!coordinationFeedback || coordinationFeedback.providerExports.length === 0) return ''
    const MAX_PROVIDER_EXPORTS_CHARS = 10_000
    const compactPayload = coordinationFeedback.providerExports.map((p) => ({
      componentId: p.componentId,
      filePath: p.filePath,
      exports: p.exports.map((e) => `${e.name} (${e.kind})`),
    }))
    let serialized = JSON.stringify(compactPayload)
    if (serialized.length > MAX_PROVIDER_EXPORTS_CHARS) {
      const trimmed: typeof compactPayload = []
      let used = 2
      for (const item of compactPayload) {
        const s = JSON.stringify(item)
        if (used + s.length + 2 > MAX_PROVIDER_EXPORTS_CHARS && trimmed.length > 0) break
        trimmed.push(item)
        used += s.length + 2
      }
      serialized = JSON.stringify(trimmed)
    }
    return [
      `[EXPORTS EXACTOS DE FICHEROS PROVEEDORES IMPLICADOS (FUENTE DE VERDAD — NO INVENTAR SÍMBOLOS NI RUTAS)]`,
      `\`\`\`json\n${serialized}\n\`\`\``,
    ].join('\n')
  })()

  const coordinationFeedbackMd = coordinationFeedback
    ? [
        `[CORRECCIÓN OBLIGATORIA DESDE FASE 2.2 — VALIDACIÓN DETERMINISTA GLOBAL (Ronda ${coordinationFeedback.round}/${coordinationFeedback.maxRounds})]`,
        isPhase5Remediation
          ? `El validador estático detectó errores exactos en el contrato \`${compId}\`. Corrige TODOS los errores y vuelve a invocar \`${SUBMIT_FIX_SPEC_TOOL_NAME}\`.`
          : `El validador estático detectó errores exactos en el contrato \`${compId}\` que impiden aprobarlo para Fase 2.3. El borrador actual del componente YA está pre-cargado en memoria: invoca \`${UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME}\` ÚNICAMENTE para los ficheros afectados y luego \`${FINALIZE_COMPONENT_SPEC_TOOL_NAME}\` (NO regeneres el resto de ficheros válidos):`,
        `\`\`\`json\n${JSON.stringify(coordinationFeedback.issues.slice(0, 25), null, 2)}\n\`\`\``,
        ...(compactProviderExportsMd ? [compactProviderExportsMd] : []),
        ...(coordinationFeedback.humanInstructions?.length
          ? [
              `[INSTRUCCIONES HUMANAS HITL]`,
              ...coordinationFeedback.humanInstructions.map(
                (h) => `- [${h.conflictId}] (${h.point}): ${h.instruction}`,
              ),
            ]
          : []),
        ...(coordinationFeedback.generalNotes
          ? [`Notas generales HITL: ${coordinationFeedback.generalNotes}`]
          : []),
      ].join('\n\n')
    : ''

  const projectScopeInstruction = scopedProjectRoot
    ? ` VISIBILIDAD ACOTADA AL PROYECTO: este componente pertenece exclusivamente al proyecto "${ownerProject?.name || comp.projectId || scopedProjectRoot}" ubicado en \`${scopedProjectRoot}/\`. Todas las rutas de ficheros de código fuente (\`${baseDir}/\`) y de pruebas unitarias (\`${testDir}/\`) que diseñes DEBEN quedar acotadas dentro de \`${scopedProjectRoot}/\` e incluir explícitamente la extensión adecuada para cada fichero según su tecnología/rol, sin mezclar desarrollos de otros proyectos.`
    : ''

  // Resolver el contrato JSON de Fase 1 (desde GlobalPhase1Anchor o disco) y extraer el slice
  // quirúrgico ÚNICAMENTE para el componente activo `compId` (evitando saturar [S4] con otros componentes).
  let resolvedPhase1Plan: Phase1SolutionPlan | null = state.globalPhase1Anchor?.phase1PlanJson || null
  if (!resolvedPhase1Plan) {
    try {
      const rawDiskPlan = await readWorkspaceFile(resolveLocalloopDocPath(PHASE1_PLAN_JSON_RELATIVE_PATH))
      const parsedDiskPlan = parsePhase1SolutionPlan(rawDiskPlan.content)
      if (parsedDiskPlan.ok) {
        resolvedPhase1Plan = parsedDiskPlan.data
      }
    } catch {
      // Sin fichero plan-solucion.json en disco (pruebas unitarias o sesiones legacy)
    }
  }

  const phase1TaskSlice = buildPhase1ComponentTaskSlice({
    comp,
    allComponents: state.componentsGraph || {},
    phase1Plan: resolvedPhase1Plan,
  })
  const expectedPhase1Features =
    phase1TaskSlice && phase1TaskSlice.functionalities.length > 0
      ? phase1TaskSlice.functionalities
      : comp.functionalities
  const phase1FunctionalContractMd = formatPhase1ComponentTaskSliceMarkdown(phase1TaskSlice)

  const phase21HitlFeedback = ephemeral.phase2DesignHitlFeedback as
    | {
        componentId?: string
        instructionsByConflict?: Array<{ conflictId: string; point: string; instruction: string }>
        generalNotes?: string
        previousErrors?: string[]
        previousDraftSpec?: ComponentTechnicalSpec | null
      }
    | undefined
  const activePhase21HitlFeedback =
    phase21HitlFeedback && phase21HitlFeedback.componentId === compId ? phase21HitlFeedback : undefined
  const phase21HitlFeedbackMd = activePhase21HitlFeedback
    ? [
        `[INSTRUCCIONES HITL FASE 2.1 PARA \`${compId}\` — REINTENTO TRAS ERRORES DE VALIDACIÓN]`,
        ...(activePhase21HitlFeedback.previousErrors?.length
          ? [
              `Errores previos que impidieron validar el contrato:`,
              ...activePhase21HitlFeedback.previousErrors.map((e) => `- ${e}`),
            ]
          : []),
        ...(activePhase21HitlFeedback.instructionsByConflict?.length
          ? [
              `Instrucciones humanas por conflicto:`,
              ...activePhase21HitlFeedback.instructionsByConflict.map(
                (h) => `- [${h.conflictId}] (${h.point}): ${h.instruction}`,
              ),
            ]
          : []),
        ...(activePhase21HitlFeedback.generalNotes
          ? [`Notas generales HITL: ${activePhase21HitlFeedback.generalNotes}`]
          : []),
        ...(activePhase21HitlFeedback.previousDraftSpec
          ? (() => {
              const MAX_HITL_DRAFT_CHARS = 16_000
              const prevDraft = activePhase21HitlFeedback.previousDraftSpec!
              const fullPrevJson = JSON.stringify(prevDraft)
              if (fullPrevJson.length <= MAX_HITL_DRAFT_CHARS) {
                return [
                  `Borrador JSON previo del componente ya cargado en memoria (corrígelo preservando el diseño real):`,
                  '```json',
                  fullPrevJson,
                  '```',
                ]
              }
              const inventoryLines = prevDraft.files.map(
                (f) =>
                  `- \`${f.path}\` (${f.kind}/${f.layer}) | exports: [${f.exports.map((e) => e.name).join(', ') || '—'}]${f.pairedTestPath ? ` | test: \`${f.pairedTestPath}\`` : ''}${f.sutPath ? ` | sut: \`${f.sutPath}\`` : ''}`,
              )
              const hitlErrorCat = collectClosedErrorCatalogFromFiles(
                prevDraft.files,
                prevDraft.summary.sharedConventions,
              )
              if (hitlErrorCat.codes.size >= 2) {
                inventoryLines.push(
                  `- **Catálogo cerrado de errores (${hitlErrorCat.sourceSymbols.join(', ')}):** [${Array.from(hitlErrorCat.codes).join(', ')}]`,
                )
              }
              const prevErrorsLower = (activePhase21HitlFeedback.previousErrors || []).map((e) =>
                e.toLowerCase(),
              )
              const affectedFiles: SpecFileContract[] = []
              let used = 0
              for (const f of prevDraft.files) {
                const lowerPath = f.path.toLowerCase()
                if (prevErrorsLower.length > 0 && !prevErrorsLower.some((e) => e.includes(lowerPath))) {
                  continue
                }
                const s = JSON.stringify(f)
                if (used + s.length > MAX_HITL_DRAFT_CHARS - 2_000 && affectedFiles.length > 0) break
                affectedFiles.push(f)
                used += s.length
              }
              return [
                `[BORRADOR PREVIO PRE-CARGADO EN MEMORIA (${prevDraft.files.length} FICHERO(S)) — NO REGENERES FICHEROS SANOS]`,
                `Todos los ficheros listados abajo YA están cargados en el borrador incremental. Usa \`${UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME}\` ÚNICAMENTE para añadir ficheros faltantes o corregir los afectados y cierra con \`${FINALIZE_COMPONENT_SPEC_TOOL_NAME}\`:`,
                inventoryLines.join('\n'),
                ...(affectedFiles.length > 0
                  ? [
                      `[JSON ACTUAL DE LOS FICHEROS AFECTADOS (${affectedFiles.map((f) => f.path).join(', ')})]`,
                      `\`\`\`json\n${JSON.stringify(affectedFiles)}\n\`\`\``,
                    ]
                  : []),
              ]
            })()
          : []),
      ].join('\n\n')
    : ''

  // En rediseño desde Fase 2.2 / remediación Fase 5, evitar volcar los 200+ KB íntegros de
  // `existingLoadedSpec.specJson` en `[U3]` (saturaría `maxInputTokens`): en Fase 2.2 `stagedDraft`
  // ya está pre-cargado en memoria, así que inyectamos inventario compacto + ÚNICAMENTE los ficheros
  // afectados (acotado a 16 KB).
  const existingSpecContextMd = (() => {
    if (existingLoadedSpec?.specJson) {
      const MAX_EXISTING_SPEC_CHARS = 16_000
      const loadedSpec = existingLoadedSpec.specJson
      const fullJson = JSON.stringify(loadedSpec)
      if (fullJson.length <= MAX_EXISTING_SPEC_CHARS) {
        return `[CONTRATO JSON ACTUAL EN DISCO (${existingLoadedSpec.specPath}) — ${isPhase5Remediation ? 'BASE, NO SOBRESCRIBIR' : 'ACTUALIZAR CORRIGIENDO LOS ERRORES DE FASE 2.2'}]\n\`\`\`json\n${fullJson}\n\`\`\``
      }
      const targetKeys = new Set<string>()
      if (coordinationFeedback) {
        for (const iss of coordinationFeedback.issues) {
          if (iss.filePath) targetKeys.add(normalizePosixDir(iss.filePath).toLowerCase())
        }
      }
      if (phase5RemediationTask?.targetFiles?.length) {
        for (const tf of phase5RemediationTask.targetFiles) {
          targetKeys.add(normalizePosixDir(tf).toLowerCase())
        }
      }
      const inventory = loadedSpec.files.map(
        (f) => `- \`${f.path}\` (${f.kind}, exports=${f.exports.length}, imports=${f.imports.length})`,
      )
      const affectedFiles: SpecFileContract[] = []
      let used = 0
      for (const f of loadedSpec.files) {
        if (targetKeys.size > 0 && !targetKeys.has(normalizePosixDir(f.path).toLowerCase())) continue
        const s = JSON.stringify(f)
        if (used + s.length > MAX_EXISTING_SPEC_CHARS - 2_000 && affectedFiles.length > 0) break
        affectedFiles.push(f)
        used += s.length
      }
      return [
        `[CONTRATO ACTUAL EN DISCO PRE-CARGADO EN MEMORIA (${existingLoadedSpec.specPath}, ${loadedSpec.files.length} ficheros) — NO REGENERAR FICHEROS SANOS]`,
        inventory.join('\n'),
        ...(affectedFiles.length > 0
          ? [
              `[JSON DE LOS FICHEROS AFECTADOS (${affectedFiles.map((f) => f.path).join(', ')})]`,
              `\`\`\`json\n${JSON.stringify(affectedFiles)}\n\`\`\``,
            ]
          : []),
      ].join('\n\n')
    }
    if (existingOriginalSpecMd) {
      return `[ESPECIFICACIÓN ORIGINAL EN DISCO (${specFilePath}) — NO SOBRESCRIBIR]\n${existingOriginalSpecMd.slice(0, 16_000)}`
    }
    return ''
  })()

  const engramSliceParts = [
    phase1FunctionalContractMd,
    phase21HitlFeedbackMd,
    isCrossComponentRemediation
      ? fullSystemAtlasMd || formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests)
      : formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests),
    platformScaffoldingMd,
    depDiskSpecsMd,
    coordinationFeedbackMd,
    existingSpecContextMd,
  ].filter(Boolean)

  // En Fase 2.1 (diseño técnico de bajo nivel en JSON determinista) conservamos las herramientas
  // de apoyo de lectura y consulta (`engram_search`, `fs_read_file`, `fs_list_dir`, `search_web_guidance`,
  // `read_web_guidance_doc` y MCPs del rol como Context7) para resolver dudas reales de APIs, scaffold
  // o diseños ya persistidos de dependencias sin inventar contratos, junto con las herramientas de
  // entrega incremental (`upsert_component_file_spec` + `finalize_component_spec`) y monolítica
  // (`submit_component_spec`, o `submit_fix_spec` en remediación Fase 5). Quedan excluidos sub-agentes,
  // escritura de código (`fs_write_file`) y `propose_design_options`.
  const specSubmissionTools = [
    ...getPhase2DesignToolSpecs(isPhase5Remediation, { compactFilesRef: true }),
    ...(isPhase5Remediation
      ? getPhase2IncrementalFixToolSpecs()
      : getPhase2IncrementalDesignToolSpecs()),
  ]
  const designOnlyTools = resolvedSkill.tools.filter(
    (t) =>
      t.function.name !== SUB_AGENT_TOOL_NAME &&
      t.function.name !== SUB_AGENT_WORKING_TOOL_NAME &&
      t.function.name !== 'fs_write_file' &&
      t.function.name !== 'propose_design_options' &&
      t.function.name !== SUBMIT_COMPONENT_SPEC_TOOL_NAME &&
      t.function.name !== UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME &&
      t.function.name !== FINALIZE_COMPONENT_SPEC_TOOL_NAME &&
      t.function.name !== SUBMIT_FIX_SPEC_TOOL_NAME &&
      t.function.name !== UPSERT_FIX_FILE_PATCH_TOOL_NAME &&
      t.function.name !== FINALIZE_FIX_SPEC_TOOL_NAME,
  )
  for (const st of specSubmissionTools) {
    designOnlyTools.push(st)
  }

  const requiredToolName = isPhase5Remediation
    ? SUBMIT_FIX_SPEC_TOOL_NAME
    : SUBMIT_COMPONENT_SPEC_TOOL_NAME

  const codingRulesMap = state.projectCodingRules || {}
  const ownerCodingRules =
    (ownerProject?.projectId ? codingRulesMap[ownerProject.projectId] : undefined) ||
    (comp.projectId ? codingRulesMap[comp.projectId] : undefined) ||
    ownerProject?.codingRules

  const designPhaseLabel = isPhase5Remediation
    ? `Fase 2.1: Contrato JSON de Remediación (${compId})`
    : isCoordinationRedesign
      ? `Fase 2.1: Corrección de Contrato JSON (${compId}) [Ronda ${coordinationFeedback!.round}/${coordinationFeedback!.maxRounds}]`
      : `Fase 2.1: Contrato Técnico JSON (${compId})`

  const defaultSpecJson = buildDefaultComponentTechnicalSpec({
    comp,
    projectId: ownerProject?.projectId || comp.projectId || 'default',
    projectRootDir: scopedProjectRoot || '.',
    sourceDir: baseDir,
    testDir,
    fileExtension: ext,
    archStandard: state.marketArchStandard,
    approachName: proposals[0]?.approachName,
    isUiComp,
    dependencySpecs,
  })

  const defaultFixSpecJson = isPhase5Remediation
    ? buildDefaultComponentFixSpec({
        comp,
        projectId: ownerProject?.projectId || comp.projectId || 'default',
        projectRootDir: scopedProjectRoot || '.',
        cycleNumber: phase5Plan?.cycleNumber ?? 1,
        baseSpecPath: specFilePath,
        reason: phase5Plan?.reason || 'Defectos detectados en Fase 5',
        targetFiles: phase5RemediationTask?.targetFiles || [primaryPath],
        defectsByPath: phase5Plan?.fileDefectsByPath,
        defaultDefectsSummary: phase5RemediationTask?.defectsSummary,
        remediationInstructions: phase5RemediationTask?.remediationInstructions,
        baseSpec: existingLoadedSpec?.specJson || null,
      })
    : null

  const MAX_SPEC_REPAIR_ATTEMPTS = 2
  let effectiveMaxAttemptIndex = MAX_SPEC_REPAIR_ATTEMPTS
  let convergenceBonusUsed = false
  let prevBlockingErrorCount: number | null = null
  let attemptsExecuted = 0
  let validatedSpecJson: ComponentTechnicalSpec | null = null
  let lastZodValidSpecJson: ComponentTechnicalSpec | null = null
  let validatedFixSpecJson: ComponentFixSpec | null = null
  let lastValidationErrors: string[] = []
  let lastLlmDesignResult: Awaited<ReturnType<typeof streamLlmPhase>> | null = null

  const debugDirRel = `doc/fase-2-diseno-tecnico/debug`
  const safeDebugCompName = compId.replace(/[^a-zA-Z0-9._-]/g, '_')
  const debugRoundSuffix =
    isCoordinationRedesign && coordinationFeedback?.round
      ? `.ronda-${coordinationFeedback.round}`
      : isPhase5Remediation
        ? `.fix-ciclo-${phase5Plan?.cycleNumber ?? 1}`
        : ''
  const debugBaseName = `${safeDebugCompName}${debugRoundSuffix}`
  const debugSummaryPath = resolveLocalloopDocPath(
    `${debugDirRel}/${debugBaseName}.debug.md`,
    scopedProjectRoot || undefined,
  )
  const stagedDraftPath = resolveLocalloopDocPath(
    `${debugDirRel}/${safeDebugCompName}.staged-draft.json`,
    scopedProjectRoot || undefined,
  )
  const effectivePrimaryConfig = resolveEffectiveLlmConfig('primary')
  const scaffoldSliceMd = isCrossComponentRemediation
    ? fullSystemAtlasMd || formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests)
    : formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests)

  // Borrador incremental en curso del componente (persiste entre rondas internas y reintentos
  // externos para permitir entrega por lotes de 1-3 ficheros y parches quirúrgicos sin regenerar todo).
  const stagedDraft: {
    summary?: Record<string, unknown>
    dependsOnComponents: string[]
    externalDependencies: unknown[]
    uiComponents: unknown[]
    filesByPath: Map<string, SpecFileContract>
  } = {
    summary: undefined,
    dependsOnComponents: [...(comp.dependsOn || [])],
    externalDependencies: [],
    uiComponents: [],
    filesByPath: new Map<string, SpecFileContract>(),
  }

  const seedStagedDraftFromSpec = (seedSpec: ComponentTechnicalSpec): void => {
    stagedDraft.summary = { ...seedSpec.summary }
    stagedDraft.dependsOnComponents = [...seedSpec.dependsOnComponents]
    stagedDraft.externalDependencies = [...(seedSpec.externalDependencies || [])]
    stagedDraft.uiComponents = [...(seedSpec.uiComponents || [])]
    stagedDraft.filesByPath.clear()
    for (const f of seedSpec.files) {
      stagedDraft.filesByPath.set(normalizePosixDir(f.path).toLowerCase(), structuredClone(f))
    }
  }

  if (!isPhase5Remediation) {
    if (isCoordinationRedesign && existingLoadedSpec?.specJson) {
      seedStagedDraftFromSpec(existingLoadedSpec.specJson)
    } else if (activePhase21HitlFeedback?.previousDraftSpec) {
      seedStagedDraftFromSpec(activePhase21HitlFeedback.previousDraftSpec)
      lastZodValidSpecJson = activePhase21HitlFeedback.previousDraftSpec
    }
  }

  const persistStagedDraftToDisk = async (): Promise<void> => {
    try {
      const snapshot = {
        updatedAt: new Date().toISOString(),
        componentId: compId,
        stagedFilesCount: stagedDraft.filesByPath.size,
        summary: stagedDraft.summary || null,
        dependsOnComponents: stagedDraft.dependsOnComponents,
        externalDependencies: stagedDraft.externalDependencies,
        uiComponents: stagedDraft.uiComponents,
        files: Array.from(stagedDraft.filesByPath.values()),
      }
      await writeWorkspaceFileDirect(stagedDraftPath, JSON.stringify(snapshot, null, 2))
    } catch {
      // Debug/staging dump must never block execution
    }
  }

  const buildStagedDraftCandidateObject = (): Record<string, unknown> => ({
    componentId: compId,
    projectId: ownerProject?.projectId || comp.projectId || 'default',
    projectRootDir: scopedProjectRoot || '.',
    archStandard: state.marketArchStandard || 'MODULAR_SOLUTION',
    dependsOnComponents:
      stagedDraft.dependsOnComponents.length > 0
        ? stagedDraft.dependsOnComponents
        : [...(comp.dependsOn || [])],
    summary: stagedDraft.summary || {
      purpose: comp.description || `Contrato técnico de ${comp.name}`,
      approachName: proposals[0]?.approachName || `Diseño modular de ${comp.name}`,
      invariants: [`Cumplir funcionalidades y contratos verificados de ${compId}.`],
    },
    externalDependencies: stagedDraft.externalDependencies,
    files: Array.from(stagedDraft.filesByPath.values()),
    ...(stagedDraft.uiComponents.length > 0 ? { uiComponents: stagedDraft.uiComponents } : {}),
  })

  const getStagedSharedConventions = (): SpecSharedConvention[] | undefined => {
    const raw = stagedDraft.summary?.sharedConventions
    return Array.isArray(raw) ? (raw as SpecSharedConvention[]) : undefined
  }

  const buildCompactStagedInventoryLines = (): string[] => {
    const files = Array.from(stagedDraft.filesByPath.values())
    const lines = files.map(
      (f) =>
        `- \`${f.path}\` (${f.kind}/${f.layer}) | exports: [${f.exports.map((e) => e.name).join(', ') || '—'}]${f.pairedTestPath ? ` | test: \`${f.pairedTestPath}\`` : ''}${f.sutPath ? ` | sut: \`${f.sutPath}\`` : ''}`,
    )
    const errCatalog = collectClosedErrorCatalogFromFiles(files, getStagedSharedConventions())
    if (errCatalog.codes.size >= 2) {
      lines.push(
        `- **Catálogo cerrado de errores ya registrado (${errCatalog.sourceSymbols.join(', ')}):** [${Array.from(errCatalog.codes).join(', ')}]`,
      )
    }
    return lines
  }

  const extractAffectedFilePathsFromErrors = (errors: string[]): string[] => {
    const matched = new Set<string>()
    const allStaged = Array.from(stagedDraft.filesByPath.values())
    for (const err of errors) {
      const parenMatch = err.match(/\(([^()\s]+\.[a-zA-Z0-9]+)\)/)
      if (parenMatch?.[1]) {
        const key = normalizePosixDir(parenMatch[1]).toLowerCase()
        const found = stagedDraft.filesByPath.get(key)
        if (found) matched.add(found.path)
      }
      const lowerErr = err.toLowerCase()
      for (const f of allStaged) {
        if (lowerErr.includes(f.path.toLowerCase())) {
          matched.add(f.path)
        }
      }
    }
    return Array.from(matched)
  }

  let incrementalFinalizedSpec: ComponentTechnicalSpec | null = null
  let usedIncrementalUpsertTool = false

  // Borrador incremental en curso para remediación Fase 5 (`upsert_fix_file_patch` + `finalize_fix_spec`),
  // análogo a `stagedDraft` para evitar payloads monolíticos >30 KB al parchear múltiples ficheros.
  const baseSpecFilePathSet = new Set<string>(
    (existingLoadedSpec?.specJson?.files || []).map((f) => normalizePosixDir(f.path).toLowerCase()),
  )
  const baseSpecFilePathsCanonical = (existingLoadedSpec?.specJson?.files || []).map((f) => f.path)
  const stagedFixDraft: {
    reason?: string
    targetFiles: Set<string>
    preservedContracts: PreservedContractRef[]
    patchesByPath: Map<string, FixFilePatch>
  } = {
    reason: phase5Plan?.reason || undefined,
    targetFiles: new Set<string>(
      (phase5RemediationTask?.targetFiles || [])
        .map((p) => normalizePosixDir(p))
        .filter((p) => p && (baseSpecFilePathSet.size === 0 || baseSpecFilePathSet.has(p.toLowerCase()))),
    ),
    preservedContracts: [],
    patchesByPath: new Map<string, FixFilePatch>(),
  }
  let incrementalFinalizedFixSpec: ComponentFixSpec | null = null
  let usedIncrementalFixUpsertTool = false

  const seedStagedFixDraftFromFixSpec = (fixSpec: ComponentFixSpec): void => {
    if (fixSpec.reason?.trim()) stagedFixDraft.reason = fixSpec.reason.trim()
    if (Array.isArray(fixSpec.preservedContracts) && fixSpec.preservedContracts.length > 0) {
      stagedFixDraft.preservedContracts = structuredClone(fixSpec.preservedContracts)
    }
    for (const tf of fixSpec.targetFiles || []) {
      const norm = normalizePosixDir(tf)
      if (norm && (baseSpecFilePathSet.size === 0 || baseSpecFilePathSet.has(norm.toLowerCase()))) {
        stagedFixDraft.targetFiles.add(norm)
      }
    }
    for (const patch of fixSpec.filePatches || []) {
      const norm = normalizePosixDir(patch.filePath)
      if (norm && (baseSpecFilePathSet.size === 0 || baseSpecFilePathSet.has(norm.toLowerCase()))) {
        stagedFixDraft.patchesByPath.set(norm.toLowerCase(), structuredClone(patch))
        stagedFixDraft.targetFiles.add(norm)
      }
    }
  }

  const buildStagedFixDraftCandidateObject = (overrides?: Record<string, unknown>): Record<string, unknown> => {
    const patches = Array.from(stagedFixDraft.patchesByPath.values())
    const overrideTargetFiles = Array.isArray(overrides?.targetFiles)
      ? (overrides!.targetFiles as unknown[])
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .map((p) => normalizePosixDir(p))
      : []
    const effectiveTargetFiles =
      overrideTargetFiles.length > 0
        ? Array.from(new Set([...overrideTargetFiles, ...patches.map((p) => p.filePath)]))
        : Array.from(new Set([...Array.from(stagedFixDraft.targetFiles), ...patches.map((p) => p.filePath)]))
    return {
      componentId: compId,
      projectId: ownerProject?.projectId || comp.projectId || 'default',
      projectRootDir: scopedProjectRoot || '.',
      cycleNumber: phase5Plan?.cycleNumber ?? 1,
      baseSpecPath: specFilePath,
      reason:
        (typeof overrides?.reason === 'string' && overrides.reason.trim()) ||
        stagedFixDraft.reason ||
        phase5Plan?.reason ||
        `Remediación Fase 5 de ${compId}`,
      targetFiles: effectiveTargetFiles,
      preservedContracts: Array.isArray(overrides?.preservedContracts)
        ? overrides!.preservedContracts
        : stagedFixDraft.preservedContracts,
      filePatches: patches,
    }
  }

  const buildCompactStagedFixInventoryLines = (): string[] => {
    const patches = Array.from(stagedFixDraft.patchesByPath.values())
    const lines = patches.map(
      (p) =>
        `- \`${p.filePath}\` | defects: ${p.defects.length} | changes: ${p.changesRequired.length} | updatedExports: ${p.updatedExports?.length ?? 0} | updatedImports: ${p.updatedImports?.length ?? 0} | addedTestCases: ${p.addedTestCases?.length ?? 0}`,
    )
    const remainingTargets = Array.from(stagedFixDraft.targetFiles).filter(
      (tf) => !stagedFixDraft.patchesByPath.has(tf.toLowerCase()),
    )
    if (remainingTargets.length > 0) {
      lines.push(`- **Ficheros objetivo pendientes de parchear:** ${remainingTargets.map((t) => `\`${t}\``).join(', ')}`)
    }
    return lines
  }

  interface Phase21AttemptDebugRecord {
    timestamp: string
    componentId: string
    attempt: number
    maxAttempts: number
    mode: 'design' | 'coordination_redesign' | 'phase5_remediation'
    contextBudget: {
      maxInputTokens: number
      systemTokens: {
        S1_harness: number
        S2_globalLessons: number
        S3_phase0: number
        S4_phase1Compact: number
      }
      userTokens: {
        U1_rolePrologue: number
        U2_sessionLessons: number
        U3_engramSlice: number
        U4_task: number
      }
      u3SubBreakdownChars: {
        phase1Slice: number
        platformScaffolding: number
        depDiskSpecs: number
        scaffoldContract: number
        coordinationFeedback: number
        previousDraft: number
      }
      toolsCount: number
      publishedToolNames: string[]
      estimatedToolsTokens: number
      totalEstimatedInputTokens: number
      exceedsMaxInputTokens: boolean
      llmReportedPromptTokens: number
      llmReportedCompletionTokens: number
    }
    execution: {
      usedFallback: boolean
      toolCallsExecuted: Array<{ name: string; argsChars: number }>
      submitCallsCount: number
      rawSubmitCandidate: unknown
    }
    validation: {
      zodOk: boolean
      zodErrors: string[]
      autoCompletionsApplied: string[]
      level1Errors: string[]
      level1Warnings: string[]
      antiRegressionErrors: string[]
      verdict: 'ACCEPTED' | 'REJECTED_ZOD' | 'REJECTED_LEVEL1' | 'FALLBACK_OFFLINE'
    }
  }
  const attemptDebugRecords: Phase21AttemptDebugRecord[] = []

  const evaluateComponentSpecCandidate = (rawCandidate: unknown): {
    zodOk: boolean
    zodErrors: string[]
    spec: ComponentTechnicalSpec | null
    autoCompletions: string[]
    l1Errors: string[]
    l1Warnings: string[]
    antiRegressionErrors: string[]
    allBlockingErrors: string[]
  } => {
    const parsedSpec = parseComponentTechnicalSpec(rawCandidate, {
      componentId: compId,
      projectId: ownerProject?.projectId || comp.projectId || 'default',
      projectRootDir: scopedProjectRoot || '.',
      sourceDir: baseDir,
      archStandard: state.marketArchStandard,
      dependsOnComponents: comp.dependsOn || [],
    })
    if (!parsedSpec.ok) {
      return {
        zodOk: false,
        zodErrors: parsedSpec.errors,
        spec: null,
        autoCompletions: [],
        l1Errors: [],
        l1Warnings: [],
        antiRegressionErrors: [],
        allBlockingErrors: parsedSpec.errors,
      }
    }
    const { spec: autoCompletedSpec, autoCompletions } = autoCompleteRedundantSpecFields(
      parsedSpec.data,
      { sourceDir: baseDir },
    )
    const l1Issues = validateComponentSpecLevel1(autoCompletedSpec, {
      projectRootDir: scopedProjectRoot || '.',
      sourceDir: baseDir,
      testDir,
      codingRules: ownerCodingRules,
      expectedPhase1Features,
    })
    const regressionIssues = existingLoadedSpec?.specJson
      ? validateSpecAntiRegression(existingLoadedSpec.specJson, autoCompletedSpec)
      : []
    const l1Errors = l1Issues
      .filter((i) => i.severity === 'ERROR')
      .map((e) => `[${e.code}] ${e.filePath ? `(${e.filePath}) ` : ''}${e.message}`)
    const l1Warnings = l1Issues
      .filter((i) => i.severity === 'WARNING')
      .map((w) => `[${w.code}] ${w.filePath ? `(${w.filePath}) ` : ''}${w.message}`)
    const antiRegressionErrors = regressionIssues
      .filter((i) => i.severity === 'ERROR')
      .map((e) => `[${e.code}] ${e.filePath ? `(${e.filePath}) ` : ''}${e.message}`)
    const allBlockingErrors = [...l1Errors, ...antiRegressionErrors]
    return {
      zodOk: true,
      zodErrors: [],
      spec: autoCompletedSpec,
      autoCompletions,
      l1Errors,
      l1Warnings,
      antiRegressionErrors,
      allBlockingErrors,
    }
  }

  const persistAttemptDebugFiles = async (record: Phase21AttemptDebugRecord): Promise<void> => {
    attemptDebugRecords.push(record)
    const attemptJsonPath = resolveLocalloopDocPath(
      `${debugDirRel}/${debugBaseName}.attempt-${record.attempt}.json`,
      scopedProjectRoot || undefined,
    )
    try {
      await writeWorkspaceFileDirect(attemptJsonPath, JSON.stringify(record, null, 2))
    } catch {
      // Debug dump must never block execution
    }
    const summaryMd = [
      `# Diagnóstico Fase 2.1 — \`${compId}\`${debugRoundSuffix ? ` (${debugRoundSuffix.slice(1)})` : ''}`,
      '',
      `- **Proyecto:** \`${ownerProject?.projectId || comp.projectId || 'default'}\` (\`${scopedProjectRoot || '.'}\`)`,
      `- **Límite de entrada configurado (\`maxInputTokens\`):** ${record.contextBudget.maxInputTokens} tokens`,
      `- **Tools publicadas (${record.contextBudget.toolsCount}):** ${record.contextBudget.publishedToolNames.map((n) => `\`${n}\``).join(', ')} (~${record.contextBudget.estimatedToolsTokens} tokens de schema)`,
      '',
      '## Resumen por intento',
      '',
      '| Intento | Veredicto | Est. Input (S+U+Tools) | > Límite | Prompt / Comp LLM | Tools invocadas | Auto-completados | Errores Zod | Errores Nivel 1 |',
      '|---:|---|---:|:---:|---|---|---:|---:|---:|',
      ...attemptDebugRecords.map((r) => {
        const toolsSummary =
          r.execution.toolCallsExecuted.length > 0
            ? r.execution.toolCallsExecuted.map((t) => `${t.name}(${t.argsChars}c)`).join(', ')
            : 'ninguna'
        return `| ${r.attempt}/${r.maxAttempts} | **${r.validation.verdict}** | ${r.contextBudget.totalEstimatedInputTokens} | ${r.contextBudget.exceedsMaxInputTokens ? '⚠️ SÍ' : 'No'} | ${r.contextBudget.llmReportedPromptTokens} / ${r.contextBudget.llmReportedCompletionTokens} | ${toolsSummary} | ${r.validation.autoCompletionsApplied.length} | ${r.validation.zodErrors.length} | ${r.validation.level1Errors.length + r.validation.antiRegressionErrors.length} |`
      }),
      '',
      ...attemptDebugRecords.flatMap((r) => [
        `## Intento ${r.attempt} — ${r.validation.verdict}`,
        `- **Desglose tokens \`MESSAGE 0\`:** S1=${r.contextBudget.systemTokens.S1_harness} · S2=${r.contextBudget.systemTokens.S2_globalLessons} · S3=${r.contextBudget.systemTokens.S3_phase0} · S4=${r.contextBudget.systemTokens.S4_phase1Compact}`,
        `- **Desglose tokens \`MESSAGE 1\`:** U1=${r.contextBudget.userTokens.U1_rolePrologue} · U2=${r.contextBudget.userTokens.U2_sessionLessons} · U3=${r.contextBudget.userTokens.U3_engramSlice} · U4=${r.contextBudget.userTokens.U4_task}`,
        `- **Desglose chars \`[U3]\`:** phase1Slice=${r.contextBudget.u3SubBreakdownChars.phase1Slice}c · platform=${r.contextBudget.u3SubBreakdownChars.platformScaffolding}c · depSpecs=${r.contextBudget.u3SubBreakdownChars.depDiskSpecs}c · scaffold=${r.contextBudget.u3SubBreakdownChars.scaffoldContract}c · coordFb=${r.contextBudget.u3SubBreakdownChars.coordinationFeedback}c · prevDraft=${r.contextBudget.u3SubBreakdownChars.previousDraft}c`,
        `- **Fichero JSON detallado:** \`${resolveLocalloopDocPath(`${debugDirRel}/${debugBaseName}.attempt-${r.attempt}.json`, scopedProjectRoot || undefined)}\``,
        ...(r.validation.autoCompletionsApplied.length > 0
          ? [`- **Auto-completados deterministas (${r.validation.autoCompletionsApplied.length}):**`, ...r.validation.autoCompletionsApplied.map((a) => `  - ${a}`)]
          : []),
        ...(r.validation.zodErrors.length > 0
          ? [`- **Errores Zod (${r.validation.zodErrors.length}):**`, ...r.validation.zodErrors.map((e) => `  - ${e}`)]
          : []),
        ...(r.validation.level1Errors.length + r.validation.antiRegressionErrors.length > 0
          ? [
              `- **Errores Nivel 1 / Anti-Regresión (${r.validation.level1Errors.length + r.validation.antiRegressionErrors.length}):**`,
              ...[...r.validation.level1Errors, ...r.validation.antiRegressionErrors].map((e) => `  - ${e}`),
            ]
          : []),
        ...(r.validation.level1Warnings.length > 0
          ? [`- **Warnings Nivel 1 (${r.validation.level1Warnings.length}):**`, ...r.validation.level1Warnings.map((w) => `  - ${w}`)]
          : []),
        '',
      ]),
    ].join('\n')
    try {
      await writeWorkspaceFileDirect(debugSummaryPath, summaryMd)
    } catch {
      // Debug dump must never block execution
    }
  }

  const dynamicMaxToolIterations = computePhase21MaxToolIterations(
    expectedPhase1Features?.length ?? 0,
    isPhase5Remediation,
    phase5RemediationTask?.targetFiles.length ?? 0,
  )

  for (let attempt = 0; attempt <= effectiveMaxAttemptIndex; attempt++) {
    attemptsExecuted = attempt + 1
    // En reintentos (`attempt > 0`), rediseños de Fase 2.2 o reanudaciones HITL con borrador ya
    // cargado en memoria, toda la información de exploración y dependencias ya está en `[U3]`:
    // publicamos ÚNICAMENTE las herramientas de contrato y desactivamos MCP de exploración para
    // ahorrar tokens de schema y dedicar el 100 % del presupuesto de iteraciones a corregir/cerrar.
    const isRepairOrStagedAttempt = isPhase5Remediation
      ? attempt > 0 || stagedFixDraft.patchesByPath.size > 0
      : attempt > 0 || isCoordinationRedesign || stagedDraft.filesByPath.size > 0
    const attemptTools = isRepairOrStagedAttempt ? specSubmissionTools : designOnlyTools
    const attemptIncludeRoleMcp = !isRepairOrStagedAttempt
    const attemptEstimatedToolsTokens = estimateToolsTokens(attemptTools)

    const repairDirective =
      attempt > 0 && lastValidationErrors.length > 0
        ? `\n\n⛔ CORRECCIÓN OBLIGATORIA (Intento ${attempt}/${effectiveMaxAttemptIndex}): tu entrega anterior falló la validación determinista (Zod / Nivel 1). Corrige ÚNICAMENTE estos errores preservando el resto del diseño y cierra el contrato (${isPhase5Remediation ? `usa \`${UPSERT_FIX_FILE_PATCH_TOOL_NAME}\` + \`${FINALIZE_FIX_SPEC_TOOL_NAME}\`, o \`${SUBMIT_FIX_SPEC_TOOL_NAME}\` si solo hay 1–2 ficheros` : `usa \`${UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME}\` + \`${FINALIZE_COMPONENT_SPEC_TOOL_NAME}\``}):\n${lastValidationErrors.map((e) => `- ${e}`).join('\n')}`
        : ''

    // En reintentos externos (`attempt > 0`), inyectar el inventario compacto de ficheros/parches ya
    // registrados en borrador + el JSON completo ÚNICAMENTE de los ficheros con error,
    // acotado estrictamente al presupuesto restante bajo `maxInputTokens` para nunca disparar `input_trimmed`.
    let previousAttemptDraftMd = ''
    if (attempt > 0 && isPhase5Remediation && stagedFixDraft.patchesByPath.size > 0) {
      previousAttemptDraftMd = [
        `[BORRADOR INCREMENTAL DE REMEDIACIÓN YA GUARDADO EN MEMORIA (${stagedFixDraft.patchesByPath.size} PARCHE(S)) — NO REGENERES TODO DESDE CERO]`,
        `Los parches siguientes YA están guardados y validados contra el contrato base. Invoca \`${UPSERT_FIX_FILE_PATCH_TOOL_NAME}\` ÚNICAMENTE para añadir los ficheros pendientes o corregir un parche con error, y luego invoca \`${FINALIZE_FIX_SPEC_TOOL_NAME}\`:`,
        buildCompactStagedFixInventoryLines().join('\n'),
      ].join('\n\n')
    } else if (attempt > 0 && !isPhase5Remediation && (stagedDraft.filesByPath.size > 0 || lastZodValidSpecJson)) {
      if (stagedDraft.filesByPath.size === 0 && lastZodValidSpecJson) {
        seedStagedDraftFromSpec(lastZodValidSpecJson)
      }
      const baseSliceChars = engramSliceParts.reduce((acc, p) => acc + p.length, 0)
      const estimatedBaseTokens = Math.ceil(baseSliceChars / 3.5) + attemptEstimatedToolsTokens + 7500
      const remainingTokensForDraft = Math.max(800, effectivePrimaryConfig.maxTokens - estimatedBaseTokens - 4000)
      const maxDraftChars = Math.min(24_000, remainingTokensForDraft * 3)

      const inventoryLines = buildCompactStagedInventoryLines()
      const affectedPaths = extractAffectedFilePathsFromErrors(lastValidationErrors)
      const affectedFiles = affectedPaths
        .map((p) => stagedDraft.filesByPath.get(normalizePosixDir(p).toLowerCase()))
        .filter((f): f is SpecFileContract => Boolean(f))

      const sections: string[] = [
        `[BORRADOR INCREMENTAL YA GUARDADO EN MEMORIA (${stagedDraft.filesByPath.size} FICHERO(S)) — NO REGENERES TODO DESDE CERO]`,
        `Los ficheros siguientes YA están guardados y validados. Invoca \`${UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME}\` ÚNICAMENTE para corregir los ficheros con error y luego invoca \`${FINALIZE_COMPONENT_SPEC_TOOL_NAME}\`:`,
        inventoryLines.join('\n'),
      ]
      let usedChars = sections.join('\n\n').length
      if (affectedFiles.length > 0) {
        const includedAffected: SpecFileContract[] = []
        for (const af of affectedFiles) {
          const serialized = JSON.stringify(af)
          if (usedChars + serialized.length + 200 <= maxDraftChars) {
            includedAffected.push(af)
            usedChars += serialized.length + 40
          }
        }
        if (includedAffected.length > 0) {
          sections.push(
            `[JSON ACTUAL DE LOS FICHEROS AFECTADOS POR LOS ERRORES (${includedAffected.map((f) => f.path).join(', ')})]\n\`\`\`json\n${JSON.stringify(includedAffected)}\n\`\`\``,
          )
        }
      }
      previousAttemptDraftMd = sections.join('\n\n')
    }
    const attemptEngramSliceMd = [
      ...engramSliceParts,
      previousAttemptDraftMd,
    ]
      .filter(Boolean)
      .join('\n\n')

    const phase2DesignAssembled = assemblePhaseContext({
      state,
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      roleId: 'ComponentTechnical_Designer',
      rolePrologue: resolvedSkill.rolePrologue,
      roleAddendum: isPhase5Remediation
        ? `MODO FASE 2.1 — CONTRATO JSON DETERMINISTA DE REMEDIACIÓN (TOOL CALLING OBLIGATORIO):
1. Este componente fue replanificado desde Fase 5 (Ciclo #${phase5Plan?.cycleNumber ?? 1}). El slice JSON de Fase 1 del componente (ruta real en disco: \`.localloop/doc/fase-1-arquitectura/plan-solucion.json\`), el contrato actual en disco y los defectos a remediar YA están pre-cargados en \`[U3]\`. Usa \`fs_read_file\`, \`engram_search\`, \`web_guidance\` o Context7 SOLO si necesitas contrastar un fichero real del scaffold, una API de librería o un contrato no incluido en \`[U3]\`. NO redactes prosa Markdown extensa ni código fuente.
2. **FLUJO DE ENTREGA INCREMENTAL RECOMENDADO (evita errores de formato en JSON largos):**
   - Si la remediación afecta a **3 o más ficheros**, entrega los parches en **lotes pequeños de 1 a 2 ficheros** invocando \`${UPSERT_FIX_FILE_PATCH_TOOL_NAME}\` (en la primera llamada incluye \`reason\` y \`targetFiles\`). Cada parche se valida al instante contra Zod y contra el contrato base (\`.spec.json\`) y queda persistido en el borrador: si un parche falla, los anteriores NO se pierden. Cuando todos los ficheros objetivo estén registrados, invoca \`${FINALIZE_FIX_SPEC_TOOL_NAME}\` para cerrar y validar el contrato completo.
   - Alternativamente, si la remediación solo afecta a **1–2 ficheros**, puedes invocar directamente \`${SUBMIT_FIX_SPEC_TOOL_NAME}\` en una sola llamada.
3. Usa ÚNICAMENTE rutas reales existentes en el contrato base (\`.spec.json\`) de \`${compId}\` y preserva todos los contratos y símbolos consumidos.${projectScopeInstruction}`
        : `IMPORTANTE — FASE 2.1: CONTRATO TÉCNICO DETERMINISTA EN JSON v2.0 (TOOL CALLING OBLIGATORIO — 0 PROSA MD, 0 CÓDIGO):
1. El slice JSON completo de Fase 1 para \`${compId}\` (guardado en \`.localloop/doc/fase-1-arquitectura/plan-solucion.json\`), las reglas/scaffolding de Fase 1.5 y la superficie pública de sus dependencias directas YA están pre-cargados arriba en \`[U3]\` (no hace falta releerlos ni buscar \`phase1_plan.json\`). Utiliza \`engram_search\`, \`search_web_guidance\` / \`read_web_guidance_doc\`, Context7 o \`fs_read_file\` / \`fs_list_dir\` **únicamente** cuando necesites contrastar APIs reales de librerías, ficheros existentes del scaffold o detalles concretos de otros diseños en disco que no aparezcan en \`[U3]\`. NO hagas preguntas, NO escribas prosa Markdown ni bloques de código fuente, y NO invoques sub-agentes todavía.
2. **FLUJO DE ENTREGA INCREMENTAL RECOMENDADO (evita errores de formato en JSON largos):**
   - Para componentes con **3 o más ficheros**, entrega los ficheros en **lotes pequeños de 1 a 3 ficheros** invocando \`${UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME}\` (en la primera llamada incluye también \`summary\`, \`dependsOnComponents\` y \`externalDependencies\`). Cada fichero se valida al instante y queda persistido en el borrador: si uno falla, los anteriores NO se pierden. Cuando estén todos registrados, invoca \`${FINALIZE_COMPONENT_SPEC_TOOL_NAME}\` para cerrar y validar el contrato completo.
   - Alternativamente, para componentes muy pequeños (1–2 ficheros) puedes invocar directamente \`${SUBMIT_COMPONENT_SPEC_TOOL_NAME}\` en una sola llamada.
3. Reglas obligatorias del contrato JSON v2.0 (traduciendo al 100% las funcionalidades \`F1..Fn\`, validaciones, uso de información y dependencias justificadas de Fase 1):
   - \`files[]\`: inventario exacto de TODOS los ficheros (\`kind: "source" | "test" | "types" | "barrel" | "entrypoint" | "asset"\`) con extensión explícita dentro de \`${scopedProjectRoot || '.'}\`. Usa \`"entrypoint"\` para puntos de entrada raíz sin exports obligatorios y \`"asset"\` para ficheros declarativos/estáticos sin exports. Todo \`source\`/\`types\`/\`barrel\` DEBE declarar \`exports.length > 0\`. Declara \`businessConstants[]\` si el fichero define límites o constantes compartidas con los tests.
   - Todo fichero \`source\` DEBE declarar su \`pairedTestPath\` y existir su entrada \`kind: "test"\` con \`sutPath\` y \`testCases[]\` apuntando a \`targetSymbol\` reales (o \`ExportName.methodName\`) de los ficheros importados.
   - \`imports[]\`: usa rutas exactas relativas a la raíz del workspace (mismo formato que \`files[].path\`) para \`sourceType: "internal_file"\` (con \`ownerComponentId\` exacto). Usa \`sourceType: "stdlib"\` para biblioteca estándar y \`sourceType: "external_package"\` ÚNICAMENTE para paquetes de terceros listados en \`allowedExternalPackages\` de Fase 1.5.
   - \`exports[]\`: firma exacta (\`signature\`), \`description\` (1 frase sin código), \`kind\`, y \`dataRole\` (\`domain_entity | value_object | persistence_entity | transport_dto | presentation_view_model | service_or_logic | error_type | config_or_constant\`). En tipos compuestos declara \`fields[]\` y/o \`methods[]\` salvo \`isMarker: true\`. Para enums, uniones cerradas y tipos \`dataRole: "error_type"\`, declara \`allowedValues[]\` con la lista exacta de valores/códigos permitidos (todos los códigos citados en \`failureModes[].errorTypeOrCode\` y \`testCases[]\` DEBEN existir exactamente en ese catálogo cerrado).
   - \`summary.sharedConventions[]\`: declara aquí las convenciones y valores canónicos compartidos entre ficheros hermanos del componente o hacia consumidores (prefijos de IDs, prefijos de variables/claves, unidades canónicas, catálogos cerrados de identificadores) para evitar divergencias entre módulos. Si una dependencia ya declara \`sharedConventions\` en \`[U3]\`, respeta sus valores literalmente.
   - **Fuente única de verdad y tamaño saludable por fichero:** nunca fijes un literal mágico en \`fields[].type\` (ej. \`'wu'\`) que contradiga una constante o \`sharedConventions[]\` (ej. \`WORLD_UNIT = 'px'\`): referencia el tipo/constante canónica única o usa exactamente el mismo valor. Verifica que los rangos numéricos de \`businessConstants[]\`, \`sharedConventions[]\` y \`testCases[]\` sean aritméticamente coherentes entre sí (sin mezclar \`0..1\` con \`0..100\` ni desigualdades imposibles). Mantén cada fichero \`source\` cohesivo y preferiblemente por debajo de ~12 KB de contrato JSON; el validador bloqueará como error cualquier fichero \`source\` cuyo contrato JSON supere 24 KB para evitar módulos monolíticos.
   - **Semántica obligatoria por método (en \`methods[]\`) y por función top-level (en \`functionBehavior\` si \`kind === "function"\`):** declara SIEMPRE de forma telegráfica y 0 código: \`implementsFeatures[]\` (cubriendo TODAS las funcionalidades \`F1..Fn\` de Fase 1), \`purpose\`, \`behaviorSteps[]\` (2-6 pasos ordenados), \`usedDataEntities[]\`, \`validations[]\`, \`failureModes[]\` (condición + mecanismo + código/error), \`sideEffects[]\`, \`mappingRules[]\` y \`collaboratorCalls[]\`.
   - En \`uiComponents[]\` (si aplica UI): incluye \`viewModelType\`, \`dataBindings[]\` (campos + estados empty/loading/error) y \`testSelectors[]\` (\`data-testid\` / ARIA).${projectScopeInstruction}`,
      validatedMcpSupplement: attemptIncludeRoleMcp ? resolvedSkill.mcpPromptSupplement : undefined,
      allowedToolNames: attemptTools.map((t) => t.function.name),
      componentId: compId,
      engramSliceMarkdown: attemptEngramSliceMd,
      ephemeralTaskPrompt:
        (isPhase5Remediation
          ? `Remediación Fase 5 (Fase 2.1 — Contrato JSON) para componente: ${comp.name} (\`${compId}\`)
Motivo global del plan: ${phase5Plan?.reason || 'Múltiples defectos detectados en Fase 5'}
Ficheros objetivo a corregir: ${phase5RemediationTask!.targetFiles.length > 0 ? phase5RemediationTask!.targetFiles.join(', ') : primaryPath}
Ruta canónica de persistencia: \`${fixSpecFilePath}\`

${phase5RemediationTask!.remediationInstructions}

${(phase5RemediationTask?.targetFiles.length ?? 0) >= 3 ? `Entrega los parches en lotes pequeños de 1–2 ficheros usando \`${UPSERT_FIX_FILE_PATCH_TOOL_NAME}\` y cierra con \`${FINALIZE_FIX_SPEC_TOOL_NAME}\` (evita llamadas monolíticas gigantes).` : `Invoca \`${SUBMIT_FIX_SPEC_TOOL_NAME}\` (o \`${UPSERT_FIX_FILE_PATCH_TOOL_NAME}\` + \`${FINALIZE_FIX_SPEC_TOOL_NAME}\`) con el contrato JSON completo de remediación.`}` +
            (isRepairOrStagedAttempt
              ? `\n\n🎯 MODO AJUSTE DIRECTO (0 EXPLORACIÓN): en este intento solo están habilitadas las herramientas de remediación (${attemptTools.map((t) => `\`${t.function.name}\``).join(', ')}). Ya tienes ${stagedFixDraft.patchesByPath.size} parche(s) guardados en memoria; no realices más lecturas y dedica todas las llamadas a subir/corregir los parches pendientes y cerrar con \`${FINALIZE_FIX_SPEC_TOOL_NAME}\`.`
              : '')
          : `Componente objetivo (Fase 2.1 — Contrato JSON Determinista): ${comp.name} (\`${compId}\`)
Descripción: ${comp.description}
Dependencias Fin-Inicio: ${comp.dependsOn.length > 0 ? comp.dependsOn.join(', ') : 'Ninguna (Raíz)'}
Directorio de código base: \`${baseDir}\` | Directorio de tests base: \`${testDir}\`
Ruta canónica de persistencia en disco: \`${specFilePath}\`

Entrega el contrato técnico JSON completo y verificable (sin código fuente ni prosa Markdown) usando preferentemente lotes pequeños de 1–3 ficheros con \`${UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME}\` y cerrando con \`${FINALIZE_COMPONENT_SPEC_TOOL_NAME}\` (o \`${SUBMIT_COMPONENT_SPEC_TOOL_NAME}\` si el componente solo tiene 1–2 ficheros).` +
            (isCoordinationRedesign
              ? `\n\n⚠️ MODO CORRECCIÓN FASE 2.2 (Ronda ${coordinationFeedback!.round}/${coordinationFeedback!.maxRounds}): el borrador actual ya está cargado en memoria. Corrige ÚNICAMENTE los ficheros afectados por los ${coordinationFeedback!.issues.length} error(es) deterministas indicados arriba con \`${UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME}\` y cierra con \`${FINALIZE_COMPONENT_SPEC_TOOL_NAME}\`.`
              : '') +
            (isRepairOrStagedAttempt
              ? `\n\n🎯 MODO AJUSTE DIRECTO (0 EXPLORACIÓN): en este intento solo están habilitadas las herramientas de contrato (${attemptTools.map((t) => `\`${t.function.name}\``).join(', ')}). Toda la información de dependencias, reglas y los ${stagedDraft.filesByPath.size} fichero(s) ya guardados están cargados en \`[U3]\` y en memoria; no realices lecturas ni búsquedas y dedica todas las llamadas a subir/corregir los ficheros pendientes y cerrar con \`${FINALIZE_COMPONENT_SPEC_TOOL_NAME}\`.`
              : '')) +
        repairDirective,
    })

    // Persistir marcador inicial ligero en debug.md para visibilidad en tiempo real desde el inicio del intento
    if (attempt === 0 && attemptDebugRecords.length === 0) {
      const initBd = phase2DesignAssembled.breakdown
      const initEstTotal = initBd.totalEstimatedTokens + attemptEstimatedToolsTokens
      const initDebugMd = [
        `# Diagnóstico Fase 2.1 — \`${compId}\` *(En curso — Intento 1/${MAX_SPEC_REPAIR_ATTEMPTS + 1})*`,
        '',
        `- **Proyecto:** \`${ownerProject?.projectId || comp.projectId || 'default'}\` (\`${scopedProjectRoot || '.'}\`)`,
        `- **Límite de entrada configurado (\`maxInputTokens\`):** ${effectivePrimaryConfig.maxTokens} tokens`,
        `- **Est. Input inicial (S+U+Tools):** ${initEstTotal} tokens (${initEstTotal > effectivePrimaryConfig.maxTokens ? '⚠️ SUPERA LÍMITE' : 'OK'})`,
        `- **Tools publicadas (${attemptTools.length}):** ${attemptTools.map((t) => `\`${t.function.name}\``).join(', ')} (~${attemptEstimatedToolsTokens} tokens)`,
        `- **Ficheros en borrador incremental:** ${stagedDraft.filesByPath.size} (\`${stagedDraftPath}\`)`,
      ].join('\n')
      try {
        await writeWorkspaceFileDirect(debugSummaryPath, initDebugMd)
      } catch {
        // Non-blocking
      }
    }

    const llmDesign = await streamLlmPhase({
      sessionId: state.sessionId,
      phaseName: attempt === 0 ? designPhaseLabel : `${designPhaseLabel} (Ajuste #${attempt})`,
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
      tools: attemptTools,
      includeRoleMcp: attemptIncludeRoleMcp,
      maxToolIterations: dynamicMaxToolIterations,
      maxConsecutiveValidationErrors: isPhase5Remediation ? 5 : 6,
      maxExplorationIterations: isRepairOrStagedAttempt ? 0 : isPhase5Remediation ? 3 : 4,
      requiredTerminalToolName: requiredToolName,
      acceptedTerminalToolNames: isPhase5Remediation
        ? [SUBMIT_FIX_SPEC_TOOL_NAME, FINALIZE_FIX_SPEC_TOOL_NAME]
        : [SUBMIT_COMPONENT_SPEC_TOOL_NAME, FINALIZE_COMPONENT_SPEC_TOOL_NAME],
      onExplorationBudgetReached: isPhase5Remediation
        ? (published) => {
            const upsertFixTool = published.find((t) => t.function.name === UPSERT_FIX_FILE_PATCH_TOOL_NAME)
            const finalizeFixTool = published.find((t) => t.function.name === FINALIZE_FIX_SPEC_TOOL_NAME)
            const submitFixTool = published.find((t) => t.function.name === SUBMIT_FIX_SPEC_TOOL_NAME)
            const fixTools = [upsertFixTool, finalizeFixTool, submitFixTool].filter(
              (t): t is NonNullable<typeof t> => Boolean(t),
            )
            if (fixTools.length === 0) return null
            return {
              tools: fixTools,
              prompt: `Has completado las rondas de exploración previa. NO realices más búsquedas ni lecturas. Comienza AHORA a registrar los parches de remediación de \`${compId}\` en lotes pequeños de 1–2 ficheros invocando \`${UPSERT_FIX_FILE_PATCH_TOOL_NAME}\` (usa únicamente rutas reales del contrato base) y cierra con \`${FINALIZE_FIX_SPEC_TOOL_NAME}\` (o \`${SUBMIT_FIX_SPEC_TOOL_NAME}\` si solo hay 1–2 ficheros).`,
            }
          }
        : (published) => {
            const upsertTool = published.find((t) => t.function.name === UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME)
            const finalizeTool = published.find((t) => t.function.name === FINALIZE_COMPONENT_SPEC_TOOL_NAME)
            const submitTool = published.find((t) => t.function.name === SUBMIT_COMPONENT_SPEC_TOOL_NAME)
            const contractTools = [upsertTool, finalizeTool, submitTool].filter(
              (t): t is NonNullable<typeof t> => Boolean(t),
            )
            if (contractTools.length === 0) return null
            return {
              tools: contractTools,
              prompt: `Has completado las rondas de exploración previa (lectura de ficheros / documentación / memoria). NO realices más búsquedas ni lecturas. Comienza AHORA a registrar los ficheros del contrato de \`${compId}\` de forma incremental en lotes pequeños de 1–3 ficheros invocando \`${UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME}\` (incluye \`summary\`, \`dependsOnComponents\` y \`externalDependencies\` en el primer lote, y asegúrate de declarar \`functionBehavior\` completo en toda función exportada de ficheros \`source\`). Cuando hayas registrado todos los ficheros (código + tests), invoca \`${FINALIZE_COMPONENT_SPEC_TOOL_NAME}\`.`,
            }
          },
      resolveFinalContractTransitionTools: isPhase5Remediation
        ? (published) => {
            if (!usedIncrementalFixUpsertTool || stagedFixDraft.patchesByPath.size === 0) return null
            const finalizeFixTool = published.find((t) => t.function.name === FINALIZE_FIX_SPEC_TOOL_NAME)
            const upsertFixTool = published.find((t) => t.function.name === UPSERT_FIX_FILE_PATCH_TOOL_NAME)
            const chosen = [finalizeFixTool, upsertFixTool].filter(
              (t): t is NonNullable<typeof t> => Boolean(t),
            )
            if (chosen.length === 0) return null
            return {
              tools: chosen,
              prompt: `Ya tienes ${stagedFixDraft.patchesByPath.size} parche(s) registrados en el borrador incremental (\`${Array.from(stagedFixDraft.patchesByPath.values()).map((p) => p.filePath).join('`, `')}\`). NO realices más búsquedas ni lecturas. Si falta algún fichero objetivo súbelo ahora con \`${UPSERT_FIX_FILE_PATCH_TOOL_NAME}\`, o invoca AHORA \`${FINALIZE_FIX_SPEC_TOOL_NAME}\` para validar y cerrar la remediación.`,
            }
          }
        : (published) => {
            if (!usedIncrementalUpsertTool || stagedDraft.filesByPath.size === 0) return null
            const finalizeTool = published.find((t) => t.function.name === FINALIZE_COMPONENT_SPEC_TOOL_NAME)
            const upsertTool = published.find((t) => t.function.name === UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME)
            const chosen = [finalizeTool, upsertTool].filter(
              (t): t is NonNullable<typeof t> => Boolean(t),
            )
            if (chosen.length === 0) return null
            return {
              tools: chosen,
              prompt: `Ya tienes ${stagedDraft.filesByPath.size} fichero(s) registrados en el borrador incremental (\`${Array.from(stagedDraft.filesByPath.values()).map((f) => f.path).join('`, `')}\`). NO realices más búsquedas ni lecturas. Si falta algún fichero súbelo ahora con \`${UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME}\`, o invoca AHORA \`${FINALIZE_COMPONENT_SPEC_TOOL_NAME}\` para validar y cerrar el contrato.`,
            }
          },
      customToolHandler: isPhase5Remediation
        ? async (toolName, rawArgs) => {
            if (toolName === UPSERT_FIX_FILE_PATCH_TOOL_NAME) {
              usedIncrementalFixUpsertTool = true
              const unwrappedArgs = deepUnwrapStringifiedJson(rawArgs)
              if (unwrappedArgs.malformedFields.length > 0) {
                const errs = formatMalformedJsonDiagnostics(unwrappedArgs.malformedFields)
                return {
                  isIterative: true,
                  validationErrorCount: errs.length,
                  output: JSON.stringify({
                    status: 'file_validation_error',
                    tool: toolName,
                    stagedPatchesCount: stagedFixDraft.patchesByPath.size,
                    errors: errs,
                    instruction:
                      'El lote recibido contenía JSON malformado. Los parches guardados previamente siguen intactos. Reenvía únicamente 1 parche afectado en JSON válido.',
                  }),
                }
              }

              const argsObj = unwrappedArgs.value as Record<string, unknown>
              let updatedMetadata = false
              if (typeof argsObj.reason === 'string' && argsObj.reason.trim().length >= 3) {
                stagedFixDraft.reason = argsObj.reason.trim()
                updatedMetadata = true
              }
              if (Array.isArray(argsObj.targetFiles)) {
                for (const tf of argsObj.targetFiles) {
                  if (typeof tf === 'string' && tf.trim()) {
                    const norm = normalizePosixDir(tf.trim())
                    if (baseSpecFilePathSet.size === 0 || baseSpecFilePathSet.has(norm.toLowerCase())) {
                      stagedFixDraft.targetFiles.add(norm)
                      updatedMetadata = true
                    }
                  }
                }
              }
              if (Array.isArray(argsObj.preservedContracts)) {
                stagedFixDraft.preservedContracts = argsObj.preservedContracts as PreservedContractRef[]
                updatedMetadata = true
              }
              if (Array.isArray(argsObj.removeFilePaths)) {
                for (const rm of argsObj.removeFilePaths) {
                  if (typeof rm === 'string' && rm.trim()) {
                    const key = normalizePosixDir(rm).toLowerCase()
                    stagedFixDraft.patchesByPath.delete(key)
                    updatedMetadata = true
                  }
                }
              }

              const rawPatchesList: unknown[] = []
              if (Array.isArray(argsObj.filePatches)) {
                rawPatchesList.push(...argsObj.filePatches)
              }
              if (argsObj.filePatch !== undefined) {
                rawPatchesList.push(argsObj.filePatch)
              }

              if (rawPatchesList.length === 0 && !updatedMetadata) {
                return {
                  isIterative: true,
                  validationErrorCount: 1,
                  output: JSON.stringify({
                    status: 'file_validation_error',
                    tool: toolName,
                    stagedPatchesCount: stagedFixDraft.patchesByPath.size,
                    errors: [
                      'La llamada a upsert_fix_file_patch no incluía ningún parche en `filePatches[]` ni metadatos.',
                    ],
                    instruction:
                      'Incluye 1–2 parches válidos en `filePatches[]` (con filePath, defects, changesRequired) o invoca `finalize_fix_spec` si todos los ficheros objetivo ya están guardados.',
                  }),
                }
              }

              const savedPaths: string[] = []
              const rejectedPatches: Array<{ index: number; filePath?: string; errors: string[] }> = []

              for (let idx = 0; idx < rawPatchesList.length; idx++) {
                const candidate = rawPatchesList[idx]
                const candidatePath =
                  candidate && typeof candidate === 'object' && !Array.isArray(candidate)
                    ? String((candidate as Record<string, unknown>).filePath || '')
                    : undefined
                const parsedBatch = parseFixFilePatches(candidate, {
                  projectRootDir: scopedProjectRoot || '.',
                })
                if (!parsedBatch.ok) {
                  rejectedPatches.push({ index: idx, filePath: candidatePath, errors: parsedBatch.errors })
                  continue
                }
                for (const patch of parsedBatch.data) {
                  const normPath = normalizePosixDir(patch.filePath)
                  if (baseSpecFilePathSet.size > 0 && !baseSpecFilePathSet.has(normPath.toLowerCase())) {
                    rejectedPatches.push({
                      index: idx,
                      filePath: normPath,
                      errors: [
                        `[INVALID_FIX_TARGET_FILE] "${normPath}" no existe en el contrato base "${specFilePath}" de "${compId}". Usa únicamente rutas reales del contrato base: [${baseSpecFilePathsCanonical.join(', ')}].`,
                      ],
                    })
                    continue
                  }
                  const normalizedPatch: FixFilePatch = { ...patch, filePath: normPath }
                  stagedFixDraft.patchesByPath.set(normPath.toLowerCase(), normalizedPatch)
                  stagedFixDraft.targetFiles.add(normPath)
                  savedPaths.push(normPath)
                }
              }

              const remainingTargets = Array.from(stagedFixDraft.targetFiles).filter(
                (tf) => !stagedFixDraft.patchesByPath.has(tf.toLowerCase()),
              )
              const totalRejectedErrors = rejectedPatches.reduce((acc, r) => acc + r.errors.length, 0)
              const status =
                rejectedPatches.length === 0
                  ? 'staged'
                  : savedPaths.length > 0
                    ? 'partial_validation_error'
                    : 'file_validation_error'

              return {
                isIterative: true,
                validationErrorCount: totalRejectedErrors,
                compactAssistantArgsSummary:
                  savedPaths.length > 0
                    ? {
                        _compacted_staged_fix_patch: true,
                        componentId: compId,
                        savedPaths,
                        stagedPatchesCount: stagedFixDraft.patchesByPath.size,
                      }
                    : undefined,
                output: JSON.stringify({
                  status,
                  tool: toolName,
                  savedPaths,
                  stagedPatchesCount: stagedFixDraft.patchesByPath.size,
                  stagedPaths: Array.from(stagedFixDraft.patchesByPath.values()).map((p) => p.filePath),
                  remainingTargetFiles: remainingTargets,
                  rejectedPatches,
                  instruction:
                    rejectedPatches.length > 0
                      ? 'Los parches aceptados quedaron guardados. Corrige únicamente los parches rechazados (envía 1 parche por llamada si el JSON era extenso) y vuelve a invocar upsert_fix_file_patch.'
                      : remainingTargets.length > 0
                        ? `Parche(s) validados y guardados. Continúa registrando los ficheros pendientes en lotes de 1–2 (${remainingTargets.join(', ')}) con upsert_fix_file_patch y luego invoca finalize_fix_spec.`
                        : 'Todos los ficheros objetivo ya están registrados en el borrador. Invoca AHORA finalize_fix_spec para validar y cerrar la remediación.',
                }),
              }
            }

            if (toolName === FINALIZE_FIX_SPEC_TOOL_NAME) {
              usedIncrementalFixUpsertTool = true
              const unwrappedArgs = deepUnwrapStringifiedJson(rawArgs)
              const argsObj =
                unwrappedArgs.malformedFields.length === 0
                  ? (unwrappedArgs.value as Record<string, unknown>)
                  : {}
              if (stagedFixDraft.patchesByPath.size === 0) {
                return {
                  isIterative: true,
                  validationErrorCount: 1,
                  output: JSON.stringify({
                    status: 'validation_error',
                    tool: toolName,
                    errors: [
                      'No hay parches registrados en el borrador. Registra al menos un parche con upsert_fix_file_patch antes de invocar finalize_fix_spec.',
                    ],
                    instruction:
                      'Invoca upsert_fix_file_patch con los parches de los ficheros objetivo (en lotes de 1–2 ficheros) y después invoca finalize_fix_spec.',
                  }),
                }
              }

              const candidate = buildStagedFixDraftCandidateObject(argsObj)
              const parsedFix = parseComponentFixSpec(candidate, {
                componentId: compId,
                projectId: ownerProject?.projectId || comp.projectId || 'default',
                projectRootDir: scopedProjectRoot || '.',
                cycleNumber: phase5Plan?.cycleNumber ?? 1,
                baseSpecPath: specFilePath,
              })
              if (!parsedFix.ok) {
                return {
                  isIterative: true,
                  validationErrorCount: parsedFix.errors.length,
                  output: JSON.stringify({
                    status: 'validation_error',
                    tool: toolName,
                    stagedPatchesCount: stagedFixDraft.patchesByPath.size,
                    errors: parsedFix.errors,
                    instruction:
                      'Todos tus parches previos siguen guardados en el borrador. Corrige los errores indicados con upsert_fix_file_patch y vuelve a invocar finalize_fix_spec.',
                  }),
                }
              }
              const baseCheck = validateFixSpecAgainstBaseSpec({
                fixSpec: parsedFix.data,
                baseSpec: existingLoadedSpec?.specJson,
              })
              if (!baseCheck.ok) {
                return {
                  isIterative: true,
                  validationErrorCount: baseCheck.errors.length,
                  output: JSON.stringify({
                    status: 'validation_error',
                    tool: toolName,
                    stagedPatchesCount: stagedFixDraft.patchesByPath.size,
                    errors: baseCheck.errors,
                    instruction:
                      'Corrige las rutas inválidas (elimina con removeFilePaths o actualiza con upsert_fix_file_patch) y vuelve a invocar finalize_fix_spec.',
                  }),
                }
              }
              const sanitized = sanitizeAndEnrichFixSpecPreservedContracts({
                fixSpec: parsedFix.data,
                baseSpec: existingLoadedSpec?.specJson,
              })
              incrementalFinalizedFixSpec = sanitized.fixSpec
              return {
                acceptedTerminal: true,
                output: JSON.stringify({
                  status: 'accepted',
                  tool: toolName,
                  componentId: sanitized.fixSpec.componentId,
                  targetFilesCount: sanitized.fixSpec.targetFiles.length,
                  filePatchesCount: sanitized.fixSpec.filePatches.length,
                }),
              }
            }

            return null
          }
        : async (toolName, rawArgs) => {
            if (toolName === UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME) {
              usedIncrementalUpsertTool = true
              const unwrappedArgs = deepUnwrapStringifiedJson(rawArgs)
              if (unwrappedArgs.malformedFields.length > 0) {
                return {
                  isIterative: true,
                  output: JSON.stringify({
                    status: 'file_validation_error',
                    tool: toolName,
                    stagedFilesCount: stagedDraft.filesByPath.size,
                    errors: formatMalformedJsonDiagnostics(unwrappedArgs.malformedFields),
                    instruction:
                      'El lote recibido contenía JSON malformado. Los ficheros ya registrados previamente siguen intactos. Reenvía únicamente el fichero afectado en formato JSON válido.',
                  }),
                }
              }

              const argsObj = unwrappedArgs.value as Record<string, unknown>
              let updatedMetadata = false
              if (argsObj.summary && typeof argsObj.summary === 'object' && !Array.isArray(argsObj.summary)) {
                stagedDraft.summary = argsObj.summary as Record<string, unknown>
                updatedMetadata = true
              }
              if (Array.isArray(argsObj.dependsOnComponents)) {
                const deps = argsObj.dependsOnComponents
                  .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
                if (deps.length > 0) {
                  stagedDraft.dependsOnComponents = deps
                  updatedMetadata = true
                }
              }
              if (Array.isArray(argsObj.externalDependencies)) {
                stagedDraft.externalDependencies = argsObj.externalDependencies
                updatedMetadata = true
              }
              if (Array.isArray(argsObj.uiComponents)) {
                stagedDraft.uiComponents = argsObj.uiComponents
                updatedMetadata = true
              }
              if (Array.isArray(argsObj.removeFilePaths)) {
                for (const rm of argsObj.removeFilePaths) {
                  if (typeof rm === 'string' && rm.trim()) {
                    stagedDraft.filesByPath.delete(normalizePosixDir(rm).toLowerCase())
                    updatedMetadata = true
                  }
                }
              }

              const rawFilesList: unknown[] = []
              if (Array.isArray(argsObj.files)) {
                rawFilesList.push(...argsObj.files)
              }
              if (argsObj.file !== undefined) {
                rawFilesList.push(argsObj.file)
              }

              if (rawFilesList.length === 0 && !updatedMetadata) {
                return {
                  isIterative: true,
                  output: JSON.stringify({
                    status: 'file_validation_error',
                    tool: toolName,
                    stagedFilesCount: stagedDraft.filesByPath.size,
                    errors: [
                      'La llamada a upsert_component_file_spec no incluía ningún fichero en `file` ni `files[]` ni cambios de metadatos.',
                    ],
                    instruction:
                      'Incluye al menos un objeto de fichero válido en `file` o `files[]` (con path, kind, layer, exports/imports/testCases), o invoca `finalize_component_spec` si todos los ficheros ya están guardados.',
                  }),
                }
              }

              const savedPaths: string[] = []
              const exportsByPath: Record<string, string[]> = {}
              const rejectedFiles: Array<{ index: number; path?: string; errors: string[] }> = []
              const batchCoherenceAlerts: string[] = []
              const structuralRejectedSourceKeysInBatch = new Set<string>()
              let hitOversizeInBatch = false

              // Pre-parsear y ordenar el lote de forma que los ficheros no-test (`types`, `source`, `barrel`)
              // se validen ANTES que los `test` del mismo lote: así un `source` rechazado (p. ej. >24 KB)
              // bloquea atómicamente el guardado huérfano de su `test` emparejado, y un `source` aceptado
              // queda ya disponible para validar su `test` en el mismo lote.
              const indexedBatch = rawFilesList.map((candidate, idx) => {
                const candidatePath =
                  candidate && typeof candidate === 'object' && !Array.isArray(candidate)
                    ? String((candidate as Record<string, unknown>).path || '')
                    : undefined
                const parsedFile = parseSpecFileContract(candidate, {
                  componentId: compId,
                  projectRootDir: scopedProjectRoot || '.',
                  sourceDir: baseDir,
                })
                const isTest = parsedFile.ok
                  ? parsedFile.data.kind === 'test'
                  : Boolean(
                      candidate &&
                        typeof candidate === 'object' &&
                        !Array.isArray(candidate) &&
                        (candidate as Record<string, unknown>).kind === 'test',
                    )
                return { idx, candidatePath, parsedFile, isTest }
              })
              const orderedBatch = [
                ...indexedBatch.filter((e) => !e.isTest),
                ...indexedBatch.filter((e) => e.isTest),
              ]

              const batchPathsLower = new Set(
                indexedBatch
                  .map((e) =>
                    e.parsedFile.ok
                      ? normalizePosixDir(e.parsedFile.data.path).toLowerCase()
                      : e.candidatePath
                        ? normalizePosixDir(e.candidatePath).toLowerCase()
                        : '',
                  )
                  .filter(Boolean),
              )

              for (const entry of orderedBatch) {
                const { idx, candidatePath, parsedFile } = entry
                if (parsedFile.ok) {
                  // Validación temprana por fichero (evita descubrir olvidos de functionBehavior /
                  // pairedTestPath / testCases / UNDECLARED_ERROR_CODE / desalineación source<->test
                  // recién al llegar a finalize_component_spec).
                  const earlyFileErrors: string[] = []
                  const fData = parsedFile.data
                  const candidateKey = normalizePosixDir(fData.path).toLowerCase()
                  let isOversizedSource = false

                  if (fData.kind === 'source') {
                    const oversize = measureSourceFileSpecOversize(fData)
                    if (oversize.oversized) {
                      hitOversizeInBatch = true
                      isOversizedSource = true
                      earlyFileErrors.push(
                        `Fichero source "${fData.path}" supera el límite de ${(oversize.maxBytes / 1024).toFixed(0)} KB de contrato JSON (${(oversize.specBytes / 1024).toFixed(1)} KB). Divídelo en 2 o más módulos cohesivos (objetivo <= 12 KB por fichero) y envía 1 solo fichero por llamada a upsert_component_file_spec con sus respectivos tests emparejados.`,
                      )
                    }
                    if (!fData.pairedTestPath?.trim()) {
                      earlyFileErrors.push(
                        `Fichero source "${fData.path}" debe declarar pairedTestPath apuntando a su fichero de pruebas unitarias.`,
                      )
                    }
                    for (const exp of fData.exports) {
                      if (exp.kind === 'function') {
                        const fb = exp.functionBehavior
                        if (
                          !fb ||
                          fb.behaviorSteps.length === 0 ||
                          fb.implementsFeatures.length === 0
                        ) {
                          earlyFileErrors.push(
                            `Función "${exp.name}" en "${fData.path}" debe declarar functionBehavior completo (implementsFeatures, purpose, behaviorSteps, usedDataEntities, validations, failureModes, sideEffects).`,
                          )
                        }
                      }
                    }
                  } else if (fData.kind === 'test') {
                    if (!fData.sutPath?.trim()) {
                      earlyFileErrors.push(
                        `Fichero test "${fData.path}" debe declarar sutPath apuntando al fichero fuente bajo prueba.`,
                      )
                    } else if (
                      structuralRejectedSourceKeysInBatch.has(normalizePosixDir(fData.sutPath).toLowerCase())
                    ) {
                      earlyFileErrors.push(
                        `Atomicidad de par source+test: el fichero fuente bajo prueba "${fData.sutPath}" fue rechazado estructuralmente en este mismo lote (tamaño >24 KB o esquema inválido), por lo que no se persiste el test huérfano "${fData.path}". Corrige o divide "${fData.sutPath}" primero y reenvía el test alineado con sus exports finales.`,
                      )
                    }
                    if (!fData.testCases || fData.testCases.length === 0) {
                      earlyFileErrors.push(
                        `Fichero test "${fData.path}" debe declarar al menos un caso en testCases[].`,
                      )
                    }
                  }

                  if (fData.kind === 'source' || fData.kind === 'types') {
                    for (const exp of fData.exports) {
                      if (requiresPersistenceStorageContract(exp, fData.exports) && !exp.storageContract) {
                        earlyFileErrors.push(
                          `[MISSING_PERSISTENCE_CONTRACT] Entidad de persistencia concreta "${exp.name}" en "${fData.path}" debe declarar storageContract ({ storeKeyOrTable, primaryKey, emptyStateBehavior }).`,
                        )
                      }
                    }
                  }

                  // Anti-regresión inmediata en upsert_component_file_spec: si el parche sobrescribe un
                  // fichero ya guardado eliminando exports aún consumidos o probados por otros ficheros
                  // del borrador, rechazar en el acto sin perder la versión sana previa para reconducir al LLM.
                  const prevStaged = stagedDraft.filesByPath.get(candidateKey)
                  if (
                    prevStaged &&
                    (fData.kind === 'source' || fData.kind === 'types' || fData.kind === 'barrel') &&
                    prevStaged.exports.length > 0
                  ) {
                    const nextExportNames = new Set(fData.exports.map((e) => e.name))
                    const removedExports = prevStaged.exports
                      .map((e) => e.name)
                      .filter((name) => !nextExportNames.has(name))
                    if (removedExports.length > 0) {
                      const referencedRemoved = new Set<string>()
                      for (const [otherKey, otherFile] of stagedDraft.filesByPath.entries()) {
                        if (otherKey === candidateKey || batchPathsLower.has(otherKey)) continue
                        for (const imp of otherFile.imports) {
                          if (
                            imp.sourceType === 'internal_file' &&
                            normalizePosixDir(imp.from).toLowerCase() === candidateKey
                          ) {
                            for (const s of imp.symbols) {
                              if (removedExports.includes(s.name)) referencedRemoved.add(s.name)
                            }
                          }
                        }
                        if (
                          otherFile.kind === 'test' &&
                          otherFile.sutPath &&
                          normalizePosixDir(otherFile.sutPath).toLowerCase() === candidateKey
                        ) {
                          for (const tc of otherFile.testCases || []) {
                            const rootSym = tc.targetSymbol.split('.')[0].trim()
                            if (removedExports.includes(rootSym)) referencedRemoved.add(rootSym)
                          }
                        }
                      }
                      if (referencedRemoved.size > 0) {
                        earlyFileErrors.push(
                          `Sobrescritura destructiva bloqueada en "${fData.path}": eliminaría export(s) que siguen siendo consumidos o probados por otros ficheros del borrador ([${Array.from(referencedRemoved).join(', ')}]). Conserva esos exports o actualiza en el mismo lote los ficheros consumidores.`,
                        )
                      }
                    }
                  }

                  // Validación temprana contra el borrador actual: UNDECLARED_ERROR_CODE y coherencia
                  // bidireccional de símbolos entre ficheros ya guardados y el fichero recién enviado.
                  const earlyCoherence = validateStagedFileAgainstDraft({
                    componentId: compId,
                    file: fData,
                    stagedFiles: Array.from(stagedDraft.filesByPath.values()),
                    dependsOnComponents:
                      stagedDraft.dependsOnComponents.length > 0
                        ? stagedDraft.dependsOnComponents
                        : comp.dependsOn || [],
                    sharedConventions: getStagedSharedConventions(),
                    projectRootDir: scopedProjectRoot || '.',
                    sourceDir: baseDir,
                  })
                  for (const bErr of earlyCoherence.blockingErrors) {
                    earlyFileErrors.push(bErr)
                  }

                  if (earlyFileErrors.length > 0) {
                    if (fData.kind !== 'test' && isOversizedSource) {
                      structuralRejectedSourceKeysInBatch.add(candidateKey)
                    }
                    rejectedFiles.push({
                      index: idx,
                      path: fData.path,
                      errors: earlyFileErrors,
                    })
                  } else {
                    stagedDraft.filesByPath.set(candidateKey, fData)
                    savedPaths.push(fData.path)
                    exportsByPath[fData.path] = fData.exports.map((e) => e.name)
                    for (const alert of earlyCoherence.coherenceAlerts) {
                      batchCoherenceAlerts.push(alert)
                    }
                  }
                } else {
                  if (!entry.isTest && candidatePath) {
                    structuralRejectedSourceKeysInBatch.add(normalizePosixDir(candidatePath).toLowerCase())
                  }
                  rejectedFiles.push({
                    index: idx,
                    path: candidatePath || undefined,
                    errors: parsedFile.errors,
                  })
                }
              }

              await persistStagedDraftToDisk()

              const stagedFilesArr = Array.from(stagedDraft.filesByPath.values())
              const stagedInventory = stagedFilesArr.map((f) => ({
                path: f.path,
                kind: f.kind,
                exports: f.exports.map((e) => e.name),
              }))
              const stagedErrCat = collectClosedErrorCatalogFromFiles(
                stagedFilesArr,
                getStagedSharedConventions(),
              )
              const errorCodeCatalogPayload =
                stagedErrCat.codes.size >= 2
                  ? {
                      symbols: stagedErrCat.sourceSymbols,
                      allowedValues: Array.from(stagedErrCat.codes),
                    }
                  : undefined

              const hasErrors = rejectedFiles.length > 0
              const upsertStatus = hasErrors
                ? savedPaths.length > 0
                  ? 'partial_validation_error'
                  : 'file_validation_error'
                : 'staged'
              const instructionParts: string[] = [
                hasErrors
                  ? savedPaths.length > 0
                    ? 'Los ficheros listados en savedPaths quedaron persistidos. Corrige únicamente los ficheros de rejectedFiles y sigue registrando el resto; cuando estén todos, invoca finalize_component_spec.'
                    : 'Ningún fichero de este lote fue guardado. Corrige los errores de rejectedFiles antes de reenviar; los ficheros previos del borrador siguen intactos.'
                  : 'Fichero(s) validados y guardados en el borrador. Continúa registrando los ficheros pendientes en lotes de 1-3 o invoca finalize_component_spec si ya están todos (código + tests).',
              ]
              if (hitOversizeInBatch) {
                instructionParts.push(
                  'Uno o más ficheros superaron 24 KB: divide el módulo y envía únicamente 1 fichero por llamada a upsert_component_file_spec hasta estabilizar.',
                )
              }
              if (batchCoherenceAlerts.length > 0) {
                instructionParts.push(
                  'ATENCIÓN — revisa coherenceAlerts[] y actualiza los ficheros hermanos desalineados con upsert_component_file_spec antes de invocar finalize_component_spec.',
                )
              }
              return {
                isIterative: true,
                compactAssistantArgsSummary:
                  savedPaths.length > 0
                    ? {
                        _staged_persisted: true,
                        savedPaths,
                        stagedFilesCount: stagedDraft.filesByPath.size,
                        exportsByPath,
                      }
                    : undefined,
                output: JSON.stringify({
                  status: upsertStatus,
                  tool: toolName,
                  savedPaths,
                  rejectedFiles,
                  ...(batchCoherenceAlerts.length > 0 ? { coherenceAlerts: batchCoherenceAlerts } : {}),
                  ...(errorCodeCatalogPayload ? { errorCodeCatalog: errorCodeCatalogPayload } : {}),
                  stagedFilesCount: stagedDraft.filesByPath.size,
                  stagedFiles: stagedInventory,
                  instruction: instructionParts.join(' '),
                }),
              }
            }

            if (toolName === FINALIZE_COMPONENT_SPEC_TOOL_NAME) {
              const unwrappedArgs = deepUnwrapStringifiedJson(rawArgs)
              const argsObj = (unwrappedArgs.value || {}) as Record<string, unknown>
              if (argsObj.summary && typeof argsObj.summary === 'object' && !Array.isArray(argsObj.summary)) {
                stagedDraft.summary = argsObj.summary as Record<string, unknown>
              }
              if (Array.isArray(argsObj.dependsOnComponents)) {
                const deps = argsObj.dependsOnComponents
                  .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
                if (deps.length > 0) stagedDraft.dependsOnComponents = deps
              }
              if (Array.isArray(argsObj.externalDependencies)) {
                stagedDraft.externalDependencies = argsObj.externalDependencies
              }
              if (Array.isArray(argsObj.uiComponents)) {
                stagedDraft.uiComponents = argsObj.uiComponents
              }

              if (stagedDraft.filesByPath.size === 0) {
                return {
                  isIterative: true,
                  output: JSON.stringify({
                    status: 'validation_error',
                    tool: toolName,
                    errors: [
                      'El borrador incremental no tiene ningún fichero registrado todavía. Registra primero los ficheros con upsert_component_file_spec antes de invocar finalize_component_spec.',
                    ],
                  }),
                }
              }

              const assembledCandidate = buildStagedDraftCandidateObject()
              const evalRes = evaluateComponentSpecCandidate(assembledCandidate)
              if (evalRes.spec) {
                lastZodValidSpecJson = evalRes.spec
                seedStagedDraftFromSpec(evalRes.spec)
                await persistStagedDraftToDisk()
              }

              if (evalRes.allBlockingErrors.length === 0 && evalRes.spec) {
                incrementalFinalizedSpec = evalRes.spec
                return {
                  acceptedTerminal: true,
                  isIterative: false,
                  output: JSON.stringify({
                    status: 'accepted',
                    tool: toolName,
                    componentId: evalRes.spec.componentId,
                    filesCount: evalRes.spec.files.length,
                    autoCompletionsCount: evalRes.autoCompletions.length,
                  }),
                }
              }

              const affectedFiles = extractAffectedFilePathsFromErrors(evalRes.allBlockingErrors)
              return {
                isIterative: true,
                output: JSON.stringify({
                  status: 'validation_error',
                  tool: toolName,
                  stagedFilesCount: stagedDraft.filesByPath.size,
                  affectedFiles,
                  errors: evalRes.allBlockingErrors,
                  instruction:
                    'Todos tus ficheros previos siguen guardados en el borrador. Corrige ÚNICAMENTE los ficheros afectados con upsert_component_file_spec y vuelve a invocar finalize_component_spec.',
                }),
              }
            }

            return null
          },
      validateTerminalToolArgs: (toolName, args) => {
        if (isPhase5Remediation && toolName === SUBMIT_FIX_SPEC_TOOL_NAME) {
          const parsedFix = parseComponentFixSpec(args, {
            componentId: compId,
            projectId: ownerProject?.projectId || comp.projectId || 'default',
            projectRootDir: scopedProjectRoot || '.',
            cycleNumber: phase5Plan?.cycleNumber ?? 1,
            baseSpecPath: specFilePath,
          })
          if (!parsedFix.ok) {
            return { ok: false, errors: parsedFix.errors }
          }
          // Rescatar inmediatamente en borrador los parches cuyas rutas sí existen en el contrato base,
          // para que si falla algún targetFile inválido no se pierda el trabajo válido.
          seedStagedFixDraftFromFixSpec(parsedFix.data)
          const baseCheck = validateFixSpecAgainstBaseSpec({
            fixSpec: parsedFix.data,
            baseSpec: existingLoadedSpec?.specJson,
          })
          if (!baseCheck.ok) {
            return { ok: false, errors: baseCheck.errors }
          }
          return {
            ok: true,
            summary: {
              componentId: parsedFix.data.componentId,
              targetFilesCount: parsedFix.data.targetFiles.length,
            },
          }
        }
        if (!isPhase5Remediation && toolName === SUBMIT_COMPONENT_SPEC_TOOL_NAME) {
          const evalRes = evaluateComponentSpecCandidate(args)
          if (evalRes.spec) {
            lastZodValidSpecJson = evalRes.spec
            seedStagedDraftFromSpec(evalRes.spec)
            void persistStagedDraftToDisk()
          }
          return evalRes.allBlockingErrors.length === 0 && evalRes.spec
            ? {
                ok: true,
                summary: {
                  componentId: evalRes.spec.componentId,
                  filesCount: evalRes.spec.files.length,
                  autoCompletionsCount: evalRes.autoCompletions.length,
                },
              }
            : { ok: false, errors: evalRes.allBlockingErrors }
        }
        return { ok: true }
      },
      unlimitedSubagentIterations: false,
      requireSubagentExecution: false,
      defaultFallback: () => ({
        content: isPhase5Remediation
          ? renderFixSpecToMarkdown(defaultFixSpecJson!, fixSpecFilePath!)
          : renderComponentSpecToMarkdown(defaultSpecJson, specFilePath),
        thought: `Generando contrato JSON determinista de ${comp.name} en Fase 2.1...`,
      }),
    })

    lastLlmDesignResult = llmDesign
    const bd = phase2DesignAssembled.breakdown
    const totalEstWithTools = bd.totalEstimatedTokens + attemptEstimatedToolsTokens
    const baseDebugContextBudget: Phase21AttemptDebugRecord['contextBudget'] = {
      maxInputTokens: effectivePrimaryConfig.maxTokens,
      systemTokens: {
        S1_harness: bd.systemHarnessTokens,
        S2_globalLessons: bd.systemGlobalLessonsTokens,
        S3_phase0: bd.systemPhase0Tokens,
        S4_phase1Compact: bd.systemPhase1Tokens,
      },
      userTokens: {
        U1_rolePrologue: bd.userRolePrologueTokens,
        U2_sessionLessons: bd.userSessionLessonsTokens,
        U3_engramSlice: bd.userEngramSliceTokens,
        U4_task: bd.userTaskAndRepairTokens,
      },
      u3SubBreakdownChars: {
        phase1Slice: phase1FunctionalContractMd.length,
        platformScaffolding: platformScaffoldingMd.length,
        depDiskSpecs: depDiskSpecsMd.length,
        scaffoldContract: scaffoldSliceMd.length,
        coordinationFeedback: coordinationFeedbackMd.length,
        previousDraft: previousAttemptDraftMd.length,
      },
      toolsCount: attemptTools.length,
      publishedToolNames: attemptTools.map((t) => t.function.name),
      estimatedToolsTokens: attemptEstimatedToolsTokens,
      totalEstimatedInputTokens: totalEstWithTools,
      exceedsMaxInputTokens: totalEstWithTools > effectivePrimaryConfig.maxTokens,
      llmReportedPromptTokens: llmDesign.tokenUsage.promptTokens,
      llmReportedCompletionTokens: llmDesign.tokenUsage.completionTokens,
    }
    const debugMode: Phase21AttemptDebugRecord['mode'] = isPhase5Remediation
      ? 'phase5_remediation'
      : isCoordinationRedesign
        ? 'coordination_redesign'
        : 'design'

    if (llmDesign.usedFallback) {
      await persistAttemptDebugFiles({
        timestamp: new Date().toISOString(),
        componentId: compId,
        attempt: attempt + 1,
        maxAttempts: MAX_SPEC_REPAIR_ATTEMPTS + 1,
        mode: debugMode,
        contextBudget: baseDebugContextBudget,
        execution: {
          usedFallback: true,
          toolCallsExecuted: [],
          submitCallsCount: 0,
          rawSubmitCandidate: null,
        },
        validation: {
          zodOk: true,
          zodErrors: [],
          autoCompletionsApplied: [],
          level1Errors: [],
          level1Warnings: [],
          antiRegressionErrors: [],
          verdict: 'FALLBACK_OFFLINE',
        },
      })
      break
    }

    if (isPhase5Remediation) {
      const fixCalls = llmDesign.toolCalls.filter(
        (tc) =>
          tc.name === SUBMIT_FIX_SPEC_TOOL_NAME ||
          tc.name === FINALIZE_FIX_SPEC_TOOL_NAME,
      )
      const upsertFixCallsCount = llmDesign.toolCalls.filter(
        (tc) => tc.name === UPSERT_FIX_FILE_PATCH_TOOL_NAME,
      ).length
      const usedIncrementalFixDraft =
        Boolean(incrementalFinalizedFixSpec) ||
        (stagedFixDraft.patchesByPath.size > 0 &&
          (upsertFixCallsCount > 0 ||
            fixCalls.some((tc) => tc.name === FINALIZE_FIX_SPEC_TOOL_NAME) ||
            fixCalls.length === 0))
      const rawCandidate = incrementalFinalizedFixSpec
        ? incrementalFinalizedFixSpec
        : usedIncrementalFixDraft
          ? buildStagedFixDraftCandidateObject()
          : fixCalls.length > 0
            ? fixCalls[fixCalls.length - 1].args
            : llmDesign.content
      const parsedFix = parseComponentFixSpec(rawCandidate, {
        componentId: compId,
        projectId: ownerProject?.projectId || comp.projectId || 'default',
        projectRootDir: scopedProjectRoot || '.',
        cycleNumber: phase5Plan?.cycleNumber ?? 1,
        baseSpecPath: specFilePath,
      })
      if (parsedFix.ok) {
        seedStagedFixDraftFromFixSpec(parsedFix.data)
      }
      const baseCheck = parsedFix.ok
        ? validateFixSpecAgainstBaseSpec({
            fixSpec: parsedFix.data,
            baseSpec: existingLoadedSpec?.specJson,
          })
        : { ok: false, errors: [] as string[] }
      const sanitizedFixRes =
        parsedFix.ok && baseCheck.ok
          ? sanitizeAndEnrichFixSpecPreservedContracts({
              fixSpec: parsedFix.data,
              baseSpec: existingLoadedSpec?.specJson,
            })
          : null
      const fixVerdict: Phase21AttemptDebugRecord['validation']['verdict'] = !parsedFix.ok
        ? 'REJECTED_ZOD'
        : baseCheck.ok
          ? 'ACCEPTED'
          : 'REJECTED_LEVEL1'
      await persistAttemptDebugFiles({
        timestamp: new Date().toISOString(),
        componentId: compId,
        attempt: attempt + 1,
        maxAttempts: effectiveMaxAttemptIndex + 1,
        mode: debugMode,
        contextBudget: baseDebugContextBudget,
        execution: {
          usedFallback: false,
          toolCallsExecuted: llmDesign.toolCalls.map((tc) => ({
            name: tc.name,
            argsChars: JSON.stringify(tc.args || {}).length,
          })),
          submitCallsCount: fixCalls.length + upsertFixCallsCount,
          rawSubmitCandidate: rawCandidate,
        },
        validation: {
          zodOk: parsedFix.ok,
          zodErrors: parsedFix.ok ? [] : parsedFix.errors,
          autoCompletionsApplied: sanitizedFixRes?.sanitizationNotes || [],
          level1Errors: baseCheck.ok ? [] : baseCheck.errors,
          level1Warnings: [],
          antiRegressionErrors: [],
          verdict: fixVerdict,
        },
      })
      if (parsedFix.ok && baseCheck.ok && sanitizedFixRes) {
        validatedFixSpecJson = sanitizedFixRes.fixSpec
        lastValidationErrors = []
        break
      }
      lastValidationErrors = !parsedFix.ok ? parsedFix.errors : baseCheck.errors

      const fixAffectedFilesCount = new Set(
        lastValidationErrors
          .map((e) => {
            const m = e.match(/"([^"]+\.[a-zA-Z0-9]+)"/)
            return m?.[1]?.toLowerCase() || ''
          })
          .filter(Boolean),
      ).size
      if (
        attempt === effectiveMaxAttemptIndex &&
        shouldGrantPhase21ConvergenceBonus({
          isPhase5Remediation: true,
          bonusAlreadyUsed: convergenceBonusUsed,
          prevBlockingErrorCount,
          currentBlockingErrorCount: lastValidationErrors.length,
          currentAffectedFilesCount: fixAffectedFilesCount,
          hasUncoveredPhase1Features: false,
          hasZodValidSpec: parsedFix.ok,
        })
      ) {
        convergenceBonusUsed = true
        effectiveMaxAttemptIndex += MAX_PHASE21_CONVERGENCE_BONUS_ATTEMPTS
        trace('phase2.design.convergence_bonus_granted', {
          componentId: compId,
          mode: 'phase5_remediation',
          attempt: attempt + 1,
          newMaxAttempts: effectiveMaxAttemptIndex + 1,
          remainingErrors: lastValidationErrors.length,
          affectedFilesCount: fixAffectedFilesCount,
        })
      }
      prevBlockingErrorCount = lastValidationErrors.length
    } else {
      const specCalls = llmDesign.toolCalls.filter(
        (tc) =>
          tc.name === SUBMIT_COMPONENT_SPEC_TOOL_NAME ||
          tc.name === FINALIZE_COMPONENT_SPEC_TOOL_NAME,
      )
      const upsertCallsCount = llmDesign.toolCalls.filter(
        (tc) => tc.name === UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME,
      ).length
      const usedIncrementalDraft =
        Boolean(incrementalFinalizedSpec) ||
        (stagedDraft.filesByPath.size > 0 &&
          (upsertCallsCount > 0 ||
            specCalls.some((tc) => tc.name === FINALIZE_COMPONENT_SPEC_TOOL_NAME) ||
            specCalls.length === 0))

      const rawCandidate = incrementalFinalizedSpec
        ? incrementalFinalizedSpec
        : usedIncrementalDraft
          ? buildStagedDraftCandidateObject()
          : specCalls.length > 0
            ? specCalls[specCalls.length - 1].args
            : llmDesign.content
      const evalRes = evaluateComponentSpecCandidate(rawCandidate)
      const verdict: Phase21AttemptDebugRecord['validation']['verdict'] = !evalRes.zodOk
        ? 'REJECTED_ZOD'
        : evalRes.allBlockingErrors.length === 0
          ? 'ACCEPTED'
          : 'REJECTED_LEVEL1'

      await persistAttemptDebugFiles({
        timestamp: new Date().toISOString(),
        componentId: compId,
        attempt: attempt + 1,
        maxAttempts: effectiveMaxAttemptIndex + 1,
        mode: debugMode,
        contextBudget: baseDebugContextBudget,
        execution: {
          usedFallback: false,
          toolCallsExecuted: llmDesign.toolCalls.map((tc) => ({
            name: tc.name,
            argsChars: JSON.stringify(tc.args || {}).length,
          })),
          submitCallsCount: specCalls.length + upsertCallsCount,
          rawSubmitCandidate: rawCandidate,
        },
        validation: {
          zodOk: evalRes.zodOk,
          zodErrors: evalRes.zodErrors,
          autoCompletionsApplied: evalRes.autoCompletions,
          level1Errors: evalRes.l1Errors,
          level1Warnings: evalRes.l1Warnings,
          antiRegressionErrors: evalRes.antiRegressionErrors,
          verdict,
        },
      })

      if (!evalRes.zodOk || !evalRes.spec) {
        lastValidationErrors = evalRes.zodErrors
        continue
      }
      lastZodValidSpecJson = evalRes.spec
      seedStagedDraftFromSpec(evalRes.spec)
      if (evalRes.allBlockingErrors.length === 0) {
        validatedSpecJson = evalRes.spec
        lastValidationErrors = []
        break
      }
      lastValidationErrors = evalRes.allBlockingErrors

      // Si se agotó el último intento base pero hay convergencia demostrable (todas las
      // funcionalidades F1..Fn cubiertas y errores acotados a <=2 ficheros o en reducción),
      // conceder +1 intento bonus acotado para cerrar el ajuste final sin disparar HITL.
      if (
        attempt === effectiveMaxAttemptIndex &&
        shouldGrantPhase21ConvergenceBonus({
          isPhase5Remediation,
          bonusAlreadyUsed: convergenceBonusUsed,
          prevBlockingErrorCount,
          currentBlockingErrorCount: evalRes.allBlockingErrors.length,
          currentAffectedFilesCount: extractAffectedFilePathsFromErrors(evalRes.allBlockingErrors).length,
          hasUncoveredPhase1Features: evalRes.allBlockingErrors.some((e) =>
            e.includes('[UNCOVERED_PHASE1_FEATURE]'),
          ),
          hasZodValidSpec: true,
        })
      ) {
        convergenceBonusUsed = true
        effectiveMaxAttemptIndex += MAX_PHASE21_CONVERGENCE_BONUS_ATTEMPTS
        trace('phase2.design.convergence_bonus_granted', {
          componentId: compId,
          attempt: attempt + 1,
          newMaxAttempts: effectiveMaxAttemptIndex + 1,
          remainingErrors: evalRes.allBlockingErrors.length,
          affectedFilesCount: extractAffectedFilePathsFromErrors(evalRes.allBlockingErrors).length,
        })
      }
      prevBlockingErrorCount = evalRes.allBlockingErrors.length
    }
  }

  const llmDesign = lastLlmDesignResult!

  // GUARDRAIL ANTI-STUB SILENCIOSO (Fase 2.1 modo LLM en vivo):
  // Si el LLM en vivo ejecutó (`!llmDesign.usedFallback`) y agotó todos los intentos sin producir
  // un contrato JSON válido (`!validatedSpecJson` / `!validatedFixSpecJson`), NUNCA sustituir
  // silenciosamente por `defaultSpecJson` (`execute(input: string)`): exponer los errores exactos
  // y pausar en HITL (`phase2_coordination_hitl`) manteniendo el componente en `IN_DESIGN`.
  const liveSpecValidationExhausted =
    !llmDesign.usedFallback &&
    (isPhase5Remediation
      ? !validatedFixSpecJson
      : !validatedSpecJson && !existingLoadedSpec?.specJson)

  if (liveSpecValidationExhausted) {
    const totalAttemptsUsed = Math.max(attemptsExecuted, MAX_SPEC_REPAIR_ATTEMPTS + 1)
    const errorsList =
      lastValidationErrors.length > 0
        ? lastValidationErrors
        : [`El modelo no invocó \`${requiredToolName}\` con un contrato JSON válido tras ${totalAttemptsUsed} intento(s).`]
    trace('phase2.design.validation_exhausted', {
      componentId: compId,
      attemptsUsed: totalAttemptsUsed,
      hasZodDraft: Boolean(lastZodValidSpecJson),
      errors: errorsList,
    })

    const conflicts: Phase2GatekeeperConflictItem[] = errorsList.slice(0, 12).map((errText, idx) => ({
      id: `SPEC-L1-${idx + 1}`,
      point: errText,
      expectedImpact:
        'Impide persistir un contrato técnico determinista fiable; se bloquea el fallback genérico para no perder el diseño funcional de Fase 1.',
    }))

    const pendingDesignHitl: PendingPhase2GatekeeperHitl = {
      componentId: compId,
      componentName: comp.name,
      origin: 'phase2_1_design',
      hasRecoverableDraft: Boolean(lastZodValidSpecJson || existingLoadedSpec?.specJson),
      attemptsUsed: totalAttemptsUsed,
      conflicts,
      summary:
        `Fase 2.1 agotó ${totalAttemptsUsed} intento(s) para \`${compId}\` sin superar la validación determinista (Zod / Nivel 1). ` +
        `No se ha guardado ningún stub genérico. Revisa los errores, proporciona indicaciones o reintenta Fase 2.1.`,
      createdAt: new Date().toISOString(),
    }

    const hitlAlertMsg = {
      role: 'assistant' as const,
      content:
        `### ⚠️ Fase 2.1 (Pausa HITL): Contrato JSON de \`${compId}\` no superó la validación determinista\n\n` +
        `Se agotaron **${totalAttemptsUsed} intento(s)** de \`${requiredToolName}\` sin cumplir las reglas de esquema/Nivel 1. **No se ha sustituido silenciosamente por un stub genérico**.\n\n` +
        `**Diagnóstico detallado por intento:** \`${debugSummaryPath}\`\n\n` +
        `**Errores detectados (${errorsList.length}):**\n` +
        errorsList.map((e) => `- ${e}`).join('\n') +
        `\n\n> ⚙️ **Pausa HITL (Fase 2.1):** Puedes **(1) Reintentar Fase 2.1**, **(2) Dar instrucciones concretas** para corregir estos errores` +
        (lastZodValidSpecJson
          ? `, o **(3) Aceptar con deuda técnica** el último borrador real del LLM (se conservará su diseño en lugar de un stub).`
          : `.`),
      thought: llmDesign.thought,
    }

    await emitSDLCProgress(
      state.sessionId,
      hitlAlertMsg,
      `Fase 2.1 pausada (HITL): validación fallida en ${compId} (${errorsList.length} error(es))`,
      '2_TECHNICAL_DESIGN_GATE',
      llmDesign.tokenUsage,
      `${designPhaseLabel} — Pausa HITL`,
    )

    const updatedComponentsGraph = {
      ...state.componentsGraph,
      [compId]: {
        ...comp,
        status: 'IN_DESIGN' as const,
      },
    }

    return {
      componentsGraph: updatedComponentsGraph,
      activeComponentId: compId,
      phase2CoordinationPending: false,
      pendingPhase2GatekeeperHitl: pendingDesignHitl,
      phase2GatekeeperHitlResponse: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      phaseEphemeralContext: {
        ...ephemeral,
        phase2DesignHitlComponentId: compId,
        phase2DesignLastErrors: errorsList,
        phase2DesignLastDraftSpec: lastZodValidSpecJson,
        phase2DesignSpecFilePath: specFilePath,
      },
      messages: [...state.messages, hitlAlertMsg],
    }
  }

  const effectiveSpecJson: ComponentTechnicalSpec =
    validatedSpecJson || existingLoadedSpec?.specJson || defaultSpecJson
  const effectiveFixSpecJson: ComponentFixSpec | undefined = isPhase5Remediation
    ? validatedFixSpecJson || defaultFixSpecJson || undefined
    : undefined

  proposals = [
    {
      ...proposals[0],
      approachName: effectiveSpecJson.summary.approachName || proposals[0].approachName,
      description: effectiveSpecJson.summary.purpose || proposals[0].description,
    },
  ]

  const derivedFileInventory = deriveFileInventoryFromSpec(effectiveSpecJson)
  const derivedUiComponents: ExternalUiComponentSpec[] | undefined =
    effectiveSpecJson.uiComponents && effectiveSpecJson.uiComponents.length > 0
      ? effectiveSpecJson.uiComponents.map((ui) => ({
          componentName: ui.componentName,
          purpose: ui.purpose,
          visualHierarchy: ui.visualHierarchy || 'Contenedor -> Contenido',
          propsOrInputs: ui.props.map((p) => `${p.name}: ${p.type}`),
          states: ui.states,
          eventsAndInteractions: ui.events.map((e) => `${e.name}(${e.payloadType})`),
        }))
      : externalUiComponents

  const projectedMarkdown =
    isPhase5Remediation && effectiveFixSpecJson && fixSpecFilePath
      ? renderFixSpecToMarkdown(effectiveFixSpecJson, fixSpecFilePath)
      : renderComponentSpecToMarkdown(effectiveSpecJson, specFilePath)

  const fixSpecFilePaths: string[] = []
  if (isPhase5Remediation && fixSpecFilePath && effectiveFixSpecJson) {
    // Persistir contrato JSON adicional del componente (`<compId>.fix.spec.json`) SIN sobrescribir `<compId>.spec.json`
    try {
      await writeWorkspaceFileDirect(fixSpecFilePath, JSON.stringify(effectiveFixSpecJson, null, 2))
    } catch (fixWriteErr) {
      trace(`[SDLCGraph] Aviso guardando contrato fix JSON (${fixSpecFilePath}): ${fixWriteErr}`)
    }
    // Persistir además ficheros separados `[file].fix.spec.json` por cada fichero objetivo afectado
    for (const patch of effectiveFixSpecJson.filePatches) {
      const perFileFixPath = buildPhase2FileSpecDocPath(patch.filePath, 'fix.spec.json', scopedProjectRoot)
      const perFileFixPayload = {
        schemaVersion: SPEC_SCHEMA_VERSION,
        componentId: compId,
        cycleNumber: effectiveFixSpecJson.cycleNumber,
        baseSpecPath: specFilePath,
        componentFixSpecPath: fixSpecFilePath,
        filePath: patch.filePath,
        defects: patch.defects,
        changesRequired: patch.changesRequired,
        preservedContracts: effectiveFixSpecJson.preservedContracts.filter(
          (pc) => pc.filePath.toLowerCase() === patch.filePath.toLowerCase(),
        ),
        ...(patch.updatedExports ? { updatedExports: patch.updatedExports } : {}),
        ...(patch.updatedImports ? { updatedImports: patch.updatedImports } : {}),
        ...(patch.addedTestCases ? { addedTestCases: patch.addedTestCases } : {}),
      }
      try {
        await writeWorkspaceFileDirect(perFileFixPath, JSON.stringify(perFileFixPayload, null, 2))
        fixSpecFilePaths.push(perFileFixPath)
      } catch (pfErr) {
        trace(`[SDLCGraph] Aviso guardando ${perFileFixPath}: ${pfErr}`)
      }
    }
    // Asegurar que `<compId>.spec.json` existe en disco como referencia base si nunca se había escrito
    if (!existingLoadedSpec?.specJson && !existingOriginalSpecMd) {
      await writeWorkspaceFileDirect(specFilePath, JSON.stringify(effectiveSpecJson, null, 2)).catch(() => {})
    }
  } else {
    // Persistir inmediatamente `<compId>.spec.json` en disco ANTES de coordinación y sub-agentes
    try {
      await writeWorkspaceFileDirect(specFilePath, JSON.stringify(effectiveSpecJson, null, 2))
    } catch (specWriteErr) {
      trace(`[SDLCGraph] Aviso guardando contrato técnico JSON (${specFilePath}): ${specWriteErr}`)
    }
  }

  const prevArtifact = state.technicalSpecArtifacts?.[compId]
  const specArtifactRef: TechnicalSpecArtifactRef = {
    ...(prevArtifact || {}),
    componentId: compId,
    projectId: comp.projectId,
    specFilePath,
    specJson: effectiveSpecJson,
    ...(fixSpecFilePath ? { fixSpecFilePath } : {}),
    ...(effectiveFixSpecJson ? { fixSpecJson: effectiveFixSpecJson } : {}),
    ...(fixSpecFilePaths.length > 0 ? { fixSpecFilePaths } : {}),
    specMarkdown: isPhase5Remediation
      ? existingOriginalSpecMd || prevArtifact?.specMarkdown || renderComponentSpecToMarkdown(effectiveSpecJson, specFilePath)
      : projectedMarkdown,
    fileInventory: derivedFileInventory.length > 0 ? derivedFileInventory : fileInventory,
    externalUiComponents: derivedUiComponents || prevArtifact?.externalUiComponents,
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
    ? `\n\n> ⏳ **Estado:** Contrato JSON de remediación persistido en \`${fixSpecFilePath}\`${fixSpecFilePaths.length > 0 ? ` (+ ${fixSpecFilePaths.length} fichero(s) \`[file].fix.spec.json\`)` : ''}. Componente en espera de coordinación y aprobación antes de lanzar sub-agentes en modo \`fix\`.`
    : `\n\n> ⏳ **Estado:** Contrato JSON determinista persistido en \`${specFilePath}\` (${effectiveSpecJson.files.length} fichero(s) validados). Componente en espera de verificación global por el **Nodo de Coordinación de Diseños (Fase 2.2)**.`

  const designMsg = {
    role: 'assistant' as const,
    content: `${projectedMarkdown}${statusNotice}`,
    thought: llmDesign.thought,
  }

  await emitSDLCProgress(
    state.sessionId,
    designMsg,
    `Contrato JSON de ${compId} persistido en Fase 2.1 (esperando coordinación)`,
    '2_TECHNICAL_DESIGN_GATE',
    llmDesign.tokenUsage,
    designPhaseLabel,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: isPhase5Remediation ? '2_1_REMEDIATION_SPEC' : '2_1_TECHNICAL_SPEC',
        artifactTitle: `${isPhase5Remediation ? 'Contrato JSON de Remediación' : 'Contrato Técnico JSON'}: ${comp.name} (${compId})`,
        artifactType: 'technical_design',
        payload: {
          componentId: compId,
          specFilePath,
          specJson: effectiveSpecJson,
          ...(fixSpecFilePath ? { fixSpecFilePath, fixSpecFilePaths, fixSpecJson: effectiveFixSpecJson } : {}),
          fileInventory: specArtifactRef.fileInventory,
          externalUiComponents: derivedUiComponents,
          proposals,
        },
        tags: [`comp:${compId}`, 'architecture_design', 'spec_json', 'spec_pending_approval'],
      })
    } catch {
      // ignore
    }
  }

  const nextEphemeral: Record<string, unknown> = {}
  if (ephemeral.phase4GateRemediation) {
    nextEphemeral.phase4GateRemediation = ephemeral.phase4GateRemediation
  }
  if (typeof ephemeral.phase2CoordinationRetryRound === 'number') {
    nextEphemeral.phase2CoordinationRetryRound = ephemeral.phase2CoordinationRetryRound
  }
  if (ephemeral.phase2CoordinationInitialValidation) {
    nextEphemeral.phase2CoordinationInitialValidation = ephemeral.phase2CoordinationInitialValidation
  }
  if (coordinationFeedbackMap) {
    const remainingFeedback: Record<string, Phase2CoordinationComponentFeedback> = {
      ...coordinationFeedbackMap,
    }
    delete remainingFeedback[compId]
    if (Object.keys(remainingFeedback).length > 0) {
      nextEphemeral.phase2CoordinationFeedbackByComponent = remainingFeedback
    }
  }

  return {
    componentsGraph: updatedComponentsGraph,
    technicalDesigns: updatedDesigns,
    technicalSpecArtifacts: {
      ...(state.technicalSpecArtifacts || {}),
      [compId]: specArtifactRef,
    },
    activeComponentId: null,
    pendingPhase2GatekeeperHitl: null,
    phase2GatekeeperHitlResponse: null,
    activeSkill: 'ComponentTechnical_Designer',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext: nextEphemeral,
    messages: [...state.messages, designMsg],
  }
}

/**
 * NODO FASE 2.2: Coordinación Global (o Acotada en Remediación Fase 5) — 100% Determinista (0 LLM)
 * - Se ejecuta automáticamente una vez que TODOS los componentes de la oleada han persistido
 *   su `.spec.json` (o `.fix.spec.json`; retrocompatible con `.spec.md` legacy) y están en `DESIGN_PENDING_APPROVAL`.
 * - Paso A (0 LLM, 0 truncado): carga los contratos JSON íntegros y ejecuta `validateGlobalSpecsCoherence`
 *   (Nivel 1 + Nivel 2: completitud, rutas, colisiones, resolución exacta de imports/exports,
 *   compatibilidad `typeOnly`, alineación DAG y ciclos).
 * - Paso B (Gate duro 0 LLM):
 *   1. Si `errorCount === 0` (y no hay instrucciones HITL pendientes), persiste `coordinacion-disenos.json`
 *      y aprueba todos los diseños (`DESIGN_APPROVED`) sin consumir llamadas LLM.
 *   2. Si `errorCount > 0` (o hay instrucciones HITL) y quedan rondas automáticas, devuelve ÚNICAMENTE
 *      los componentes afectados a `READY` con sus errores exactos + las firmas `exports` exactas de sus
 *      proveedores (sin truncar) para que `component_scheduler` relance Fase 2.1 (`node_phase2_design_component`).
 *   3. Si persisten errores tras `MAX_PHASE2_COORDINATION_REDESIGN_ROUNDS`, activa **pausa HITL**
 *      (`pendingPhase2GatekeeperHitl`) listando todas las violaciones exactas.
 */
function buildProviderExportsSliceForComponent(params: {
  compId: string
  comp: ComponentNode
  specsByComponent: Record<string, ComponentTechnicalSpec>
  compIssues: Phase2CoordinationComponentFeedback['issues']
}): Phase2CoordinationComponentFeedback['providerExports'] {
  const { compId, comp, specsByComponent, compIssues } = params
  const norm = (p: string) => normalizePosixDir(p).toLowerCase()

  const otherFilesLookup = new Map<string, { componentId: string; path: string; isBarrel: boolean }>()
  for (const [otherCompId, otherSpec] of Object.entries(specsByComponent)) {
    if (otherCompId === compId) continue
    for (const f of otherSpec.files) {
      const k = norm(f.path)
      if (k) otherFilesLookup.set(k, { componentId: otherCompId, path: f.path, isBarrel: f.kind === 'barrel' })
    }
  }

  const targetPaths = new Set<string>()
  const targetCompIds = new Set<string>()
  for (const iss of compIssues) {
    if (iss.targetComponentId) targetCompIds.add(iss.targetComponentId)
  }
  const ownSpec = specsByComponent[compId]
  if (ownSpec) {
    for (const f of ownSpec.files) {
      for (const imp of f.imports || []) {
        if (imp.sourceType === 'internal_file' && imp.from) {
          const resolved = resolveInternalSpecPath({
            rawTarget: imp.from,
            fromFilePath: f.path,
            projectRootDir: ownSpec.projectRootDir || comp.projectRootDir,
            lookup: otherFilesLookup,
            isBarrel: (e) => e.isBarrel,
          })
          if (resolved) {
            targetPaths.add(resolved.key)
          } else {
            targetPaths.add(norm(imp.from))
          }
        }
      }
    }
  }

  const needsFullDepFileList = compIssues.some(
    (i) =>
      i.code === 'MISSING_INTERNAL_IMPORT_FILE' ||
      i.code === 'MISSING_DEPENDENCY_FILE' ||
      i.code === 'DAG_DEPENDENCY_VIOLATION',
  )
  const declaredDeps = new Set(comp.dependsOn || [])

  const seen = new Set<string>()
  const result: Phase2CoordinationComponentFeedback['providerExports'] = []

  for (const [otherCompId, otherSpec] of Object.entries(specsByComponent)) {
    if (otherCompId === compId) continue
    const includeAllFromProvider =
      targetCompIds.has(otherCompId) || (needsFullDepFileList && declaredDeps.has(otherCompId))
    for (const f of otherSpec.files) {
      const fNorm = norm(f.path)
      if (!includeAllFromProvider && !targetPaths.has(fNorm)) continue
      const key = `${otherCompId}::${fNorm}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push({
        componentId: otherCompId,
        filePath: f.path,
        exports: (f.exports || []).map((e) => ({
          name: e.name,
          kind: e.kind,
          signature: e.signature,
        })),
      })
    }
  }

  return result
}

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
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
      activeComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  const ephemeral = (state.phaseEphemeralContext as Record<string, any> | undefined) || {}
  const humanHitlInstructions = ephemeral.phase2CoordinationHitlInstructions as
    | {
        instructionsByConflict?: Array<{ conflictId: string; point: string; instruction: string }>
        generalNotes?: string
      }
    | undefined

  const phase5Plan = state.phase5RemediationPlan
  const isRemediationCoordination = Boolean(
    phase5Plan?.strategy === 'replan_phase2_then_phase3' ||
      pendingComps.every((c) => Boolean(c.fixSpecFilePath)),
  )

  trace(
    `[SDLCGraph] Fase 2.2 (Coordinación Determinista de Contratos JSON): Validando ${pendingComps.length} componente(s)${isRemediationCoordination ? ' (remediación acotada Fase 5)' : ' (coordinación global)'}...`,
  )

  const distinctRoots = Array.from(
    new Set(
      pendingComps
        .map((c) => resolveComponentProjectContext(c, state).projectRootDir)
        .filter((r): r is string => Boolean(r && r !== '.')),
    ),
  )
  const reportProjectRoot = distinctRoots.length === 1 ? distinctRoots[0] : undefined
  const reportFileName = isRemediationCoordination
    ? `coordinacion-disenos-fix-ciclo-${phase5Plan?.cycleNumber ?? 1}.json`
    : 'coordinacion-disenos.json'
  const coordinationReportPath = resolveLocalloopDocPath(
    `doc/fase-2-diseno-tecnico/${reportFileName}`,
    reportProjectRoot,
  )

  const currentRetryRound =
    typeof ephemeral.phase2CoordinationRetryRound === 'number' &&
    Number.isFinite(ephemeral.phase2CoordinationRetryRound)
      ? Math.max(0, Math.floor(ephemeral.phase2CoordinationRetryRound))
      : 0

  // Trazabilidad en vivo en disco para Fase 2.2 (`debug/coordinacion-fase-2-2.debug.md`) y dumps JSON por ronda
  const coordDebugDirRel = 'doc/fase-2-diseno-tecnico/debug'
  const coordDebugBase = isRemediationCoordination
    ? `coordinacion-fix-ciclo-${phase5Plan?.cycleNumber ?? 1}`
    : 'coordinacion-fase-2-2'
  const coordDebugMdPath = resolveLocalloopDocPath(
    `${coordDebugDirRel}/${coordDebugBase}.debug.md`,
    reportProjectRoot,
  )
  let coordDebugMdBuffer = ''
  if (currentRetryRound > 0) {
    coordDebugMdBuffer = (await readWorkspaceFileSafe(coordDebugMdPath)).trim()
  }
  if (!coordDebugMdBuffer) {
    coordDebugMdBuffer = [
      `# Diagnóstico en Vivo Fase 2.2 — ${isRemediationCoordination ? `Coordinación Remediación Ciclo ${phase5Plan?.cycleNumber ?? 1}` : 'Coordinación de Contratos JSON'}`,
      '',
      `- **Componentes en coordinación (${pendingComps.length}):** ${pendingComps.map((c) => `\`${c.id}\``).join(', ')}`,
      `- **Acta final objetivo:** \`${coordinationReportPath}\``,
    ].join('\n')
  }
  const appendPhase22DebugSection = async (heading: string, lines: string[]): Promise<void> => {
    const timestamp = new Date().toISOString()
    const block = [`\n\n## ${heading} (${timestamp})`, '', ...lines].join('\n')
    coordDebugMdBuffer = `${coordDebugMdBuffer}${block}`
    try {
      await writeWorkspaceFileDirect(coordDebugMdPath, `${coordDebugMdBuffer}\n`)
    } catch {
      // Debug dump must never block execution
    }
  }

  // 1. Cargar todos los contratos JSON (o legacy .spec.md) desde disco / estado
  const specsByComponent: Record<string, ComponentTechnicalSpec> = {}
  const fixSpecsByComponent: Record<string, ComponentFixSpec> = {}
  const specPathByComponent: Record<string, string> = {}
  const legacyMdByComponent: Record<string, string> = {}
  const canonicalizedOnLoadIds = new Set<string>()

  for (const comp of pendingComps) {
    const loaded = await loadComponentSpecFromDiskOrState(comp, state)
    specPathByComponent[comp.id] = loaded.specPath
    if (loaded.specJson) {
      specsByComponent[comp.id] = loaded.specJson
      if (loaded.normalizedDiffersFromDisk) {
        canonicalizedOnLoadIds.add(comp.id)
      }
    } else if (loaded.legacyMarkdown) {
      legacyMdByComponent[comp.id] = loaded.legacyMarkdown
    }
    if (isRemediationCoordination) {
      const loadedFix = await loadComponentFixSpecFromDiskOrState(comp, state)
      if (loadedFix.fixSpecJson) {
        fixSpecsByComponent[comp.id] = loadedFix.fixSpecJson
      }
    }
  }

  // Cargar también contratos/digests de componentes sanos (VERIFIED) para validación cross-component
  const verifiedDigestsByComponent: Record<string, ComponentInterfaceDigest> = {}
  for (const id of dagOrder) {
    const c = graph[id]
    if (!c || c.status !== 'VERIFIED' || specsByComponent[id]) continue
    const loadedVerified = await loadComponentSpecFromDiskOrState(c, state)
    if (loadedVerified.specJson) {
      specsByComponent[id] = loadedVerified.specJson
    } else if (state.componentInterfaceDigests?.[id]) {
      verifiedDigestsByComponent[id] = state.componentInterfaceDigests[id]
    }
  }

  // En coordinación de remediación (Fase 5): sanear/enriquecer `preservedContracts[]` de cada
  // `fixSpec` contra su `.spec.json` base y consumidores reales del grafo, y proyectar los parches
  // estructurales (`updatedExports`/`updatedImports`/`addedTestCases`) solo EN MEMORIA hasta que
  // Fase 2.2 apruebe con 0 errores (evitando sobrescribir/acumular proyecciones fallidas en disco).
  const remediationBaseSpecsByComponent: Record<string, ComponentTechnicalSpec> = {}
  if (isRemediationCoordination) {
    for (const [cid, loadedFix] of Object.entries(fixSpecsByComponent)) {
      const baseSpec = specsByComponent[cid]
      if (!baseSpec) continue
      remediationBaseSpecsByComponent[cid] = baseSpec
      const { fixSpec: sanitizedFix, sanitizationNotes } =
        sanitizeAndEnrichFixSpecPreservedContracts({
          fixSpec: loadedFix,
          baseSpec,
          allSpecsByComponent: specsByComponent,
        })
      fixSpecsByComponent[cid] = sanitizedFix
      if (sanitizationNotes.length > 0 && graph[cid]) {
        const fixPath = resolveComponentFixSpecFilePath(graph[cid], state)
        try {
          await writeWorkspaceFileDirect(fixPath, JSON.stringify(sanitizedFix, null, 2))
        } catch {
          // non-blocking
        }
      }
      specsByComponent[cid] = applyFixSpecPatchesToComponentSpec(baseSpec, sanitizedFix)
    }
  }

  // Paso A0 (0 LLM): Autocorrección determinista y agnóstica de lenguaje de rutas test -> código
  // con error de profundidad relativa (`../` vs `../../`) apoyándose en el contrato y `sourceDir`,
  // seguida de Capa 1 (`autoRelocateMovedExportImports`): reubicación exacta de símbolos que existen
  // con nombre idéntico e inequívoco en otro fichero del mismo componente proveedor.
  const autoFixRes = autoCorrectTestToCodeSpecPaths({
    specsByComponent,
    verifiedDigestsByComponent,
    componentsGraph: graph,
    projects: state.projects,
  })
  for (const cid of autoFixRes.correctedComponentIds) {
    specsByComponent[cid] = autoFixRes.updatedSpecsByComponent[cid]
  }
  const relocateRes = autoRelocateMovedExportImports({
    specsByComponent,
    verifiedDigestsByComponent,
    componentsGraph: graph,
    projects: state.projects,
    projectCodingRules: state.projectCodingRules,
  })
  for (const cid of relocateRes.correctedComponentIds) {
    specsByComponent[cid] = relocateRes.updatedSpecsByComponent[cid]
  }

  const specsToPersistIds = new Set<string>([
    ...canonicalizedOnLoadIds,
    ...autoFixRes.correctedComponentIds,
    ...relocateRes.correctedComponentIds,
  ])
  for (const cid of specsToPersistIds) {
    if (isRemediationCoordination && Boolean(remediationBaseSpecsByComponent[cid])) continue
    const targetSpecPath = specPathByComponent[cid]
    if (targetSpecPath && specsByComponent[cid] && pendingComps.some((c) => c.id === cid)) {
      try {
        await writeWorkspaceFileDirect(targetSpecPath, JSON.stringify(specsByComponent[cid], null, 2))
      } catch (autoWriteErr) {
        trace(
          `[SDLCGraph] Aviso guardando autocorrección determinista (${targetSpecPath}): ${autoWriteErr}`,
        )
      }
    }
  }
  if (
    autoFixRes.corrections.length > 0 ||
    relocateRes.relocations.length > 0 ||
    canonicalizedOnLoadIds.size > 0
  ) {
    trace(
      `[SDLCGraph] Fase 2.2 (Capa 1 — 0 LLM): Rutas/imports autocorregidos en [${Array.from(specsToPersistIds).join(', ')}] (rutas test=${autoFixRes.corrections.length}, reubicaciones exactas=${relocateRes.relocations.length}).`,
    )
  }

  const runDeterministicValidation = () =>
    validateGlobalSpecsCoherence({
      specsByComponent,
      fixSpecsByComponent,
      verifiedDigestsByComponent,
      componentsGraph: graph,
      declaredDependencies: state.declaredDependencies,
      declaredDevDependencies: state.declaredDevDependencies,
      projects: state.projects,
      projectCodingRules: state.projectCodingRules,
    })

  // Paso A (0 LLM, 0 truncado): Validación estática global sobre todos los contratos íntegros
  let currentValidation = runDeterministicValidation()
  const initialValidationSnapshot = (ephemeral.phase2CoordinationInitialValidation as
    | { errorCount: number; warningCount: number; issues: typeof currentValidation.issues }
    | undefined) ?? {
    errorCount: currentValidation.errorCount,
    warningCount: currentValidation.warningCount,
    issues: currentValidation.issues,
  }

  const formatIssueBreakdownLines = (issues: typeof currentValidation.issues): string[] => {
    if (issues.length === 0) return ['- Sin hallazgos pendientes.']
    const byCode = new Map<string, number>()
    const byComp = new Map<string, number>()
    for (const iss of issues) {
      if (iss.severity !== 'ERROR') continue
      byCode.set(iss.code, (byCode.get(iss.code) || 0) + 1)
      byComp.set(iss.componentId, (byComp.get(iss.componentId) || 0) + 1)
    }
    const out: string[] = []
    if (byCode.size > 0) {
      out.push(
        `- **Errores por código:** ${Array.from(byCode.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([c, n]) => `\`${c}\` (${n})`)
          .join(', ')}`,
      )
    }
    if (byComp.size > 0) {
      out.push(
        `- **Errores por componente:** ${Array.from(byComp.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([c, n]) => `\`${c}\` (${n})`)
          .join(', ')}`,
      )
    }
    return out
  }

  await appendPhase22DebugSection(
    `Ronda ${currentRetryRound} — Inicio + Capa 1 Determinista (0 LLM)`,
    [
      `- **Contratos cargados:** ${Object.keys(specsByComponent).length} (\`pendingComps\`: ${pendingComps.length})`,
      `- **Autocorrecciones Capa 1:** rutas test=${autoFixRes.corrections.length}, reubicaciones exactas=${relocateRes.relocations.length}, canonicalizados al cargar=${canonicalizedOnLoadIds.size}`,
      `- **Resultado tras Capa 1:** **${currentValidation.errorCount} error(es)**, **${currentValidation.warningCount} aviso(s)**`,
      ...formatIssueBreakdownLines(currentValidation.issues),
    ],
  )

  // Paso A1 (Capa 2 — Sub-agente Reconciliador JSON quirúrgico y bidireccional):
  // Solo se activa cuando persisten errores tras la Capa 1 y hay LLM vivo habilitado (o override de test).
  // Opera con micro-contexto (~4k-8k tokens) y guardrail anti-regresión estricto antes de recurrir a
  // relanzar Fase 2.1.
  let reconcilerTraceNotes: string[] = []
  const liveLlmEnabledForReconciler =
    hasPhase2ReconcilerRunnerOverride() ||
    Boolean(getSessionCallbacks(state.sessionId)?.requireLiveLlm ?? getRequireLiveLlm())
  if (currentValidation.errorCount > 0 && liveLlmEnabledForReconciler) {
    const errorsBeforeReconciler = currentValidation.errorCount
    await appendPhase22DebugSection(
      `Ronda ${currentRetryRound} — Capa 2 Reconciliador JSON (en curso)`,
      [
        `- ⏳ Iniciando reconciliación quirúrgica sobre **${errorsBeforeReconciler} error(es)**...`,
      ],
    )
    const reconcilerRes = await reconcileCoherenceIssuesWithSubagent({
      state,
      specsByComponent,
      fixSpecsByComponent,
      verifiedDigestsByComponent,
      pendingComponentIds: pendingComps.map((c) => c.id),
      initialValidation: currentValidation,
    })
    reconcilerTraceNotes = reconcilerRes.traceNotes
    if (reconcilerRes.modifiedComponentIds.length > 0) {
      for (const mid of reconcilerRes.modifiedComponentIds) {
        specsByComponent[mid] = reconcilerRes.updatedSpecsByComponent[mid]
        if (isRemediationCoordination && Boolean(remediationBaseSpecsByComponent[mid])) continue
        const targetSpecPath =
          specPathByComponent[mid] ||
          (graph[mid] ? resolveComponentSpecFilePath(graph[mid], state) : undefined)
        if (targetSpecPath && specsByComponent[mid]) {
          try {
            await writeWorkspaceFileDirect(targetSpecPath, JSON.stringify(specsByComponent[mid], null, 2))
          } catch (recWriteErr) {
            trace(
              `[SDLCGraph] Aviso persistiendo contrato reconciliado (${targetSpecPath}): ${recWriteErr}`,
            )
          }
        }
      }
      currentValidation = runDeterministicValidation()
      trace(
        `[SDLCGraph] Fase 2.2 (Capa 2 — Reconciliador JSON): errores globales ${reconcilerRes.beforeErrorCount} -> ${currentValidation.errorCount} (${reconcilerRes.appliedPatchesCount} parche(s) en [${reconcilerRes.modifiedComponentIds.join(', ')}]).`,
      )
    }
    await appendPhase22DebugSection(
      `Ronda ${currentRetryRound} — Capa 2 Reconciliador JSON (resultado)`,
      [
        `- **Errores globales:** ${errorsBeforeReconciler} -> **${currentValidation.errorCount}** (${currentValidation.warningCount} aviso(s))`,
        `- **Parches aplicados:** ${reconcilerRes.appliedPatchesCount} en ${reconcilerRes.modifiedComponentIds.length > 0 ? reconcilerRes.modifiedComponentIds.map((id) => `\`${id}\``).join(', ') : 'ningún componente'}`,
        ...(reconcilerTraceNotes.length > 0
          ? ['- **Notas de reconciliación:**', ...reconcilerTraceNotes.map((n) => `  - ${n}`)]
          : []),
        ...formatIssueBreakdownLines(currentValidation.issues),
      ],
    )
  }

  const coordLabel = isRemediationCoordination
    ? `Fase 2.2: Coordinación Determinista de Remediación (${pendingComps.length} comp.)`
    : `Fase 2.2: Coordinación Determinista de Contratos (${pendingComps.length} comp.)`

  const hasBlockingErrors = currentValidation.errorCount > 0
  const needsRedesign = hasBlockingErrors || Boolean(humanHitlInstructions)

  // Paso B (0 LLM): Si hay errores deterministas (o instrucciones HITL) y quedan rondas,
  // devolver ÚNICAMENTE los componentes afectados a Fase 2.1 (`READY`) con sus errores exactos
  // y los `exports` exactos de sus proveedores (sin truncar ni pasar por un coordinador monolítico).
  if (needsRedesign && currentRetryRound < MAX_PHASE2_COORDINATION_REDESIGN_ROUNDS) {
    const blockingErrors = currentValidation.issues.filter((i) => i.severity === 'ERROR')
    const pendingIds = new Set(pendingComps.map((c) => c.id))
    const affectedIds = new Set<string>()

    for (const err of blockingErrors) {
      if (pendingIds.has(err.componentId)) {
        affectedIds.add(err.componentId)
      }
    }
    if (humanHitlInstructions?.instructionsByConflict?.length) {
      for (const h of humanHitlInstructions.instructionsByConflict) {
        for (const comp of pendingComps) {
          if (h.point.includes(comp.id) || h.instruction.includes(comp.id)) {
            affectedIds.add(comp.id)
          }
        }
      }
    }
    if (affectedIds.size === 0 && humanHitlInstructions) {
      for (const comp of pendingComps) affectedIds.add(comp.id)
    }

    if (affectedIds.size > 0) {
      const nextRound = currentRetryRound + 1
      const feedbackByComponent: Record<string, Phase2CoordinationComponentFeedback> = {}
      const updatedGraph: Record<string, ComponentNode> = { ...graph }

      for (const comp of pendingComps) {
        if (!affectedIds.has(comp.id)) continue
        const compIssues = blockingErrors
          .filter((i) => i.componentId === comp.id)
          .map((i) => ({
            id: i.id,
            code: i.code,
            severity: i.severity,
            filePath: i.filePath,
            targetComponentId: i.targetComponentId,
            symbolName: i.symbolName,
            message: i.message,
            expected: i.expected,
            actual: i.actual,
            expectedImpact: i.expectedImpact,
          }))
        const matchingHitl = humanHitlInstructions?.instructionsByConflict?.filter(
          (h) => h.point.includes(comp.id) || h.instruction.includes(comp.id),
        )
        feedbackByComponent[comp.id] = {
          componentId: comp.id,
          round: nextRound,
          maxRounds: MAX_PHASE2_COORDINATION_REDESIGN_ROUNDS,
          issues: compIssues,
          providerExports: buildProviderExportsSliceForComponent({
            compId: comp.id,
            comp,
            specsByComponent,
            compIssues,
          }),
          ...(matchingHitl && matchingHitl.length > 0 ? { humanInstructions: matchingHitl } : {}),
          ...(humanHitlInstructions?.generalNotes ? { generalNotes: humanHitlInstructions.generalNotes } : {}),
        }
        updatedGraph[comp.id] = {
          ...comp,
          status: 'READY',
        }
      }

      const affectedList = Array.from(affectedIds)
      const roundDumpFileName = isRemediationCoordination
        ? `coordinacion-fix-ciclo-${phase5Plan?.cycleNumber ?? 1}-ronda-${nextRound}.json`
        : `coordinacion-ronda-${nextRound}.json`
      const roundDumpPath = resolveLocalloopDocPath(
        `${coordDebugDirRel}/${roundDumpFileName}`,
        reportProjectRoot,
      )
      try {
        await writeWorkspaceFileDirect(
          roundDumpPath,
          JSON.stringify(
            {
              schemaVersion: SPEC_SCHEMA_VERSION,
              capturedAt: new Date().toISOString(),
              round: nextRound,
              maxRounds: MAX_PHASE2_COORDINATION_REDESIGN_ROUNDS,
              isRemediation: isRemediationCoordination,
              ...(isRemediationCoordination ? { cycleNumber: phase5Plan?.cycleNumber ?? 1 } : {}),
              errorCount: currentValidation.errorCount,
              warningCount: currentValidation.warningCount,
              affectedComponentIds: affectedList,
              preservedHealthyCount: pendingComps.length - affectedList.length,
              reconcilerTraceNotes,
              issues: currentValidation.issues,
            },
            null,
            2,
          ),
        )
      } catch {
        // Debug dump must never block execution
      }
      await appendPhase22DebugSection(
        `Ronda ${currentRetryRound} — Rebote a Fase 2.1 (Ronda ${nextRound}/${MAX_PHASE2_COORDINATION_REDESIGN_ROUNDS})`,
        [
          `- **Componentes enviados a corrección (${affectedList.length}):** ${affectedList.map((id) => `\`${id}\``).join(', ')}`,
          `- **Componentes sanos conservados:** ${pendingComps.length - affectedList.length}/${pendingComps.length}`,
          `- **Dump JSON completo de hallazgos:** \`${roundDumpPath}\``,
          ...blockingErrors
            .slice(0, 40)
            .map((e) => `- \`[${e.code}]\` **${e.componentId}**${e.filePath ? ` (\`${e.filePath}\`)` : ''}: ${e.message}`),
          ...(blockingErrors.length > 40
            ? [`- _(... y ${blockingErrors.length - 40} error(es) adicionales en \`${roundDumpPath}\`)_`]
            : []),
        ],
      )

      trace(
        `[SDLCGraph] Fase 2.2 (0 LLM): Detectados ${blockingErrors.length} error(es) en ${affectedList.length} componente(s) [${affectedList.join(', ')}]. Relanzando Fase 2.1 (Ronda ${nextRound}/${MAX_PHASE2_COORDINATION_REDESIGN_ROUNDS}).`,
      )

      const redesignMsg = {
        role: 'assistant' as const,
        content:
          `### 🔁 ${coordLabel} — Relanzando Fase 2.1 (Ronda ${nextRound}/${MAX_PHASE2_COORDINATION_REDESIGN_ROUNDS})\n\n` +
          `La validación determinista (0 llamadas LLM, contratos íntegros) detectó **${blockingErrors.length} error(es)**` +
          `${humanHitlInstructions ? ' / instrucciones HITL pendientes' : ''}.\n` +
          `- **Componentes enviados a corrección en Fase 2.1:** ${affectedList.map((id) => `\`${id}\``).join(', ')}\n` +
          `- **Componentes sanos conservados:** ${pendingComps.length - affectedList.length}/${pendingComps.length}\n\n` +
          blockingErrors
            .map((e) => `- \`[${e.code}]\` **${e.componentId}**${e.filePath ? ` (\`${e.filePath}\`)` : ''}: ${e.message}`)
            .join('\n'),
      }

      await emitSDLCProgress(
        state.sessionId,
        redesignMsg,
        `Fase 2.2: ${blockingErrors.length} error(es) — relanzando Fase 2.1 para ${affectedList.join(', ')} (Ronda ${nextRound}/${MAX_PHASE2_COORDINATION_REDESIGN_ROUNDS})`,
        '2_TECHNICAL_DESIGN_GATE',
        undefined,
        `${coordLabel} — Corrección`,
      )

      return {
        componentsGraph: updatedGraph,
        phase2CoordinationPending: false,
        phase2DesignApproved: false,
        pendingPhase2GatekeeperHitl: null,
        phase2GatekeeperHitlResponse: null,
        activeComponentId: null,
        activeSkill: 'ComponentTechnical_Designer',
        currentPhase: '2_TECHNICAL_DESIGN_GATE',
        phaseEphemeralContext: {
          phase2CoordinationRetryRound: nextRound,
          phase2CoordinationFeedbackByComponent: feedbackByComponent,
          phase2CoordinationInitialValidation: initialValidationSnapshot,
        },
        messages: [...state.messages, redesignMsg],
      }
    }
  }

  const attemptsUsed = Math.max(1, currentRetryRound)
  const passedDeterministicGate = currentValidation.errorCount === 0
  const lastCoordThought = undefined
  const lastCoordTokenUsage = undefined
  const updatedSpecPaths = Array.from(
    new Set(pendingComps.map((c) => specPathByComponent[c.id]).filter((p): p is string => Boolean(p))),
  )

  const reportJson: DesignCoordinationReportJson = {
    schemaVersion: SPEC_SCHEMA_VERSION,
    coordinatedAt: new Date().toISOString(),
    isRemediation: isRemediationCoordination,
    ...(isRemediationCoordination ? { cycleNumber: phase5Plan?.cycleNumber ?? 1 } : {}),
    coordinatedComponentIds: pendingComps.map((c) => c.id),
    verdict: passedDeterministicGate ? 'APPROVED' : 'HITL_REQUIRED',
    attemptsUsed,
    staticValidationBefore: {
      errorCount: initialValidationSnapshot.errorCount,
      warningCount: initialValidationSnapshot.warningCount,
      issues: initialValidationSnapshot.issues,
    },
    staticValidationAfter: {
      errorCount: currentValidation.errorCount,
      warningCount: currentValidation.warningCount,
      issues: currentValidation.issues,
    },
    updatedSpecPaths:
      currentRetryRound > 0 || relocateRes.relocations.length > 0 || reconcilerTraceNotes.length > 0
        ? updatedSpecPaths
        : [],
    contractMatrix: currentValidation.contractMatrix,
    semanticNotes: passedDeterministicGate
      ? reconcilerTraceNotes.length > 0
        ? `Validación determinista + reconciliación quirúrgica de contratos JSON completada (${reconcilerTraceNotes.join(' | ')}).`
        : 'Validación determinista de contratos JSON completada por código (0 llamadas LLM en Fase 2.2).'
      : `Persisten ${currentValidation.errorCount} error(es) deterministas tras ${currentRetryRound} ronda(s) de corrección${reconcilerTraceNotes.length > 0 ? ` (reconciliador: ${reconcilerTraceNotes.join(' | ')})` : ''}.`,
  }

  try {
    await writeWorkspaceFileDirect(coordinationReportPath, JSON.stringify(reportJson, null, 2))
  } catch (repErr) {
    trace(`[SDLCGraph] Aviso guardando acta de coordinación JSON (${coordinationReportPath}): ${repErr}`)
  }

  await appendPhase22DebugSection(
    `Cierre Final — ${passedDeterministicGate ? '✅ APPROVED' : '🛑 HITL_REQUIRED'}`,
    [
      `- **Veredicto:** \`${reportJson.verdict}\` (rondas usadas: ${attemptsUsed})`,
      `- **Evolución global:** ${initialValidationSnapshot.errorCount} -> **${currentValidation.errorCount} error(es)**, ${initialValidationSnapshot.warningCount} -> **${currentValidation.warningCount} aviso(s)**`,
      `- **Acta JSON final:** \`${coordinationReportPath}\``,
      `- **Notas:** ${reportJson.semanticNotes}`,
      ...(currentValidation.issues.length > 0
        ? currentValidation.issues
            .slice(0, 30)
            .map((i) => `- \`[${i.severity}:${i.code}]\` **${i.componentId}**${i.filePath ? ` (\`${i.filePath}\`)` : ''}: ${i.message}`)
        : ['- Sin errores ni avisos pendientes.']),
    ],
  )

  const nextArtifacts: Record<string, TechnicalSpecArtifactRef> = {
    ...(state.technicalSpecArtifacts || {}),
  }
  const updatedGraph: Record<string, ComponentNode> = { ...graph }
  const cleanSlateFileTaskSpecsPatch: Record<string, PersistedFileBuildSpec | undefined> = {}
  const cleanSlateDigestsPatch: Record<string, ComponentInterfaceDigest | undefined> = {}
  const cleanSlatePurgeNotes: string[] = []

  for (const comp of pendingComps) {
    const specPath = specPathByComponent[comp.id] || resolveComponentSpecFilePath(comp, state)
    const specJson =
      isRemediationCoordination && !passedDeterministicGate && remediationBaseSpecsByComponent[comp.id]
        ? remediationBaseSpecsByComponent[comp.id]
        : specsByComponent[comp.id]
    const prevArt = nextArtifacts[comp.id]
    const projectedMd = specJson
      ? renderComponentSpecToMarkdown(specJson, specPath)
      : (await readWorkspaceFileSafe(specPath)) || prevArt?.specMarkdown || ''

    // Solo persistir el `.spec.json` proyectado de remediación cuando Fase 2.2 aprobó con 0 errores
    if (isRemediationCoordination && passedDeterministicGate && specJson && remediationBaseSpecsByComponent[comp.id]) {
      try {
        await writeWorkspaceFileDirect(specPath, JSON.stringify(specJson, null, 2))
      } catch (persistApprovedErr) {
        trace(
          `[SDLCGraph] Aviso persistiendo contrato proyectado aprobado (${specPath}): ${persistApprovedErr}`,
        )
      }
    }

    // Nueva línea base de diseño sellada tras remediación de negocio (Fase 5 -> 2.1 -> 2.2):
    // purgar completamente en disco y estado todo lo generado previamente del componente afectado
    // antes de recodificarlo limpio en Fase 2.3 (evita ficheros huérfanos o a medio definir).
    let compBase: ComponentNode = comp
    let purgedArtifactRef: TechnicalSpecArtifactRef | undefined
    if (isRemediationCoordination && passedDeterministicGate) {
      const prevSpecPaths = (remediationBaseSpecsByComponent[comp.id]?.files || []).map((f) => f.path)
      const purgeRes = await purgeComponentGeneratedArtifacts({
        componentId: comp.id,
        state,
        reason: `Nueva línea base certificada en Fase 2.2 (remediación de negocio Ciclo #${phase5Plan?.cycleNumber ?? 1})`,
        extraPreviousPaths: prevSpecPaths,
      })
      compBase = purgeRes.cleanedComponent
      purgedArtifactRef = purgeRes.cleanedArtifactRef
      Object.assign(cleanSlateFileTaskSpecsPatch, purgeRes.fileTaskSpecsPatch)
      Object.assign(cleanSlateDigestsPatch, purgeRes.digestsPatch)
      cleanSlatePurgeNotes.push(
        `\`${comp.id}\`: ${purgeRes.deletedPaths.length} fichero(s) purgado(s)${purgeRes.deletedPaths.length > 0 ? ` (${purgeRes.deletedPaths.slice(0, 6).join(', ')}${purgeRes.deletedPaths.length > 6 ? ', ...' : ''})` : ''}`,
      )
    }

    nextArtifacts[comp.id] = {
      ...(purgedArtifactRef || prevArt || {
        componentId: comp.id,
        projectId: comp.projectId,
        specFilePath: specPath,
        fileInventory: comp.fileInventory || [],
      }),
      specFilePath: specPath,
      ...(specJson ? { specJson, fileInventory: deriveFileInventoryFromSpec(specJson) } : {}),
      specMarkdown: projectedMd,
      updatedAt: new Date().toISOString(),
    }
    updatedGraph[comp.id] = {
      ...compBase,
      specFilePath: specPath,
      ...(specJson ? { fileInventory: deriveFileInventoryFromSpec(specJson) } : {}),
      status: passedDeterministicGate ? 'DESIGN_APPROVED' : 'DESIGN_PENDING_APPROVAL',
    }
  }

  if (cleanSlatePurgeNotes.length > 0) {
    await appendPhase22DebugSection(
      `Clean Slate — Purga previa a recodificación en Fase 2.3`,
      cleanSlatePurgeNotes.map((n) => `- ${n}`),
    )
  }

  const coordinationReportMarkdown = renderCoordinationReportToMarkdown(reportJson, coordinationReportPath)

  // GATE DURO FALLIDO -> PAUSA HITL
  if (!passedDeterministicGate) {
    const blockingErrors = currentValidation.issues.filter((i) => i.severity === 'ERROR')
    const primaryCompId = blockingErrors[0]?.componentId || pendingComps[0].id
    const primaryComp = graph[primaryCompId] || pendingComps[0]
    const conflicts: Phase2GatekeeperConflictItem[] = blockingErrors.map((err) => ({
      id: err.id,
      point: `[${err.code}] (${err.componentId}${err.filePath ? ` :: ${err.filePath}` : ''}) ${err.message}`,
      expectedImpact: err.expectedImpact,
    }))

    const pendingHitl: PendingPhase2GatekeeperHitl = {
      componentId: primaryComp.id,
      componentName: primaryComp.name,
      attemptsUsed: Math.max(1, attemptsUsed),
      conflicts,
      summary: `La validación determinista de Fase 2.2 detectó ${blockingErrors.length} error(es) sin resolver entre contratos JSON.`,
      createdAt: new Date().toISOString(),
    }

    const hitlPromptNotice =
      `\n\n> 🛑 **Pausa HITL (Fase 2.2):** El validador determinista bloqueó el paso a construcción al persistir **${blockingErrors.length} error(es)** tras ${attemptsUsed} ronda(s). Selecciona en el panel inferior:\n` +
      `> 1. **Anotar como Deuda Técnica y Aceptar:** registra la deuda y avanza a Fase 2.3.\n` +
      `> 2. **Indicar Instrucciones por Conflicto:** aporta directrices exactas para que Fase 2.1 rediseñe los contratos JSON afectados y Fase 2.2 vuelva a validar.`

    const hitlMsg = {
      role: 'assistant' as const,
      content: `${coordinationReportMarkdown}${hitlPromptNotice}`,
      thought: lastCoordThought,
    }

    await emitSDLCProgress(
      state.sessionId,
      hitlMsg,
      `Fase 2.2 en pausa HITL: ${blockingErrors.length} error(es) deterministas sin resolver`,
      '2_TECHNICAL_DESIGN_GATE',
      lastCoordTokenUsage,
      `${coordLabel} — HITL`,
    )

    return {
      componentsGraph: updatedGraph,
      technicalSpecArtifacts: nextArtifacts,
      phase2CoordinationPending: true,
      phase2DesignApproved: false,
      phase2CoordinationReportPath: coordinationReportPath,
      pendingPhase2GatekeeperHitl: pendingHitl,
      phase2GatekeeperHitlResponse: null,
      activeComponentId: null,
      activeSkill: 'Design_Coordinator',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      phaseEphemeralContext: {},
      messages: [...state.messages, hitlMsg],
    }
  }

  // GATE DETERMINISTA SUPERADO -> APROBADO
  const coordMsg = {
    role: 'assistant' as const,
    content: coordinationReportMarkdown,
    thought: lastCoordThought,
  }

  await emitSDLCProgress(
    state.sessionId,
    coordMsg,
    `Coordinación determinista de ${pendingComps.length} contrato(s) JSON aprobada (Fase 2.2)`,
    '2_TECHNICAL_DESIGN_GATE',
    lastCoordTokenUsage,
    coordLabel,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '2_2_DESIGN_COORDINATION',
        artifactTitle: `Coordinación Determinista de Contratos (${pendingComps.length} componentes)`,
        artifactType: 'design_coordination',
        payload: reportJson as unknown as Record<string, unknown>,
        tags: ['design_coordination', 'contracts', 'spec_json', 'phase2'],
      })
    } catch {
      // ignore
    }
  }

  return {
    componentsGraph: updatedGraph,
    technicalSpecArtifacts: nextArtifacts,
    ...(Object.keys(cleanSlateFileTaskSpecsPatch).length > 0
      ? { fileTaskSpecsByPath: cleanSlateFileTaskSpecsPatch as Record<string, PersistedFileBuildSpec> }
      : {}),
    ...(Object.keys(cleanSlateDigestsPatch).length > 0
      ? { componentInterfaceDigests: cleanSlateDigestsPatch as Record<string, ComponentInterfaceDigest> }
      : {}),
    phase2CoordinationPending: false,
    phase2DesignApproved: true,
    phase2CoordinationReportPath: coordinationReportPath,
    pendingPhase2GatekeeperHitl: null,
    phase2GatekeeperHitlResponse: null,
    activeComponentId: null,
    activeSkill: 'ComponentTechnical_Designer',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext: {},
    messages: [...state.messages, coordMsg],
  }
}

/**
 * NODO FASE 2.2-HITL: Resolución Humana de Violaciones Deterministas de Coordinación
 * Permite al usuario:
 *  1) Aceptar con deuda técnica formal -> aprueba los diseños (`DESIGN_APPROVED`) y avanza a Fase 2.3.
 *  2) Proveer instrucciones por conflicto -> realimenta `node_phase2_coordinate_designs` para parchear los `.spec.json` y revalidar.
 */
export async function node_phase2_coordination_hitl(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const pendingHitl = state.pendingPhase2GatekeeperHitl
  if (!pendingHitl) {
    return {
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
    }
  }

  let response = state.phase2GatekeeperHitlResponse
  if (!response) {
    const lastUserMsg = [...(state.messages || [])].reverse().find((m) => m.role === 'user')
    const rawContent = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : ''
    response = parsePhase2GatekeeperHitlUserResponse(rawContent, pendingHitl)
  }

  if (!response) {
    return {
      pendingPhase2GatekeeperHitl: pendingHitl,
      phase2GatekeeperHitlResponse: null,
      phase2CoordinationPending: true,
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  const graph = { ...(state.componentsGraph || {}) }
  const ephemeral = (state.phaseEphemeralContext as Record<string, any> | undefined) || {}
  const targetDesignComp = graph[pendingHitl.componentId]
  const isPhase21ConflictCard =
    pendingHitl.origin === 'phase2_1_design' ||
    pendingHitl.conflicts.some((c) => c.id.startsWith('SPEC-L1-'))

  // Si la tarjeta HITL correspondía a Fase 2.1 pero el componente ya completó y persistió
  // su `.spec.json` (`DESIGN_PENDING_APPROVAL` / `DESIGN_APPROVED`), limpiar la pausa obsoleta
  // y continuar automáticamente al siguiente componente sin re-ejecutar el ya completado.
  if (
    isPhase21ConflictCard &&
    targetDesignComp &&
    (targetDesignComp.status === 'DESIGN_PENDING_APPROVAL' || targetDesignComp.status === 'DESIGN_APPROVED') &&
    targetDesignComp.specFilePath
  ) {
    return {
      componentsGraph: graph,
      activeComponentId: null,
      phase2CoordinationPending: false,
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      phaseEphemeralContext: {},
    }
  }

  const isPhase21DesignHitl =
    isPhase21ConflictCard ||
    targetDesignComp?.status === 'IN_DESIGN' ||
    ephemeral.phase2DesignHitlComponentId === pendingHitl.componentId

  if (isPhase21DesignHitl && targetDesignComp) {
    const compId = targetDesignComp.id
    const lastDraftSpec = ephemeral.phase2DesignLastDraftSpec as ComponentTechnicalSpec | null | undefined
    const lastErrors = (ephemeral.phase2DesignLastErrors as string[] | undefined) || []

    if (response.decision === 'accept_with_debt' && lastDraftSpec) {
      const targetSpecPath =
        (ephemeral.phase2DesignSpecFilePath as string | undefined) ||
        resolveComponentSpecFilePath(targetDesignComp, state)
      try {
        await writeWorkspaceFileDirect(targetSpecPath, JSON.stringify(lastDraftSpec, null, 2))
      } catch {
        // ignore
      }
      const debtRecord: TechnicalDebtRecord = {
        id: `DEBT-SPEC-${Date.now().toString(36).slice(-5).toUpperCase()}`,
        componentId: compId,
        title: `Deuda Técnica Aceptada en Contrato Fase 2.1 (${compId})`,
        description:
          pendingHitl.conflicts.map((c) => `[${c.id}] ${c.point}`).join('; ') || pendingHitl.summary,
        riskLevel: 'ALTO',
        mitigationPlan:
          response.generalNotes?.trim() ||
          'Resolver los avisos de validación Nivel 1 en Fase 2.2 o Fase 3.',
        syncedToMcp: Boolean(state.mcpServerConfig?.connected),
        createdAt: new Date().toISOString(),
      }
      const projectedMd = renderComponentSpecToMarkdown(lastDraftSpec, targetSpecPath)
      const derivedInventory = deriveFileInventoryFromSpec(lastDraftSpec)
      graph[compId] = {
        ...targetDesignComp,
        status: 'DESIGN_PENDING_APPROVAL',
        specFilePath: targetSpecPath,
        fileInventory: derivedInventory,
      }
      const acceptMsg = {
        role: 'assistant' as const,
        content:
          `### ✅ Fase 2.1 (HITL): Borrador Real del LLM Aceptado con Deuda Técnica (\`${compId}\`)\n\n` +
          `- **ID Deuda Técnica:** \`${debtRecord.id}\`\n` +
          `- **Contrato persistido:** \`${targetSpecPath}\` (${lastDraftSpec.files.length} fichero(s))\n` +
          `- Continúa hacia el siguiente componente / Fase 2.2.`,
      }
      await emitSDLCProgress(
        state.sessionId,
        acceptMsg,
        `Contrato real de ${compId} aceptado con deuda técnica (HITL Fase 2.1)`,
        '2_TECHNICAL_DESIGN_GATE',
        undefined,
        `Fase 2.1: Aceptado con Deuda (${compId})`,
      )
      return {
        componentsGraph: graph,
        technicalSpecArtifacts: {
          ...(state.technicalSpecArtifacts || {}),
          [compId]: {
            ...(state.technicalSpecArtifacts?.[compId] || {}),
            componentId: compId,
            projectId: targetDesignComp.projectId,
            specFilePath: targetSpecPath,
            specJson: lastDraftSpec,
            specMarkdown: projectedMd,
            fileInventory: derivedInventory,
            updatedAt: new Date().toISOString(),
          },
        },
        technicalDebtList: [...state.technicalDebtList, debtRecord],
        activeComponentId: null,
        phase2CoordinationPending: false,
        pendingPhase2GatekeeperHitl: null,
        phase2GatekeeperHitlResponse: null,
        activeSkill: 'ComponentTechnical_Designer',
        currentPhase: '2_TECHNICAL_DESIGN_GATE',
        phaseEphemeralContext: {},
        messages: [...state.messages, acceptMsg],
      }
    }

    // Revalidar o proveer instrucciones -> relanzar Fase 2.1 para `compId` con las indicaciones del usuario
    const retryMsg = {
      role: 'assistant' as const,
      content:
        `### 🔁 Fase 2.1 (HITL): Reintentando Contrato JSON de \`${compId}\`\n\n` +
        (response.instructionsByConflict?.length
          ? response.instructionsByConflict
              .map((h) => `- **${h.conflictId}:** ${h.instruction}`)
              .join('\n')
          : response.generalNotes
            ? `- **Directriz:** ${response.generalNotes}`
            : `Re-ejecutando Fase 2.1 para \`${compId}\` con los errores previos como guía de corrección.`),
    }
    await emitSDLCProgress(
      state.sessionId,
      retryMsg,
      `Relanzando Fase 2.1 para ${compId} (HITL)`,
      '2_TECHNICAL_DESIGN_GATE',
      undefined,
      `Fase 2.1: Reintento HITL (${compId})`,
    )
    graph[compId] = { ...targetDesignComp, status: 'IN_DESIGN' }
    return {
      componentsGraph: graph,
      activeComponentId: compId,
      phase2CoordinationPending: false,
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      phaseEphemeralContext: {
        phase2DesignHitlFeedback: {
          componentId: compId,
          instructionsByConflict: response.instructionsByConflict,
          generalNotes: response.generalNotes,
          previousErrors: lastErrors,
          previousDraftSpec: lastDraftSpec || null,
        },
      },
      messages: [...state.messages, retryMsg],
    }
  }

  const pendingComps = Object.values(graph).filter((c) => c.status === 'DESIGN_PENDING_APPROVAL')

  if (response.decision === 'revalidate') {
    const revalMsg = {
      role: 'assistant' as const,
      content:
        `### 🔄 Fase 2.2 (HITL): Re-ejecutando Validación Determinista de Contratos\n\n` +
        `Se vuelve a ejecutar Fase 2.2 sobre los contratos JSON actuales en disco (${pendingComps.length} componente(s)) sin forzar rediseño en componentes válidos.`,
    }

    await emitSDLCProgress(
      state.sessionId,
      revalMsg,
      `Re-ejecutando validación determinista de Fase 2.2 (HITL)`,
      '2_TECHNICAL_DESIGN_GATE',
      undefined,
      `Fase 2.2: Re-validación Determinista (HITL)`,
    )

    return {
      phase2CoordinationPending: true,
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
      activeSkill: 'Design_Coordinator',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      phaseEphemeralContext: {
        phase2CoordinationRetryRound: 0,
      },
      messages: [...state.messages, revalMsg],
    }
  }

  if (response.decision === 'accept_with_debt') {
    const conflictsSummary = pendingHitl.conflicts
      .map((c) => `[${c.id}] ${c.point} (Impacto: ${c.expectedImpact})`)
      .join('; ')
    const debtRecord: TechnicalDebtRecord = {
      id: `DEBT-COORD-${Date.now().toString(36).slice(-5).toUpperCase()}`,
      componentId: pendingHitl.componentId,
      title: `Deuda Técnica Aceptada en Coordinación de Contratos (Fase 2.2 HITL)`,
      description: conflictsSummary || pendingHitl.summary,
      riskLevel: 'ALTO',
      mitigationPlan:
        response.generalNotes?.trim() ||
        'Mitigar las discrepancias de contrato registradas durante Fase 3 o en remediación Fase 5.',
      syncedToMcp: Boolean(state.mcpServerConfig?.connected),
      createdAt: new Date().toISOString(),
    }

    for (const c of pendingComps) {
      graph[c.id] = { ...c, status: 'DESIGN_APPROVED' }
    }

    const confirmMsg = {
      role: 'assistant' as const,
      content:
        `### ✅ Fase 2.2 (HITL): Contratos Aceptados con Deuda Técnica\n\n` +
        `- **ID Deuda Técnica:** \`${debtRecord.id}\` (Riesgo: \`${debtRecord.riskLevel}\`)\n` +
        `- **Componentes aprobados para Fase 2.3:** ${pendingComps.map((c) => `\`${c.id}\``).join(', ')}\n` +
        `- **Conflictos registrados:** ${pendingHitl.conflicts.length}`,
    }

    await emitSDLCProgress(
      state.sessionId,
      confirmMsg,
      `Deuda técnica registrada y contratos aprobados para Fase 2.3 (HITL)`,
      '2_TECHNICAL_DESIGN_GATE',
      undefined,
      `Fase 2.2: Contratos Aceptados con Deuda (HITL)`,
    )

    return {
      componentsGraph: graph,
      technicalDebtList: [...state.technicalDebtList, debtRecord],
      phase2CoordinationPending: false,
      phase2DesignApproved: true,
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      phaseEphemeralContext: {},
      messages: [...state.messages, confirmMsg],
    }
  }

  // Camino 2: instrucciones humanas -> volver a `phase2_coordinate_designs`
  const instrMsg = {
    role: 'assistant' as const,
    content:
      `### 🔁 Fase 2.2 (HITL): Re-ejecutando Coordinación Determinista con Instrucciones Humanas\n\n` +
      (response.instructionsByConflict?.length
        ? response.instructionsByConflict
            .map((h) => `- **${h.conflictId}:** ${h.instruction}`)
            .join('\n')
        : `- **Directriz:** ${response.generalNotes || 'Resolver los conflictos de contrato reportados.'}`),
  }

  await emitSDLCProgress(
    state.sessionId,
    instrMsg,
    `Relanzando Fase 2.2 con instrucciones humanas HITL`,
    '2_TECHNICAL_DESIGN_GATE',
    undefined,
    `Fase 2.2: Instrucciones HITL → Coordinación`,
  )

  return {
    phase2CoordinationPending: true,
    pendingPhase2GatekeeperHitl: null,
    phase2GatekeeperHitlResponse: null,
    activeSkill: 'Design_Coordinator',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext: {
      phase2CoordinationRetryRound: 0,
      phase2CoordinationHitlInstructions: {
        instructionsByConflict: response.instructionsByConflict,
        generalNotes: response.generalNotes,
      },
    },
    messages: [...state.messages, instrMsg],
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
  const manualRevalidateCtx =
    ephemeral.phase2BuildManualRevalidate &&
    ephemeral.phase2BuildManualRevalidate.componentId === compId
      ? (ephemeral.phase2BuildManualRevalidate as {
          componentId: string
          implementationNotes?: string
        })
      : null
  const cleanReimplementCtx =
    ephemeral.phase2BuildCleanReimplement &&
    ephemeral.phase2BuildCleanReimplement.componentId === compId
      ? (ephemeral.phase2BuildCleanReimplement as {
          componentId: string
          implementationNotes?: string
          deletedPaths?: string[]
        })
      : null
  const requiresCleanSlateRebuild = Boolean(
    cleanReimplementCtx ||
      phase5RemediationTask?.requiresCleanSlateRebuild ||
      (isPhase5Remediation &&
        phase5Plan?.strategy === 'replan_phase2_then_phase3' &&
        phase5RemediationTask?.preferFixMode !== true),
  )
  const useSurgicalFixMode =
    !requiresCleanSlateRebuild &&
    (isCrossComponentRemediation || Boolean(phase5RemediationTask?.preferFixMode))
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

  const loadedSpec = await loadComponentSpecFromDiskOrState(comp, state)
  const specFilePath = loadedSpec.specPath
  const loadedFixSpec = isPhase5Remediation
    ? await loadComponentFixSpecFromDiskOrState(comp, state)
    : null
  const fixSpecFilePath = loadedFixSpec?.fixSpecPath

  const effectiveSpecMarkdown =
    loadedSpec.legacyMarkdown ||
    state.technicalSpecArtifacts?.[compId]?.specMarkdown ||
    `Componente ${comp.name} (\`${compId}\`): ${comp.description}`

  const codingRulesMap = state.projectCodingRules || {}
  const ownerCodingRules =
    (ownerProject?.projectId ? codingRulesMap[ownerProject.projectId] : undefined) ||
    (comp.projectId ? codingRulesMap[comp.projectId] : undefined) ||
    ownerProject?.codingRules ||
    Object.values(codingRulesMap)[0]

  const buildPhaseLabel = isCrossComponentRemediation
    ? `Fase 2.3: Remediación Transversal (${compId})`
    : isPhase5Remediation
      ? `Fase 2.3: Construcción Determinista de Remediación (${compId})`
      : loadedSpec.specJson
        ? `Fase 2.3: Construcción Determinista desde .spec.json (${compId})`
        : `Fase 2.3: Construcción desde .spec.md (${compId})`

  let implementedFiles: Array<{ path: string; content: string; description?: string }> = []
  const summaryLines: string[] = []
  const partialSpecPaths = new Set<string>()
  const executionLogPaths = new Set<string>()
  let collectedTaskSpecsByPath: Record<string, SubagentFileTaskInput> = {}
  let buildSummaryContent = ''
  let buildThought: string | undefined = undefined

  // Trazabilidad en vivo en disco para Fase 2.3 (`debug/construccion-fase-2-3.debug.md` + JSON por componente)
  const buildDebugDirRel = 'doc/fase-2-diseno-tecnico/debug'
  const safeBuildCompName = compId.replace(/[^a-zA-Z0-9._-]/g, '_')
  const buildDebugSuffix = isPhase5Remediation ? `.fix-ciclo-${phase5Plan?.cycleNumber ?? 1}` : ''
  const buildDebugMdPath = resolveLocalloopDocPath(
    `${buildDebugDirRel}/construccion-fase-2-3.debug.md`,
    scopedProjectRoot || undefined,
  )
  const buildCompJsonPath = resolveLocalloopDocPath(
    `${buildDebugDirRel}/fase-2-3-${safeBuildCompName}${buildDebugSuffix}.json`,
    scopedProjectRoot || undefined,
  )
  const buildRunTag = manualRevalidateCtx
    ? 'Revalidación Manual desde HITL (Fase 2.3)'
    : cleanReimplementCtx
      ? 'Re-implementación Limpia desde Cero (HITL Fase 2.3)'
      : requiresCleanSlateRebuild
        ? `Recodificación Limpia Nueva Línea Base (Ciclo #${phase5Plan?.cycleNumber ?? 1})`
        : isPhase5Remediation
          ? `Remediación Ciclo #${phase5Plan?.cycleNumber ?? 1}`
          : isCrossComponentRemediation
            ? 'Remediación Transversal'
            : 'Construcción Inicial'
  let buildDebugMdBuffer = (await readWorkspaceFileSafe(buildDebugMdPath)).trim()
  if (!buildDebugMdBuffer) {
    buildDebugMdBuffer = [
      `# Diagnóstico en Vivo Fase 2.3 — Construcción de Componentes`,
      '',
      `- **Proyecto:** \`${ownerProject?.projectId || comp.projectId || 'default'}\` (\`${scopedProjectRoot || '.'}\`)`,
    ].join('\n')
  }
  const buildCompDebugState: {
    componentId: string
    runTag: string
    mode: 'create' | 'fix'
    startedAt: string
    finishedAt?: string
    specFilePath: string
    fixSpecFilePath?: string
    dispatchedFiles: Array<{ path: string; kind: string; mode: 'create' | 'fix' }>
    writtenFiles: string[]
    failedJobs: Array<{ jobId: string; sourcePath?: string; testPath?: string; error: string }>
    softAuditWarningsByPath: Record<string, string[]>
    incrementalCheckHistory: Array<{
      attempt: number
      command: string
      ok: boolean
      exitCode: number
      externalOnly?: boolean
      affectedFiles: string[]
      errorsByFile: Record<string, string[]>
      repairStats?: { repairedCount: number; failedCount: number; failedErrors: string[] }
    }>
    incrementalTestHistory: Array<{
      stage: 'initial' | 'retest'
      command: string
      ok: boolean
      exitCode: number
      affectedFiles: string[]
      errorsByFile: Record<string, string[]>
    }>
    verdict?: 'VERIFIED' | 'FAILED'
    verdictBreakdown?: {
      buildUsedFallback: boolean
      implementedFilesCount: number
      failedJobsCount: number
      incrementalCheckPassed: boolean
    }
    failureReasons: string[]
  } = {
    componentId: compId,
    runTag: buildRunTag,
    mode: useSurgicalFixMode ? 'fix' : 'create',
    startedAt: new Date().toISOString(),
    specFilePath,
    ...(fixSpecFilePath ? { fixSpecFilePath } : {}),
    dispatchedFiles: [],
    writtenFiles: [],
    failedJobs: [],
    softAuditWarningsByPath: {},
    incrementalCheckHistory: [],
    incrementalTestHistory: [],
    failureReasons: [],
  }
  const persistPhase23DebugSnapshot = async (): Promise<void> => {
    try {
      await writeWorkspaceFileDirect(buildCompJsonPath, JSON.stringify(buildCompDebugState, null, 2))
    } catch {
      // Debug dump must never block execution
    }
  }
  const appendPhase23DebugSection = async (heading: string, lines: string[]): Promise<void> => {
    const timestamp = new Date().toISOString()
    const block = [`\n\n## [${compId}] ${heading} (${timestamp})`, '', ...lines].join('\n')
    buildDebugMdBuffer = `${buildDebugMdBuffer}${block}`
    try {
      await writeWorkspaceFileDirect(buildDebugMdPath, `${buildDebugMdBuffer}\n`)
    } catch {
      // Debug dump must never block execution
    }
    await persistPhase23DebugSnapshot()
  }
  let buildTokenUsage: Awaited<ReturnType<typeof streamLlmPhase>>['tokenUsage'] | undefined = undefined
  let buildUsedFallback = false

  const allowedExternalPackages =
    ownerCodingRules?.allowedExternalPackages ?? ownerProject?.allowedExternalPackages
  let failedJobsCount = 0
  let incrementalCheckPassed = true
  const cleanSlateFileTaskSpecsPatch: Record<string, PersistedFileBuildSpec | undefined> = {}
  const cleanSlateDigestsPatch: Record<string, ComponentInterfaceDigest | undefined> = {}
  let workingComp: ComponentNode = comp

  // Clean Slate obligatorio antes de cualquier construcción completa con residuos previos
  // (re-implementación HITL, recodificación tras nueva línea base de Fase 2.2, o reintento de construcción limpia).
  const hasPreviousComponentFiles = Boolean(
    (comp.files && comp.files.length > 0) ||
      (comp.targetPaths && comp.targetPaths.length > 0 && comp.status === 'FAILED'),
  )
  if (!manualRevalidateCtx && (requiresCleanSlateRebuild || (!useSurgicalFixMode && hasPreviousComponentFiles))) {
    const purgeRes = await purgeComponentGeneratedArtifacts({
      componentId: compId,
      state,
      reason: cleanReimplementCtx
        ? 'Re-implementación completa solicitada desde HITL Fase 2.3'
        : requiresCleanSlateRebuild
          ? 'Recodificación limpia tras nueva línea base certificada en Fase 2.2'
          : 'Limpieza de artefactos residuales antes de construcción limpia en Fase 2.3',
    })
    workingComp = purgeRes.cleanedComponent
    Object.assign(cleanSlateFileTaskSpecsPatch, purgeRes.fileTaskSpecsPatch)
    Object.assign(cleanSlateDigestsPatch, purgeRes.digestsPatch)
    const allPurged = Array.from(
      new Set([...(cleanReimplementCtx?.deletedPaths || []), ...purgeRes.deletedPaths]),
    )
    await appendPhase23DebugSection(`Clean Slate — Purga previa a traducción (${buildRunTag})`, [
      `- **Ficheros eliminados en disco (${allPurged.length}):** ${allPurged.length > 0 ? allPurged.map((p) => `\`${p}\``).join(', ') : 'ninguno (disco ya limpio)'}`,
      ...(purgeRes.protectedOtherComponentPaths.length > 0
        ? [
            `- **Rutas protegidas de otros componentes:** ${purgeRes.protectedOtherComponentPaths.map((p) => `\`${p}\``).join(', ')}`,
          ]
        : []),
    ])
  }

  // =========================================================================
  // CAMINO CANÓNICO (0 LLM ORQUESTADOR): Despacho 100% determinista desde `.spec.json`
  // =========================================================================
  const effectiveSpecJson =
    loadedSpec.specJson && loadedFixSpec?.fixSpecJson
      ? applyFixSpecPatchesToComponentSpec(loadedSpec.specJson, loadedFixSpec.fixSpecJson)
      : loadedSpec.specJson

  if (effectiveSpecJson && !isCrossComponentRemediation) {
    trace(
      `[SDLCGraph] Fase 2.3 (100% Determinista desde ${specFilePath}): ${manualRevalidateCtx ? 'revalidando ficheros corregidos manualmente en disco' : 'compilando [file].partial.spec.json y despachando sub-agentes'} para ${compId}...`,
    )
    if (
      isPhase5Remediation &&
      loadedFixSpec?.fixSpecJson &&
      loadedFixSpec.fixSpecJson.filePatches.some(
        (p) =>
          (p.updatedExports && p.updatedExports.length > 0) ||
          (p.updatedImports && p.updatedImports.length > 0) ||
          (p.addedTestCases && p.addedTestCases.length > 0),
      )
    ) {
      try {
        await writeWorkspaceFileDirect(specFilePath, JSON.stringify(effectiveSpecJson, null, 2))
      } catch (specUpdateErr) {
        trace(`[SDLCGraph] Aviso sincronizando parches de fixSpec en ${specFilePath}: ${specUpdateErr}`)
      }
    }

    const allSpecsByComponent: Record<string, ComponentTechnicalSpec> = {
      [compId]: effectiveSpecJson,
    }
    for (const [otherId, otherComp] of Object.entries(state.componentsGraph || {})) {
      if (otherId === compId) continue
      const loadedOther = await loadComponentSpecFromDiskOrState(otherComp, state)
      if (loadedOther.specJson) {
        allSpecsByComponent[otherId] = loadedOther.specJson
      }
    }

    const sortedFiles = topologicalSortSpecFiles(effectiveSpecJson.files)
    const combinedRemediationTargets =
      isPhase5Remediation && !requiresCleanSlateRebuild
        ? Array.from(
            new Set(
              [
                ...(phase5RemediationTask?.targetFiles || []),
                ...(loadedFixSpec?.fixSpecJson?.targetFiles || []),
                ...(loadedFixSpec?.fixSpecJson?.filePatches || []).map((p) => p.filePath),
              ]
                .map((f) => normalizePosixDir(f))
                .filter(Boolean),
            ),
          )
        : []

    // En remediación quirúrgica (sin clean slate), verificar también ficheros ausentes en disco
    const existingCompFileKeys = new Set(
      (workingComp.files || [])
        .filter((cf) => Boolean(cf.content && cf.content.trim()))
        .map((cf) => normalizePosixDir(cf.path).toLowerCase()),
    )
    const missingOnDiskKeys = new Set<string>()
    if (isPhase5Remediation && !requiresCleanSlateRebuild) {
      const missingNonTestKeys = new Set<string>()
      for (const f of sortedFiles) {
        if (f.kind === 'test') continue
        const key = normalizePosixDir(f.path).toLowerCase()
        if (existingCompFileKeys.has(key)) continue
        const diskContent = await readWorkspaceFileSafe(f.path)
        if (!diskContent) {
          missingNonTestKeys.add(key)
          missingOnDiskKeys.add(key)
        }
      }
      const explicitTargetSet = new Set(combinedRemediationTargets.map((f) => f.toLowerCase()))
      for (const f of sortedFiles) {
        if (f.kind !== 'test') continue
        const key = normalizePosixDir(f.path).toLowerCase()
        const sutKey = f.sutPath ? normalizePosixDir(f.sutPath).toLowerCase() : ''
        if (!explicitTargetSet.has(key) && (!sutKey || !missingNonTestKeys.has(sutKey))) {
          continue
        }
        if (existingCompFileKeys.has(key)) continue
        const diskContent = await readWorkspaceFileSafe(f.path)
        if (!diskContent) {
          missingOnDiskKeys.add(key)
        }
      }
    }

    const targetFilesFilter =
      isPhase5Remediation &&
      !requiresCleanSlateRebuild &&
      (combinedRemediationTargets.length > 0 || missingOnDiskKeys.size > 0)
        ? new Set([
            ...combinedRemediationTargets.map((f) => f.toLowerCase()),
            ...Array.from(missingOnDiskKeys),
          ])
        : null

    const filesToBuild = targetFilesFilter
      ? sortedFiles.filter((f) => targetFilesFilter.has(normalizePosixDir(f.path).toLowerCase()))
      : sortedFiles

    // En remediación quirúrgica, añadir cualquier fichero objetivo que no figurara en specJson.files
    if (isPhase5Remediation && !requiresCleanSlateRebuild && combinedRemediationTargets.length > 0) {
      const coveredLower = new Set(filesToBuild.map((f) => normalizePosixDir(f.path).toLowerCase()))
      for (const tf of combinedRemediationTargets) {
        if (!coveredLower.has(tf.toLowerCase())) {
          const isTest = isTestFilePath(tf, testDir)
          filesToBuild.push({
            path: tf,
            kind: isTest ? 'test' : 'source',
            layer: isTest ? 'test' : isUiComp ? 'presentation' : 'domain',
            responsibility: phase5RemediationTask?.defectsSummary || `Corregir defectos en ${tf}`,
            dependsOnFiles: [],
            imports: [],
            exports: [],
            businessConstants: [],
          })
        }
      }
    }

    if (manualRevalidateCtx) {
      // Revalidación manual HITL: leer ficheros actuales desde disco sin sobrescribir cambios humanos
      const missingManualPaths: string[] = []
      for (const fileContract of sortedFiles) {
        const diskContent = await readWorkspaceFileSafe(fileContract.path)
        if (diskContent) {
          implementedFiles.push({
            path: fileContract.path,
            content: diskContent,
            description: fileContract.responsibility,
          })
        } else {
          missingManualPaths.push(fileContract.path)
        }
      }
      buildCompDebugState.writtenFiles = implementedFiles.map((f) => f.path)
      if (missingManualPaths.length > 0) {
        failedJobsCount = missingManualPaths.length
        for (const mp of missingManualPaths) {
          const errMsg = `Fichero declarado en el contrato cerrado (.spec.json) sigue ausente en disco: ${mp}`
          buildCompDebugState.failedJobs.push({ jobId: `manual_missing_${mp}`, sourcePath: mp, error: errMsg })
          buildCompDebugState.failureReasons.push(errMsg)
        }
      }
      await appendPhase23DebugSection(`Revalidación Manual HITL — Lectura de disco`, [
        `- **Ficheros presentes en disco (${implementedFiles.length}/${sortedFiles.length}):** ${implementedFiles.map((f) => `\`${f.path}\``).join(', ') || 'ninguno'}`,
        ...(missingManualPaths.length > 0
          ? [`- **Ficheros ausentes (${missingManualPaths.length}):** ${missingManualPaths.map((p) => `\`${p}\``).join(', ')}`]
          : ['- Todos los ficheros del contrato existen en disco.']),
        ...(manualRevalidateCtx.implementationNotes
          ? [`- **Notas del usuario:** ${manualRevalidateCtx.implementationNotes}`]
          : []),
      ])
    } else {
      const deterministicPool = new ComponentSubagentPool({
        sessionId: state.sessionId,
        defaultComponentId: compId,
        projectRootDir: scopedProjectRoot || undefined,
        sourceDir: baseDir || undefined,
        testDir: testDir || undefined,
        knownProjectRoots: (state.projects || []).map((p) => p.rootDir).filter(Boolean),
        projectId: ownerProject?.projectId || comp.projectId,
        codingRules: ownerCodingRules,
        allowedExternalPackages,
        learnedGuardrails: state.learnedGuardrails,
        persistedFileTaskSpecs: state.fileTaskSpecsByPath,
        projectFiles: Object.entries(state.componentsGraph || {})
          .filter(([cid]) => cid !== compId || !requiresCleanSlateRebuild)
          .flatMap(([, c]) => c.files || []),
        defaultMode: useSurgicalFixMode ? 'fix' : 'create',
      })

      const extraNotes = [
        phase5RemediationTask?.remediationInstructions,
        cleanReimplementCtx?.implementationNotes
          ? `[INSTRUCCIONES DE IMPLEMENTACIÓN HITL FASE 2.3 (respetando estrictamente el diseño .spec.json cerrado)]\n${cleanReimplementCtx.implementationNotes}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n')

      for (const fileContract of filesToBuild) {
        const fileKey = normalizePosixDir(fileContract.path).toLowerCase()
        const fileMode: 'create' | 'fix' =
          requiresCleanSlateRebuild || missingOnDiskKeys.has(fileKey)
            ? 'create'
            : useSurgicalFixMode
              ? 'fix'
              : 'create'
        const fileDefects = phase5Plan?.fileDefectsByPath?.[fileContract.path] || []
        const { partialJson, subagentTask } = compilePartialFileSpecJson({
          spec: effectiveSpecJson,
          file: fileContract,
          mode: fileMode,
          allSpecsByComponent,
          verifiedDigestsByComponent: state.componentInterfaceDigests,
          fixSpec: loadedFixSpec?.fixSpecJson || undefined,
          extraErrorsToFix:
            fileDefects.length > 0 ? fileDefects.join('\n') : phase5RemediationTask?.defectsSummary,
          extraRepairInstructions: extraNotes || undefined,
        })

        const partialJsonPath = buildPhase2FileSpecDocPath(
          fileContract.path,
          'partial.spec.json',
          scopedProjectRoot,
        )
        try {
          await writeWorkspaceFileDirect(partialJsonPath, JSON.stringify(partialJson, null, 2))
          partialSpecPaths.add(partialJsonPath)
        } catch (pErr) {
          trace(`[SDLCGraph] Aviso persistiendo ${partialJsonPath}: ${pErr}`)
        }

        subagentTask.partial_spec_path = partialJsonPath
        if (allowedExternalPackages) {
          subagentTask.allowed_external_packages = [...allowedExternalPackages]
        }
        collectedTaskSpecsByPath[fileContract.path] = subagentTask
        buildCompDebugState.dispatchedFiles.push({
          path: fileContract.path,
          kind: fileContract.kind,
          mode: fileMode,
        })
        deterministicPool.enqueue(subagentTask)
      }

      await appendPhase23DebugSection(`Inicio — ${buildRunTag} (en curso)`, [
        `- **Contrato base:** \`${specFilePath}\`${fixSpecFilePath ? ` · **FixSpec:** \`${fixSpecFilePath}\`` : ''}`,
        `- **Ficheros despachados (${filesToBuild.length}) en orden topológico:**`,
        ...buildCompDebugState.dispatchedFiles.map(
          (df, idx) => `  ${idx + 1}. \`${df.path}\` (\`${df.kind}\`, \`mode=${df.mode}\`)`,
        ),
        `- **Snapshot JSON del componente:** \`${buildCompJsonPath}\``,
      ])

      const drained = await deterministicPool.drainAndCollectFiles(compId)
      implementedFiles = [...drained.files]
      failedJobsCount = drained.failedJobs.length
      summaryLines.push(...drained.summaryLines)
      for (const p of drained.partialSpecPaths) partialSpecPaths.add(p)
      for (const l of drained.executionLogPaths) executionLogPaths.add(l)
      buildCompDebugState.writtenFiles = drained.files.map((f) => f.path)
      buildCompDebugState.failedJobs = drained.failedJobs
      buildCompDebugState.softAuditWarningsByPath = drained.softAuditWarningsByPath || {}
      const softWarnedPaths = Object.keys(drained.softAuditWarningsByPath || {})
      if (softWarnedPaths.length > 0) {
        trace('phase2_3.soft_audit_warnings_persisted', {
          componentId: compId,
          filesCount: softWarnedPaths.length,
          files: softWarnedPaths,
        })
      }
      for (const fj of drained.failedJobs) {
        buildCompDebugState.failureReasons.push(
          `Sub-agente fallido (${fj.sourcePath || fj.testPath || fj.jobId}): ${fj.error}`,
        )
      }
      await appendPhase23DebugSection(
        `Sub-Agentes Completados (${drained.files.length}/${filesToBuild.length} persistidos, ${drained.failedJobs.length} fallo(s))`,
        [
          `- **Ficheros escritos en disco (${drained.files.length}):** ${drained.files.length > 0 ? drained.files.map((f) => `\`${f.path}\``).join(', ') : 'ninguno'}`,
          ...(softWarnedPaths.length > 0
            ? [
                `- **Persistidos con avisos blandos residuales del auditor LLM (${softWarnedPaths.length}):**`,
                ...softWarnedPaths.map(
                  (fp) => `  - \`${fp}\`: ${(drained.softAuditWarningsByPath[fp] || []).join(' | ')}`,
                ),
              ]
            : []),
          ...(drained.failedJobs.length > 0
            ? [
                `- **Jobs fallidos (${drained.failedJobs.length}):**`,
                ...drained.failedJobs.map(
                  (fj) => `  - \`${fj.sourcePath || fj.testPath || fj.jobId}\`: ${fj.error}`,
                ),
              ]
            : ['- Sin jobs fallidos en el pool de sub-agentes.']),
        ],
      )

      if (implementedFiles.length === 0 && !hasSubagentRunnerOverride()) {
        // Sin LLM en vivo (entorno offline/tests): activar fallback determinista de generación de código
        buildUsedFallback = true
        failedJobsCount = 0
      }
    }

    // C.3 (Decisión 3): Verificación incremental agnóstica con `checkCommand` (+ `testCommand`/`testCmd` si está configurado) al cierre del componente
    const checkCmd = (ownerCodingRules?.checkCommand || ownerProject?.checkCmd || '').trim()
    const scopedTestCmd = (ownerCodingRules?.testCommand || ownerProject?.testCmd || '').trim()
    if (!buildUsedFallback && implementedFiles.length > 0 && checkCmd) {
      let executeCheckCmd: ((attempt: number) => Promise<{ ok: boolean; exitCode: number; output: string }>) | null =
        null
      let executeTestCmd: (() => Promise<{ ok: boolean; exitCode: number; output: string }>) | null = null
      if (phase2IncrementalCheckRunnerOverride) {
        executeCheckCmd = (attempt) =>
          phase2IncrementalCheckRunnerOverride!({
            componentId: compId,
            projectRootDir: scopedProjectRoot || '.',
            command: checkCmd,
            attempt,
          })
      } else {
        const authContext: McpAuthConnectContext = {
          agentId: state.sessionId ? `localloop-session-${state.sessionId}` : 'localloop-phase2-check',
          agentName: 'LocalLoop (Phase2_IncrementalCheck)',
          workspace: state.workspacePath || getActiveWorkspacePath() || '',
          sessionId: state.sessionId ? String(state.sessionId) : undefined,
        }
        const mcpReport = await RuntimeSkillLoader.syncMcpCapabilities({ authContext }).catch(() => null)
        const cliTool = findCliExecutionTool(mcpReport)
        if (mcpReport && isTetherAvailable(mcpReport) && cliTool) {
          const interpreter = ownerProject?.interpreter || detectHostInterpreter()
          const scopedCheckCmd = wrapCommandInProjectDir(scopedProjectRoot || '.', checkCmd, interpreter)
          executeCheckCmd = async () => executeCliViaMcp(scopedCheckCmd, { ...authContext, shell: interpreter }, cliTool)
          if (scopedTestCmd) {
            const wrappedTest = wrapCommandInProjectDir(scopedProjectRoot || '.', scopedTestCmd, interpreter)
            executeTestCmd = async () => executeCliViaMcp(wrappedTest, { ...authContext, shell: interpreter }, cliTool)
          }
        }
      }

      if (executeCheckCmd) {
        // Incluir TODOS los ficheros del componente (`effectiveSpecJson.files` + `comp.files` + `implementedFiles`),
        // no solo el subconjunto parcial de una oleada de remediación: así si cambia `types.ts`, los hermanos
        // afectados (`card-rules.ts`, `note-rules.ts`, etc.) se detectan y reparan automáticamente en este mismo cierre.
        const specFilesByLower = new Map(
          (effectiveSpecJson.files || []).map((sf) => [normalizePosixDir(sf.path).toLowerCase(), sf] as const),
        )
        const compFilePaths = Array.from(
          new Set([
            ...implementedFiles.map((f) => normalizePosixDir(f.path)),
            ...(effectiveSpecJson.files || []).map((f) => normalizePosixDir(f.path)),
            ...(comp.files || []).map((f) => normalizePosixDir(f.path)),
          ].filter(Boolean)),
        )
        const compFileSetLower = new Set(compFilePaths.map((p) => p.toLowerCase()))
        const allKnownPaths = Array.from(
          new Set([
            ...compFilePaths,
            ...Object.values(state.componentsGraph || {})
              .flatMap((c) => (c.files || []).map((f) => normalizePosixDir(f.path)))
              .filter(Boolean),
          ]),
        )

        const extractComponentAttributableErrors = async (
          output: string,
          stage: 'build' | 'tests' = 'build',
        ): Promise<Record<string, string[]>> => {
          const classified = await classifyBuildDiagnostics({
            sessionId: state.sessionId,
            stage,
            output,
            knownPaths: allKnownPaths,
            projectRootDir: scopedProjectRoot || undefined,
          }).catch(() => null)

          const rawByFile: Record<string, string[]> = {}
          const mergeMap = (m: Record<string, string[]>) => {
            for (const [fp, errs] of Object.entries(m)) {
              const norm = normalizePosixDir(fp)
              if (!compFileSetLower.has(norm.toLowerCase())) continue
              rawByFile[norm] = Array.from(new Set([...(rawByFile[norm] || []), ...errs]))
            }
          }

          if (classified) {
            mergeMap(classified.syntaxByFile)
            mergeMap(classified.localCompileByFile)
            mergeMap(classified.contractTypeByFile)
            mergeMap(classified.testFailureByFile)
          }
          if (Object.keys(rawByFile).length === 0) {
            const parsed = parseBuildAndTestErrorsByFile({
              stage,
              output,
              knownPaths: allKnownPaths,
              projectRootDir: scopedProjectRoot || undefined,
            })
            mergeMap(parsed.errorsByFile)
          }
          // Fallback 100 % agnóstico de tecnología: buscar menciones directas de cualquier ruta conocida
          // del componente (completa o relativa a `scopedProjectRoot`) en las líneas de salida del comando,
          // sin depender del formato concreto del compilador o runner de tests.
          if (Object.keys(rawByFile).length === 0 && output.trim()) {
            const rootPrefixLower =
              scopedProjectRoot && scopedProjectRoot !== '.'
                ? `${normalizePosixDir(scopedProjectRoot).replace(/\/+$/, '').toLowerCase()}/`
                : ''
            const pathMatchers = compFilePaths.map((fullPath) => {
              const normFull = normalizePosixDir(fullPath)
              const fullLower = normFull.toLowerCase()
              const relLower =
                rootPrefixLower && fullLower.startsWith(rootPrefixLower)
                  ? fullLower.slice(rootPrefixLower.length)
                  : fullLower
              return { canonical: normFull, fullLower, relLower }
            })
            const outLines = output.replace(/\r\n/g, '\n').split('\n')
            for (const rawLine of outLines) {
              const trimmed = rawLine.trim()
              if (!trimmed) continue
              const normLineLower = trimmed.replace(/\\/g, '/').toLowerCase()
              for (const pm of pathMatchers) {
                if (
                  normLineLower.includes(pm.fullLower) ||
                  (pm.relLower.length >= 4 && normLineLower.includes(pm.relLower))
                ) {
                  rawByFile[pm.canonical] = Array.from(
                    new Set([...(rawByFile[pm.canonical] || []), trimmed.slice(0, 400)]),
                  )
                }
              }
            }
          }
          return rawByFile
        }

        const isUpstreamContractFile = (fp: string): boolean => {
          const sf = specFilesByLower.get(normalizePosixDir(fp).toLowerCase())
          if (sf?.kind === 'types') return true
          if (sf?.kind === 'test' || sf?.kind === 'barrel') return false
          const base = normalizePosixDir(fp).split('/').pop()?.toLowerCase() || ''
          return /(?:^|[._-])(types|constants|ports|enums|models|schema)\.[a-z0-9]+$/i.test(base)
        }

        const runTopologicalRepairWave = async (params: {
          affectedFiles: string[]
          errorsByFile: Record<string, string[]>
          commandLabel: string
          attemptLabel: string
        }): Promise<{ failedCount: number; repairedCount: number; failedErrors: string[] }> => {
          const upstreamWave = params.affectedFiles.filter((fp) => isUpstreamContractFile(fp))
          const downstreamWave = params.affectedFiles.filter((fp) => !isUpstreamContractFile(fp))
          // Si conviven ficheros de contrato upstream (types/constants/ports) y consumidores en la misma oleada,
          // drenar primero upstream a disco y luego consumidores para eliminar el efecto ping-pong en paralelo.
          const waves =
            upstreamWave.length > 0 && downstreamWave.length > 0
              ? [upstreamWave, downstreamWave]
              : [params.affectedFiles]

          let totalRepaired = 0
          let totalFailed = 0
          const failedErrors: string[] = []

          for (const waveFiles of waves) {
            const repairPool = new ComponentSubagentPool({
              sessionId: state.sessionId,
              defaultComponentId: compId,
              projectRootDir: scopedProjectRoot || undefined,
              sourceDir: baseDir || undefined,
              testDir: testDir || undefined,
              knownProjectRoots: (state.projects || []).map((p) => p.rootDir).filter(Boolean),
              projectId: ownerProject?.projectId || comp.projectId,
              codingRules: ownerCodingRules,
              allowedExternalPackages,
              learnedGuardrails: state.learnedGuardrails,
              persistedFileTaskSpecs: { ...(state.fileTaskSpecsByPath || {}), ...collectedTaskSpecsByPath },
              projectFiles: [
                ...Object.values(state.componentsGraph || {}).flatMap((c) => c.files || []),
                ...implementedFiles,
              ],
              defaultMode: 'fix',
            })

            for (const targetFp of waveFiles) {
              let existingTask = collectedTaskSpecsByPath[targetFp]
              const specFile = specFilesByLower.get(normalizePosixDir(targetFp).toLowerCase())
              if (!existingTask && specFile) {
                const compiledSibling = compilePartialFileSpecJson({
                  spec: effectiveSpecJson,
                  file: specFile,
                  mode: 'fix',
                  allSpecsByComponent,
                  verifiedDigestsByComponent: state.componentInterfaceDigests,
                  fixSpec: loadedFixSpec?.fixSpecJson || undefined,
                })
                existingTask = compiledSibling.subagentTask
                if (allowedExternalPackages) {
                  existingTask.allowed_external_packages = [...allowedExternalPackages]
                }
                collectedTaskSpecsByPath[targetFp] = existingTask
              }
              const isTest = existingTask?.file_kind === 'test' || isTestFilePath(targetFp, testDir)
              const isSharedTypes = specFile?.kind === 'types' || isUpstreamContractFile(targetFp)
              const sharedTypesGuardrail = isSharedTypes
                ? ' IMPORTANTE (contrato compartido): NO elimines miembros existentes de uniones, interfaces ni constantes que puedan estar en uso por ficheros hermanos; amplía o unifica aditivamente.'
                : ''
              repairPool.enqueue({
                ...(existingTask || { id_componente: compId }),
                id_componente: compId,
                mode: 'fix',
                ...(isTest ? { ruta_test: targetFp, ruta_codigo: undefined } : { ruta_codigo: targetFp, ruta_test: undefined }),
                errores_a_corregir: params.errorsByFile[targetFp].join('\n'),
                instrucciones_reparacion: `Verificación incremental Fase 2.3 (${params.commandLabel}, ${params.attemptLabel}): corrige TODOS los errores reportados preservando el contrato exacto en exportsToDefine.${sharedTypesGuardrail}`,
              })
            }

            const drainedRepair = await repairPool.drainAndCollectFiles(compId)
            totalRepaired += drainedRepair.files.length
            totalFailed += drainedRepair.failedJobs.length
            for (const fj of drainedRepair.failedJobs) failedErrors.push(fj.error)
            for (const rf of drainedRepair.files) {
              const idx = implementedFiles.findIndex(
                (f) => f.path.replace(/\\/g, '/').toLowerCase() === rf.path.replace(/\\/g, '/').toLowerCase(),
              )
              if (idx >= 0) implementedFiles[idx] = rf
              else implementedFiles.push(rf)
            }
            for (const l of drainedRepair.executionLogPaths) executionLogPaths.add(l)
          }

          return { failedCount: totalFailed, repairedCount: totalRepaired, failedErrors }
        }

        const MAX_CHECK_PROGRESS_BONUS_REPAIRS = 2
        let effectiveMaxCheckRepairs = manualRevalidateCtx ? 0 : MAX_PHASE2_INCREMENTAL_CHECK_REPAIRS
        let prevCheckErrorCount: number | null = null

        for (let checkAttempt = 0; checkAttempt <= effectiveMaxCheckRepairs; checkAttempt++) {
          const checkRes = await executeCheckCmd(checkAttempt)
          if (checkRes.ok && checkRes.exitCode === 0) {
            incrementalCheckPassed = true
            buildCompDebugState.incrementalCheckHistory.push({
              attempt: checkAttempt,
              command: checkCmd,
              ok: true,
              exitCode: checkRes.exitCode,
              affectedFiles: [],
              errorsByFile: {},
            })
            await appendPhase23DebugSection(
              `Verificación Incremental (${checkCmd}) — Intento ${checkAttempt} ✅ PASS`,
              [`- Comando \`${checkCmd}\` superado (exitCode=0).`],
            )
            summaryLines.push(`Verificación incremental (\`${checkCmd}\`) superada para ${compId}.`)
            break
          }

          const compErrorsByFile = await extractComponentAttributableErrors(checkRes.output || '', 'build')
          const affectedCompFiles = Object.keys(compErrorsByFile)
          if (affectedCompFiles.length === 0) {
            // Los fallos de checkCommand no pertenecen a ficheros de este componente (p. ej. stubs del scaffold o componentes aún pendientes)
            trace('phase2_3.incremental_check.external_only_errors', {
              componentId: compId,
              command: checkCmd,
              attempt: checkAttempt,
              outputPreview: (checkRes.output || '').slice(0, 400),
            })
            incrementalCheckPassed = true
            buildCompDebugState.incrementalCheckHistory.push({
              attempt: checkAttempt,
              command: checkCmd,
              ok: true,
              exitCode: checkRes.exitCode,
              externalOnly: true,
              affectedFiles: [],
              errorsByFile: {},
            })
            await appendPhase23DebugSection(
              `Verificación Incremental (${checkCmd}) — Intento ${checkAttempt} ✅ PASS (solo errores externos al componente)`,
              [
                `- ExitCode=${checkRes.exitCode}, pero 0 errores atribuibles a ficheros de \`${compId}\`.`,
              ],
            )
            break
          }

          const currentCheckErrorCount = affectedCompFiles.reduce(
            (acc, fp) => acc + (compErrorsByFile[fp]?.length || 1),
            0,
          )
          // Bono flexible por progreso real: si al llegar al tope actual el nº de errores bajó
          // estrictamente respecto al intento anterior (ej. 15 -> 4 -> 3), conceder +1 intento extra
          // hasta un máximo de +2 bonos para cerrar la convergencia localmente en ~30s.
          if (
            checkAttempt === effectiveMaxCheckRepairs &&
            prevCheckErrorCount !== null &&
            currentCheckErrorCount < prevCheckErrorCount &&
            effectiveMaxCheckRepairs < MAX_PHASE2_INCREMENTAL_CHECK_REPAIRS + MAX_CHECK_PROGRESS_BONUS_REPAIRS
          ) {
            effectiveMaxCheckRepairs++
            trace('phase2_3.incremental_check.progress_bonus_granted', {
              componentId: compId,
              command: checkCmd,
              prevErrors: prevCheckErrorCount,
              currentErrors: currentCheckErrorCount,
              newMaxRepairs: effectiveMaxCheckRepairs,
            })
          }
          prevCheckErrorCount = currentCheckErrorCount

          if (checkAttempt >= effectiveMaxCheckRepairs) {
            incrementalCheckPassed = false
            buildCompDebugState.incrementalCheckHistory.push({
              attempt: checkAttempt,
              command: checkCmd,
              ok: false,
              exitCode: checkRes.exitCode,
              affectedFiles: affectedCompFiles,
              errorsByFile: compErrorsByFile,
            })
            buildCompDebugState.failureReasons.push(
              `checkCommand (${checkCmd}) falló tras ${effectiveMaxCheckRepairs} reintentos en: ${affectedCompFiles.join(', ')}`,
            )
            await appendPhase23DebugSection(
              `Verificación Incremental (${checkCmd}) — Intento ${checkAttempt} ❌ FAIL (agotados reintentos)`,
              [
                `- **Ficheros con error (${affectedCompFiles.length}):**`,
                ...affectedCompFiles.map((f) => `  - \`${f}\`: ${compErrorsByFile[f].join(' ; ')}`),
              ],
            )
            summaryLines.push(
              `Verificación incremental (\`${checkCmd}\`) FALLÓ en ${compId} tras ${effectiveMaxCheckRepairs} reintento(s) local(es): ${affectedCompFiles.map((f) => `${f}: ${compErrorsByFile[f].join('; ')}`).join(' | ')}`,
            )
            break
          }

          trace('phase2_3.incremental_check.local_repair', {
            componentId: compId,
            command: checkCmd,
            attempt: checkAttempt + 1,
            affectedFiles: affectedCompFiles,
          })

          const repairStats = await runTopologicalRepairWave({
            affectedFiles: affectedCompFiles,
            errorsByFile: compErrorsByFile,
            commandLabel: checkCmd,
            attemptLabel: `intento ${checkAttempt + 1}/${effectiveMaxCheckRepairs}`,
          })
          buildCompDebugState.incrementalCheckHistory.push({
            attempt: checkAttempt,
            command: checkCmd,
            ok: false,
            exitCode: checkRes.exitCode,
            affectedFiles: affectedCompFiles,
            errorsByFile: compErrorsByFile,
            repairStats,
          })
          await appendPhase23DebugSection(
            `Verificación Incremental (${checkCmd}) — Intento ${checkAttempt} -> Reparación Local`,
            [
              `- **Ficheros con error (${affectedCompFiles.length}):**`,
              ...affectedCompFiles.map((f) => `  - \`${f}\`: ${compErrorsByFile[f].join(' ; ')}`),
              `- **Oleada de reparación:** reparados=${repairStats.repairedCount}, fallidos=${repairStats.failedCount}`,
              ...(repairStats.failedErrors.length > 0
                ? [`- **Errores en reparación:** ${repairStats.failedErrors.join(' | ')}`]
                : []),
            ],
          )
          if (repairStats.failedCount > 0 && repairStats.repairedCount === 0) {
            incrementalCheckPassed = false
            buildCompDebugState.failureReasons.push(
              `Auto-reparación incremental (${checkCmd}) falló: ${repairStats.failedErrors.join(' | ')}`,
            )
            summaryLines.push(
              `Auto-reparación incremental (\`${checkCmd}\`) falló en ${compId}: ${repairStats.failedErrors.join(' | ')}`,
            )
            break
          }
        }

        // C.3b: Si `checkCommand` pasó y el proyecto tiene `testCmd` agnóstico configurado en Fase 1.5,
        // ejecutar pruebas unitarias al cierre del componente con hasta 1 oleada de reparación quirúrgica
        // sobre ficheros del propio componente para detectar fallos de tests antes de Fase 3.
        if (incrementalCheckPassed && executeTestCmd) {
          const testRes = await executeTestCmd()
          if (testRes.ok && testRes.exitCode === 0) {
            buildCompDebugState.incrementalTestHistory.push({
              stage: 'initial',
              command: scopedTestCmd,
              ok: true,
              exitCode: testRes.exitCode,
              affectedFiles: [],
              errorsByFile: {},
            })
            await appendPhase23DebugSection(`Pruebas Incrementales (${scopedTestCmd}) — ✅ PASS`, [
              `- Comando \`${scopedTestCmd}\` superado (exitCode=0).`,
            ])
            summaryLines.push(`Pruebas incrementales (\`${scopedTestCmd}\`) superadas para ${compId}.`)
          } else {
            const testErrorsByFile = await extractComponentAttributableErrors(testRes.output || '', 'tests')
            const affectedTestFiles = Object.keys(testErrorsByFile)
            buildCompDebugState.incrementalTestHistory.push({
              stage: 'initial',
              command: scopedTestCmd,
              ok: false,
              exitCode: testRes.exitCode,
              affectedFiles: affectedTestFiles,
              errorsByFile: testErrorsByFile,
            })
            if (affectedTestFiles.length > 0) {
              trace('phase2_3.incremental_test.local_repair', {
                componentId: compId,
                command: scopedTestCmd,
                affectedFiles: affectedTestFiles,
              })
              await runTopologicalRepairWave({
                affectedFiles: affectedTestFiles,
                errorsByFile: testErrorsByFile,
                commandLabel: scopedTestCmd,
                attemptLabel: 'reparación pruebas 1/1',
              })
              const retestRes = await executeTestCmd()
              if (retestRes.ok && retestRes.exitCode === 0) {
                buildCompDebugState.incrementalTestHistory.push({
                  stage: 'retest',
                  command: scopedTestCmd,
                  ok: true,
                  exitCode: retestRes.exitCode,
                  affectedFiles: [],
                  errorsByFile: {},
                })
                await appendPhase23DebugSection(
                  `Pruebas Incrementales (${scopedTestCmd}) — ✅ PASS tras reparación`,
                  [
                    `- Ficheros reparados: ${affectedTestFiles.map((f) => `\`${f}\``).join(', ')}`,
                  ],
                )
                summaryLines.push(`Pruebas incrementales (\`${scopedTestCmd}\`) superadas tras reparación para ${compId}.`)
              } else {
                const postErrors = await extractComponentAttributableErrors(retestRes.output || '', 'tests')
                buildCompDebugState.incrementalTestHistory.push({
                  stage: 'retest',
                  command: scopedTestCmd,
                  ok: false,
                  exitCode: retestRes.exitCode,
                  affectedFiles: Object.keys(postErrors),
                  errorsByFile: postErrors,
                })
                await appendPhase23DebugSection(
                  `Pruebas Incrementales (${scopedTestCmd}) — ⚠️ Persisten fallos (consolidar en Fase 3)`,
                  [
                    ...Object.entries(postErrors).map(([f, errs]) => `- \`${f}\`: ${errs.join(' ; ')}`),
                  ],
                )
                if (Object.keys(postErrors).length > 0) {
                  summaryLines.push(
                    `Aviso pruebas incrementales (\`${scopedTestCmd}\`) en ${compId}: persisten fallos en [${Object.keys(postErrors).join(', ')}] (se consolidarán en Fase 3).`,
                  )
                }
              }
            }
          }
        }
      }
    }

    buildSummaryContent =
      `### 🏗️ Fase 2.3: Construcción Determinista desde Contrato JSON — \`${compId}\`\n\n` +
      `- **Contrato JSON origen (disco):** \`${specFilePath}\`\n` +
      (fixSpecFilePath ? `- **Contrato Fix JSON (disco):** \`${fixSpecFilePath}\`\n` : '') +
      `- **Ficheros compilados en orden topológico:** ${filesToBuild.map((f) => `\`${f.path}\``).join(', ')}\n` +
      `- **Despacho:** 100% determinista (0 LLM orquestador) con \`[file].partial.spec.json\` y trazas en \`[file].execution.logs.md\`.`
    buildThought = `Despachando ${filesToBuild.length} sub-agente(s) en orden topológico determinista desde ${specFilePath}...`
  } else {
    // =========================================================================
    // CAMINO RETROCOMPATIBLE (Sesiones legacy basadas en `.spec.md` o remediación transversal)
    // =========================================================================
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

    const platformScaffoldingMd = formatPlatformScaffoldingRequirementsMarkdown(
      state,
      ownerProject?.projectId || comp.projectId,
    )

    const diskSpecSliceParts = [
      `[ESPECIFICACIÓN TÉCNICA APROBADA EN DISCO — FUENTE DE VERDAD (${specFilePath})]\n${effectiveSpecMarkdown}`,
      platformScaffoldingMd,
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
        ? `MODO REMEDIACIÓN TRANSVERSAL (FASE 2.3): Lee la especificación en disco, genera el encargo exacto (\`[file].partial.spec.json\`) y despacha \`sub_agent\` (\`mode: "fix"\`) sobre cada archivo implicado, esperando con \`sub_agent_working\` hasta \`pending === 0\`. NO pegues código fuente en la conversación ni modifiques la especificación original.`
        : isPhase5Remediation
          ? `MODO CONSTRUCCIÓN DE REMEDIACIÓN DESDE DISCO (FASE 2.3 — QUIRÚRGICO):
1. Usa las especificaciones en disco (\`${specFilePath}\` y \`${fixSpecFilePath || '[file].fix.spec.json'}\`) ya coordinadas en Fase 2.2 para corregir los defectos preservando todos los contratos existentes y símbolos consumidos.
2. Por CADA fichero objetivo listado en \`${phase5RemediationTask!.targetFiles.join('`, `') || primaryPath}\`, invoca \`sub_agent\` (\`mode: "${phase5RemediationTask!.preferFixMode ? 'fix' : 'create'}"\`) pasando \`id_componente: "${compId}"\`, \`interfaces_consumidas\`, \`errores_a_corregir\` e \`instrucciones_reparacion\`.
3. SINCRONIZACIÓN OBLIGATORIA: llama a \`sub_agent_working({ id_componente: "${compId}" })\` hasta \`pending === 0\`.${projectScopeInstruction}`
          : `IMPORTANTE — FASE 2.3 (RETROCOMPATIBLE .spec.md): Usa EXCLUSIVAMENTE \`${specFilePath}\` como fuente de verdad, invoca \`sub_agent\` por CADA fichero del diseño (funcionalidad + prueba unitaria) y sincroniza con \`sub_agent_working({ id_componente: "${compId}" })\` hasta \`pending === 0\`.${projectScopeInstruction}`,
      validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
      allowedToolNames: phase2BuildTools.map((t) => t.function.name),
      componentId: compId,
      engramSliceMarkdown: diskSpecSliceParts.join('\n\n'),
      ephemeralTaskPrompt: isCrossComponentRemediation
        ? `Iteración transversal de remediación (Fase 2.3): ${comp.name} (\`${compId}\`)
Especificación en disco: \`${specFilePath}\`
${phase4GateRemedy?.formattedEvidenceMarkdown ? `\n${phase4GateRemedy.formattedEvidenceMarkdown}\n` : ''}
Genera el encargo exacto por fichero e invoca \`sub_agent\` (\`mode: "fix"\`), sincronizando con \`sub_agent_working\` hasta \`pending === 0\`.`
        : `Componente objetivo (Fase 2.3): ${comp.name} (\`${compId}\`)
Especificación en disco: \`${specFilePath}\`
Directorio de código base: \`${baseDir}\` | Directorio de tests base: \`${testDir}\`
Carpeta de especificaciones parciales y logs: \`${partialSpecDirHint}/\`
Despacha \`sub_agent\` por cada fichero y sincroniza con \`sub_agent_working({ id_componente: "${compId}" })\` hasta \`pending === 0\`.`,
    })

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
          `- **Orquestación:** Ejecución de sub-agentes mediante \`[file].partial.spec.json\` y trazas en \`[file].execution.logs.md\`.`,
        thought: `Orquestando sub-agentes para ${comp.name} desde ${specFilePath}...`,
      }),
    })

    implementedFiles = [...(llmBuild.subagentFiles || [])]
    summaryLines.push(...(llmBuild.subagentSummaryLines || []))
    for (const p of llmBuild.subagentPartialSpecPaths || []) partialSpecPaths.add(p)
    for (const l of llmBuild.subagentExecutionLogPaths || []) executionLogPaths.add(l)
    if (llmBuild.subagentTaskSpecsByPath) {
      collectedTaskSpecsByPath = { ...llmBuild.subagentTaskSpecsByPath }
    }
    buildSummaryContent = llmBuild.content
    buildThought = llmBuild.thought
    buildTokenUsage = llmBuild.tokenUsage
    buildUsedFallback = Boolean(llmBuild.usedFallback)
  }

  // Fallback determinista offline (tests sin LLM en vivo): persistir `[file].partial.spec.json` ANTES
  // de escribir cada fichero y `[file].execution.logs.md` DESPUÉS, sin contaminar `<compId>.spec.json`.
  if (implementedFiles.length === 0 && buildUsedFallback) {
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
      const partialPath = buildPhase2FileSpecDocPath(ff.path, 'partial.spec.json', scopedProjectRoot)
      const logPath = buildPhase2FileSpecDocPath(ff.path, 'execution.logs.md', scopedProjectRoot)
      const startedAt = Date.now()
      const partialPayload = {
        schemaVersion: SPEC_SCHEMA_VERSION,
        generatedAt: new Date().toISOString(),
        componentId: compId,
        filePath: ff.path,
        kind,
        mode: useSurgicalFixMode ? 'fix' : 'create',
        responsibility: ff.description || comp.description,
        dependsOnComponents: comp.dependsOn || [],
      }
      try {
        await writeWorkspaceFileDirect(partialPath, JSON.stringify(partialPayload, null, 2))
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

  // En modo remediación quirúrgica (sin clean slate), fusionar los ficheros reparados con los existentes;
  // en construcción limpia o recodificación tras nueva línea base, usar estrictamente los ficheros recién generados.
  const mergedComponentFiles = (() => {
    if (!useSurgicalFixMode || requiresCleanSlateRebuild || !workingComp.files || workingComp.files.length === 0) {
      return implementedFiles.length > 0 ? implementedFiles : workingComp.files
    }
    const merged = workingComp.files.map((f) => ({ ...f }))
    for (const rf of implementedFiles) {
      const idx = merged.findIndex(
        (existing) => existing.path.replace(/\\/g, '/').toLowerCase() === rf.path.replace(/\\/g, '/').toLowerCase(),
      )
      if (idx >= 0) merged[idx] = rf
      else merged.push(rf)
    }
    return merged
  })()

  const componentImplementedOk =
    buildUsedFallback ||
    (implementedFiles.length > 0 && failedJobsCount === 0 && incrementalCheckPassed)
  const finalCompStatus: 'VERIFIED' | 'FAILED' = componentImplementedOk ? 'VERIFIED' : 'FAILED'
  if (!componentImplementedOk && buildCompDebugState.failureReasons.length === 0) {
    if (implementedFiles.length === 0) {
      buildCompDebugState.failureReasons.push('No se materializó ningún fichero en disco (implementedFiles.length === 0).')
    }
    if (failedJobsCount > 0) {
      buildCompDebugState.failureReasons.push(`Persistieron ${failedJobsCount} sub-agente(s) fallidos.`)
    }
    if (!incrementalCheckPassed) {
      buildCompDebugState.failureReasons.push('La verificación incremental (checkCommand) no pasó.')
    }
  }
  buildCompDebugState.finishedAt = new Date().toISOString()
  buildCompDebugState.verdict = finalCompStatus
  buildCompDebugState.verdictBreakdown = {
    buildUsedFallback,
    implementedFilesCount: implementedFiles.length,
    failedJobsCount,
    incrementalCheckPassed,
  }
  await appendPhase23DebugSection(
    `Cierre — ${finalCompStatus === 'VERIFIED' ? '✅ VERIFIED' : '❌ FAILED'}`,
    [
      `- **Estado asignado:** \`${finalCompStatus}\``,
      `- **Desglose gate Fase 2.3:** \`implementedFiles=${implementedFiles.length}\` · \`failedJobs=${failedJobsCount}\` · \`incrementalCheckPassed=${incrementalCheckPassed}\` · \`fallback=${buildUsedFallback}\``,
      ...(buildCompDebugState.failureReasons.length > 0
        ? [
            `- **Motivos exactos de \`FAILED\`:**`,
            ...buildCompDebugState.failureReasons.map((r) => `  - ${r}`),
          ]
        : ['- Todas las condiciones de construcción de Fase 2.3 se cumplieron.']),
      `- **Snapshot JSON:** \`${buildCompJsonPath}\``,
    ],
  )

  const lastBuildErrorsByFile: Record<string, string[]> = {}
  if (!componentImplementedOk) {
    for (const fj of buildCompDebugState.failedJobs) {
      const targetKey = normalizePosixDir(fj.sourcePath || fj.testPath || '')
      if (!targetKey) continue
      const list = lastBuildErrorsByFile[targetKey] || []
      if (!list.includes(fj.error)) list.push(fj.error)
      lastBuildErrorsByFile[targetKey] = list
    }
    const lastFailedCheck = [...buildCompDebugState.incrementalCheckHistory]
      .reverse()
      .find((entry) => !entry.ok)
    if (lastFailedCheck) {
      for (const [fp, errs] of Object.entries(lastFailedCheck.errorsByFile || {})) {
        const normFp = normalizePosixDir(fp)
        if (!normFp) continue
        const list = lastBuildErrorsByFile[normFp] || []
        for (const e of errs || []) {
          if (e && !list.includes(e)) list.push(e)
        }
        lastBuildErrorsByFile[normFp] = list
      }
    }
  }

  const updatedCompNode: ComponentNode = {
    ...comp,
    status: finalCompStatus,
    lastBuildFailureReasons: componentImplementedOk
      ? undefined
      : buildCompDebugState.failureReasons.slice(0, 12),
    lastBuildErrorsByFile:
      componentImplementedOk || Object.keys(lastBuildErrorsByFile).length === 0
        ? undefined
        : lastBuildErrorsByFile,
    specFilePath,
    fileInventory: finalFileInventory,
    targetPath: primaryImplFile?.path || comp.targetPath || primaryPath,
    targetPaths:
      mergedComponentFiles && mergedComponentFiles.length > 0
        ? Array.from(new Set(mergedComponentFiles.map((f) => f.path)))
        : comp.targetPaths,
    files: mergedComponentFiles,
  }

  // Actualizar el plan de remediación de Fase 5 solo si el componente quedó VERIFIED
  let nextPhase5RemediationPlan = state.phase5RemediationPlan ?? null
  if (isPhase5Remediation && phase5Plan && componentImplementedOk) {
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

  // Extraer determinísticamente (0 LLM, 100% agnóstico) el Digest de Interfaces reales para fases posteriores
  const componentDigest = extractComponentInterfaceDigest({
    component: updatedCompNode,
    approvedDesign: chosenProposalForDigest,
    technicalSpec: effectiveSpecJson || undefined,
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

  // Si Fase 2.3 agotó sus rondas locales sin converger: PAUSA HITL DE FASE 2.3.
  // El diseño cerrado de Fase 2.1/2.2 es INMUTABLE aquí y JAMÁS escala a Fase 5.
  const pendingBuildHitl: PendingPhase2BuildHitl | null = componentImplementedOk
    ? null
    : {
        componentId: compId,
        componentName: comp.name,
        specFilePath,
        attemptsUsed: Math.max(1, buildCompDebugState.incrementalCheckHistory.length || 1),
        failedFiles: Object.keys(lastBuildErrorsByFile),
        errorsByFile: lastBuildErrorsByFile,
        failureReasons: buildCompDebugState.failureReasons.slice(0, 12),
        summary: `Fase 2.3 agotó las rondas automáticas de traducción/validación para "${comp.name}" (${compId}) contra el diseño cerrado (${specFilePath}).`,
        createdAt: new Date().toISOString(),
      }

  const buildHitlNotice = pendingBuildHitl
    ? `\n\n> 🛑 **Pausa HITL (Fase 2.3 — Construcción de \`${compId}\`):** Se agotaron las rondas automáticas de auto-resolución. El diseño certificado (\`${specFilePath}\`) permanece inmutable.\n` +
      `> Selecciona una de las 2 opciones en el panel inferior:\n` +
      `> 1. **Corregido manualmente → Revalidar Fase 2.3:** tras editar los ficheros en disco, vuelve a comprobar el componente contra el contrato cerrado.\n` +
      `> 2. **Purgar y Re-implementar componente desde cero:** elimina por completo todos los ficheros generados de \`${compId}\` (*clean slate*) y vuelve a traducirlo íntegro desde \`${specFilePath}\`.`
    : ''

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
    content: `${buildSummaryContent}${subagentSummarySection}${logsSection}${buildHitlNotice}`,
    thought: buildThought,
  }

  await emitSDLCProgress(
    state.sessionId,
    buildMsg,
    pendingBuildHitl
      ? `Fase 2.3 en pausa HITL para ${compId}: agotadas rondas automáticas de construcción`
      : `Construcción de ${compId} completada en Fase 2.3 (${implementedFiles.length} fichero(s))`,
    '2_TECHNICAL_DESIGN_GATE',
    buildTokenUsage,
    pendingBuildHitl ? `${buildPhaseLabel} — HITL` : buildPhaseLabel,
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
          hitlRequired: Boolean(pendingBuildHitl),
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

  const mergedFileTaskSpecsPatch: Record<string, PersistedFileBuildSpec | undefined> = {
    ...cleanSlateFileTaskSpecsPatch,
    ...collectedTaskSpecsByPath,
  }

  return {
    componentsGraph: updatedComponentsGraph,
    ...(isPhase5Remediation ? { phase5RemediationPlan: nextPhase5RemediationPlan } : {}),
    technicalSpecArtifacts: {
      ...(state.technicalSpecArtifacts || {}),
      [compId]: specArtifactRef,
    },
    componentInterfaceDigests: {
      ...cleanSlateDigestsPatch,
      [compId]: componentDigest,
    } as Record<string, ComponentInterfaceDigest>,
    ...(Object.keys(mergedFileTaskSpecsPatch).length > 0
      ? { fileTaskSpecsByPath: mergedFileTaskSpecsPatch as Record<string, PersistedFileBuildSpec> }
      : {}),
    pendingPhase2BuildHitl: pendingBuildHitl,
    phase2BuildHitlResponse: null,
    activeComponentId: pendingBuildHitl ? compId : null,
    activeSkill: 'ComponentTechnical_Designer',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext: nextEphemeral,
    messages: [...state.messages, buildMsg],
  }
}

/**
 * NODO FASE 2.3-HITL: Resolución Humana tras Agotar Rondas de Auto-Resolución en Fase 2.3.
 * El diseño cerrado de Fase 2.1/2.2 es INMUTABLE aquí: solo permite:
 *  1) `revalidate_manual`: el usuario corrigió manualmente los ficheros en disco -> revalida Fase 2.3.
 *  2) `reimplement_clean`: borra todo lo generado del componente (*clean slate*) -> re-traduce completo desde el mismo `.spec.json`.
 */
export async function node_phase2_build_hitl(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const pendingHitl = state.pendingPhase2BuildHitl
  if (!pendingHitl) {
    return {
      pendingPhase2BuildHitl: null,
      phase2BuildHitlResponse: null,
      activeComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  const compId = pendingHitl.componentId
  const comp = state.componentsGraph?.[compId]
  const lastUserMsg =
    messageContentToString([...(state.messages || [])].reverse().find((m) => m.role === 'user')?.content) || ''
  const parsedResponse =
    state.phase2BuildHitlResponse || parsePhase2BuildHitlUserResponse(lastUserMsg, pendingHitl)

  if (!parsedResponse) {
    const waitMsg = {
      role: 'assistant' as const,
      content:
        `### 🛑 Decisión Pendiente — Fase 2.3 Construcción (\`${compId}\`)\n\n` +
        `Para continuar con \`${compId}\` manteniendo el diseño cerrado (\`${pendingHitl.specFilePath}\`), elige una de las 2 opciones:\n` +
        `1. **Corregido manualmente → Revalidar Fase 2.3**\n` +
        `2. **Purgar y Re-implementar componente desde cero (*clean slate*)**`,
    }
    return {
      pendingPhase2BuildHitl: pendingHitl,
      phase2BuildHitlResponse: null,
      activeComponentId: compId,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      messages: [...state.messages, waitMsg],
    }
  }

  const projectCtx = comp ? resolveComponentProjectContext(comp, state) : undefined
  const scopedRoot = projectCtx?.projectRootDir || comp?.projectRootDir || undefined
  const buildDebugMdPath = resolveLocalloopDocPath(
    'doc/fase-2-diseno-tecnico/debug/construccion-fase-2-3.debug.md',
    scopedRoot || undefined,
  )
  const appendHitlTrace = async (heading: string, lines: string[]) => {
    try {
      const prev = (await readWorkspaceFileSafe(buildDebugMdPath)).trim()
      const block = [`\n\n## [${compId}] ${heading} (${new Date().toISOString()})`, '', ...lines].join('\n')
      await writeWorkspaceFileDirect(buildDebugMdPath, `${prev}${block}\n`)
    } catch {
      // non-blocking
    }
  }

  if (parsedResponse.decision === 'revalidate_manual') {
    await appendHitlTrace('Decisión HITL Fase 2.3 — Revalidación Manual en Disco', [
      `- **Decisión:** \`revalidate_manual\``,
      ...(parsedResponse.implementationNotes ? [`- **Notas:** ${parsedResponse.implementationNotes}`] : []),
    ])
    const ackMsg = {
      role: 'assistant' as const,
      content: `### 🔁 Fase 2.3 HITL — Revalidando \`${compId}\` desde disco\n\nSe comprobarán los ficheros corregidos manualmente contra \`checkCommand\` y el contrato cerrado \`${pendingHitl.specFilePath}\`.`,
    }
    await emitSDLCProgress(
      state.sessionId,
      ackMsg,
      `Revalidando corrección manual de ${compId} en Fase 2.3...`,
      '2_TECHNICAL_DESIGN_GATE',
    )
    return {
      componentsGraph: comp
        ? { ...state.componentsGraph, [compId]: { ...comp, status: 'IN_BUILD' } }
        : state.componentsGraph,
      pendingPhase2BuildHitl: null,
      phase2BuildHitlResponse: null,
      activeComponentId: compId,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      phaseEphemeralContext: {
        phase2BuildManualRevalidate: {
          componentId: compId,
          implementationNotes: parsedResponse.implementationNotes,
        },
      },
      messages: [...state.messages, ackMsg],
    }
  }

  // decision === 'reimplement_clean': purgar todo lo generado del componente antes de recodificar desde cero
  let purgeDeletedPaths: string[] = []
  let fileTaskSpecsPatch: Record<string, PersistedFileBuildSpec | undefined> = {}
  let digestsPatch: Record<string, ComponentInterfaceDigest | undefined> = {}
  let cleanedComp: ComponentNode | undefined = comp
  let cleanedArtifactRef: TechnicalSpecArtifactRef | undefined

  if (comp) {
    const purgeRes = await purgeComponentGeneratedArtifacts({
      componentId: compId,
      state,
      reason: 'Decisión HITL Fase 2.3: purgar y re-implementar componente desde cero contra el diseño cerrado',
    })
    purgeDeletedPaths = purgeRes.deletedPaths
    fileTaskSpecsPatch = purgeRes.fileTaskSpecsPatch
    digestsPatch = purgeRes.digestsPatch
    cleanedComp = { ...purgeRes.cleanedComponent, status: 'IN_BUILD' }
    cleanedArtifactRef = purgeRes.cleanedArtifactRef
  }

  await appendHitlTrace('Decisión HITL Fase 2.3 — Clean Slate & Re-implementación desde Cero', [
    `- **Decisión:** \`reimplement_clean\``,
    `- **Ficheros purgados en disco (${purgeDeletedPaths.length}):** ${purgeDeletedPaths.length > 0 ? purgeDeletedPaths.map((p) => `\`${p}\``).join(', ') : 'ninguno'}`,
    ...(parsedResponse.implementationNotes ? [`- **Notas de implementación:** ${parsedResponse.implementationNotes}`] : []),
  ])

  const cleanAckMsg = {
    role: 'assistant' as const,
    content:
      `### 🧹 Fase 2.3 HITL — Clean Slate y Re-implementación de \`${compId}\`\n\n` +
      `- **Ficheros eliminados antes de empezar:** ${purgeDeletedPaths.length}\n` +
      `- **Contrato inmutable:** \`${pendingHitl.specFilePath}\`\n\n` +
      `Relanzando la traducción completa de \`${compId}\` en perfil \`coding\` desde cero...`,
  }
  await emitSDLCProgress(
    state.sessionId,
    cleanAckMsg,
    `Clean slate (${purgeDeletedPaths.length} fichero(s)) y re-implementación de ${compId} en Fase 2.3...`,
    '2_TECHNICAL_DESIGN_GATE',
  )

  return {
    componentsGraph: cleanedComp
      ? { ...state.componentsGraph, [compId]: cleanedComp }
      : state.componentsGraph,
    ...(cleanedArtifactRef
      ? {
          technicalSpecArtifacts: {
            ...(state.technicalSpecArtifacts || {}),
            [compId]: cleanedArtifactRef,
          },
        }
      : {}),
    ...(Object.keys(fileTaskSpecsPatch).length > 0
      ? { fileTaskSpecsByPath: fileTaskSpecsPatch as Record<string, PersistedFileBuildSpec> }
      : {}),
    ...(Object.keys(digestsPatch).length > 0
      ? { componentInterfaceDigests: digestsPatch as Record<string, ComponentInterfaceDigest> }
      : {}),
    pendingPhase2BuildHitl: null,
    phase2BuildHitlResponse: null,
    activeComponentId: compId,
    activeSkill: 'ComponentTechnical_Designer',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext: {
      phase2BuildCleanReimplement: {
        componentId: compId,
        implementationNotes: parsedResponse.implementationNotes,
        deletedPaths: purgeDeletedPaths,
      },
    },
    messages: [...state.messages, cleanAckMsg],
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
  if (response.decision === 'revalidate') {
    return {
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
      activeComponentId: compId,
      activeSkill: 'EnterpriseArch_Gatekeeper',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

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
