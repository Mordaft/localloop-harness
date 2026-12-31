import { z } from 'zod'
import { trace } from '../../../diagnostics'
import { FsWriteMode } from '../../../enums'
import { executeFileSystemTool } from '../../../fs/fs-tools'
import {
  getActiveWorkspacePath,
  getLastWorkspaceWriteTarget,
  readWorkspaceFile,
  sanitizeWorkspacePath,
  writeWorkspaceFileDirect,
} from '../../../fs/workspace-fs'
import {
  getConcurrencyGateForProfile,
  safeParseJsonObject,
  streamChatCompletion,
  type ChatMessage,
  type OpenAiToolSpec,
} from '../../../llm/llm-client'
import { resolveEffectiveLlmConfig, type LlmModelProfile } from '../../../llm/llm-config'
import { hashCodeSlice } from '../../../memory/engram-memory'
import { getSessionCallbacks } from '../../agent-graph'
import {
  extractAgnosticDeclarationOutline,
  extractComponentInterfaceDigest,
} from '../../context/interface-digest-extractor'
import type { LearnedGuardrail, ProjectCodingRulesProfile } from '../../context/types'
import type { GeneratedComponentFile } from '../../sdlc-state'
import type {
  ResolvedConsumedContract,
  SpecBusinessConstant,
  SpecExport,
  SpecFileKind,
  SpecSharedConvention,
  SpecUiComponent,
} from '../contracts/technical-spec-schema'
import {
  extractCleanSourceCode,
  isValidSourceCodeForPath,
  stripLeakedModelControlTokens,
} from '../../../sandbox/code-runner'
import { evaluateFileWritePolicy, resolveLocalloopDocPath } from '../guardrails/role-policy'
import {
  hasExplicitFileExtension,
  isTestFilePath,
  normalizePosixDir,
  scopePathToProjectRoot,
  toProjectRelativePath,
} from '../project-paths'

export const SUB_AGENT_TOOL_NAME = 'sub_agent'
export const SUB_AGENT_WORKING_TOOL_NAME = 'sub_agent_working'

/** Timeout por defecto (30s) para la espera bloqueante de `sub_agent_working`. */
export const DEFAULT_SUB_AGENT_WORKING_TIMEOUT_MS = 30_000

export type SubagentWorkMode = 'create' | 'fix'

export interface SubagentImportSpec {
  from: string
  symbols: string[]
  type_only?: boolean
}

export interface SubagentFileTaskInput {
  id_componente: string
  mode?: SubagentWorkMode
  /** Tipo contractual del fichero en `.spec.json` (`types`, `source`, `barrel`, `entrypoint`, `test`, `asset`). */
  file_kind?: SpecFileKind
  ruta_codigo?: string
  ruta_test?: string
  depends_on_files?: string[]
  importaciones?: string | SubagentImportSpec[]
  interfaces_exportadas?: string | string[]
  metodos_publicos?: string | string[]
  interfaces_consumidas?: string | string[]
  /** Contratos estructurados a exportar (con `fields`/`methods`/`isMarker`/semántica v2.0) para auditoría post-subagente. */
  exports_to_define?: SpecExport[]
  /** Contratos estructurados consumidos (con `fields`/`methods`) procedentes de `.partial.spec.json`. */
  consumed_contracts?: ResolvedConsumedContract[]
  /** Constantes y límites de negocio del fichero compartidos con pruebas unitarias. */
  business_constants?: SpecBusinessConstant[]
  /** Convenciones y valores canónicos compartidos del componente y sus proveedores directos. */
  shared_conventions?: SpecSharedConvention[]
  /** Símbolos objetivo exactos declarados en `testCases[].targetSymbol` para auditoría determinista de cobertura. */
  test_target_symbols?: string[]
  /** Especificaciones UI (ViewModel, bindings y selectores de test) asociadas a este fichero. */
  ui_specs?: SpecUiComponent[]
  /** Escenarios clave del test emparejado inyectados también en ficheros `source` para alinear casos borde y errores. */
  expected_test_scenarios?: string[]
  /** Lista cerrada de paquetes externos permitidos (estrictamente Fase 1.5). */
  allowed_external_packages?: string[]
  responsabilidad_e_invariantes?: string
  casos_prueba_clave?: string[]
  partial_spec_path?: string
  errores_a_corregir?: string
  instrucciones_reparacion?: string
  limitaciones_lenguaje?: string
  lecciones_aprendidas?: string
  restricciones_especificas?: string
}

export interface SubagentEnrichmentContext {
  sessionId?: number
  defaultComponentId?: string
  projectRootDir?: string
  /** Directorio base de código fuente del componente/proyecto (ej. "personal-workboard/src"). */
  sourceDir?: string
  /** Directorio base de pruebas unitarias del componente/proyecto (ej. "personal-workboard/tests"). */
  testDir?: string
  /** Raíces conocidas de otros proyectos en soluciones multi-proyecto para no duplicar prefijos. */
  knownProjectRoots?: string[]
  projectId?: string
  codingRules?: ProjectCodingRulesProfile
  /** Lista cerrada de paquetes externos permitidos de Fase 1.5 (manifiesto real instalado). */
  allowedExternalPackages?: string[]
  learnedGuardrails?: LearnedGuardrail[]
  defaultMode?: SubagentWorkMode
  /** Especificaciones originales por fichero guardadas en Fase 2 para hidratar automáticamente tareas en `mode: 'fix'`. */
  persistedFileTaskSpecs?: Record<string, SubagentFileTaskInput>
  /** Ficheros actuales del proyecto para detectar símbolos consumidos por otros módulos (guardrail anti-borrado en `mode: 'fix'`). */
  projectFiles?: GeneratedComponentFile[]
  /** Timeout parametrizable para `sub_agent_working` (por defecto 30_000 ms). */
  workingTimeoutMs?: number
  signal?: AbortSignal
  /** Callback breve con una única línea de estado para trazas/UI sin volcar código. */
  onStatusLine?: (line: string, job: SubagentJobRecord) => void
}

export interface SubagentJobRecord {
  jobId: string
  componentId: string
  mode: SubagentWorkMode
  sourcePath?: string
  testPath?: string
  dependsOnFiles: string[]
  status: 'queued' | 'running' | 'completed' | 'failed'
  writtenFiles: GeneratedComponentFile[]
  exportedSymbols: string[]
  partialSpecPaths: string[]
  executionLogPaths: string[]
  softAuditWarnings?: string[]
  summaryLine: string
  error?: string
  startedAt: number
  finishedAt?: number
  promise: Promise<void>
}

export interface SubagentWorkingSnapshot {
  componentId: string
  pending: number
  running: number
  queued: number
  completedCount: number
  failedCount: number
  timedOut: boolean
  completedFiles: Array<{
    path: string
    kind: 'source' | 'test'
    exportedSymbols?: string[]
  }>
  failedJobs: Array<{
    jobId: string
    sourcePath?: string
    testPath?: string
    error: string
  }>
  summaryLines: string[]
  message: string
}

export type SubagentCustomLlmRunner = (params: {
  jobId: string
  task: SubagentFileTaskInput
  systemPrompt: string
  userPrompt: string
  enrichment: SubagentEnrichmentContext
}) => Promise<{
  content?: string
  sourceCode?: string
  testCode?: string
  promptTokens?: number
  completionTokens?: number
}>

export interface ResolvedDependencyContext {
  path: string
  exports: string[]
  content?: string
}

export interface StaticSubagentValidationResult {
  ok: boolean
  issues: string[]
}

export const AUDIT_GENERATED_FILE_CONTRACT_TOOL_NAME = 'audit_generated_file_contract'

export const SubagentContractAuditResultSchema = z.object({
  verdict: z.enum(['PASS', 'FAIL']),
  missingOrDriftedExports: z
    .array(
      z.object({
        symbolName: z.string().trim().min(1),
        missingFields: z.array(z.string().trim().min(1)).default([]),
        missingMethods: z.array(z.string().trim().min(1)).default([]),
        reason: z.string().trim().min(1),
      }),
    )
    .default([]),
  invalidInternalImports: z
    .array(
      z.object({
        importRef: z.string().trim().min(1),
        missingSymbols: z.array(z.string().trim().min(1)).default([]),
        reason: z.string().trim().min(1),
      }),
    )
    .default([]),
  disallowedExternalPackages: z
    .array(
      z.object({
        packageName: z.string().trim().min(1),
        reason: z.string().trim().min(1),
      }),
    )
    .default([]),
  missingValidationsOrFailureModes: z
    .array(
      z.object({
        targetMethod: z.string().trim().min(1),
        missingCheckOrFailureMode: z.string().trim().min(1),
        reason: z.string().trim().min(1),
      }),
    )
    .default([]),
  summary: z.string().trim().optional(),
})

export type SubagentContractAuditResult = z.infer<typeof SubagentContractAuditResultSchema> & {
  issues: string[]
  auditedBy: 'llm' | 'deterministic' | 'custom_override' | 'skipped'
  modelProfile?: LlmModelProfile
}

export type SubagentContractAuditorOverride = (params: {
  filePath: string
  fileKind: SpecFileKind
  mode: SubagentWorkMode
  content: string
  exportsToDefine: SpecExport[]
  consumedContracts: ResolvedConsumedContract[]
  resolvedDependencies: ResolvedDependencyContext[]
  allowedExternalPackages?: string[]
  modelProfile: LlmModelProfile
}) => Promise<z.input<typeof SubagentContractAuditResultSchema> | null> | z.input<typeof SubagentContractAuditResultSchema> | null

const AUDIT_GENERATED_FILE_CONTRACT_TOOL_SPEC: OpenAiToolSpec = {
  type: 'function',
  function: {
    name: AUDIT_GENERATED_FILE_CONTRACT_TOOL_NAME,
    description:
      'Emite el veredicto estructurado de conformidad contractual (100% agnóstico a lenguaje) de un fichero generado frente a su `.partial.spec.json`, sus dependencias reales y `allowedExternalPackages` de Fase 1.5.',
    parameters: {
      type: 'object',
      properties: {
        verdict: {
          type: 'string',
          enum: ['PASS', 'FAIL'],
          description: 'PASS solo si se cumplen todos los exports/miembros, imports internos y paquetes externos permitidos.',
        },
        missingOrDriftedExports: {
          type: 'array',
          description: 'Símbolos de exportsToDefine ausentes, renombrados o cuyos fields/methods obligatorios no coinciden.',
          items: {
            type: 'object',
            properties: {
              symbolName: { type: 'string' },
              missingFields: { type: 'array', items: { type: 'string' } },
              missingMethods: { type: 'array', items: { type: 'string' } },
              reason: { type: 'string' },
            },
            required: ['symbolName', 'reason'],
          },
        },
        invalidInternalImports: {
          type: 'array',
          description: 'Imports internos hacia rutas inexistentes o símbolos no expuestos por la dependencia real.',
          items: {
            type: 'object',
            properties: {
              importRef: { type: 'string' },
              missingSymbols: { type: 'array', items: { type: 'string' } },
              reason: { type: 'string' },
            },
            required: ['importRef', 'reason'],
          },
        },
        disallowedExternalPackages: {
          type: 'array',
          description: 'Paquetes de terceros importados que NO figuran en allowedExternalPackages (no marcar stdlib/builtin del lenguaje).',
          items: {
            type: 'object',
            properties: {
              packageName: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['packageName', 'reason'],
          },
        },
        missingValidationsOrFailureModes: {
          type: 'array',
          description: 'Validaciones o failureModes obligatorios declarados en exportsToDefine (methods[] o functionBehavior) que fueron omitidos o cuyo mecanismo de error (throw/return_result/return_null/etc.) no coincide en el fichero source.',
          items: {
            type: 'object',
            properties: {
              targetMethod: { type: 'string' },
              missingCheckOrFailureMode: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['targetMethod', 'missingCheckOrFailureMode', 'reason'],
          },
        },
        summary: { type: 'string' },
      },
      required: [
        'verdict',
        'missingOrDriftedExports',
        'invalidInternalImports',
        'disallowedExternalPackages',
        'missingValidationsOrFailureModes',
      ],
    },
  },
}

let customSubagentRunner: SubagentCustomLlmRunner | null = null
let customContractAuditor: SubagentContractAuditorOverride | null = null
let globalWorkingTimeoutMsOverride: number | null = null

export function setSubagentRunnerOverride(runner: SubagentCustomLlmRunner | null): void {
  customSubagentRunner = runner
}

export function hasSubagentRunnerOverride(): boolean {
  return customSubagentRunner !== null
}

export function setSubagentContractAuditorOverride(
  auditor: SubagentContractAuditorOverride | null,
): void {
  customContractAuditor = auditor
}

export function hasSubagentContractAuditorOverride(): boolean {
  return customContractAuditor !== null
}

/**
 * Clasifica los hallazgos de `SubagentContractAuditResult` en:
 * - `hardIssues`: incumplimientos contractuales objetivos que SIEMPRE bloquean la escritura a disco
 *   (símbolos/miembros exportados faltantes o paquetes externos no permitidos).
 * - `softIssues`: hallazgos semánticos residuales del auditor LLM (Criterio #4 `missingValidationsOrFailureModes`
 *   o discrepancias finas de `invalidInternalImports` que no violaron el validador estático determinista).
 *   Disparan `self_repair`, pero si persisten tras agotar los reintentos y el código pasó todas las
 *   comprobaciones estáticas deterministas, permiten persistir a disco con avisos para que la verificación
 *   real (`checkCommand` + `testCommand`) confirme o repare sin matar dependientes en cascada.
 */
export function classifyContractAuditFailures(
  contractAudit: SubagentContractAuditResult,
): { hardIssues: string[]; softIssues: string[] } {
  const hardIssues: string[] = []
  const softIssues: string[] = []

  for (const exp of contractAudit.missingOrDriftedExports || []) {
    const details: string[] = []
    if (exp.missingFields.length > 0) details.push(`fields faltantes: [${exp.missingFields.join(', ')}]`)
    if (exp.missingMethods.length > 0) details.push(`methods faltantes: [${exp.missingMethods.join(', ')}]`)
    hardIssues.push(
      `Contrato exportado incumplido ("${exp.symbolName}"): ${exp.reason}${details.length > 0 ? ` (${details.join('; ')})` : ''}`,
    )
  }
  for (const pkg of contractAudit.disallowedExternalPackages || []) {
    hardIssues.push(`Paquete externo no permitido ("${pkg.packageName}"): ${pkg.reason}`)
  }
  for (const imp of contractAudit.invalidInternalImports || []) {
    softIssues.push(
      `Import interno inválido ("${imp.importRef}"): ${imp.reason}${imp.missingSymbols.length > 0 ? ` [símbolos: ${imp.missingSymbols.join(', ')}]` : ''}`,
    )
  }
  for (const vm of contractAudit.missingValidationsOrFailureModes || []) {
    softIssues.push(
      `Validación/error contractual ausente en "${vm.targetMethod}" ("${vm.missingCheckOrFailureMode}"): ${vm.reason}`,
    )
  }
  if (contractAudit.verdict === 'FAIL' && hardIssues.length === 0 && softIssues.length === 0) {
    softIssues.push(...(contractAudit.issues || []))
  }

  return { hardIssues, softIssues }
}

function finalizeContractAuditResult(
  parsed: z.infer<typeof SubagentContractAuditResultSchema>,
  auditedBy: SubagentContractAuditResult['auditedBy'],
  modelProfile?: LlmModelProfile,
  fileKind?: SpecFileKind,
): SubagentContractAuditResult {
  const issues: string[] = []
  for (const exp of parsed.missingOrDriftedExports) {
    const details: string[] = []
    if (exp.missingFields.length > 0) details.push(`fields faltantes: [${exp.missingFields.join(', ')}]`)
    if (exp.missingMethods.length > 0) details.push(`methods faltantes: [${exp.missingMethods.join(', ')}]`)
    issues.push(
      `Contrato exportado incumplido ("${exp.symbolName}"): ${exp.reason}${details.length > 0 ? ` (${details.join('; ')})` : ''}`,
    )
  }
  for (const imp of parsed.invalidInternalImports) {
    issues.push(
      `Import interno inválido ("${imp.importRef}"): ${imp.reason}${imp.missingSymbols.length > 0 ? ` [símbolos: ${imp.missingSymbols.join(', ')}]` : ''}`,
    )
  }
  for (const pkg of parsed.disallowedExternalPackages) {
    issues.push(`Paquete externo no permitido ("${pkg.packageName}"): ${pkg.reason}`)
  }
  // Criterio #4 (`missingValidationsOrFailureModes`) aplica EXCLUSIVAMENTE a `fileKind === 'source'`.
  // Filtrarlo determinísticamente en código evita falsos positivos sobre ficheros `test`, `types`, `barrel` o `entrypoint`.
  const effectiveMissingValidations =
    fileKind && fileKind !== 'source' ? [] : parsed.missingValidationsOrFailureModes || []
  for (const vm of effectiveMissingValidations) {
    issues.push(
      `Validación/error contractual ausente en "${vm.targetMethod}" ("${vm.missingCheckOrFailureMode}"): ${vm.reason}`,
    )
  }
  const hadOnlyFilteredValidationFindings =
    Boolean(fileKind && fileKind !== 'source') &&
    (parsed.missingValidationsOrFailureModes?.length || 0) > 0 &&
    issues.length === 0
  const effectiveVerdict: 'PASS' | 'FAIL' =
    issues.length > 0 ? 'FAIL' : hadOnlyFilteredValidationFindings ? 'PASS' : parsed.verdict
  if (effectiveVerdict === 'FAIL' && issues.length === 0) {
    issues.push(parsed.summary || 'El auditor contractual marcó el fichero como FAIL.')
  }
  return {
    ...parsed,
    missingValidationsOrFailureModes: effectiveMissingValidations,
    verdict: effectiveVerdict,
    issues,
    auditedBy,
    modelProfile,
  }
}

/**
 * Construye el payload compacto (sin `functionBehavior` ni descripciones verbosas de dependencias)
 * para la auditoría contractual LLM, evitando desbordamientos de contexto en orquestadores y tests.
 */
export function buildCompactContractAuditPayload(params: {
  filePath: string
  fileKind: SpecFileKind
  mode: SubagentWorkMode
  content: string
  exportsToDefine: SpecExport[]
  consumedContracts: ResolvedConsumedContract[]
  resolvedDependencies: ResolvedDependencyContext[]
  allowedExternalPackages?: string[]
}): Record<string, unknown> {
  const {
    filePath,
    fileKind,
    mode,
    content,
    exportsToDefine,
    consumedContracts,
    resolvedDependencies,
    allowedExternalPackages,
  } = params
  const includeBehaviorChecks = fileKind === 'source' || fileKind === 'entrypoint'

  const compactExports = exportsToDefine.map((e) => ({
    name: e.name,
    kind: e.kind,
    ...(e.isMarker ? { isMarker: true } : {}),
    ...(e.fields && e.fields.length > 0
      ? { fields: e.fields.map((f) => `${f.name}${f.required === false ? '?' : ''}: ${f.type}`) }
      : {}),
    ...(e.methods && e.methods.length > 0
      ? {
          methods: e.methods.map((m) => ({
            name: m.name,
            returnType: m.returnType,
            ...(m.async ? { async: true } : {}),
            ...(includeBehaviorChecks && m.validations && m.validations.length > 0
              ? { validations: m.validations }
              : {}),
            ...(includeBehaviorChecks && m.failureModes && m.failureModes.length > 0
              ? {
                  failureModes: m.failureModes.map(
                    (fm) => `${fm.condition} -> ${fm.mechanism}(${fm.errorTypeOrCode})`,
                  ),
                }
              : {}),
          })),
        }
      : {}),
    ...(includeBehaviorChecks &&
    e.functionBehavior?.validations &&
    e.functionBehavior.validations.length > 0
      ? { validations: e.functionBehavior.validations }
      : {}),
    ...(includeBehaviorChecks &&
    e.functionBehavior?.failureModes &&
    e.functionBehavior.failureModes.length > 0
      ? {
          failureModes: e.functionBehavior.failureModes.map(
            (fm) => `${fm.condition} -> ${fm.mechanism}(${fm.errorTypeOrCode})`,
          ),
        }
      : {}),
  }))

  const compactConsumed = consumedContracts.map((c) => ({
    fromPath: c.fromPath,
    relativeImportPath: c.relativeImportPath,
    symbols: c.symbols.map((s) => ({
      name: s.alias ? `${s.name} as ${s.alias}` : s.name,
      ...(s.kind ? { kind: s.kind } : {}),
      ...(s.kind === 'const' || s.kind === 'enum' || (!s.fields?.length && !s.methods?.length)
        ? s.signature
          ? { signature: s.signature }
          : {}
        : {}),
      ...(s.allowedValues && s.allowedValues.length > 0 ? { allowedValues: s.allowedValues } : {}),
      ...(s.fields && s.fields.length > 0
        ? { fields: s.fields.map((f) => `${f.name}${f.required === false ? '?' : ''}: ${f.type}`) }
        : {}),
      ...(s.methods && s.methods.length > 0
        ? {
            methods: s.methods.map(
              (m) =>
                `${m.name}(${(m.params || []).map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ')}): ${m.returnType}`,
            ),
          }
        : {}),
    })),
  }))

  const depsEvidence = resolvedDependencies.slice(0, 12).map((d) => {
    const outline = d.content ? extractAgnosticDeclarationOutline(d.content, 2400) : ''
    return {
      path: d.path,
      relativeImportPath: computeRelativeImportPath(filePath, d.path),
      exportedSymbols: d.exports.slice(0, 120),
      ...(outline ? { declarationOutline: outline } : {}),
    }
  })

  const maxAuditCodeChars = 48_000
  const auditedCode =
    content.length <= maxAuditCodeChars
      ? content
      : `${content.slice(0, maxAuditCodeChars)}\n/* [TRUNCATED FOR AUDIT: ${content.length - maxAuditCodeChars} chars omitted] */`

  return {
    filePath,
    fileKind,
    mode,
    exportsToDefine: compactExports,
    consumedContracts: compactConsumed,
    resolvedDependencies: depsEvidence,
    allowedExternalPackages: Array.isArray(allowedExternalPackages)
      ? allowedExternalPackages
      : null,
    generatedCode: auditedCode,
  }
}

function auditBarrelDeterministically(params: {
  content: string
  exportsToDefine: SpecExport[]
  modelProfile: LlmModelProfile
}): SubagentContractAuditResult {
  const { content, exportsToDefine, modelProfile } = params
  // Detección agnóstica de re-exportación wildcard en líneas no-comentario (sin acoplar a un lenguaje único)
  const hasWildcardReExport = content
    .split(/\r?\n/)
    .some((line) => {
      const trimmed = line.trim()
      if (!trimmed || /^(?:\/\/|\/\*|\*|#|--)/.test(trimmed)) return false
      return /\b(?:export|use|import|reexport)\b/.test(trimmed) && /(?:^|[\s:.,(])\*(?:$|[\s;,)})])/.test(trimmed)
    })

  const missingOrDriftedExports: z.infer<typeof SubagentContractAuditResultSchema>['missingOrDriftedExports'] = []
  if (!hasWildcardReExport) {
    for (const exp of exportsToDefine) {
      const escaped = exp.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const symRe = new RegExp(`\\b${escaped}\\b`)
      if (!symRe.test(content)) {
        missingOrDriftedExports.push({
          symbolName: exp.name,
          missingFields: [],
          missingMethods: [],
          reason: `El barrel no re-exporta el símbolo contractual "${exp.name}".`,
        })
      }
    }
  }

  return finalizeContractAuditResult(
    {
      verdict: missingOrDriftedExports.length === 0 ? 'PASS' : 'FAIL',
      missingOrDriftedExports,
      invalidInternalImports: [],
      disallowedExternalPackages: [],
      missingValidationsOrFailureModes: [],
      summary:
        missingOrDriftedExports.length === 0
          ? 'Auditoría determinista de barrel superada (0 llamadas LLM).'
          : `Faltan ${missingOrDriftedExports.length} símbolo(s) re-exportados en el barrel.`,
    },
    'deterministic',
    modelProfile,
  )
}

/**
 * Capa 2 (100% agnóstica a tecnología, grados de libertad acotados con esquema Zod):
 * Audita un fichero generado por sub-agente (`types`, `source`, `barrel`, `entrypoint`, `test`)
 * en modo `create` o `fix` frente a `exportsToDefine`, `consumedContracts` / código real de
 * dependencias y `allowedExternalPackages` de Fase 1.5.
 * Omite únicamente `fileKind === 'asset'`, y resuelve `fileKind === 'barrel'` determinísticamente (0 LLM).
 */
export async function auditGeneratedFileContractWithLlm(params: {
  jobId: string
  filePath: string
  fileKind: SpecFileKind
  mode: SubagentWorkMode
  content: string
  exportsToDefine: SpecExport[]
  consumedContracts: ResolvedConsumedContract[]
  resolvedDependencies: ResolvedDependencyContext[]
  allowedExternalPackages?: string[]
  modelProfile?: LlmModelProfile
  signal?: AbortSignal
}): Promise<SubagentContractAuditResult> {
  const {
    jobId,
    filePath,
    fileKind,
    mode,
    content,
    exportsToDefine,
    consumedContracts,
    resolvedDependencies,
    allowedExternalPackages,
    modelProfile = 'coding',
    signal,
  } = params

  if (fileKind === 'asset') {
    return {
      verdict: 'PASS',
      missingOrDriftedExports: [],
      invalidInternalImports: [],
      disallowedExternalPackages: [],
      missingValidationsOrFailureModes: [],
      issues: [],
      auditedBy: 'skipped',
      summary: 'Fichero kind="asset" exento de auditoría de símbolos.',
    }
  }

  if (customContractAuditor) {
    const raw = await customContractAuditor({
      filePath,
      fileKind,
      mode,
      content,
      exportsToDefine,
      consumedContracts,
      resolvedDependencies,
      allowedExternalPackages,
      modelProfile,
    })
    if (raw) {
      const parsed = SubagentContractAuditResultSchema.safeParse(raw)
      if (parsed.success) {
        return finalizeContractAuditResult(parsed.data, 'custom_override', modelProfile, fileKind)
      }
    }
    return {
      verdict: 'PASS',
      missingOrDriftedExports: [],
      invalidInternalImports: [],
      disallowedExternalPackages: [],
      missingValidationsOrFailureModes: [],
      issues: [],
      auditedBy: 'skipped',
    }
  }

  // Los ficheros `barrel` son re-exportaciones puras: los imports ya los valida `validateGeneratedSubagentCode`
  // y los símbolos re-exportados se comprueban determinísticamente sin consumir tokens LLM.
  if (fileKind === 'barrel') {
    const barrelRes = auditBarrelDeterministically({
      content,
      exportsToDefine,
      modelProfile,
    })
    trace('subagent.contract_audit.completed', {
      jobId,
      filePath,
      fileKind,
      modelProfile,
      auditedBy: 'deterministic',
      verdict: barrelRes.verdict,
      missingExports: barrelRes.missingOrDriftedExports.length,
    })
    return barrelRes
  }

  // Los ficheros `test` no exportan símbolos y el criterio #4 (`missingValidationsOrFailureModes`)
  // solo aplica a `source`; sus imports internos, paquetes permitidos, `test_target_symbols` y
  // sintaxis ya se validan determinísticamente en `validateGeneratedSubagentCode` (y en ejecución real).
  if (fileKind === 'test') {
    trace('subagent.contract_audit.completed', {
      jobId,
      filePath,
      fileKind,
      modelProfile,
      auditedBy: 'deterministic',
      verdict: 'PASS',
      missingExports: 0,
      invalidImports: 0,
      disallowedPkgs: 0,
    })
    return {
      verdict: 'PASS',
      missingOrDriftedExports: [],
      invalidInternalImports: [],
      disallowedExternalPackages: [],
      missingValidationsOrFailureModes: [],
      issues: [],
      auditedBy: 'deterministic',
      modelProfile,
      summary:
        'Fichero kind="test" validado determinísticamente (imports, paquetes, targetSymbols y sintaxis; exento de auditoría LLM de criterio #4).',
    }
  }

  const hasContractToVerify =
    exportsToDefine.length > 0 ||
    consumedContracts.length > 0 ||
    resolvedDependencies.length > 0 ||
    Array.isArray(allowedExternalPackages)
  if (!hasContractToVerify) {
    return {
      verdict: 'PASS',
      missingOrDriftedExports: [],
      invalidInternalImports: [],
      disallowedExternalPackages: [],
      missingValidationsOrFailureModes: [],
      issues: [],
      auditedBy: 'skipped',
    }
  }

  const gate = getConcurrencyGateForProfile(modelProfile)
  const auditTimeoutMs = Math.max(60_000, 45_000 + gate.getLimit() * 15_000)

  const systemPrompt =
    'Eres un Auditor Determinista de Contratos de Ficheros (100% agnóstico a lenguaje). ' +
    'NO reescribas código ni hagas recomendaciones de estilo. Evalúa EXCLUSIVAMENTE estos 4 criterios objetivos sobre la evidencia cerrada proporcionada e invoca obligatoriamente la herramienta `audit_generated_file_contract`:\n' +
    '1. `missingOrDriftedExports`: si `exportsToDefine` no está vacío, comprueba que TODOS los símbolos declarados están realmente definidos y expuestos/exportados en el fichero generado. Para símbolos compuestos (`interface`, `class`, `struct`, `trait`, `protocol`, `record`) con `fields[]` o `methods[]` y sin `isMarker: true`, comprueba que cada `field` y `method` declarado existe en su definición (en el lenguaje correspondiente, incluyendo bloques `impl` o métodos con receptor cuando aplique).\n' +
    '2. `invalidInternalImports`: comprueba que TODO import interno del fichero (tanto en código fuente como en pruebas) apunta a un fichero real listado en `consumedContracts` o `resolvedDependencies`, que todos los símbolos importados existen en dicho módulo destino, Y que los métodos, campos, propiedades o claves invocados/accedidos sobre símbolos o tipos importados de `consumedContracts`/`resolvedDependencies` existen realmente en su contrato o `declarationOutline` (si el código invoca un método o propiedad inexistente en un colaborador o tipo importado, repórtalo aquí indicando el símbolo/miembro inexistente en `missingSymbols`, ej. `StorageChangeHub.publish`).\n' +
    '3. `disallowedExternalPackages`: si se proporciona `allowedExternalPackages`, comprueba que TODO paquete de terceros importado figura en dicha lista (los módulos de la biblioteca estándar / `stdlib` / `builtin` del lenguaje SIEMPRE están permitidos y NO deben marcarse como prohibidos).\n' +
    '4. `missingValidationsOrFailureModes`: si `fileKind === "source"` y `exportsToDefine` declara `validations[]` o `failureModes[]` en métodos o `functionBehavior`, comprueba que cada validación obligatoria está implementada y que el mecanismo de fallo (`throw`, `return_result`, `return_null`, `http_status`, `ui_error_state`) coincide con el contrato. PRECEDENCIA DEL CONTRATO REAL DE DEPENDENCIAS: si la prosa de `validations[]` o `failureModes[]` menciona un nombre aproximado o divergente de constante, propiedad o clave (p. ej. distinta capitalización o alias) frente al símbolo real definido en `resolvedDependencies` o `consumedContracts`, el código real de `resolvedDependencies` tiene prioridad absoluta; NO marques `FAIL` si la validación semántica equivalente está implementada usando el identificador real existente en la dependencia.\n' +
    'Regla estricta: no inventes defectos ni reportes estilo/comentarios. Si los 4 criterios pasan, devuelve `verdict: "PASS"` con arrays vacíos.'

  const compactAuditPayload = buildCompactContractAuditPayload({
    filePath,
    fileKind,
    mode,
    content,
    exportsToDefine,
    consumedContracts,
    resolvedDependencies,
    allowedExternalPackages,
  })
  const userPrompt = JSON.stringify(compactAuditPayload)

  try {
    const res = await streamChatCompletion({
      scopeId: `subagent_audit_${jobId}_${modelProfile}_${Date.now().toString(36)}`,
      modelProfile,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      tools: [AUDIT_GENERATED_FILE_CONTRACT_TOOL_SPEC],
      concurrencyGate: gate,
      requestTimeoutMs: auditTimeoutMs,
      signal,
    })

    const auditCall = res.toolCalls.find(
      (tc) => tc.name === AUDIT_GENERATED_FILE_CONTRACT_TOOL_NAME,
    )
    const rawCandidate = auditCall
      ? auditCall.args
      : safeParseJsonObject(res.contentBuffer || '')
    const parsed = SubagentContractAuditResultSchema.safeParse(rawCandidate)
    if (parsed.success) {
      trace('subagent.contract_audit.completed', {
        jobId,
        filePath,
        fileKind,
        modelProfile,
        verdict: parsed.data.verdict,
        missingExports: parsed.data.missingOrDriftedExports.length,
        invalidImports: parsed.data.invalidInternalImports.length,
        disallowedPkgs: parsed.data.disallowedExternalPackages.length,
      })
      return finalizeContractAuditResult(parsed.data, 'llm', modelProfile, fileKind)
    }
  } catch (auditErr) {
    trace('subagent.contract_audit.error', {
      jobId,
      filePath,
      fileKind,
      modelProfile,
      error: auditErr instanceof Error ? auditErr.message : String(auditErr),
    })
  }

  return {
    verdict: 'PASS',
    missingOrDriftedExports: [],
    invalidInternalImports: [],
    disallowedExternalPackages: [],
    missingValidationsOrFailureModes: [],
    issues: [],
    auditedBy: 'skipped',
  }
}

export function setSubagentWorkingTimeoutOverride(timeoutMs: number | null): void {
  globalWorkingTimeoutMsOverride =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.floor(timeoutMs)
      : null
}

export function getEffectiveSubagentWorkingTimeoutMs(explicitMs?: number): number {
  if (typeof explicitMs === 'number' && Number.isFinite(explicitMs) && explicitMs > 0) {
    return Math.floor(explicitMs)
  }
  if (globalWorkingTimeoutMsOverride !== null) {
    return globalWorkingTimeoutMsOverride
  }
  return DEFAULT_SUB_AGENT_WORKING_TIMEOUT_MS
}

/**
 * Especificaciones OpenAI-compatible de las herramientas `sub_agent` y `sub_agent_working`.
 * Se evita `oneOf` en JSON Schema para maximizar la compatibilidad con runtimes locales
 * (LM Studio / llama.cpp / Ollama / vLLM); el worker sigue aceptando string o arrays en runtime.
 */
export function getSubAgentToolSpecs(): OpenAiToolSpec[] {
  return [
    {
      type: 'function',
      function: {
        name: SUB_AGENT_TOOL_NAME,
        description:
          'Despacha de forma ASÍNCRONA un sub-agente ligero de codificación para construir (Fase 2) o corregir (Fase 5) un fichero de código y/o su fichero de prueba unitaria. Debes invocarla obligatoriamente por cada fichero necesario (puedes lanzar varias llamadas en paralelo en el mismo turno). Cuando indicas `ruta_codigo` y `ruta_test`, el harness genera y valida primero el código fuente y después el test inyectando el código real persistido. Además inyecta automáticamente las reglas [S5], lecciones aprendidas, código real de `depends_on_files` y, en modo fix, el contenido actual del fichero.',
        parameters: {
          type: 'object',
          properties: {
            id_componente: {
              type: 'string',
              description: 'Identificador exacto del componente (ej. "PersonalWorkboard.DomainCore").',
            },
            mode: {
              type: 'string',
              enum: ['create', 'fix'],
              description:
                'Modo de trabajo: "create" para construir desde diseño (Fase 2) o "fix" para corregir errores concretos sobre ficheros existentes (Fase 5).',
            },
            ruta_codigo: {
              type: 'string',
              description:
                'Ruta relativa del fichero de código fuente con extensión explícita (ej. "personal-workboard/src/domain-core/shared/ids.ts"). Opcional solo si se crea/corrige únicamente un fichero de test.',
            },
            ruta_test: {
              type: 'string',
              description:
                'Ruta relativa del fichero de pruebas unitarias con extensión explícita (ej. "personal-workboard/tests/domain-core/shared/ids.test.ts"). Opcional para ficheros barrel o de tipos puros.',
            },
            depends_on_files: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Lista opcional de rutas relativas de otros ficheros (del mismo componente o ya existentes en disco) que deben completarse antes para inyectar su código/contratos reales.',
            },
            importaciones: {
              type: 'string',
              description:
                'Interfaces, tipos o módulos a importar (texto estructurado, ej. "import type { Foo } from \'./foo.ts\'").',
            },
            interfaces_exportadas: {
              type: 'string',
              description: 'Interfaces, tipos y constantes que debe exportar este fichero (firmas exactas).',
            },
            metodos_publicos: {
              type: 'string',
              description: 'Funciones, clases o métodos públicos que debe implementar (con firmas exactas).',
            },
            interfaces_consumidas: {
              type: 'string',
              description:
                'Interfaces, tipos, contratos y métodos públicos de otros ficheros/componentes/servicios que este fichero consume para implementar su funcionalidad.',
            },
            responsabilidad_e_invariantes: {
              type: 'string',
              description:
                'Lógica de negocio, invariantes, validaciones, manejo de errores y comportamiento esperado del fichero.',
            },
            casos_prueba_clave: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Escenarios clave y casos borde obligatorios que debe cubrir la prueba unitaria (cobertura >85%).',
            },
            errores_a_corregir: {
              type: 'string',
              description:
                'Solo en modo "fix" (Fase 5): errores exactos de compilación o pruebas unitarias reportados por Fase 3 para este fichero.',
            },
            instrucciones_reparacion: {
              type: 'string',
              description:
                'Solo en modo "fix" (Fase 5): instrucciones quirúrgicas exactas de qué cambiar en el fichero para resolver los errores.',
            },
            limitaciones_lenguaje: {
              type: 'string',
              description:
                'Opcional. Restricciones adicionales de lenguaje/compilador específicas de este fichero (el harness ya añade automáticamente las de Fase 1.5).',
            },
            lecciones_aprendidas: {
              type: 'string',
              description:
                'Opcional. Lecciones adicionales específicas para este fichero (el harness ya añade automáticamente las guardrails aprendidas).',
            },
            restricciones_especificas: {
              type: 'string',
              description: 'Opcional. Reglas particulares del fichero (ej. pureza estricta sin imports de DOM/red).',
            },
          },
          required: ['id_componente'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: SUB_AGENT_WORKING_TOOL_NAME,
        description:
          'Sincroniza y consulta cuántos sub-agentes siguen trabajando para un componente. Espera de forma bloqueante hasta que terminen (pending === 0) o hasta cumplir el timeout (30s), devolviendo cuántos quedan pendientes y el inventario de ficheros generados o fallidos para verificar completitud frente al diseño.',
        parameters: {
          type: 'object',
          properties: {
            id_componente: {
              type: 'string',
              description: 'Identificador del componente (o "__all__" / "phase5_rca" en Fase 5).',
            },
          },
          required: ['id_componente'],
        },
      },
    },
  ]
}

/**
 * Construye la ruta canónica bajo `.localloop/[proyecto/]doc/fase-2-diseno-tecnico/` para
 * especificaciones parciales (`[file].partial.spec.md`), especificaciones de corrección (`[file].fix.spec.md`)
 * y logs de ejecución de sub-agentes (`[file].execution.logs.md`).
 */
export function buildPhase2FileSpecDocPath(
  filePath: string,
  suffix: 'partial.spec.json' | 'fix.spec.json' | 'partial.spec.md' | 'fix.spec.md' | 'execution.logs.md',
  projectRootDir?: string,
): string {
  const cleanFile = normalizePosixDir(filePath)
  const rel = projectRootDir ? toProjectRelativePath(cleanFile, projectRootDir) : cleanFile
  const safeRel = normalizePosixDir(rel || cleanFile || 'unknown-file').replace(/^\/+/, '')
  return resolveLocalloopDocPath(`doc/fase-2-diseno-tecnico/${safeRel}.${suffix}`, projectRootDir)
}

/**
 * Renderiza el fichero `[file].partial.spec.md` con el encargo exacto para el sub-agente
 * (funcionalidad a implementar, interfaz a definir con datos y métodos públicos, e interfaces que consume).
 * Nunca incluye trazas ni interacción de ejecución con sub-agentes.
 */
export function renderPartialFileSpecMarkdown(params: {
  filePath: string
  kind: 'source' | 'test'
  task: SubagentFileTaskInput
  mode: SubagentWorkMode
  sourcePath?: string
  resolvedDependencies?: ResolvedDependencyContext[]
}): string {
  const { filePath, kind, task, mode, sourcePath, resolvedDependencies = [] } = params
  const exportedText = formatStringOrList(task.interfaces_exportadas)
  const methodsText = formatStringOrList(task.metodos_publicos)
  const consumedText = formatStringOrList(task.interfaces_consumidas)
  const importsText = formatImportsField(task.importaciones)
  const testCases: string[] = Array.isArray(task.casos_prueba_clave)
    ? task.casos_prueba_clave.map((c) => String(c || '').trim()).filter(Boolean)
    : typeof (task.casos_prueba_clave as unknown) === 'string'
      ? String(task.casos_prueba_clave)
          .split(/\r?\n/)
          .map((l) => l.replace(/^\s*[-*•\d.)]+\s*/, '').trim())
          .filter(Boolean)
      : []

  const functionalityBlock =
    kind === 'test'
      ? [
          `Suite de pruebas unitarias para verificar la funcionalidad implementada${sourcePath ? ` en \`${sourcePath}\`` : ''}.`,
          task.responsabilidad_e_invariantes?.trim()
            ? `Comportamiento e invariantes bajo prueba:\n${task.responsabilidad_e_invariantes.trim()}`
            : '',
          testCases.length > 0
            ? `Escenarios y casos de prueba clave obligatorios:\n${testCases.map((c) => `- ${c}`).join('\n')}`
            : '- Cobertura de flujos principales, casos borde y manejo de errores (>85%).',
        ]
          .filter(Boolean)
          .join('\n\n')
      : [
          task.responsabilidad_e_invariantes?.trim() ||
            `Implementar la funcionalidad asignada al fichero \`${filePath}\` del componente \`${task.id_componente}\`.`,
          task.restricciones_especificas?.trim()
            ? `Restricciones específicas:\n${task.restricciones_especificas.trim()}`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n')

  const interfaceToDefineBlock =
    kind === 'test'
      ? [
          `- **Fichero de pruebas:** \`${filePath}\``,
          `- **Estructura de suite:** pruebas unitarias automatizadas independientes y deterministas cubriendo los contratos públicos${sourcePath ? ` de \`${sourcePath}\`` : ''}.`,
          testCases.length > 0
            ? `- **Casos públicos a definir:**\n${testCases.map((c) => `  - ${c}`).join('\n')}`
            : '- **Casos públicos a definir:** flujos nominales, invariantes y validación de errores.',
        ].join('\n')
      : [
          `### Datos, Tipos e Interfaces Exportadas\n${exportedText || '- (Definir los tipos, estructuras de datos y constantes públicas requeridas por el contrato del componente)'}`,
          `### Métodos y Funciones Públicas\n${methodsText || '- (Implementar los métodos/funciones públicas acordes a la especificación técnica del componente)'}`,
        ].join('\n\n')

  const consumedLines: string[] = []
  if (consumedText) {
    consumedLines.push(`### Interfaces y Contratos Consumidos\n${consumedText}`)
  }
  if (kind === 'source' && importsText) {
    consumedLines.push(`### Importaciones Declaradas\n${importsText}`)
  }
  if (kind === 'test' && sourcePath) {
    const relSut = computeRelativeImportPath(filePath, sourcePath)
    consumedLines.push(
      `### Sistema Bajo Prueba (SUT)\n- Fichero objetivo: \`${sourcePath}\` (import relativo: \`${relSut}\`)` +
        (exportedText ? `\n- Tipos/interfaces del SUT: ${exportedText}` : '') +
        (methodsText ? `\n- Métodos públicos del SUT: ${methodsText}` : ''),
    )
  }
  if (resolvedDependencies.length > 0) {
    const depItems = resolvedDependencies.map((d) => {
      const rel = computeRelativeImportPath(filePath, d.path)
      const exps = d.exports.length > 0 ? ` — exports: ${d.exports.join(', ')}` : ''
      return `- \`${d.path}\` (import relativo: \`${rel}\`)${exps}`
    })
    consumedLines.push(`### Dependencias de Ficheros Resueltas\n${depItems.join('\n')}`)
  } else if (task.depends_on_files && task.depends_on_files.length > 0) {
    consumedLines.push(
      `### Dependencias de Ficheros Declaradas\n${task.depends_on_files.map((d) => `- \`${d}\``).join('\n')}`,
    )
  }
  const interfacesConsumedBlock =
    consumedLines.length > 0
      ? consumedLines.join('\n\n')
      : '- Ninguna dependencia interna adicional (módulo autosuficiente / solo librerías estándar del stack).'

  const fixSection =
    mode === 'fix' && (task.errores_a_corregir?.trim() || task.instrucciones_reparacion?.trim())
      ? `\n\n## 4. Correcciones Requeridas (Modo Fix)\n` +
        (task.errores_a_corregir?.trim() ? `### Errores Reportados\n${task.errores_a_corregir.trim()}\n\n` : '') +
        (task.instrucciones_reparacion?.trim()
          ? `### Instrucciones de Reparación\n${task.instrucciones_reparacion.trim()}\n`
          : '')
      : ''

  return (
    `# Especificación Parcial de Fichero — \`${filePath}\`\n\n` +
    `- **Componente:** \`${task.id_componente}\`\n` +
    `- **Tipo de fichero:** \`${kind === 'test' ? 'prueba_unitaria' : 'funcionalidad'}\`\n` +
    `- **Modo de trabajo:** \`${mode}\`\n` +
    `- **Generado:** ${new Date().toISOString()}\n\n` +
    `## 1. Funcionalidad a Implementar\n\n${functionalityBlock}\n\n` +
    `## 2. Interfaz a Definir (Datos y Métodos Públicos)\n\n${interfaceToDefineBlock}\n\n` +
    `## 3. Interfaces Consumidas\n\n${interfacesConsumedBlock}${fixSection}\n`
  )
}

/**
 * Renderiza una entrada de log de ejecución de sub-agente para `[file].execution.logs.md`.
 * Mantiene la trazabilidad de la interacción con el sub-agente fuera de los ficheros `.spec.md`.
 */
export function renderSubagentExecutionLogEntry(params: {
  jobId: string
  componentId: string
  filePath: string
  kind: 'source' | 'test'
  mode: SubagentWorkMode
  partialSpecPath: string
  status: 'completed' | 'failed'
  startedAt: number
  finishedAt: number
  dependsOnFiles: string[]
  exportedSymbols?: string[]
  softAuditWarnings?: string[]
  summaryLine: string
  error?: string
}): string {
  const durationMs = Math.max(0, params.finishedAt - params.startedAt)
  return (
    `## Ejecución \`${params.jobId}\` (${new Date(params.finishedAt).toISOString()})\n\n` +
    `- **Componente:** \`${params.componentId}\`\n` +
    `- **Fichero objetivo:** \`${params.filePath}\` (\`${params.kind === 'test' ? 'prueba_unitaria' : 'funcionalidad'}\`)\n` +
    `- **Modo:** \`${params.mode}\`\n` +
    `- **Estado:** ${params.status === 'completed' ? '✅ COMPLETADO' : '❌ FALLIDO'}\n` +
    `- **Duración:** ${durationMs} ms\n` +
    `- **Especificación parcial utilizada:** \`${params.partialSpecPath}\`\n` +
    `- **Dependencias resueltas:** ${params.dependsOnFiles.length > 0 ? params.dependsOnFiles.map((d) => `\`${d}\``).join(', ') : 'Ninguna'}\n` +
    (params.exportedSymbols && params.exportedSymbols.length > 0
      ? `- **Símbolos exportados extraídos:** ${params.exportedSymbols.map((s) => `\`${s}\``).join(', ')}\n`
      : '') +
    (params.softAuditWarnings && params.softAuditWarnings.length > 0
      ? `- **Avisos residuales de auditoría LLM (persistido para verificación real por compilador/tests):**\n${params.softAuditWarnings.map((w) => `  - ${w}`).join('\n')}\n`
      : '') +
    `- **Resultado:** ${params.summaryLine || (params.status === 'completed' ? 'OK' : 'Error')}\n` +
    (params.error ? `- **Detalle del error:** ${params.error}\n` : '') +
    `\n`
  )
}

export function formatSubagentCompletionLine(params: {
  mode: SubagentWorkMode
  writtenPaths: string[]
  error?: string
  requestedPaths?: string[]
}): string {
  const verb = params.mode === 'fix' ? 'ha corregido' : 'ha generado'
  if (params.error) {
    const targetLabel =
      params.requestedPaths && params.requestedPaths.length > 0
        ? params.requestedPaths.join(' y ')
        : 'los ficheros solicitados'
    return `Sub-agent tool encontró un error en ${targetLabel}: ${params.error}`
  }
  const paths = params.writtenPaths.filter(Boolean)
  if (paths.length === 0) {
    return 'Sub-agent tool finalizó sin ficheros escritos.'
  }
  if (paths.length === 1) {
    return `Sub-agent tool ${verb} el fichero ${paths[0]}`
  }
  const last = paths[paths.length - 1]
  const rest = paths.slice(0, -1).join(', ')
  return `Sub-agent tool ${verb} los ficheros ${rest} y ${last}`
}

const ROOT_LEVEL_SOURCE_PREFIXES = [
  'src/',
  'app/',
  'lib/',
  'pkg/',
  'cmd/',
  'internal/',
  'public/',
  'assets/',
  'pages/',
  'components/',
  'server/',
  'client/',
  'api/',
  'web/',
  'tests/',
  'test/',
  '__tests__/',
  '.localloop/',
]

const ROOT_LEVEL_CONFIG_FILE_RE =
  /^(?:index\.html|package\.json|tsconfig(?:\.[a-z0-9_-]+)?\.json|vite\.config\.[a-z]+|vitest\.config\.[a-z]+|jest\.config\.[a-z]+|pyproject\.toml|requirements\.txt|go\.mod|cargo\.toml|dockerfile|makefile|\.env(?:\.[a-z0-9_-]+)?)$/i

/**
 * Resuelve de forma determinista y sin duplicar prefijos la ruta de un fichero recibido
 * por `sub_agent`, aceptando los tres formatos que puede emitir un LLM:
 * 1) Ruta completa desde la raíz del workspace (`personal-workboard/src/domain/ids.ts`),
 * 2) Ruta relativa a la raíz del proyecto (`src/domain/ids.ts`),
 * 3) Ruta relativa al directorio de código o tests (`domain/ids.ts` o `domain/ids.test.ts`).
 */
export function resolveSubagentTargetPath(
  rawPath: unknown,
  kind: 'source' | 'test',
  enrichment: Pick<SubagentEnrichmentContext, 'projectRootDir' | 'sourceDir' | 'testDir' | 'knownProjectRoots'>,
): string | undefined {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return undefined
  const clean = sanitizeWorkspacePath(rawPath)
  if (!clean) return undefined

  const lower = clean.toLowerCase()
  const normRoot = normalizePosixDir(enrichment.projectRootDir)
  const normSourceDir = normalizePosixDir(enrichment.sourceDir)
  const normTestDir = normalizePosixDir(enrichment.testDir)

  // Si la ruta ya pertenece a una raíz conocida de otro proyecto (solución multi-proyecto), respetarla intacta
  if (enrichment.knownProjectRoots && enrichment.knownProjectRoots.length > 0) {
    for (const kr of enrichment.knownProjectRoots) {
      const cleanKr = normalizePosixDir(kr)
      if (cleanKr && (lower === cleanKr.toLowerCase() || lower.startsWith(`${cleanKr.toLowerCase()}/`))) {
        return clean
      }
    }
  }

  // Si ya empieza por sourceDir o testDir exactos, respetar
  if (normSourceDir && (lower === normSourceDir.toLowerCase() || lower.startsWith(`${normSourceDir.toLowerCase()}/`))) {
    return clean
  }
  if (normTestDir && (lower === normTestDir.toLowerCase() || lower.startsWith(`${normTestDir.toLowerCase()}/`))) {
    return clean
  }

  // Si ya empieza por projectRootDir, comprobar si ya incluye estructura o es fichero de proyecto
  if (normRoot && (lower === normRoot.toLowerCase() || lower.startsWith(`${normRoot.toLowerCase()}/`))) {
    return clean
  }

  const baseDir = kind === 'test' ? normTestDir : normSourceDir
  if (baseDir) {
    const relBase = normalizePosixDir(toProjectRelativePath(baseDir, normRoot))
    if (relBase && (lower === relBase.toLowerCase() || lower.startsWith(`${relBase.toLowerCase()}/`))) {
      return scopePathToProjectRoot(clean, normRoot)
    }

    if (kind === 'source') {
      const hasKnownRootPrefix = ROOT_LEVEL_SOURCE_PREFIXES.some((p) => lower.startsWith(p))
      const isRootConfigFile = !clean.includes('/') && ROOT_LEVEL_CONFIG_FILE_RE.test(clean)
      if (hasKnownRootPrefix || isRootConfigFile) {
        return scopePathToProjectRoot(clean, normRoot)
      }
      return scopePathToProjectRoot(clean, baseDir)
    }

    // kind === 'test'
    const hasTestOrSourceRootPrefix =
      lower.startsWith('tests/') ||
      lower.startsWith('test/') ||
      lower.startsWith('__tests__/') ||
      lower.startsWith('src/')
    if (hasTestOrSourceRootPrefix) {
      return scopePathToProjectRoot(clean, normRoot)
    }
    return scopePathToProjectRoot(clean, baseDir)
  }

  return scopePathToProjectRoot(clean, normRoot)
}

/**
 * Calcula la ruta de importación relativa POSIX desde `fromFile` hacia `toFile`
 * (ej. desde `secure-store/tests/a.test.ts` hacia `secure-store/src/a.ts` -> `../src/a.ts`).
 */
export function computeRelativeImportPath(fromFile: string, toFile: string): string {
  const fromParts = normalizePosixDir(fromFile).split('/').filter(Boolean)
  const toParts = normalizePosixDir(toFile).split('/').filter(Boolean)
  if (fromParts.length === 0 || toParts.length === 0) return toFile

  const fromDir = fromParts.slice(0, -1)
  const toDir = toParts.slice(0, -1)
  const toBase = toParts[toParts.length - 1]

  let common = 0
  while (
    common < fromDir.length &&
    common < toDir.length &&
    fromDir[common].toLowerCase() === toDir[common].toLowerCase()
  ) {
    common++
  }

  const upCount = fromDir.length - common
  const downParts = toDir.slice(common)
  const prefix = upCount === 0 ? './' : '../'.repeat(upCount)
  return `${prefix}${[...downParts, toBase].join('/')}`
}

function resolveRelativePathFromFile(fromFile: string, specifier: string): string {
  const fromParts = normalizePosixDir(fromFile).split('/').filter(Boolean)
  fromParts.pop()
  const specParts = specifier.replace(/\\/g, '/').split('/')
  const stack = [...fromParts]
  for (const part of specParts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0) stack.pop()
    } else {
      stack.push(part)
    }
  }
  return stack.join('/')
}

function formatStringOrList(val: string | string[] | undefined): string {
  if (!val) return ''
  if (typeof val === 'string') return val.trim()
  if (Array.isArray(val)) {
    return val
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .map((item) => `- ${item}`)
      .join('\n')
  }
  return ''
}

function formatImportsField(val: string | SubagentImportSpec[] | undefined): string {
  if (!val) return ''
  if (typeof val === 'string') return val.trim()
  if (Array.isArray(val)) {
    return val
      .map((imp) => {
        if (!imp || typeof imp !== 'object') return ''
        const from = String(imp.from || '').trim()
        const syms = Array.isArray(imp.symbols) ? imp.symbols.map((s) => String(s).trim()).filter(Boolean) : []
        if (!from && syms.length === 0) return ''
        const typeTag = imp.type_only ? 'import type' : 'import'
        return `- ${typeTag} { ${syms.join(', ')} } from '${from}'`
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

/**
 * Construye el bloque `[S5]` de reglas de compilador/lenguaje/pruebas extraídas en Fase 1.5.
 * Incluso en `compactMode`, preserva todas las categorías (incluida `lintAndQualityRules`)
 * para no descartar silenciosamente restricciones que puedan romper el build o el linter.
 */
export function buildCompactCodingRulesBlock(
  codingRules?: ProjectCodingRulesProfile,
  compactMode = false,
): string {
  if (!codingRules || !codingRules.applicable) return ''
  const lines: string[] = []
  const maxCompiler = compactMode ? 10 : 12
  const maxForbidden = compactMode ? 8 : 10
  const maxOther = compactMode ? 6 : 8

  if (codingRules.forbiddenPatterns?.length > 0) {
    lines.push(...codingRules.forbiddenPatterns.slice(0, maxForbidden).map((r) => `- PROHIBIDO: ${r}`))
  }
  if (codingRules.compilerAndLanguageRules.length > 0) {
    lines.push(...codingRules.compilerAndLanguageRules.slice(0, maxCompiler).map((r) => `- ${r}`))
  }
  if (codingRules.lintAndQualityRules?.length > 0) {
    lines.push(...codingRules.lintAndQualityRules.slice(0, maxOther).map((r) => `- ${r}`))
  }
  if (codingRules.moduleAndImportConventions?.length > 0) {
    lines.push(...codingRules.moduleAndImportConventions.slice(0, maxOther).map((r) => `- ${r}`))
  }
  if (codingRules.testingRules.length > 0) {
    lines.push(...codingRules.testingRules.slice(0, maxOther).map((r) => `- ${r}`))
  }
  if (lines.length === 0) return ''
  return `[LIMITACIONES DE LENGUAJE, COMPILADOR Y PRUEBAS DEL PROYECTO (FASE 1.5)]\n${lines.join('\n')}`
}

/**
 * Proyecta la especificación parcial para el prompt del sub-agente eliminando listas redundantes
 * de importaciones especulativas (`consumedContracts`, `externalImports`, `imports`) que ya se
 * presentan como catálogo opcional o mediante firmas reales en disco, sin alterar el fichero
 * persistido en `.localloop/`.
 */
function sanitizePartialSpecForPrompt(
  rawPartialSpec: string,
  mode: SubagentWorkMode,
  keepConsumedContracts = false,
): string {
  const trimmed = rawPartialSpec.trim()
  if (!trimmed.startsWith('{')) return trimmed
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return trimmed
    const projected: Record<string, unknown> = { ...parsed }
    if (!keepConsumedContracts) {
      delete projected.consumedContracts
    }
    delete projected.externalImports
    delete projected.imports
    if (mode === 'fix') {
      delete projected.dependsOnFiles
    }
    return JSON.stringify(projected)
  } catch {
    return trimmed
  }
}

function buildCompactLearnedGuardrailsBlock(
  guardrails?: LearnedGuardrail[],
  compactMode = false,
): string {
  if (!guardrails || guardrails.length === 0) return ''
  const top = guardrails
    .slice(compactMode ? -5 : -10)
    .map((g) => `- ${g.rule}`)
    .filter((r) => r.length > 3)
  if (top.length === 0) return ''
  return `[LECCIONES APRENDIDAS DEL PROYECTO]\n${top.join('\n')}`
}

function truncateForSubagentBudget(text: string, maxChars: number): string {
  const clean = text.trim()
  if (clean.length <= maxChars) return clean
  const headLen = Math.floor(maxChars * 0.7)
  const tailLen = Math.max(0, maxChars - headLen - 64)
  return `${clean.slice(0, headLen)}\n... [recortado ${clean.length - maxChars} chars para respetar presupuesto de contexto] ...\n${clean.slice(clean.length - tailLen)}`
}

export function isContextExceededError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase()
  return (
    msg.includes('context size') ||
    msg.includes('context length') ||
    msg.includes('exceeds the available context') ||
    msg.includes('context_length_exceeded') ||
    msg.includes('n_ctx')
  )
}

function isRetryableSubagentRuntimeError(err: unknown): boolean {
  if (isContextExceededError(err)) return true
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase()
  if (msg.includes('aborterror') && !msg.includes('inactividad')) return false
  return (
    msg.includes('server_error') ||
    msg.includes('respondió 500') ||
    msg.includes('respondió 502') ||
    msg.includes('respondió 503') ||
    msg.includes('respondió 429') ||
    msg.includes('tiempo de espera de inactividad') ||
    msg.includes('econnreset') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('error en el stream') ||
    msg.includes('slot')
  )
}

export function buildSubagentSystemPromptKey(systemPrompt: string): string {
  return `subagent_sys_${hashCodeSlice(systemPrompt)}`
}

function findPersistedSpecForPath(
  targetPath: string | undefined,
  persistedSpecs?: Record<string, SubagentFileTaskInput>,
): SubagentFileTaskInput | undefined {
  if (!targetPath || !persistedSpecs) return undefined
  const norm = normalizePosixDir(targetPath)
  if (persistedSpecs[norm]) return persistedSpecs[norm]
  const lower = norm.toLowerCase()
  for (const [k, v] of Object.entries(persistedSpecs)) {
    if (normalizePosixDir(k).toLowerCase() === lower) return v
  }
  return undefined
}

function stripEphemeralFixFields(task: SubagentFileTaskInput): SubagentFileTaskInput {
  return {
    id_componente: task.id_componente,
    ...(task.file_kind ? { file_kind: task.file_kind } : {}),
    ...(task.ruta_codigo ? { ruta_codigo: task.ruta_codigo } : {}),
    ...(task.ruta_test ? { ruta_test: task.ruta_test } : {}),
    ...(task.depends_on_files && task.depends_on_files.length > 0
      ? { depends_on_files: [...task.depends_on_files] }
      : {}),
    ...(task.importaciones ? { importaciones: task.importaciones } : {}),
    ...(task.interfaces_exportadas ? { interfaces_exportadas: task.interfaces_exportadas } : {}),
    ...(task.metodos_publicos ? { metodos_publicos: task.metodos_publicos } : {}),
    ...(task.interfaces_consumidas ? { interfaces_consumidas: task.interfaces_consumidas } : {}),
    ...(task.exports_to_define && task.exports_to_define.length > 0
      ? { exports_to_define: task.exports_to_define }
      : {}),
    ...(task.consumed_contracts && task.consumed_contracts.length > 0
      ? { consumed_contracts: task.consumed_contracts }
      : {}),
    ...(task.business_constants && task.business_constants.length > 0
      ? { business_constants: task.business_constants }
      : {}),
    ...(task.shared_conventions && task.shared_conventions.length > 0
      ? { shared_conventions: task.shared_conventions }
      : {}),
    ...(task.test_target_symbols && task.test_target_symbols.length > 0
      ? { test_target_symbols: [...task.test_target_symbols] }
      : {}),
    ...(task.ui_specs && task.ui_specs.length > 0
      ? { ui_specs: task.ui_specs }
      : {}),
    ...(task.expected_test_scenarios && task.expected_test_scenarios.length > 0
      ? { expected_test_scenarios: [...task.expected_test_scenarios] }
      : {}),
    ...(task.allowed_external_packages
      ? { allowed_external_packages: [...task.allowed_external_packages] }
      : {}),
    ...(task.responsabilidad_e_invariantes
      ? { responsabilidad_e_invariantes: task.responsabilidad_e_invariantes }
      : {}),
    ...(task.casos_prueba_clave && task.casos_prueba_clave.length > 0
      ? { casos_prueba_clave: [...task.casos_prueba_clave] }
      : {}),
    ...(task.limitaciones_lenguaje ? { limitaciones_lenguaje: task.limitaciones_lenguaje } : {}),
    ...(task.lecciones_aprendidas ? { lecciones_aprendidas: task.lecciones_aprendidas } : {}),
    ...(task.restricciones_especificas
      ? { restricciones_especificas: task.restricciones_especificas }
      : {}),
  }
}

/**
 * Escanea otros ficheros del proyecto para identificar qué símbolos exportados de `targetPath`
 * están siendo importados por consumidores externos (evita borrados destructivos en `mode: 'fix'`).
 */
export function findConsumerImportedSymbols(
  targetPath: string,
  projectFiles?: GeneratedComponentFile[],
): Array<{ consumerPath: string; symbols: string[] }> {
  if (!targetPath || !projectFiles || projectFiles.length === 0) return []
  const normTarget = normalizePosixDir(targetPath)
  const normTargetNoExt = normTarget.replace(/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i, '').toLowerCase()
  const normTargetLower = normTarget.toLowerCase()
  const results: Array<{ consumerPath: string; symbols: string[] }> = []

  // Nunca cruzar `;` ni comillas (`'`/`"`) de sentencias import anteriores (p. ej. `import { describe, it, expect } from 'vitest'`)
  const importRe = /^\s*import\s+(?:type\s+)?([^;'"]*?)\s+from\s+['"](\.\.?\/[^'"]+)['"]/gm
  for (const pf of projectFiles) {
    if (!pf?.path || !pf.content) continue
    const normConsumer = normalizePosixDir(pf.path)
    if (normConsumer.toLowerCase() === normTargetLower) continue
    if (!/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(normConsumer)) continue

    const symbols = new Set<string>()
    let m: RegExpExecArray | null
    importRe.lastIndex = 0
    while ((m = importRe.exec(pf.content)) !== null) {
      const clause = (m[1] || '').trim()
      if (/\bfrom\b/.test(clause)) continue
      const spec = (m[2] || '').trim()
      const resolved = normalizePosixDir(resolveRelativePathFromFile(normConsumer, spec))
      const resolvedNoExt = resolved.replace(/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i, '').toLowerCase()
      if (resolved.toLowerCase() !== normTargetLower && resolvedNoExt !== normTargetNoExt) {
        continue
      }
      const braceMatch = clause.match(/\{([\s\S]*?)\}/)
      if (braceMatch?.[1]) {
        for (const item of braceMatch[1].split(',')) {
          const clean = item.replace(/^\s*type\s+/, '').trim()
          const importedName = clean.split(/\s+as\s+/i)[0]?.trim()
          if (importedName && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(importedName)) {
            symbols.add(importedName)
          }
        }
      }
      const defaultPart = clause.replace(/\{[\s\S]*?\}/, '').replace(/\*[\s\S]*$/, '').replace(/,/g, '').trim()
      if (defaultPart && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(defaultPart)) {
        symbols.add('default')
      }
    }
    if (symbols.size > 0) {
      results.push({ consumerPath: normConsumer, symbols: Array.from(symbols) })
    }
  }
  return results
}

/**
 * Construye el prompt `system` (100% INMUTABLE por proyecto/componente para maximizar KV Cache sharing
 * entre los 2-4 slots paralelos) y el prompt `user` específico del fichero objetivo.
 */
function buildSubagentPrompts(params: {
  task: SubagentFileTaskInput
  mode: SubagentWorkMode
  sourcePath?: string
  testPath?: string
  enrichment: SubagentEnrichmentContext
  existingSourceContent?: string
  existingTestContent?: string
  resolvedDependencies?: ResolvedDependencyContext[]
  consumerRefs?: Array<{ consumerPath: string; symbols: string[] }>
  partialSpecMarkdown?: string
  partialSpecPath?: string
  concurrencyLimit?: number
  compactMode?: boolean
}): { systemPrompt: string; userPrompt: string; promptCacheKey: string } {
  const {
    task,
    mode,
    sourcePath,
    testPath,
    enrichment,
    existingSourceContent,
    existingTestContent,
    resolvedDependencies,
    consumerRefs,
    partialSpecMarkdown,
    partialSpecPath,
    concurrencyLimit = 2,
    compactMode = false,
  } = params

  const primaryTargetPath = sourcePath || testPath || ''
  const depCount = resolvedDependencies?.length || 0
  const maxFieldChars = compactMode ? 3200 : 10000
  const maxExistingFileChars = compactMode
    ? 6000
    : depCount >= 5
      ? 8000
      : concurrencyLimit >= 4
        ? 12000
        : 16000
  const maxTotalDepChars = compactMode
    ? 5000
    : concurrencyLimit >= 4
      ? 12000
      : concurrencyLimit >= 2
        ? 16000
        : 20000

  // MESSAGE 0 (SYSTEM): 100% idéntico entre todos los sub-agentes del mismo componente/proyecto
  // para que LM Studio / llama.cpp reutilice el prefijo KV entre llamadas paralelas.
  const rulesBlock = buildCompactCodingRulesBlock(enrichment.codingRules, compactMode)
  const lessonsBlock = buildCompactLearnedGuardrailsBlock(enrichment.learnedGuardrails, compactMode)

  const systemParts = [
    `Eres un sub-agente especializado de codificación pura. Tu única tarea es generar o corregir exactamente el/los fichero(s) solicitados con código completo, compilable, fiel a los contratos reales de sus dependencias y sin placeholders ni explicaciones.`,
    `REGLAS ESTRICTAS DE SALIDA:
- Devuelve EXCLUSIVAMENTE bloques delimitados exactos con formato:
  <<<FILE:ruta/del/fichero.ext>>>
  (código fuente completo y compilable)
  <<<END_FILE>>>
- NO añadas introducciones, resúmenes, bloques Markdown \`\`\` ni texto fuera de <<<FILE:...>>> ... <<<END_FILE>>>.
- NO emitas llamadas a herramientas ni etiquetas internas (<tool_call>, <|"|>, etc.).
- Respeta literalmente los nombres de tipos, constantes, propiedades, funciones, rutas de importación y valores exportados en [FIRMAS REALES EXPORTADAS Y CÓDIGO DE FICHEROS DEPENDIENTES YA GENERADOS]. NUNCA inventes propiedades, acciones, firmas ni enums inexistentes.
- Implementa con fidelidad absoluta el contrato v2.0 del fichero: roles de datos (\`dataRole\`), \`storageContract\`, \`stateLifecycle\`, pasos ordenados (\`behaviorSteps\`), \`validations\`, \`failureModes\` exactos (mecanismo y tipo/código de error), \`sideEffects\`, \`mappingRules\` y \`collaboratorCalls\`.
- Higiene estricta de declaraciones y dependencias: importa y declara ÚNICAMENTE símbolos (imports, variables locales, propiedades privadas o helpers internos) que realmente se lean o invoquen en el fichero. Si una firma, interfaz o callback exige un parámetro que no se utiliza en el cuerpo, aplica el mecanismo idiomático de descarte/ignorado del lenguaje objetivo.
- En ficheros de pruebas unitarias, NUNCA escribas helpers de respaldo que simulen o fabriquen una excepción/resultado exitoso si la llamada real al código bajo prueba no lanzó el error o no cumplió la aserción; toda aserción debe validar exclusivamente el comportamiento real del código importado.
- Si se indica entorno Node puro para tests (sin jsdom/happy-dom), NO uses \`document\`, \`window\` ni \`DOMParser\` fuera de bloques \`describe.skipIf(typeof document === "undefined")\`; verifica el HTML mediante aserciones sobre la cadena.`,
    rulesBlock,
    lessonsBlock,
  ].filter(Boolean)

  const systemPrompt = systemParts.join('\n\n')
  const promptCacheKey = buildSubagentSystemPromptKey(systemPrompt)

  const expectedSections: string[] = []
  if (sourcePath) {
    expectedSections.push(
      `<<<FILE:${sourcePath}>>>\n(código fuente completo y compilable sin placeholders)\n<<<END_FILE>>>`,
    )
  }
  if (testPath) {
    expectedSections.push(
      `<<<FILE:${testPath}>>>\n(suite completa de pruebas unitarias con cobertura >85%, importando exactamente los símbolos reales del fichero implementado)\n<<<END_FILE>>>`,
    )
  }

  const userParts: string[] = [
    `Componente: ${task.id_componente}`,
    `Modo: ${mode === 'fix' ? 'REPARACIÓN DE ERRORES (Preservando contratos y requisitos originales)' : 'CONSTRUCCIÓN (Fase 2)'}`,
    ...(sourcePath ? [`Fichero de código objetivo: ${sourcePath}`] : []),
    ...(testPath ? [`Fichero de pruebas unitarias objetivo: ${testPath}`] : []),
    `\n[FORMATO DE SALIDA EXACTO PARA ESTA TAREA]\n${expectedSections.join('\n\n')}`,
  ]

  // En `mode: 'fix'` sobre un fichero que ya existe en disco, NO re-inyectar las importaciones
  // especulativas originales de Fase 2: el modelo ya dispone del contenido actual del fichero,
  // de los errores reales y de las firmas reales de sus dependencias.
  const isFixingExistingFile =
    mode === 'fix' &&
    Boolean(
      (sourcePath && existingSourceContent?.trim()) ||
        (testPath && existingTestContent?.trim()),
    )

  // Las importaciones de la tarea están redactadas respecto a `ruta_codigo`, NO respecto a `ruta_test`.
  // Inyectarlas en un paso solo-test induce rutas relativas erróneas (ej. `./constants.ts` desde `tests/`).
  const importsText = sourcePath && !isFixingExistingFile ? formatImportsField(task.importaciones) : ''
  if (importsText) {
    userParts.push(
      `\n[DEPENDENCIAS E IMPORTACIONES DISPONIBLES]\n` +
        `- Considera importar los módulos/símbolos siguientes únicamente si los necesitas para implementar la funcionalidad; omite cualquier import o símbolo que no llegues a utilizar.\n` +
        `- NO está permitido reimplementar ni duplicar la funcionalidad, tipos o constantes que ya implementan estos módulos/clases.\n` +
        `${importsText}`,
    )
  } else if (testPath && !sourcePath) {
    userParts.push(
      `\n[REGLA DE IMPORTACIONES PARA PRUEBAS]\nUsa EXCLUSIVAMENTE las rutas relativas exactas indicadas en [FIRMAS REALES EXPORTADAS Y CÓDIGO DE FICHEROS DEPENDIENTES YA GENERADOS] (nunca copies rutas relativas de \`src/\` como \`./constants.ts\` o \`../types.ts\`). Usa \`vi.fn()\`/\`vi.spyOn()\` de \`vitest\`, nunca \`jest.fn()\`.`,
    )
  }

  const isBarrelTask = task.file_kind === 'barrel'
  if (isBarrelTask) {
    userParts.push(
      `\n[TIPO DE FICHERO: BARREL DE RE-EXPORTACIÓN]\nEste fichero es un barrel puro: re-exporta únicamente los símbolos exactos listados desde sus rutas relativas reales sin añadir lógica nueva ni reimplementar tipos o funciones.`,
    )
  }

  const exportsText = formatStringOrList(task.interfaces_exportadas)
  if (exportsText) {
    userParts.push(`\n[INTERFACES Y TIPOS A EXPORTAR]\n${exportsText}`)
  }

  const methodsText = formatStringOrList(task.metodos_publicos)
  if (methodsText) {
    userParts.push(`\n[MÉTODOS / FUNCIONES PÚBLICAS A IMPLEMENTAR]\n${methodsText}`)
  }

  const hasResolvedDeps = Boolean(resolvedDependencies && resolvedDependencies.length > 0)
  const resolvedDepsCount = resolvedDependencies?.length || 0
  const consumedText =
    !isFixingExistingFile && !hasResolvedDeps && !isBarrelTask
      ? formatStringOrList(task.interfaces_consumidas)
      : ''
  if (consumedText) {
    userParts.push(
      `\n[INTERFACES CONSUMIDAS POR ESTE FICHERO (REFERENCIA OPCIONAL — IMPORTA SOLO LO QUE USES)]\n${truncateForSubagentBudget(consumedText, maxFieldChars)}`,
    )
  }

  // Cuando el fichero tiene >6 dependencias (ej. servicios orquestadores/fachadas) o dependencias
  // sin código en disco, inyectar el catálogo compacto de métodos/campos/claves exactos de
  // `consumed_contracts` para evitar que el sub-agente adivine nombres de miembros al recortarse los ficheros.
  if (
    !isBarrelTask &&
    task.consumed_contracts &&
    task.consumed_contracts.length > 0 &&
    (resolvedDepsCount > 6 || !hasResolvedDeps)
  ) {
    const memberLines: string[] = []
    for (const cc of task.consumed_contracts) {
      const symSummaries: string[] = []
      for (const s of cc.symbols) {
        const parts: string[] = []
        if (s.fields && s.fields.length > 0) {
          parts.push(`fields: { ${s.fields.map((f) => `${f.name}${f.required === false ? '?' : ''}: ${f.type}`).join('; ')} }`)
        }
        if (s.methods && s.methods.length > 0) {
          parts.push(
            `methods: [ ${s.methods.map((m) => `${m.name}(${(m.params || []).map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ')}): ${m.returnType}`).join('; ')} ]`,
          )
        }
        if (s.allowedValues && s.allowedValues.length > 0) {
          parts.push(`allowedValues: [${s.allowedValues.join(', ')}]`)
        }
        if (parts.length === 0 && (s.kind === 'const' || s.kind === 'enum') && s.signature) {
          parts.push(s.signature)
        }
        if (parts.length > 0) {
          symSummaries.push(`  * ${s.name}: ${parts.join(' | ')}`)
        }
      }
      if (symSummaries.length > 0) {
        memberLines.push(`- ${cc.fromPath} ("${cc.relativeImportPath}"):\n${symSummaries.join('\n')}`)
      }
    }
    if (memberLines.length > 0) {
      userParts.push(
        `\n[MIEMBROS EXACTOS DE CONTRATOS CONSUMIDOS (USA LITERALMENTE ESTOS MÉTODOS, CAMPOS Y CLAVES)]\n${truncateForSubagentBudget(memberLines.join('\n'), Math.min(maxFieldChars * 2, 10_000))}`,
      )
    }
  }

  const testCasesList: string[] = Array.isArray(task.casos_prueba_clave)
    ? task.casos_prueba_clave.map((c) => String(c || '').trim()).filter(Boolean)
    : typeof (task.casos_prueba_clave as unknown) === 'string'
      ? String(task.casos_prueba_clave)
          .split(/\r?\n/)
          .map((line) => line.replace(/^\s*[-*•\d.)]+\s*/, '').trim())
          .filter(Boolean)
      : []

  // En el camino determinista basado en `.partial.spec.json`, todas las secciones del contrato
  // ya se proyectan limpiamente arriba/abajo: NO volver a volcar el JSON completo (evita duplicación
  // masiva y recortes destructivos a mitad del contrato). Solo se inyecta `[ESPECIFICACIÓN PARCIAL]`
  // para ficheros Markdown legacy (`.partial.spec.md`) o tareas JSON sin campos proyectados.
  const isJsonPartialSpec = Boolean(partialSpecMarkdown?.trim().startsWith('{'))
  const taskAlreadyProjectsSpec = Boolean(
    (task.exports_to_define && task.exports_to_define.length > 0) ||
      exportsText ||
      methodsText ||
      testCasesList.length > 0 ||
      (task.expected_test_scenarios && task.expected_test_scenarios.length > 0) ||
      (task.business_constants && task.business_constants.length > 0) ||
      (task.ui_specs && task.ui_specs.length > 0) ||
      Boolean(task.responsabilidad_e_invariantes?.trim()),
  )
  if (partialSpecMarkdown?.trim() && (!isJsonPartialSpec || !taskAlreadyProjectsSpec)) {
    const keepConsumed =
      !hasResolvedDeps ||
      (resolvedDependencies?.length || 0) > 6 ||
      Boolean(task.consumed_contracts && task.consumed_contracts.some((c) => c.symbols.some((s) => s.fields?.length || s.methods?.length)))
    const projectedPartialSpec = sanitizePartialSpecForPrompt(partialSpecMarkdown, mode, keepConsumed)
    userParts.push(
      `\n[ESPECIFICACIÓN PARCIAL DEL FICHERO (${partialSpecPath || 'partial.spec.md'})]\n${truncateForSubagentBudget(projectedPartialSpec, maxFieldChars)}`,
    )
  }

  if (task.responsabilidad_e_invariantes?.trim()) {
    userParts.push(
      `\n[RESPONSABILIDAD E INVARIANTES]\n${truncateForSubagentBudget(task.responsabilidad_e_invariantes, maxFieldChars)}`,
    )
  }

  if (task.business_constants && task.business_constants.length > 0) {
    userParts.push(
      `\n[CONSTANTES Y LÍMITES DE NEGOCIO DEL FICHERO]\n${task.business_constants.map((c) => `- ${c.name} = ${c.valueOrRule} (${c.purpose})`).join('\n')}`,
    )
  }

  if (task.shared_conventions && task.shared_conventions.length > 0) {
    userParts.push(
      `\n[CONVENCIONES Y VALORES CANÓNICOS COMPARTIDOS (RESPETAR LITERALMENTE)]\n${task.shared_conventions.map((c) => `- ${c.name}: ${c.rule}${c.canonicalValues && c.canonicalValues.length > 0 ? ` | valores canónicos: [${c.canonicalValues.join(', ')}]` : ''}`).join('\n')}`,
    )
  }

  if (task.ui_specs && task.ui_specs.length > 0) {
    const uiBlocks = task.ui_specs.map((ui) =>
      [
        `- Componente UI \`${ui.componentName}\`${ui.viewModelType ? ` (ViewModel: \`${ui.viewModelType}\`)` : ''}: ${ui.purpose}`,
        ui.visualHierarchy ? `  Jerarquía: ${ui.visualHierarchy}` : '',
        ui.states.length > 0 ? `  Estados: ${ui.states.join(', ')}` : '',
        ui.events.length > 0 ? `  Eventos: ${ui.events.map((e) => `${e.name}(${e.payloadType})`).join(', ')}` : '',
        ui.dataBindings.length > 0 ? `  Bindings y estados vacío/error: ${ui.dataBindings.join('; ')}` : '',
        ui.testSelectors.length > 0 ? `  Selectores estables para tests: ${ui.testSelectors.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    userParts.push(`\n[ESPECIFICACIÓN UI (VIEWMODEL, BINDINGS Y SELECTORES)]\n${uiBlocks.join('\n')}`)
  }

  if (sourcePath && task.expected_test_scenarios && task.expected_test_scenarios.length > 0) {
    userParts.push(
      `\n[ESCENARIOS CLAVE Y CASOS BORDE QUE VERIFICARÁ LA SUITE UNITARIA]\nAsegúrate de que tu implementación cubre todos estos casos nominales, límite y de error:\n${task.expected_test_scenarios.slice(0, compactMode ? 12 : 48).map((c) => `- ${c}`).join('\n')}`,
    )
  }

  if (testPath && testCasesList.length > 0) {
    userParts.push(
      `\n[CASOS DE PRUEBA UNITARIA OBLIGATORIOS]\n${testCasesList.slice(0, compactMode ? 12 : 48).map((c) => `- ${c}`).join('\n')}`,
    )
  }

  if (!compactMode && task.limitaciones_lenguaje?.trim()) {
    userParts.push(
      `\n[LIMITACIONES ADICIONALES DE LENGUAJE]\n${truncateForSubagentBudget(task.limitaciones_lenguaje, 2000)}`,
    )
  }

  if (!compactMode && task.lecciones_aprendidas?.trim()) {
    userParts.push(
      `\n[LECCIONES ADICIONALES]\n${truncateForSubagentBudget(task.lecciones_aprendidas, 2000)}`,
    )
  }

  if (task.restricciones_especificas?.trim()) {
    userParts.push(
      `\n[RESTRICCIONES ESPECÍFICAS DEL FICHERO]\n${truncateForSubagentBudget(task.restricciones_especificas, 2000)}`,
    )
  }

  // Inyectar firmas REALES + código fuente real de los ficheros dependientes (priorizando contratos/tipos)
  if (resolvedDependencies && resolvedDependencies.length > 0) {
    const sortedDeps = [...resolvedDependencies].sort((a, b) => {
      const score = (p: string) =>
        /\.types?\./i.test(p) ? 0 : /\.logic\./i.test(p) ? 1 : 2
      return score(a.path) - score(b.path)
    })

    const depBlocks: string[] = []
    let remainingBudget = maxTotalDepChars

    for (let i = 0; i < sortedDeps.length; i++) {
      const dep = sortedDeps[i]
      const relImport = primaryTargetPath
        ? computeRelativeImportPath(primaryTargetPath, dep.path)
        : dep.path
      const header = `- ${dep.path} (ruta relativa exacta para import: "${relImport}")`
      const exportsSummary =
        dep.exports.length > 0 ? `  Símbolos exportados: ${dep.exports.join(' ; ')}` : ''

      const depsLeft = sortedDeps.length - i
      const perDepBudget = Math.min(
        remainingBudget,
        Math.max(400, Math.floor(remainingBudget / depsLeft)),
      )
      let codeSnippet = ''
      if (isBarrelTask) {
        // Un barrel solo necesita las rutas relativas exactas y los símbolos exportados; nunca el cuerpo de implementación.
        codeSnippet = ''
      } else if (dep.content && dep.content.trim() && remainingBudget > 400 && sortedDeps.length <= 6) {
        const sliced = truncateForSubagentBudget(dep.content, perDepBudget)
        remainingBudget = Math.max(0, remainingBudget - sliced.length)
        codeSnippet = `  [CÓDIGO REAL DE ${dep.path}]\n${sliced}`
      } else if (dep.content && dep.content.trim() && remainingBudget > 400) {
        // Cuando hay >6 dependencias (p.ej. servicios orquestadores o fachadas), extraer la
        // superficie declarativa pública completa (interfaces, campos, cabeceras de métodos y
        // constantes cerradas) en lugar de cortar solo líneas que empiezan por `export`.
        const outline = extractAgnosticDeclarationOutline(dep.content, Math.min(perDepBudget, 2200))
        if (outline.trim()) {
          remainingBudget = Math.max(0, remainingBudget - outline.length)
          codeSnippet = `  [SUPERFICIE PÚBLICA REAL DE ${dep.path}]\n${outline}`
        }
      }
      depBlocks.push([header, exportsSummary, codeSnippet].filter(Boolean).join('\n'))
    }

    if (depBlocks.length > 0) {
      userParts.push(
        `\n[FIRMAS REALES EXPORTADAS Y CÓDIGO DE FICHEROS DEPENDIENTES YA GENERADOS]\nUsa ÚNICAMENTE los símbolos, tipos, literales y rutas relativas exactas que aparecen abajo:\n${depBlocks.join('\n\n')}`,
      )
    }
  }

  if (mode === 'fix') {
    userParts.push(
      `\n[REGLA ANTI-BORRADO OBLIGATORIA EN MODO FIX]\n` +
        `- PROHIBIDO eliminar, renombrar, comentar o vaciar clases, funciones, tipos, propiedades, métodos públicos o casos de prueba (\`it.skip\`/\`describe.skip\`) declarados en el contrato original solo para silenciar errores de compilación o pruebas.\n` +
        `- Esta regla protege únicamente el contrato público/exportado y los tests activos: SÍ está permitido (y debes hacerlo cuando lo exijan las reglas del proyecto o el compilador) eliminar imports, variables locales o parámetros no usados.\n` +
        `- Tras aplicar la corrección, revisa la coherencia entre declaraciones y usos en todo el fichero: retira cualquier import o símbolo interno que quede sin leer tras tu edición y, si un parámetro obligatorio por firma o interfaz no se utiliza en el cuerpo, aplica el mecanismo idiomático de descarte/ignorado del lenguaje.\n` +
        `- Corrige la causa raíz alineando tipos, imports, llamadas e invariantes con las firmas reales de sus dependencias y los consumidores del proyecto.`,
    )
    if (consumerRefs && consumerRefs.length > 0) {
      const consumerLines = consumerRefs
        .slice(0, 10)
        .map((c) => `- \`${c.consumerPath}\` importa: ${c.symbols.map((s) => `\`${s}\``).join(', ')}`)
      userParts.push(
        `\n[SÍMBOLOS CONSUMIDOS POR OTROS FICHEROS — PROHIBIDO ELIMINAR O RENOMBRAR]\n${consumerLines.join('\n')}`,
      )
    }
    if (task.errores_a_corregir?.trim()) {
      userParts.push(
        `\n[ERRORES REPORTADOS A RESOLVER]\n${truncateForSubagentBudget(task.errores_a_corregir, maxFieldChars)}`,
      )
    }
    if (task.instrucciones_reparacion?.trim()) {
      userParts.push(
        `\n[INSTRUCCIONES DE REPARACIÓN]\n${truncateForSubagentBudget(task.instrucciones_reparacion, maxFieldChars)}`,
      )
    }
    if (sourcePath && existingSourceContent?.trim()) {
      userParts.push(
        `\n[CONTENIDO ACTUAL DE ${sourcePath}]\n${truncateForSubagentBudget(existingSourceContent, maxExistingFileChars)}`,
      )
    }
    if (testPath && existingTestContent?.trim()) {
      userParts.push(
        `\n[CONTENIDO ACTUAL DE ${testPath}]\n${truncateForSubagentBudget(existingTestContent, maxExistingFileChars)}`,
      )
    }
  }

  return {
    systemPrompt,
    userPrompt: userParts.join('\n'),
    promptCacheKey,
  }
}

/**
 * Extrae el código generado para `sourcePath` y/o `testPath` soportando:
 * 1) Delimitadores explícitos `<<<FILE:ruta>>> ... <<<END_FILE>>>` (y recuperación si falta el último `<<<END_FILE>>>`)
 * 2) JSON estructurado `{ sourceCode, testCode }`
 * 3) Bloques Markdown cercados con o sin ruta anotada
 * 4) Fallback plano si solo había un fichero objetivo.
 * Limpia automáticamente tokens de control filtrados por modelos locales (Gemma 4, Qwen, Llama).
 */
export function parseSubagentOutputFiles(params: {
  rawContent: string
  sourcePath?: string
  testPath?: string
}): Array<{ path: string; content: string; kind: 'source' | 'test'; unclosedMarker?: boolean }> {
  const results = new Map<
    string,
    { path: string; content: string; kind: 'source' | 'test'; unclosedMarker?: boolean }
  >()
  const text = stripLeakedModelControlTokens(params.rawContent || '')
    .replace(/\r\n/g, '\n')
    .trim()
  if (!text) return []

  const normalizeTarget = (p: string) => sanitizeWorkspacePath(p)?.toLowerCase() || ''
  const expectedSourceNorm = params.sourcePath ? normalizeTarget(params.sourcePath) : ''
  const expectedTestNorm = params.testPath ? normalizeTarget(params.testPath) : ''
  const expectedSourceBase = expectedSourceNorm ? expectedSourceNorm.split('/').pop() || '' : ''
  const expectedTestBase = expectedTestNorm ? expectedTestNorm.split('/').pop() || '' : ''

  const matchesExpected = (norm: string, expectedNorm: string, expectedBase: string): boolean => {
    if (!norm || !expectedNorm) return false
    if (norm === expectedNorm) return true
    if (expectedNorm.endsWith(`/${norm}`)) return true
    if (expectedBase && (norm === expectedBase || norm.endsWith(`/${expectedBase}`))) return true
    return false
  }

  const assignMatched = (rawPath: string, rawCode: string, unclosedMarker = false) => {
    const cleanCode = extractCleanSourceCode(
      rawCode,
      rawPath || params.sourcePath || params.testPath || 'file.ts',
    )
    if (!cleanCode.trim()) return
    const norm = normalizeTarget(rawPath)
    if (params.sourcePath && matchesExpected(norm, expectedSourceNorm, expectedSourceBase)) {
      results.set(params.sourcePath, {
        path: params.sourcePath,
        content: cleanCode,
        kind: 'source',
        ...(unclosedMarker ? { unclosedMarker: true } : {}),
      })
      return
    }
    if (params.testPath && matchesExpected(norm, expectedTestNorm, expectedTestBase)) {
      results.set(params.testPath, {
        path: params.testPath,
        content: cleanCode,
        kind: 'test',
        ...(unclosedMarker ? { unclosedMarker: true } : {}),
      })
      return
    }
    // Si solo se pidió un fichero, asignar directamente
    if (params.sourcePath && !params.testPath) {
      results.set(params.sourcePath, {
        path: params.sourcePath,
        content: cleanCode,
        kind: 'source',
        ...(unclosedMarker ? { unclosedMarker: true } : {}),
      })
    } else if (params.testPath && !params.sourcePath) {
      results.set(params.testPath, {
        path: params.testPath,
        content: cleanCode,
        kind: 'test',
        ...(unclosedMarker ? { unclosedMarker: true } : {}),
      })
    }
  }

  // 1) Delimitadores <<<FILE:path>>> ... <<<END_FILE>>> (o hasta el siguiente <<<FILE: / EOF)
  const openMarkerRe = /<<<FILE:([^>\n]+)>>>\s*\n?/g
  const openMatches: Array<{ path: string; bodyStart: number; matchStart: number }> = []
  let m: RegExpExecArray | null
  while ((m = openMarkerRe.exec(text)) !== null) {
    openMatches.push({
      path: m[1].trim(),
      bodyStart: m.index + m[0].length,
      matchStart: m.index,
    })
  }
  if (openMatches.length > 0) {
    for (let i = 0; i < openMatches.length; i++) {
      const cur = openMatches[i]
      const nextStart = i + 1 < openMatches.length ? openMatches[i + 1].matchStart : text.length
      const segment = text.slice(cur.bodyStart, nextStart)
      const endIdx = segment.indexOf('<<<END_FILE>>>')
      if (endIdx !== -1) {
        assignMatched(cur.path, segment.slice(0, endIdx), false)
      } else {
        assignMatched(cur.path, segment, true)
      }
    }
    if (results.size > 0) {
      return Array.from(results.values())
    }
  }

  // 2) JSON estructurado { sourceCode, testCode }
  const jsonCandidate = text.startsWith('{')
    ? text
    : text.match(/```(?:json)?\s*\n([\s\S]*?)```/i)?.[1]?.trim() || ''
  if (jsonCandidate.startsWith('{')) {
    try {
      const parsed = JSON.parse(jsonCandidate) as Record<string, unknown>
      if (params.sourcePath && typeof parsed.sourceCode === 'string' && parsed.sourceCode.trim()) {
        results.set(params.sourcePath, {
          path: params.sourcePath,
          content: extractCleanSourceCode(parsed.sourceCode, params.sourcePath),
          kind: 'source',
        })
      }
      if (params.testPath && typeof parsed.testCode === 'string' && parsed.testCode.trim()) {
        results.set(params.testPath, {
          path: params.testPath,
          content: extractCleanSourceCode(parsed.testCode, params.testPath),
          kind: 'test',
        })
      }
      if (results.size > 0) {
        return Array.from(results.values())
      }
    } catch {
      // Continuar a fallback de bloques cercados
    }
  }

  // 3) Bloques Markdown cercados ```lang ... ```
  const fenceRe = /```([^\n]*)\n([\s\S]*?)```/g
  const blocks: Array<{ header: string; body: string }> = []
  while ((m = fenceRe.exec(text)) !== null) {
    const body = (m[2] || '').trim()
    if (body) blocks.push({ header: (m[1] || '').trim(), body })
  }

  if (blocks.length > 0) {
    for (const blk of blocks) {
      const pathAttr = blk.header.match(/(?:path|file)=["']?([^"'\s>]+)["']?/i)?.[1]
      if (pathAttr) {
        assignMatched(pathAttr, blk.body)
      }
    }
    if (results.size === 0) {
      if (params.sourcePath && blocks[0]) {
        results.set(params.sourcePath, {
          path: params.sourcePath,
          content: extractCleanSourceCode(blocks[0].body, params.sourcePath),
          kind: 'source',
        })
      }
      if (params.testPath) {
        const testBlk = params.sourcePath ? blocks[1] : blocks[0]
        if (testBlk) {
          results.set(params.testPath, {
            path: params.testPath,
            content: extractCleanSourceCode(testBlk.body, params.testPath),
            kind: 'test',
          })
        }
      }
    }
    if (results.size > 0) {
      return Array.from(results.values())
    }
  }

  // 4) Fallback plano si solo había un fichero objetivo y la salida es código limpio
  if (params.sourcePath && !params.testPath) {
    const cleaned = extractCleanSourceCode(text, params.sourcePath)
    if (cleaned.trim()) {
      results.set(params.sourcePath, { path: params.sourcePath, content: cleaned, kind: 'source' })
    }
  } else if (params.testPath && !params.sourcePath) {
    const cleaned = extractCleanSourceCode(text, params.testPath)
    if (cleaned.trim()) {
      results.set(params.testPath, { path: params.testPath, content: cleaned, kind: 'test' })
    }
  }

  return Array.from(results.values())
}

function extractTsExportClassification(content: string): {
  valueSymbols: Set<string>
  typeSymbols: Set<string>
  hasWildcardReExport: boolean
} {
  const valueSymbols = new Set<string>()
  const typeSymbols = new Set<string>()
  const hasWildcardReExport = /\bexport\s+\*\s+from\s+['"]/.test(content)

  const valDeclRe =
    /\bexport\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:class|function|const|let|var|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g
  let m: RegExpExecArray | null
  while ((m = valDeclRe.exec(content)) !== null) {
    if (m[1]) valueSymbols.add(m[1])
  }

  const typeDeclRe =
    /\bexport\s+(?:declare\s+)?(?:interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g
  while ((m = typeDeclRe.exec(content)) !== null) {
    if (m[1]) typeSymbols.add(m[1])
  }

  const braceExportRe = /\bexport\s+(type\s+)?\{([^}]+)\}/g
  while ((m = braceExportRe.exec(content)) !== null) {
    const isExportType = Boolean(m[1])
    for (const raw of m[2].split(',')) {
      const trimmed = raw.trim()
      if (!trimmed) continue
      const isInlineType = /^type\s+/.test(trimmed)
      const clean = trimmed.replace(/^type\s+/, '').trim()
      const asParts = clean.split(/\s+as\s+/i)
      const exportedName = (asParts[1] || asParts[0]).trim()
      if (!exportedName) continue
      if (isExportType || isInlineType) {
        typeSymbols.add(exportedName)
      } else {
        valueSymbols.add(exportedName)
      }
    }
  }

  if (/\bexport\s+default\b/.test(content)) {
    valueSymbols.add('default')
  }

  return { valueSymbols, typeSymbols, hasWildcardReExport }
}

function checkJsTsDelimiterBalance(code: string): string | null {
  const stack: Array<{ ch: string; line: number }> = []
  let i = 0
  let line = 1
  const n = code.length
  let prevNonWs = ''
  let prevWord = ''

  const regexPrefixWords = new Set([
    'return',
    'case',
    'throw',
    'typeof',
    'in',
    'of',
    'delete',
    'void',
    'yield',
    'await',
    'else',
    'do',
    'new',
  ])
  const canStartRegex = (ch: string, word: string): boolean =>
    !ch || '=(,[!&|?:;{}\n'.includes(ch) || regexPrefixWords.has(word)

  while (i < n) {
    const ch = code[i]
    const next = i + 1 < n ? code[i + 1] : ''

    if (ch === '\n') {
      line++
      i++
      continue
    }

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2
      while (i < n && code[i] !== '\n') i++
      continue
    }
    // Block comment
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') line++
        i++
      }
      i += 2
      continue
    }
    // Single / double quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch
      i++
      while (i < n) {
        if (code[i] === '\\') {
          if (code[i + 1] === '\n') line++
          i += 2
          continue
        }
        if (code[i] === quote) {
          i++
          break
        }
        if (code[i] === '\n') break
        i++
      }
      prevNonWs = quote
      prevWord = ''
      continue
    }
    // Template literal (handles nested strings, comments, backticks inside ${...})
    if (ch === '`') {
      i++
      while (i < n) {
        if (code[i] === '\\') {
          if (code[i + 1] === '\n') line++
          i += 2
          continue
        }
        if (code[i] === '\n') {
          line++
          i++
          continue
        }
        if (code[i] === '$' && code[i + 1] === '{') {
          i += 2
          let exprDepth = 1
          while (i < n && exprDepth > 0) {
            if (code[i] === '\n') {
              line++
              i++
              continue
            }
            if (code[i] === '/' && code[i + 1] === '/') {
              i += 2
              while (i < n && code[i] !== '\n') i++
              continue
            }
            if (code[i] === "'" || code[i] === '"' || code[i] === '`') {
              const q = code[i++]
              while (i < n && code[i] !== q) {
                if (code[i] === '\\') {
                  if (code[i + 1] === '\n') line++
                  i += 2
                  continue
                }
                if (code[i] === '\n') line++
                i++
              }
              if (i < n) i++
              continue
            }
            if (code[i] === '{') exprDepth++
            else if (code[i] === '}') exprDepth--
            i++
          }
          continue
        }
        if (code[i] === '`') {
          i++
          break
        }
        i++
      }
      prevNonWs = '`'
      prevWord = ''
      continue
    }
    // Regex literal heuristic
    if (ch === '/' && next !== '/' && next !== '*' && canStartRegex(prevNonWs, prevWord)) {
      let j = i + 1
      let inClass = false
      let closed = false
      while (j < n && code[j] !== '\n') {
        if (code[j] === '\\') {
          j += 2
          continue
        }
        if (code[j] === '[') inClass = true
        else if (code[j] === ']') inClass = false
        else if (code[j] === '/' && !inClass) {
          closed = true
          j++
          while (j < n && /[a-z]/i.test(code[j])) j++
          break
        }
        j++
      }
      if (closed) {
        i = j
        prevNonWs = '/'
        prevWord = ''
        continue
      }
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(code[j])) j++
      prevWord = code.slice(i, j)
      prevNonWs = code[j - 1]
      i = j
      continue
    }

    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push({ ch, line })
    } else if (ch === '}' || ch === ')' || ch === ']') {
      const expected = ch === '}' ? '{' : ch === ')' ? '(' : '['
      const top = stack.pop()
      if (!top || top.ch !== expected) {
        return `Delimitador desbalanceado en línea ${line}: se encontró '${ch}' sin su '${expected}' correspondiente.`
      }
    }

    if (!/\s/.test(ch)) {
      prevNonWs = ch
      prevWord = ''
    }
    i++
  }

  if (stack.length > 0) {
    const tail = stack.slice(-3).map((s) => `'${s.ch}' (línea ${s.line})`).join(', ')
    return `Código incompleto o truncado: faltan cerrar ${stack.length} delimitador(es) (${tail}).`
  }
  return null
}

/**
 * Reemplaza el interior de comentarios y cadenas literales por espacios (preservando saltos de línea)
 * para que las comprobaciones estáticas basadas en expresiones regulares no generen falsos positivos.
 */
function stripJsTsCommentsAndStrings(code: string): string {
  const out: string[] = []
  let i = 0
  const n = code.length
  while (i < n) {
    const ch = code[i]
    const next = i + 1 < n ? code[i + 1] : ''
    if (ch === '/' && next === '/') {
      while (i < n && code[i] !== '\n') {
        out.push(' ')
        i++
      }
      continue
    }
    if (ch === '/' && next === '*') {
      out.push(' ', ' ')
      i += 2
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
        out.push(code[i] === '\n' ? '\n' : ' ')
        i++
      }
      if (i < n) {
        out.push(' ', ' ')
        i += 2
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out.push(quote)
      i++
      while (i < n) {
        if (code[i] === '\\') {
          out.push(' ', code[i + 1] === '\n' ? '\n' : ' ')
          i += 2
          continue
        }
        if (quote === '`' && code[i] === '$' && code[i + 1] === '{') {
          // Conservar expresiones dentro de `${...}` para detectar identificadores usados en templates
          out.push(' ', ' ')
          i += 2
          let depth = 1
          while (i < n && depth > 0) {
            if (code[i] === '{') depth++
            else if (code[i] === '}') {
              depth--
              if (depth === 0) {
                out.push(' ')
                i++
                break
              }
            }
            out.push(code[i])
            i++
          }
          continue
        }
        if (code[i] === quote) {
          out.push(quote)
          i++
          break
        }
        out.push(code[i] === '\n' ? '\n' : ' ')
        i++
      }
      continue
    }
    out.push(ch)
    i++
  }
  return out.join('')
}

const COMMON_BUILTIN_IDENTIFIERS = new Set([
  'default',
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'Date',
  'Math',
  'JSON',
  'Object',
  'Array',
  'String',
  'Number',
  'Boolean',
  'Symbol',
  'BigInt',
  'Function',
  'Promise',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'RegExp',
  'Record',
  'Partial',
  'Required',
  'Readonly',
  'Pick',
  'Omit',
  'Exclude',
  'Extract',
  'NonNullable',
  'ReturnType',
  'Parameters',
  'Event',
  'CustomEvent',
  'HTMLElement',
  'HTMLFormElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'Element',
  'Document',
  'Window',
  'File',
  'Blob',
  'URL',
  'Uint8Array',
  'ArrayBuffer',
  'TextEncoder',
  'TextDecoder',
])

/**
 * Validación estática determinista (0 LLM) sobre el código generado por un sub-agente
 * antes de persistirlo: detecta truncamientos, delimitadores rotos, fugas de sintaxis prohibida
 * (`enum` bajo `erasableSyntaxOnly`, `verbatimModuleSyntax`, extensión `.ts`), imports a símbolos
 * inexistentes en dependencias reales, y uso indebido de DOM/DOMParser en tests Node puros.
 */
export function validateGeneratedSubagentCode(params: {
  filePath: string
  kind: 'source' | 'test'
  content: string
  finishReason?: string | null
  unclosedMarker?: boolean
  dependencyContents?: Map<string, string>
  codingRules?: ProjectCodingRulesProfile
  allowedExternalPackages?: string[]
  task?: SubagentFileTaskInput
  existingContent?: string
  requiredExportedSymbols?: string[]
}): StaticSubagentValidationResult {
  const issues: string[] = []
  const {
    filePath,
    kind,
    content,
    finishReason,
    unclosedMarker,
    dependencyContents,
    codingRules,
    allowedExternalPackages,
    task,
    existingContent,
    requiredExportedSymbols,
  } = params

  if (!content.trim() || !isValidSourceCodeForPath(filePath, content)) {
    issues.push(`El contenido generado para "${filePath}" está vacío o no es código fuente válido.`)
    return { ok: false, issues }
  }

  const lowerPath = filePath.toLowerCase()
  const isTsJs = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(lowerPath)
  const isTs = /\.(?:ts|tsx|mts|cts)$/i.test(lowerPath)

  // Solo reportar truncamiento si el fichero quedó realmente incompleto (sin cierre <<<END_FILE>>>);
  // nunca rechazar ni reintentar un fichero completo y válido solo por finish_reason="length".
  if (!isTsJs && finishReason === 'length' && unclosedMarker) {
    issues.push('La salida del modelo fue truncada antes de cerrar <<<END_FILE>>>.')
  }

  if (isTsJs) {
    const codeNoStrings = stripJsTsCommentsAndStrings(content)

    // Detectar error de sintaxis típico de LLM al copiar tipos TS en objetos literales: `{ file: false; passphrase: false }`
    // o propiedades con `readonly key: 'value';` dentro de un objeto literal en tiempo de ejecución (`= { ... } as const;`).
    if (
      /(?:return|=|:)\s*\{[^}\n]{1,180}:\s*(?:false|true|null|undefined|\d+|['"][^'"]*['"])\s*;\s*[a-zA-Z_$][a-zA-Z0-9_$]*\s*:/.test(
        content,
      )
    ) {
      issues.push(
        'Error de sintaxis en objeto literal: usaste punto y coma `;` en lugar de coma `,` para separar propiedades de un objeto (ej. `{ file: false, passphrase: false }`).',
      )
    }

    if (
      /=\s*\{[\s\S]{0,1600}?\breadonly\s+[A-Za-z_$][A-Za-z0-9_$]*\s*:\s*(?:['"`][^'"`\n]*['"`]|\d+|true|false|null)\s*;/.test(
        content,
      )
    ) {
      issues.push(
        'Error de sintaxis en objeto literal (TS1005): no uses el modificador `readonly` ni `;` dentro de un valor de objeto `{ ... } as const;` (usa `clave: valor,` separados por comas; `as const` ya hace todas las propiedades `readonly`).',
      )
    }

    // Detectar `await` usado dentro de un callback de test/hook síncrono (`it('...', () => { ... await ... })`)
    if (kind === 'test' && /\bawait\b/.test(codeNoStrings)) {
      const syncTestCallbackRe =
        /\b(?:it|test|beforeEach|afterEach|beforeAll|afterAll)(?:\.(?:only|skip|concurrent))?\s*\(\s*(?:(?:['"`][^'"`\n]*['"`]|[^,\n]+)\s*,\s*)?(?!async\b)(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>\s*\{/g
      let cbMatch: RegExpExecArray | null
      while ((cbMatch = syncTestCallbackRe.exec(codeNoStrings)) !== null) {
        const openBraceIdx = cbMatch.index + cbMatch[0].length - 1
        let depth = 0
        let endIdx = -1
        for (let i = openBraceIdx; i < codeNoStrings.length; i++) {
          const ch = codeNoStrings[i]
          if (ch === '{') depth++
          else if (ch === '}') {
            depth--
            if (depth === 0) {
              endIdx = i
              break
            }
          }
        }
        if (endIdx > openBraceIdx) {
          const body = codeNoStrings.slice(openBraceIdx + 1, endIdx)
          // Eliminar funciones/arrow `async` anidadas para comprobar únicamente `await` al nivel del callback síncrono
          const bodyWithoutNestedAsync = body.replace(
            /\basync\s+(?:function\b[^{]*|\([^)]*\)\s*=>|[A-Za-z_$][A-Za-z0-9_$]*\s*=>)\s*\{[^}]*\}/g,
            ' ',
          )
          if (/\bawait\b/.test(bodyWithoutNestedAsync)) {
            issues.push(
              'Error de sintaxis (PARSE_ERROR): se usa `await` dentro de un callback de prueba (`it`/`test`/hook) no declarado como `async`. Añade `async` antes de `() => {` en esa prueba.',
            )
            break
          }
        }
      }
    }

    // Detectar asignación a optional chaining en lado izquierdo (TS2779): `this.btn?.disabled = true`
    if (/\?\.[A-Za-z_$][A-Za-z0-9_$.]*\s*(?:=(?!=)|[+\-*\/]=)/.test(codeNoStrings)) {
      issues.push(
        'Error de sintaxis TypeScript/JS (TS2779): el lado izquierdo de una asignación no puede usar optional chaining (`obj?.prop = ...`). Comprueba primero con `if (obj) { obj.prop = ... }`.',
      )
    }

    // Ejecutar siempre el comprobador de balance de delimitadores para disparar auto-reparación ante `}));` / `}}}}`
    const balanceErr = checkJsTsDelimiterBalance(content)
    if (balanceErr) {
      issues.push(balanceErr)
    } else if (unclosedMarker && finishReason === 'length') {
      issues.push('Falta el cierre <<<END_FILE>>> tras truncado de generación.')
    }

    const rulesJoined = [
      ...(codingRules?.compilerAndLanguageRules || []),
      ...(codingRules?.forbiddenPatterns || []),
      ...(codingRules?.moduleAndImportConventions || []),
      ...(codingRules?.lintAndQualityRules || []),
      ...(codingRules?.testingRules || []),
      task?.limitaciones_lenguaje || '',
      task?.restricciones_especificas || '',
    ]
      .join('\n')
      .toLowerCase()

    const forbidsEnum =
      rulesJoined.includes('erasablesyntaxonly') || rulesJoined.includes('enum declarations')
    if (isTs && forbidsEnum && /^\s*(?:export\s+)?(?:const\s+)?enum\s+[A-Za-z_$]/m.test(content)) {
      issues.push('Violación de erasableSyntaxOnly: contiene declaración `enum`. Sustitúyela por un objeto `as const` y unión literal.')
    }

    // Detectar código de pruebas unitarias filtrado dentro de un fichero de código fuente (src/)
    if (kind === 'source') {
      const hasTestRunnerBlock =
        /^\s*(?:describe|it|test)\s*\(\s*['"`]/m.test(content) ||
        /^\s*import\s+[\s\S]*?\s+from\s+['"]vitest['"]/m.test(content)
      if (hasTestRunnerBlock) {
        issues.push(
          `Error crítico: incluiste código de pruebas unitarias (\`describe\`/\`it\`/\`vitest\`) dentro del fichero de código fuente "${filePath}". Este fichero SOLO debe contener código de producción/exportaciones; elimina todos los tests de este fichero.`,
        )
      }
      const isBrowserOnlyProject =
        /sin\s+@types\/node|no\s+incluir\s+@types\/node|no\s+@types\/node|\blib\b[^;\n]*\bdom\b|navegador|web\s+crypto/i.test(
          rulesJoined,
        ) && !/backend\s+node|servidor\s+node|express|fastify|nestjs/i.test(rulesJoined)
      const nodeImportMatch = /^\s*import\s+[\s\S]*?\s+from\s+['"]node:([a-z0-9_/-]+)['"]/m.exec(content)
      if (isBrowserOnlyProject && nodeImportMatch) {
        issues.push(
          `Importación de módulo Node ("node:${nodeImportMatch[1]}") incompatible con este proyecto navegador sin @types/node (TS2591): usa APIs estándar Web/ES2023 (ej. \`globalThis.crypto.getRandomValues(new Uint8Array(...))\` en lugar de \`node:crypto\`).`,
        )
      }
    }

    const requiresVerbatimTypeImports = rulesJoined.includes('verbatimmodulesyntax')
    const allowsTsExtensions =
      rulesJoined.includes('allowimportingtsextensions') || rulesJoined.includes('extensión .ts')

    // Verificar TODOS los imports relativos (incluso si depends_on_files está vacío, para evitar imports alucinados como "./types")
    const depsByLower = new Map<string, { path: string; content: string }>()
    const depsByBase = new Map<string, { path: string; content: string }>()
    if (dependencyContents) {
      for (const [depPath, depCode] of dependencyContents.entries()) {
        const norm = normalizePosixDir(depPath)
        depsByLower.set(norm.toLowerCase(), { path: norm, content: depCode })
        const base = norm.split('/').pop()?.toLowerCase()
        if (base && !depsByBase.has(base)) {
          depsByBase.set(base, { path: norm, content: depCode })
        }
      }
    }

    const allImportedLocalNames = new Set<string>()
    const importRe = /^\s*import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/gm
    let im: RegExpExecArray | null
    while ((im = importRe.exec(content)) !== null) {
      const isWholeImportType = Boolean(im[1])
      const clause = (im[2] || '').trim()
      const spec = (im[3] || '').trim()

      // Registrar todos los identificadores importados localmente (incluidos imports de terceros como vitest)
      const nsMatch = /\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(clause)
      if (nsMatch?.[1]) allImportedLocalNames.add(nsMatch[1])
      const defaultPart = clause.split(/[,\{]/)[0]?.trim()
      if (defaultPart && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(defaultPart)) {
        allImportedLocalNames.add(defaultPart)
      }
      const anyBrace = /\{([^}]+)\}/.exec(clause)
      if (anyBrace?.[1]) {
        for (const rawItem of anyBrace[1].split(',')) {
          const clean = rawItem.trim().replace(/^type\s+/, '').trim()
          if (!clean) continue
          const asParts = clean.split(/\s+as\s+/i)
          const origName = asParts[0]?.trim()
          const localName = (asParts[1] || asParts[0])?.trim()
          if (origName) allImportedLocalNames.add(origName)
          if (localName) allImportedLocalNames.add(localName)
        }
      }

      if (!spec.startsWith('./') && !spec.startsWith('../')) {
        // Validación simétrica (`source` y `test`) de paquetes externos contra allowedExternalPackages de Fase 1.5
        const effectiveAllowedPkgs =
          allowedExternalPackages ?? task?.allowed_external_packages ?? codingRules?.allowedExternalPackages
        if (
          Array.isArray(effectiveAllowedPkgs) &&
          !spec.startsWith('node:') &&
          !spec.startsWith('http://') &&
          !spec.startsWith('https://') &&
          !/\.(?:css|scss|less|svg|png|jpg|jpeg|webp|gif|woff2?|json|html|wasm)$/i.test(spec)
        ) {
          const basePkg = spec.startsWith('@')
            ? spec.split('/').slice(0, 2).join('/').toLowerCase()
            : spec.split('/')[0].toLowerCase()
          const allowedLower = new Set(effectiveAllowedPkgs.map((p) => p.trim().toLowerCase()).filter(Boolean))
          const isAllowed =
            allowedLower.has(basePkg) ||
            allowedLower.has(spec.toLowerCase()) ||
            Array.from(allowedLower).some((p) => spec.toLowerCase().startsWith(`${p}/`))
          if (!isAllowed) {
            issues.push(
              `Paquete externo no permitido "${spec}" (no declarado en allowedExternalPackages de Fase 1.5: [${effectiveAllowedPkgs.join(', ') || 'ninguno'}]).`,
            )
          }
        }
        continue
      }
      if (/\.(?:css|scss|less|svg|png|jpg|json|html)$/i.test(spec)) continue

      const resolvedRaw = resolveRelativePathFromFile(filePath, spec)
      const candidates = [
        resolvedRaw,
        `${resolvedRaw}.ts`,
        `${resolvedRaw}.tsx`,
        `${resolvedRaw}.js`,
        resolvedRaw.replace(/\.js$/i, '.ts'),
      ]
      let matchedDep: { path: string; content: string } | undefined
      for (const c of candidates) {
        const hit = depsByLower.get(c.toLowerCase())
        if (hit) {
          matchedDep = hit
          break
        }
      }

      if (!matchedDep) {
        const specBase = spec.split('/').pop()?.toLowerCase() || ''
        const baseCandidates = [specBase, `${specBase}.ts`, specBase.replace(/\.js$/i, '.ts')]
        for (const bc of baseCandidates) {
          const hit = depsByBase.get(bc)
          if (hit) {
            const expectedRel = computeRelativeImportPath(filePath, hit.path)
            issues.push(
              `Ruta de importación incorrecta "${spec}": el fichero "${hit.path}" debe importarse como "${expectedRel}".`,
            )
            matchedDep = hit
            break
          }
        }
      } else if (isTs && allowsTsExtensions && !/\.[a-z0-9]+$/i.test(spec) && matchedDep.path.endsWith('.ts')) {
        const expectedRel = computeRelativeImportPath(filePath, matchedDep.path)
        issues.push(
          `El import relativo "${spec}" debe incluir extensión explícita .ts ("${expectedRel}").`,
        )
      }

      if (!matchedDep) {
        const availableList =
          depsByLower.size > 0
            ? ` Dependencias reales disponibles: ${Array.from(depsByLower.values()).map((d) => `"${computeRelativeImportPath(filePath, d.path)}"`).join(', ')}.`
            : ' Este fichero NO tiene dependencias locales: define los tipos/constantes necesarios en este mismo fichero sin importar módulos locales inexistentes.'
        issues.push(`Import relativo a módulo inexistente "${spec}".${availableList}`)
        continue
      }

      const braceMatch = /\{([^}]+)\}/.exec(clause)
      if (braceMatch?.[1]) {
        const { valueSymbols, typeSymbols, hasWildcardReExport } = extractTsExportClassification(
          matchedDep.content,
        )
        const allExported = new Set([...valueSymbols, ...typeSymbols])
        const wrongTypeImports: string[] = []
        const wrongValueAsTypeImports: string[] = []
        const missingSymbols: string[] = []

        for (const rawItem of braceMatch[1].split(',')) {
          const trimmed = rawItem.trim()
          if (!trimmed) continue
          const isInlineType = /^type\s+/.test(trimmed)
          const clean = trimmed.replace(/^type\s+/, '').trim()
          const importedName = clean.split(/\s+as\s+/i)[0].trim()
          if (!importedName) continue

          if (!hasWildcardReExport && !allExported.has(importedName)) {
            missingSymbols.push(importedName)
          } else if (
            isTs &&
            requiresVerbatimTypeImports &&
            !isWholeImportType &&
            !isInlineType &&
            typeSymbols.has(importedName) &&
            !valueSymbols.has(importedName)
          ) {
            wrongTypeImports.push(importedName)
          } else if (
            isTs &&
            (isWholeImportType || isInlineType) &&
            valueSymbols.has(importedName) &&
            !typeSymbols.has(importedName)
          ) {
            // Verificar si realmente se usa como valor en tiempo de ejecución (no solo como tipo)
            const bodyNoImports = codeNoStrings.replace(
              /^\s*import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"][^'"]+['"]\s*;?/gm,
              '',
            )
            const valueUseRe = new RegExp(
              `(?<![.\\w$])${importedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(?:\\(|\\[|\\.|\\binstanceof\\b)`,
            )
            if (valueUseRe.test(bodyNoImports)) {
              wrongValueAsTypeImports.push(importedName)
            }
          }
        }

        if (missingSymbols.length > 0) {
          issues.push(
            `Símbolo(s) inexistente(s) importados desde "${spec}" (${matchedDep.path}): ${missingSymbols.join(', ')}. Símbolos realmente exportados: ${Array.from(allExported).slice(0, 24).join(', ')}.`,
          )
        }
        if (wrongTypeImports.length > 0) {
          issues.push(
            `Violación de verbatimModuleSyntax al importar desde "${spec}": los símbolos solo-tipo [${wrongTypeImports.join(', ')}] DEBEN importarse con \`import type { ... }\`.`,
          )
        }
        if (wrongValueAsTypeImports.length > 0) {
          issues.push(
            `Error TS1361 al importar desde "${spec}": los valores/funciones en tiempo de ejecución [${wrongValueAsTypeImports.join(', ')}] NO pueden importarse con \`import type\`; impórtalos con \`import { ... }\`.`,
          )
        }
      }
    }

    // Detectar símbolos exportados por dependencias reales que se usan en el fichero SIN haberse importado (TS2304)
    if (depsByLower.size > 0) {
      const bodyWithoutImports = codeNoStrings.replace(
        /^\s*import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"][^'"]+['"]\s*;?/gm,
        '',
      )
      const localDeclaredNames = new Set<string>()
      const declRe =
        /\b(?:const|let|var|function|class|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g
      let dm: RegExpExecArray | null
      while ((dm = declRe.exec(bodyWithoutImports)) !== null) {
        if (dm[1]) localDeclaredNames.add(dm[1])
      }

      const currentNormLower = normalizePosixDir(filePath).toLowerCase()
      for (const dep of depsByLower.values()) {
        if (dep.path.toLowerCase() === currentNormLower) continue
        const { valueSymbols, typeSymbols } = extractTsExportClassification(dep.content)
        const missingValSyms: string[] = []
        const missingTypeSyms: string[] = []

        for (const sym of valueSymbols) {
          if (
            sym.length < 3 ||
            COMMON_BUILTIN_IDENTIFIERS.has(sym) ||
            allImportedLocalNames.has(sym) ||
            localDeclaredNames.has(sym)
          ) {
            continue
          }
          const esc = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          // Referencia como valor (llamada, acceso a índice/propiedad, argumento, comparación), excluyendo `.sym` y clave `sym:`
          const refRe = new RegExp(`(?<![.\\w$])${esc}(?![\\w$])(?!\\s*:(?!:))`)
          if (refRe.test(bodyWithoutImports)) {
            missingValSyms.push(sym)
          }
        }

        for (const sym of typeSymbols) {
          if (
            valueSymbols.has(sym) ||
            sym.length < 3 ||
            COMMON_BUILTIN_IDENTIFIERS.has(sym) ||
            allImportedLocalNames.has(sym) ||
            localDeclaredNames.has(sym)
          ) {
            continue
          }
          const esc = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const typeRefRe = new RegExp(
            `(?:[:<,\\|&]\\s*|\\b(?:extends|implements|as|satisfies)\\s+)${esc}(?![\\w$])`,
          )
          if (typeRefRe.test(bodyWithoutImports)) {
            missingTypeSyms.push(sym)
          }
        }

        if (missingValSyms.length > 0 || missingTypeSyms.length > 0) {
          const relImport = computeRelativeImportPath(filePath, dep.path)
          const parts: string[] = []
          if (missingValSyms.length > 0) {
            parts.push(`valores [${missingValSyms.join(', ')}] con \`import { ${missingValSyms.join(', ')} } from "${relImport}"\``)
          }
          if (missingTypeSyms.length > 0) {
            parts.push(`tipos [${missingTypeSyms.join(', ')}] con \`import type { ${missingTypeSyms.join(', ')} } from "${relImport}"\``)
          }
          issues.push(`Símbolo(s) usado(s) sin importar (TS2304): importa ${parts.join(' y ')}.`)
        }
      }
    }

    // Validación determinista (0 LLM, 100 % agnóstica) de accesos `CONSTANTE.propiedad` sobre
    // constantes/enums con catálogo cerrado de claves importadas desde dependencias reales o `consumed_contracts`
    // (ej. detecta al instante `STORAGE_BUSINESS_LIMITS.maxOpsPerTransaction` cuando la clave real es `MAX_TRANSACTION_OPS`).
    const closedConstKeysBySymbol = new Map<string, { keys: Set<string>; sourceLabel: string }>()
    const extractClosedKeysFromBracedBody = (body: string): Set<string> | null => {
      // Si contiene spread `...` o firma dinámica de índice `[key: ...]`, el objeto no es cerrado
      if (/\.\.\./.test(body) || /\[\s*[A-Za-z_$][A-Za-z0-9_$]*\s*:/.test(body)) return null
      const keys = new Set<string>()
      let depth = 0
      let inQuote: string | null = null
      let tokenStart = 0
      const flushSegment = (seg: string) => {
        const clean = seg.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim()
        if (!clean) return
        const m = clean.match(/^(?:readonly\s+)?['"]?([A-Za-z_$][A-Za-z0-9_$]*)['"]?\s*(?:\??\s*:|=|$)/)
        if (m?.[1]) keys.add(m[1])
      }
      for (let i = 0; i < body.length; i++) {
        const ch = body[i]
        if (inQuote) {
          if (ch === '\\') {
            i++
            continue
          }
          if (ch === inQuote) inQuote = null
          continue
        }
        if (ch === "'" || ch === '"' || ch === '`') {
          inQuote = ch
          continue
        }
        if (ch === '{' || ch === '[' || ch === '(') depth++
        else if (ch === '}' || ch === ']' || ch === ')') depth = Math.max(0, depth - 1)
        else if ((ch === ',' || ch === ';') && depth === 0) {
          flushSegment(body.slice(tokenStart, i))
          tokenStart = i + 1
        }
      }
      flushSegment(body.slice(tokenStart))
      return keys.size >= 2 ? keys : null
    }
    const extractBalancedBraceContent = (src: string, openBraceIdx: number): string | null => {
      if (src[openBraceIdx] !== '{') return null
      let depth = 0
      let inQuote: string | null = null
      const maxScan = Math.min(src.length, openBraceIdx + 8000)
      for (let i = openBraceIdx; i < maxScan; i++) {
        const ch = src[i]
        if (inQuote) {
          if (ch === '\\') {
            i++
            continue
          }
          if (ch === inQuote) inQuote = null
          continue
        }
        if (ch === "'" || ch === '"' || ch === '`') {
          inQuote = ch
          continue
        }
        if (ch === '{') depth++
        else if (ch === '}') {
          depth--
          if (depth === 0) return src.slice(openBraceIdx + 1, i)
        }
      }
      return null
    }

    for (const dep of depsByLower.values()) {
      const depCode = dep.content || ''
      const constObjRe = /\b(?:export|pub|public)\s+(?:const|enum|readonly\s+class)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b[^={]*=\s*\{|\b(?:export|pub|public)\s+enum\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\{/g
      let cm: RegExpExecArray | null
      while ((cm = constObjRe.exec(depCode)) !== null) {
        const symName = cm[1] || cm[2]
        if (!symName) continue
        const openIdx = depCode.indexOf('{', cm.index + cm[0].length - 1)
        if (openIdx < 0) continue
        const body = extractBalancedBraceContent(depCode, openIdx)
        if (!body) continue
        const keys = extractClosedKeysFromBracedBody(body)
        if (keys) {
          closedConstKeysBySymbol.set(symName, { keys, sourceLabel: dep.path })
        }
      }
    }
    for (const cc of task?.consumed_contracts || []) {
      for (const s of cc.symbols) {
        if (closedConstKeysBySymbol.has(s.name)) continue
        if ((s.kind === 'const' || s.kind === 'enum') && s.fields && s.fields.length >= 2) {
          closedConstKeysBySymbol.set(s.name, {
            keys: new Set(s.fields.map((f) => f.name)),
            sourceLabel: cc.fromPath,
          })
        } else if (s.kind === 'const' && s.signature) {
          const openIdx = s.signature.indexOf('{')
          if (openIdx >= 0) {
            const body = extractBalancedBraceContent(s.signature, openIdx)
            const keys = body ? extractClosedKeysFromBracedBody(body) : null
            if (keys) {
              closedConstKeysBySymbol.set(s.name, { keys, sourceLabel: cc.fromPath })
            }
          }
        }
      }
    }

    if (closedConstKeysBySymbol.size > 0) {
      const IGNORED_BUILTIN_OBJECT_PROPS = new Set([
        'toString',
        'valueOf',
        'hasOwnProperty',
        'constructor',
        'prototype',
        'length',
        'keys',
        'values',
        'entries',
        'includes',
        'map',
        'filter',
        'forEach',
        'some',
        'every',
        'find',
        'slice',
        'join',
        'indexOf',
        'reduce',
        'flatMap',
      ])
      const bodyWithoutImports = codeNoStrings.replace(
        /^\s*import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"][^'"]+['"]\s*;?/gm,
        '',
      )
      const reportedInvalidProps = new Set<string>()
      for (const [symName, info] of closedConstKeysBySymbol.entries()) {
        if (!allImportedLocalNames.has(symName)) continue
        const escSym = symName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const memberAccessRe = new RegExp(`(?<![.\\w$])${escSym}\\.([A-Za-z_$][A-Za-z0-9_$]*)`, 'g')
        let mm: RegExpExecArray | null
        while ((mm = memberAccessRe.exec(bodyWithoutImports)) !== null) {
          const prop = mm[1]
          if (!prop || IGNORED_BUILTIN_OBJECT_PROPS.has(prop) || info.keys.has(prop)) continue
          const reportKey = `${symName}.${prop}`
          if (reportedInvalidProps.has(reportKey)) continue
          reportedInvalidProps.add(reportKey)
          issues.push(
            `Propiedad/clave inexistente "${symName}.${prop}" sobre el símbolo importado "${symName}" (${info.sourceLabel}). Claves reales disponibles: [${Array.from(info.keys).slice(0, 24).join(', ')}].`,
          )
        }
      }
    }

    // Validaciones específicas para pruebas unitarias en entorno Node puro (sin jsdom)
    if (kind === 'test') {
      if (/\bjest\.(?:fn|spyOn|mock)\s*\(/.test(codeNoStrings)) {
        issues.push(
          'El proyecto usa Vitest, no Jest: sustituye `jest.fn()` / `jest.spyOn()` por `vi.fn()` / `vi.spyOn()` importando `vi` desde `"vitest"`.',
        )
      }
      if (/^\s*(?:describe|it|test)\s*\(\s*['"`][^'"`\n]+['"`]\s*\)\s*\{/m.test(content)) {
        issues.push(
          'Error de sintaxis en test Vitest: falta el callback `, () =>` antes de `{` en `describe(...)` / `it(...)` (escribe `it("...", () => {`).',
        )
      }
      const mentionsNodeOnlyTests =
        /sin\s+jsdom|sin\s+happy-dom|node\s+puro|sin\s+dom|typeof\s+document\s*===\s*['"]undefined['"]/i.test(
          `${rulesJoined}\n${task?.responsabilidad_e_invariantes || ''}\n${task?.restricciones_especificas || ''}`,
        )
      if (/\.(?:skipIf|runIf)\([^)]*\)\s*\.\s*each\([^)]*\)\s*\.\s*forEach\s*\(/.test(content)) {
        issues.push('Sintaxis inválida de Vitest: no encadenes `.skipIf(...).each(...).forEach(...)`; usa `it.skipIf(...)(...)` o `describe.skipIf(...)`.')
      }
      if (mentionsNodeOnlyTests) {
        if (/\bnew\s+DOMParser\s*\(/.test(content) && !/typeof\s+DOMParser\b/.test(content)) {
          issues.push(
            'El proyecto ejecuta Vitest en Node puro (sin jsdom/happy-dom): `DOMParser` no existe en Node. Verifica el HTML usando aserciones sobre la cadena devuelta (ej. `expect(html).toContain(...)` / regex).',
          )
        }
        const usesDomGlobal = /\bdocument\.(?:createElement|getElementById|querySelector|body)\b/.test(content)
        const hasDomGuard =
          /\bskipIf\s*\(/.test(content) ||
          /typeof\s+document\s*[!=]==?\s*['"]undefined['"]/.test(content)
        if (usesDomGlobal && !hasDomGuard) {
          issues.push(
            'El proyecto ejecuta Vitest en Node puro (sin jsdom/happy-dom): no uses `document.*` sin envolver esos casos en `describe.skipIf(typeof document === "undefined")`.',
          )
        }
      }
    }

    // Guardrail anti-borrado en modo `fix`:
    // 1) En ficheros fuente, prohibir eliminar símbolos exportados que siguen siendo importados por otros ficheros.
    if (kind === 'source' && requiredExportedSymbols && requiredExportedSymbols.length > 0) {
      const { valueSymbols, typeSymbols } = extractTsExportClassification(content)
      const hasDefaultExport = /\bexport\s+default\b/.test(content)
      const missingConsumed = requiredExportedSymbols.filter((sym) => {
        if (sym === 'default') return !hasDefaultExport
        return !valueSymbols.has(sym) && !typeSymbols.has(sym)
      })
      if (missingConsumed.length > 0) {
        issues.push(
          `Guardrail anti-borrado: eliminaste o renombraste símbolo(s) exportado(s) requeridos por otros ficheros del proyecto: ${missingConsumed.map((s) => `\`${s}\``).join(', ')}. Restaura esos exports manteniendo compatibilidad con sus consumidores.`,
        )
      }
    }

    // 2) En ficheros de test en modo `fix`, prohibir desactivar tests existentes con `.skip(` o `.todo(`.
    if (kind === 'test' && existingContent && task?.mode === 'fix') {
      const hadSkip = /\b(?:it|test|describe)\.(?:skip|todo)\s*\(/.test(existingContent)
      const nowHasSkip = /\b(?:it|test|describe)\.(?:skip|todo)\s*\(/.test(content)
      if (!hadSkip && nowHasSkip) {
        issues.push(
          'Guardrail anti-borrado: en modo fix no puedes desactivar pruebas unitarias con `.skip(...)` ni `.todo(...)` para silenciar fallos; corrige el código o la aserción preservando todos los tests activos.',
        )
      }
    }
  }

  // Cobertura determinista agnóstica de símbolos objetivo en ficheros de pruebas unitarias:
  // todo `targetSymbol` declarado en `testCases[]` debe aparecer referenciado/ejercitado en el código
  // real de la suite (ignorando comentarios y cadenas de texto como títulos de `describe`/`it`).
  if (kind === 'test' && task?.test_target_symbols && task.test_target_symbols.length > 0) {
    const codeWithoutCommentsAndStrings = content
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:\\])\/\/.*$/gm, '$1 ')
      .replace(/^\s*#.*$/gm, ' ')
      .replace(/'(?:\\.|[^'\\\r\n])*'|"(?:\\.|[^"\\\r\n])*"|`(?:\\.|[^`\\])*`/g, ' ')
    const missingTargets: string[] = []
    for (const rawTarget of task.test_target_symbols) {
      const target = rawTarget.trim()
      if (!target) continue
      const parts = target
        .split(/\.|::/)
        .map((p) => p.trim())
        .filter(Boolean)
      const leafSym = parts[parts.length - 1] || target
      const escapedLeaf = leafSym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const re = new RegExp(`\\b${escapedLeaf}\\b`)
      if (!re.test(codeWithoutCommentsAndStrings)) {
        missingTargets.push(target)
      }
    }
    if (missingTargets.length > 0) {
      issues.push(
        `Cobertura contractual de test incompleta: el fichero de prueba no referencia ni ejercita el/los símbolo(s) objetivo declarado(s) en testCases: [${missingTargets.join(', ')}].`,
      )
    }
  }

  return {
    ok: issues.length === 0,
    issues,
  }
}

/**
 * Pool asíncrono de sub-agentes por componente/turno.
 * Permite despachar N ficheros en paralelo sin bloquear el modelo `primary`, resolver dependencias
 * internas y de disco (`depends_on_files`), ejecutar código→test en 2 pasos atómicos para máxima
 * coherencia, degradar a reintento serializado si el motor local satura el KV cache bajo concurrencia,
 * esperar con timeout configurable (`sub_agent_working`, 30s) y recolectar todos los archivos escritos.
 */
export class ComponentSubagentPool {
  private readonly jobsById = new Map<string, SubagentJobRecord>()
  private readonly jobIdsByFilePath = new Map<string, string>()
  private readonly taskSpecsByPath = new Map<string, SubagentFileTaskInput>()
  private readonly enrichment: SubagentEnrichmentContext
  private seq = 0
  /** Cola serializada de respaldo para reintentos cuando falla un slot paralelo (KV overflow / 5xx / timeout). */
  private serializedRetryTail: Promise<void> = Promise.resolve()
  /**
   * Semáforo por ciclo de vida completo de fichero (`generar -> auditar -> self_repair`) con prioridad
   * (`types=0`, `source/entrypoint=1`, `barrel=2`, `test/asset=3`). Evita el intercalado round-robin
   * cuando `maxConcurrency` es bajo (especialmente `1`), mantiene caliente la KV cache en `self_repair`
   * y desbloquea antes el camino crítico.
   */
  private activeFileExecutions = 0
  private readonly fileExecutionWaiters: Array<{
    priority: number
    seq: number
    resolve: () => void
    reject: (err: unknown) => void
  }> = []
  private fileWaiterSeq = 0

  constructor(enrichment: SubagentEnrichmentContext = {}) {
    this.enrichment = enrichment
  }

  private acquireFileExecutionSlot(
    priority: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'))
    }
    const effectiveLimit = Math.max(1, Math.floor(limit || 1))
    if (this.activeFileExecutions < effectiveLimit) {
      this.activeFileExecutions++
      return Promise.resolve()
    }
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        priority,
        seq: ++this.fileWaiterSeq,
        resolve: () => {
          cleanup()
          resolve()
        },
        reject: (err: unknown) => {
          cleanup()
          reject(err)
        },
      }
      const onAbort = () => {
        const idx = this.fileExecutionWaiters.indexOf(waiter)
        if (idx >= 0) this.fileExecutionWaiters.splice(idx, 1)
        waiter.reject(new DOMException('Aborted', 'AbortError'))
      }
      const cleanup = () => {
        if (signal) signal.removeEventListener('abort', onAbort)
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      this.fileExecutionWaiters.push(waiter)
      this.fileExecutionWaiters.sort((a, b) => a.priority - b.priority || a.seq - b.seq)
    })
  }

  private releaseFileExecutionSlot(limit: number): void {
    const effectiveLimit = Math.max(1, Math.floor(limit || 1))
    if (this.fileExecutionWaiters.length > 0 && this.activeFileExecutions <= effectiveLimit) {
      const next = this.fileExecutionWaiters.shift()
      if (next) {
        next.resolve()
        return
      }
    }
    this.activeFileExecutions = Math.max(0, this.activeFileExecutions - 1)
  }

  private enqueueSerializedRetry<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.serializedRetryTail.then(fn, fn)
    this.serializedRetryTail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /**
   * Detecta si esperar a `candidateDepJobId` desde `originJobId` formaría un ciclo de dependencias.
   */
  private wouldCreateDependencyCycle(originJobId: string, candidateDepJobId: string): boolean {
    const visited = new Set<string>([originJobId])
    const stack: string[] = [candidateDepJobId]
    while (stack.length > 0) {
      const curId = stack.pop()!
      if (curId === originJobId) return true
      if (visited.has(curId)) continue
      visited.add(curId)
      const curJob = this.jobsById.get(curId)
      if (!curJob) continue
      for (const depPath of curJob.dependsOnFiles) {
        const nextId = this.jobIdsByFilePath.get(depPath.toLowerCase())
        if (nextId) stack.push(nextId)
      }
    }
    return false
  }

  /**
   * Encola y arranca en segundo plano un sub-agente ligero para construir o corregir
   * un fichero de código y/o su fichero de prueba unitaria. Devuelve ACK inmediato.
   * El arranque se difiere a un microtask para garantizar que todas las llamadas paralelas
   * del mismo turno queden registradas antes de resolver `depends_on_files`.
   */
  enqueue(rawInput: SubagentFileTaskInput): {
    jobId: string
    status: 'queued' | 'rejected'
    componentId: string
    sourcePath?: string
    testPath?: string
    message: string
  } {
    const rawRecord = (rawInput || {}) as unknown as Record<string, unknown>
    const componentId =
      String(rawInput.id_componente ?? rawRecord.componentId ?? rawRecord.component_id ?? '').trim() ||
      this.enrichment.defaultComponentId ||
      'unknown_component'
    const mode: SubagentWorkMode =
      rawInput.mode === 'fix' || rawInput.mode === 'create'
        ? rawInput.mode
        : this.enrichment.defaultMode ?? 'create'

    const rawSourcePath =
      rawInput.ruta_codigo ??
      rawRecord.source_path ??
      rawRecord.sourcePath ??
      rawRecord.code_path ??
      rawRecord.codePath ??
      rawRecord.file_path ??
      rawRecord.filePath ??
      rawRecord.ruta_fichero ??
      rawRecord.path
    const rawTestPath =
      rawInput.ruta_test ??
      rawRecord.test_path ??
      rawRecord.testPath ??
      rawRecord.ruta_pruebas ??
      rawRecord.ruta_prueba

    const sourcePath = resolveSubagentTargetPath(rawSourcePath, 'source', this.enrichment)
    const testPath = resolveSubagentTargetPath(rawTestPath, 'test', this.enrichment)

    if (!sourcePath && !testPath) {
      return {
        jobId: '',
        status: 'rejected',
        componentId,
        message: `Error: debes indicar al menos "ruta_codigo" o "ruta_test" con extensión explícita (argumentos recibidos: ${Object.keys(rawRecord).join(', ') || 'ninguno'}).`,
      }
    }

    // Validar guardrails de ruta y extensión antes de arrancar
    for (const target of [sourcePath, testPath].filter((p): p is string => Boolean(p))) {
      if (!hasExplicitFileExtension(target)) {
        return {
          jobId: '',
          status: 'rejected',
          componentId,
          sourcePath,
          testPath,
          message: `Error: la ruta "${target}" carece de extensión explícita de fichero.`,
        }
      }
      const policy = evaluateFileWritePolicy({
        roleId: 'Component_Implementer',
        sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
        path: target,
        projectRootDir: this.enrichment.projectRootDir,
        projectId: this.enrichment.projectId,
      })
      if (!policy.allowed) {
        return {
          jobId: '',
          status: 'rejected',
          componentId,
          sourcePath,
          testPath,
          message: policy.reason || `Ruta bloqueada por guardrail: "${target}".`,
        }
      }
    }

    const jobId = `sub_${componentId.replace(/[^a-zA-Z0-9_-]+/g, '_')}_${++this.seq}`

    // En modo `fix`, hidratar automáticamente cualquier campo contractual omitido desde la especificación
    // original persistida en Fase 2 (`persistedFileTaskSpecs`), evitando reparaciones sin contexto.
    const persistedSpec =
      mode === 'fix'
        ? findPersistedSpecForPath(sourcePath, this.enrichment.persistedFileTaskSpecs) ||
          findPersistedSpecForPath(testPath, this.enrichment.persistedFileTaskSpecs)
        : undefined

    const rawDependsOnInput =
      rawInput.depends_on_files !== undefined ? rawInput.depends_on_files : persistedSpec?.depends_on_files
    const rawDependsOn: unknown[] = Array.isArray(rawDependsOnInput)
      ? rawDependsOnInput
      : typeof (rawDependsOnInput as unknown) === 'string'
        ? String(rawDependsOnInput)
            .split(/[,\n]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : []
    const dependsOnFiles = rawDependsOn
      .map((p) => resolveSubagentTargetPath(p, 'source', this.enrichment))
      .filter((p): p is string => Boolean(p) && p !== sourcePath && p !== testPath)

    trace('subagent.file_worker.enqueued', {
      jobId,
      componentId,
      mode,
      rawSourcePath: typeof rawSourcePath === 'string' ? rawSourcePath : undefined,
      rawTestPath: typeof rawTestPath === 'string' ? rawTestPath : undefined,
      resolvedSourcePath: sourcePath,
      resolvedTestPath: testPath,
      dependsOnFiles,
      hydratedFromPersistedSpec: Boolean(persistedSpec),
      projectRootDir: this.enrichment.projectRootDir,
      sourceDir: this.enrichment.sourceDir,
      testDir: this.enrichment.testDir,
    })

    const record: SubagentJobRecord = {
      jobId,
      componentId,
      mode,
      sourcePath,
      testPath,
      dependsOnFiles,
      status: 'queued',
      writtenFiles: [],
      exportedSymbols: [],
      partialSpecPaths: [],
      executionLogPaths: [],
      softAuditWarnings: [],
      summaryLine: '',
      startedAt: Date.now(),
      promise: Promise.resolve(),
    }

    this.jobsById.set(jobId, record)
    if (sourcePath) this.jobIdsByFilePath.set(sourcePath.toLowerCase(), jobId)
    if (testPath) this.jobIdsByFilePath.set(testPath.toLowerCase(), jobId)

    const normalizedTask: SubagentFileTaskInput = {
      ...(persistedSpec ? stripEphemeralFixFields(persistedSpec) : {}),
      ...rawInput,
      id_componente: componentId || persistedSpec?.id_componente || 'unknown_component',
      mode,
      ...(rawInput.file_kind ?? persistedSpec?.file_kind
        ? { file_kind: rawInput.file_kind ?? persistedSpec?.file_kind }
        : {}),
      ruta_codigo: sourcePath,
      ruta_test: testPath,
      depends_on_files: dependsOnFiles,
      ...(rawInput.exports_to_define ?? persistedSpec?.exports_to_define
        ? { exports_to_define: rawInput.exports_to_define ?? persistedSpec?.exports_to_define }
        : {}),
      ...(rawInput.consumed_contracts ?? persistedSpec?.consumed_contracts
        ? { consumed_contracts: rawInput.consumed_contracts ?? persistedSpec?.consumed_contracts }
        : {}),
      ...(rawInput.allowed_external_packages ?? persistedSpec?.allowed_external_packages
        ? {
            allowed_external_packages:
              rawInput.allowed_external_packages ?? persistedSpec?.allowed_external_packages,
          }
        : {}),
      ...(rawInput.importaciones ?? persistedSpec?.importaciones
        ? { importaciones: rawInput.importaciones ?? persistedSpec?.importaciones }
        : {}),
      ...(rawInput.interfaces_exportadas ?? persistedSpec?.interfaces_exportadas
        ? { interfaces_exportadas: rawInput.interfaces_exportadas ?? persistedSpec?.interfaces_exportadas }
        : {}),
      ...(rawInput.metodos_publicos ?? persistedSpec?.metodos_publicos
        ? { metodos_publicos: rawInput.metodos_publicos ?? persistedSpec?.metodos_publicos }
        : {}),
      ...(rawInput.interfaces_consumidas ?? persistedSpec?.interfaces_consumidas
        ? {
            interfaces_consumidas:
              rawInput.interfaces_consumidas ?? persistedSpec?.interfaces_consumidas,
          }
        : {}),
      ...(rawInput.responsabilidad_e_invariantes ?? persistedSpec?.responsabilidad_e_invariantes
        ? {
            responsabilidad_e_invariantes:
              rawInput.responsabilidad_e_invariantes ?? persistedSpec?.responsabilidad_e_invariantes,
          }
        : {}),
      ...(rawInput.casos_prueba_clave ?? persistedSpec?.casos_prueba_clave
        ? { casos_prueba_clave: rawInput.casos_prueba_clave ?? persistedSpec?.casos_prueba_clave }
        : {}),
      ...(rawInput.restricciones_especificas ?? persistedSpec?.restricciones_especificas
        ? {
            restricciones_especificas:
              rawInput.restricciones_especificas ?? persistedSpec?.restricciones_especificas,
          }
        : {}),
    }

    const contractSnapshot = stripEphemeralFixFields(normalizedTask)
    if (sourcePath) this.taskSpecsByPath.set(normalizePosixDir(sourcePath), contractSnapshot)
    if (testPath) this.taskSpecsByPath.set(normalizePosixDir(testPath), contractSnapshot)

    // Diferir un microtask para que todas las llamadas paralelas del mismo turno queden registradas
    // en `jobIdsByFilePath` antes de que `executeJob` resuelva sus `depends_on_files`.
    record.promise = Promise.resolve().then(() => this.executeJob(record, normalizedTask))

    const targets = [sourcePath, testPath].filter((p): p is string => Boolean(p))
    return {
      jobId,
      status: 'queued',
      componentId,
      sourcePath,
      testPath,
      message: `Sub-agent encolado (${jobId}) para ${targets.join(' y ')}.`,
    }
  }

  private async persistSingleFile(
    record: SubagentJobRecord,
    pf: { path: string; content: string; kind: 'source' | 'test' },
  ): Promise<GeneratedComponentFile> {
    const callbacks = this.enrichment.sessionId ? getSessionCallbacks(this.enrichment.sessionId) : undefined
    let persisted = false
    try {
      const fsRes = await executeFileSystemTool(
        'fs_write_file',
        {
          path: pf.path,
          content: pf.content,
          reason:
            record.mode === 'fix'
              ? `Sub-agent fix (${record.componentId}): ${pf.path}`
              : `Sub-agent create (${record.componentId}): ${pf.path}`,
        },
        {
          sessionId: this.enrichment.sessionId || 0,
          fsWriteMode: FsWriteMode.AUTO,
          onProposalCreated: callbacks?.onProposalCreated,
          guardrailContext: {
            roleId: 'Component_Implementer',
            sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
            projectRootDir: this.enrichment.projectRootDir,
            projectId: this.enrichment.projectId,
          },
        },
      )
      if (fsRes.output.includes('"blocked_by_guardrail"')) {
        trace('subagent.file_worker.write_blocked', {
          jobId: record.jobId,
          path: pf.path,
          output: fsRes.output,
        })
        throw new Error(`Escritura bloqueada en "${pf.path}": ${fsRes.output}`)
      }
      persisted = true
    } catch (fsErr) {
      if (fsErr instanceof Error && fsErr.message.startsWith('Escritura bloqueada')) {
        throw fsErr
      }
      trace('subagent.file_worker.write_fallback', {
        jobId: record.jobId,
        path: pf.path,
        error: fsErr instanceof Error ? fsErr.message : String(fsErr),
      })
      await writeWorkspaceFileDirect(pf.path, pf.content)
      persisted = true
    }

    if (!persisted) {
      throw new Error(`No se pudo persistir el fichero "${pf.path}".`)
    }

    // Verificar persistencia física real cuando hay una ruta de workspace activa configurada
    const activeWs = getActiveWorkspacePath()
    const writeTarget = getLastWorkspaceWriteTarget(pf.path)
    if (activeWs && writeTarget === 'virtual_only') {
      trace('subagent.file_worker.disk_persistence_warning', {
        jobId: record.jobId,
        path: pf.path,
        activeWorkspacePath: activeWs,
        writeTarget,
      })
      throw new Error(
        `El fichero "${pf.path}" no pudo persistirse en el disco del workspace (${activeWs}): permiso de carpeta o fallback Tether no disponible.`,
      )
    }

    return {
      path: pf.path,
      content: pf.content,
      description:
        pf.kind === 'test'
          ? `Pruebas unitarias de ${record.componentId} (${pf.path})`
          : `Implementación de ${record.componentId} (${pf.path})`,
    }
  }

  /**
   * Invoca el modelo `coding` para un único fichero objetivo con:
   * - Prefijo `system` inmutable + `promptCacheKey` para reutilizar KV cache entre slots paralelos.
   * - Timeout de inactividad adaptado a la concurrencia activa.
   * - Reintento adaptativo serializado (1 slot) si ocurre desbordamiento de KV (`context size exceeded`),
   *   error transitorio del runtime bajo concurrencia o truncado.
   * - Validación estática determinista + hasta 1 auto-reparación quirúrgica antes de devolver el código.
   */
  private async ensurePartialSpecPersisted(params: {
    record: SubagentJobRecord
    task: SubagentFileTaskInput
    filePath: string
    kind: 'source' | 'test'
    resolvedDependencies: ResolvedDependencyContext[]
  }): Promise<{ path: string; markdown: string }> {
    const partialSpecPath =
      ((params.kind === 'source' || params.kind === 'test') && params.task.partial_spec_path?.trim()) ||
      buildPhase2FileSpecDocPath(params.filePath, 'partial.spec.json', this.enrichment.projectRootDir)

    let markdown = ''
    try {
      const existing = await readWorkspaceFile(partialSpecPath)
      const content = existing?.content?.trim() || ''
      if (partialSpecPath.toLowerCase().endsWith('.json')) {
        if (content.startsWith('{')) {
          JSON.parse(content)
          markdown = content
        }
      } else {
        const hasRequiredSections =
          content.length > 40 &&
          /funcionalidad/i.test(content) &&
          /interfaz/i.test(content) &&
          /consume/i.test(content)
        if (hasRequiredSections) {
          markdown = content
        }
      }
    } catch {
      // No existe todavía en disco: se genera y persiste antes de invocar el sub-agente
    }

    if (!markdown) {
      if (partialSpecPath.toLowerCase().endsWith('.json')) {
        markdown = JSON.stringify(
          {
            schemaVersion: '1.0',
            generatedAt: new Date().toISOString(),
            componentId: params.task.id_componente,
            filePath: params.filePath,
            kind: params.kind,
            mode: params.record.mode,
            responsibility: params.task.responsabilidad_e_invariantes || `Implementar ${params.filePath}`,
            dependsOnFiles: params.task.depends_on_files || [],
            imports: params.task.importaciones || [],
            exportsToDefine: params.task.interfaces_exportadas || [],
            publicMethods: params.task.metodos_publicos || [],
            consumedInterfaces: params.task.interfaces_consumidas || [],
            testCases: params.task.casos_prueba_clave || [],
            resolvedDependencies: params.resolvedDependencies.map((d) => ({
              path: d.path,
              exports: d.exports,
            })),
            ...(params.record.mode === 'fix'
              ? {
                  errores_a_corregir: params.task.errores_a_corregir,
                  instrucciones_reparacion: params.task.instrucciones_reparacion,
                }
              : {}),
          },
          null,
          2,
        )
      } else {
        markdown = renderPartialFileSpecMarkdown({
          filePath: params.filePath,
          kind: params.kind,
          task: params.task,
          mode: params.record.mode,
          sourcePath: params.record.sourcePath,
          resolvedDependencies: params.resolvedDependencies,
        })
      }
      try {
        await writeWorkspaceFileDirect(partialSpecPath, markdown)
      } catch (specErr) {
        trace('subagent.file_worker.partial_spec_write_warning', {
          jobId: params.record.jobId,
          partialSpecPath,
          error: specErr instanceof Error ? specErr.message : String(specErr),
        })
      }
    }

    if (!params.record.partialSpecPaths.includes(partialSpecPath)) {
      params.record.partialSpecPaths.push(partialSpecPath)
    }
    return { path: partialSpecPath, markdown }
  }

  private async appendExecutionLogForFile(params: {
    record: SubagentJobRecord
    filePath: string
    kind: 'source' | 'test'
    partialSpecPath: string
    status: 'completed' | 'failed'
    exportedSymbols?: string[]
    softAuditWarnings?: string[]
    error?: string
  }): Promise<string> {
    const logPath = buildPhase2FileSpecDocPath(
      params.filePath,
      'execution.logs.md',
      this.enrichment.projectRootDir,
    )
    const entry = renderSubagentExecutionLogEntry({
      jobId: params.record.jobId,
      componentId: params.record.componentId,
      filePath: params.filePath,
      kind: params.kind,
      mode: params.record.mode,
      partialSpecPath: params.partialSpecPath,
      status: params.status,
      startedAt: params.record.startedAt,
      finishedAt: params.record.finishedAt || Date.now(),
      dependsOnFiles: params.record.dependsOnFiles,
      exportedSymbols: params.exportedSymbols,
      softAuditWarnings: params.softAuditWarnings,
      summaryLine: params.record.summaryLine,
      error: params.error,
    })

    let prior = ''
    try {
      const existing = await readWorkspaceFile(logPath)
      if (existing?.content?.trim()) {
        prior = existing.content.trim()
      }
    } catch {
      prior = ''
    }

    const header = `# Logs de Ejecución de Sub-Agentes — \`${params.filePath}\`\n\n`
    const fullLog = prior ? `${prior}\n\n---\n\n${entry}` : `${header}${entry}`

    try {
      await writeWorkspaceFileDirect(logPath, fullLog)
    } catch (logErr) {
      trace('subagent.file_worker.execution_log_write_warning', {
        jobId: params.record.jobId,
        logPath,
        error: logErr instanceof Error ? logErr.message : String(logErr),
      })
    }

    if (!params.record.executionLogPaths.includes(logPath)) {
      params.record.executionLogPaths.push(logPath)
    }
    return logPath
  }

  private async generateSingleTargetWithLlm(params: {
    record: SubagentJobRecord
    task: SubagentFileTaskInput
    targetPath: string
    kind: 'source' | 'test'
    existingContent?: string
    resolvedDependencies: ResolvedDependencyContext[]
    partialSpecMarkdown?: string
    partialSpecPath?: string
  }): Promise<{ path: string; content: string; kind: 'source' | 'test'; softAuditWarnings?: string[] }> {
    const gate = getConcurrencyGateForProfile('coding')
    const concurrencyLimit = gate.getLimit()
    const filePriority =
      params.task.file_kind === 'types'
        ? 0
        : params.kind === 'test' ||
            params.task.file_kind === 'test' ||
            params.task.file_kind === 'asset'
          ? 3
          : params.task.file_kind === 'barrel'
            ? 2
            : 1

    await this.acquireFileExecutionSlot(filePriority, concurrencyLimit, this.enrichment.signal)
    try {
      return await this.runSingleTargetGenerationLifecycle(params, gate, concurrencyLimit)
    } finally {
      this.releaseFileExecutionSlot(concurrencyLimit)
    }
  }

  private async runSingleTargetGenerationLifecycle(
    params: {
      record: SubagentJobRecord
      task: SubagentFileTaskInput
      targetPath: string
      kind: 'source' | 'test'
      existingContent?: string
      resolvedDependencies: ResolvedDependencyContext[]
      partialSpecMarkdown?: string
      partialSpecPath?: string
    },
    gate: ReturnType<typeof getConcurrencyGateForProfile>,
    concurrencyLimit: number,
  ): Promise<{ path: string; content: string; kind: 'source' | 'test' }> {
    const {
      record,
      task,
      targetPath,
      kind,
      existingContent,
      resolvedDependencies,
      partialSpecMarkdown,
      partialSpecPath,
    } = params
    const codingResolved = resolveEffectiveLlmConfig('coding')

    // Escalar el timeout de inactividad con la concurrencia para tolerar prefills en cola en LM Studio
    const requestTimeoutMs = Math.max(90_000, 60_000 + concurrencyLimit * 30_000)

    const consumerRefs =
      record.mode === 'fix' && kind === 'source'
        ? findConsumerImportedSymbols(targetPath, this.enrichment.projectFiles)
        : []
    const requiredExportedSymbols = Array.from(
      new Set(consumerRefs.flatMap((c) => c.symbols)),
    )

    const buildPromptsForStep = (compactMode: boolean) =>
      buildSubagentPrompts({
        task,
        mode: record.mode,
        sourcePath: kind === 'source' ? targetPath : undefined,
        testPath: kind === 'test' ? targetPath : undefined,
        enrichment: this.enrichment,
        existingSourceContent: kind === 'source' ? existingContent : undefined,
        existingTestContent: kind === 'test' ? existingContent : undefined,
        resolvedDependencies,
        consumerRefs,
        partialSpecMarkdown,
        partialSpecPath,
        concurrencyLimit,
        compactMode,
      })

    const initialPrompts = buildPromptsForStep(false)

    trace('subagent.file_worker.prompt_stats', {
      jobId: record.jobId,
      componentId: record.componentId,
      targetPath,
      kind,
      promptChars: initialPrompts.systemPrompt.length + initialPrompts.userPrompt.length,
      estimatedPromptTokens: Math.ceil(
        (initialPrompts.systemPrompt.length + initialPrompts.userPrompt.length) / 4,
      ),
      maxInputTokens: codingResolved.maxTokens,
      concurrencyLimit,
      promptCacheKey: initialPrompts.promptCacheKey,
    })

    const invokeOnce = async (
      scopeSuffix: string,
      messages: ChatMessage[],
      promptCacheKey: string,
      profileOverride: LlmModelProfile = 'coding',
    ) => {
      const effectiveGate =
        profileOverride === 'coding' ? gate : getConcurrencyGateForProfile(profileOverride)
      return streamChatCompletion({
        scopeId: `subagent_${record.jobId}_${kind}${scopeSuffix}`,
        modelProfile: profileOverride,
        promptCacheKey,
        messages,
        concurrencyGate: effectiveGate,
        requestTimeoutMs,
        signal: this.enrichment.signal,
      })
    }

    let activePrompts = initialPrompts
    let streamRes
    try {
      streamRes = await invokeOnce(
        '',
        [
          { role: 'system', content: activePrompts.systemPrompt },
          { role: 'user', content: activePrompts.userPrompt },
        ],
        activePrompts.promptCacheKey,
      )
    } catch (streamErr) {
      if (!isRetryableSubagentRuntimeError(streamErr)) {
        throw streamErr
      }
      // Reintento adaptativo serializado (1 slot a la vez) compactando únicamente la ENTRADA si hubo overflow de contexto
      const isCtxErr = isContextExceededError(streamErr)
      const retryPrompts = buildPromptsForStep(isCtxErr)
      activePrompts = retryPrompts

      trace('subagent.file_worker.adaptive_retry', {
        jobId: record.jobId,
        targetPath,
        reason: isCtxErr ? 'context_exceeded' : 'parallel_runtime_error',
        compactPromptChars: retryPrompts.systemPrompt.length + retryPrompts.userPrompt.length,
        originalError: streamErr instanceof Error ? streamErr.message : String(streamErr),
      })

      streamRes = await this.enqueueSerializedRetry(async () => {
        await new Promise((r) => setTimeout(r, 450))
        return invokeOnce(
          '_serialized_retry',
          [
            { role: 'system', content: retryPrompts.systemPrompt },
            { role: 'user', content: retryPrompts.userPrompt },
          ],
          retryPrompts.promptCacheKey,
        )
      })
    }

    const extractTarget = (raw: string) => {
      const parsed = parseSubagentOutputFiles({
        rawContent: raw,
        sourcePath: kind === 'source' ? targetPath : undefined,
        testPath: kind === 'test' ? targetPath : undefined,
      })
      return parsed.find((p) => p.path === targetPath) || parsed[0]
    }

    const buildValidationDepMap = async (candidateContent?: string): Promise<Map<string, string>> => {
      const depContentMap = new Map<string, string>()
      const targetNormLower = normalizePosixDir(targetPath).toLowerCase()
      const addIfValid = (p: string, c: string) => {
        const norm = normalizePosixDir(p)
        if (!norm || !c.trim() || norm.toLowerCase() === targetNormLower) return
        if (!depContentMap.has(norm)) depContentMap.set(norm, c)
      }
      for (const d of resolvedDependencies) {
        if (d.content) addIfValid(d.path, d.content)
      }
      // Incluir ficheros ya completados en el pool del componente (evita falsos positivos si el planificador omitió un hermano en depends_on_files)
      for (const otherJob of this.jobsById.values()) {
        if (otherJob.jobId === record.jobId || otherJob.status !== 'completed') continue
        for (const wf of otherJob.writtenFiles) {
          if (wf.path && wf.content && !isTestFilePath(wf.path)) {
            addIfValid(wf.path, wf.content)
          }
        }
      }
      // Resolver desde workspace cualquier import relativo referenciado en el código generado
      if (candidateContent) {
        const relImportRe = /^\s*(?:import|export)\s+[\s\S]*?\s+from\s+['"](\.\.?\/[^'"]+)['"]/gm
        let rm: RegExpExecArray | null
        while ((rm = relImportRe.exec(candidateContent)) !== null) {
          const spec = rm[1]
          if (/\.(?:css|scss|less|svg|png|jpg|json|html)$/i.test(spec)) continue
          const resolvedRaw = resolveRelativePathFromFile(targetPath, spec)
          const tryPaths = [resolvedRaw, `${resolvedRaw}.ts`, `${resolvedRaw}.tsx`, resolvedRaw.replace(/\.js$/i, '.ts')]
          for (const tp of tryPaths) {
            if (depContentMap.has(tp)) break
            const diskRead = await readWorkspaceFile(tp).catch(() => null)
            if (diskRead?.content) {
              addIfValid(tp, diskRead.content)
              break
            }
          }
        }
      }
      return depContentMap
    }

    const effectiveFileKind: SpecFileKind =
      task.file_kind || (kind === 'test' ? 'test' : 'source')
    const effectiveAllowedExternalPackages =
      task.allowed_external_packages ??
      this.enrichment.allowedExternalPackages ??
      this.enrichment.codingRules?.allowedExternalPackages
    const effectiveExportsToDefine: SpecExport[] = task.exports_to_define || []
    const effectiveConsumedContracts: ResolvedConsumedContract[] = task.consumed_contracts || []

    const isBlockingDeterministicStaticIssue = (iss: string): boolean =>
      iss.includes('truncada antes de cerrar') ||
      iss.includes('Falta el cierre <<<END_FILE>>>') ||
      iss.includes('Código incompleto o truncado') ||
      iss.includes('Import relativo a módulo inexistente') ||
      iss.includes('Símbolo(s) inexistente(s) importados') ||
      iss.includes('Paquete externo no permitido') ||
      iss.includes('Guardrail anti-borrado') ||
      iss.includes('Cobertura contractual de test incompleta')

    const evaluateCandidate = async (
      cand: { path: string; content: string; kind: 'source' | 'test'; unclosedMarker?: boolean } | undefined,
      finishReason: string | null | undefined,
      auditModelProfile: LlmModelProfile,
    ): Promise<{
      validation: StaticSubagentValidationResult
      staticIssues: string[]
      contractAudit: SubagentContractAuditResult
      combinedIssues: string[]
    }> => {
      if (!cand) {
        const emptyIssue = `La salida del sub-agente no contuvo código fuente válido para "${targetPath}".`
        return {
          validation: {
            ok: false,
            issues: [emptyIssue],
          },
          staticIssues: [emptyIssue],
          contractAudit: {
            verdict: 'FAIL',
            missingOrDriftedExports: [],
            invalidInternalImports: [],
            disallowedExternalPackages: [],
            missingValidationsOrFailureModes: [],
            issues: [`Sin código fuente generado para "${targetPath}".`],
            auditedBy: 'skipped',
          },
          combinedIssues: [`La salida del sub-agente no contuvo código fuente válido para "${targetPath}".`],
        }
      }

      const depMap = await buildValidationDepMap(cand.content)
      const staticVal = validateGeneratedSubagentCode({
        filePath: targetPath,
        kind,
        content: cand.content,
        finishReason,
        unclosedMarker: cand.unclosedMarker,
        dependencyContents: depMap,
        codingRules: this.enrichment.codingRules,
        allowedExternalPackages: effectiveAllowedExternalPackages,
        task,
        existingContent,
        requiredExportedSymbols,
      })

      // Enriquecer las dependencias visibles para el auditor con cualquier fichero real resuelto
      // en `depMap` (p. ej. imports transitivos de tipos en tests o hermanos ya completados en el pool),
      // evitando falsos positivos de `invalidInternalImports` sobre ficheros/símbolos reales en disco.
      const auditDependencies: ResolvedDependencyContext[] = resolvedDependencies.map((d) => ({
        ...d,
        exports:
          d.exports.length > 0 || !d.content
            ? d.exports
            : extractComponentInterfaceDigest({
                component: {
                  id: record.componentId,
                  name: record.componentId,
                  description: '',
                  dependsOn: [],
                  status: 'IN_BUILD',
                  files: [{ path: d.path, content: d.content }],
                },
              }).files.flatMap((df) => df.exports || []),
      }))
      const auditDepPathsLower = new Set(
        auditDependencies.map((d) => normalizePosixDir(d.path).toLowerCase()),
      )
      for (const [depPath, depContent] of depMap.entries()) {
        const normLower = normalizePosixDir(depPath).toLowerCase()
        if (auditDepPathsLower.has(normLower)) continue
        auditDepPathsLower.add(normLower)
        const extractedExports = extractComponentInterfaceDigest({
          component: {
            id: record.componentId,
            name: record.componentId,
            description: '',
            dependsOn: [],
            status: 'IN_BUILD',
            files: [{ path: depPath, content: depContent }],
          },
        }).files.flatMap((df) => df.exports || [])
        auditDependencies.push({
          path: depPath,
          exports: extractedExports,
          content: depContent,
        })
      }

      // En `mode: 'fix'` sobre un fichero existente (ya auditado en `create`), omitir la re-auditoría
      // semántica LLM completa (salvo override de test): el guardrail estático (anti-borrado de exports,
      // imports, test_target_symbols, sintaxis) + `checkCommand` / `vitest` reales validan la corrección
      // quirúrgica sin provocar rondas redundantes de 15–25 min en ficheros largos.
      const skipRedundantFixAudit =
        record.mode === 'fix' && Boolean(existingContent?.trim()) && !customContractAuditor
      const contractAudit: SubagentContractAuditResult = skipRedundantFixAudit
        ? {
            verdict: 'PASS',
            missingOrDriftedExports: [],
            invalidInternalImports: [],
            disallowedExternalPackages: [],
            missingValidationsOrFailureModes: [],
            issues: [],
            auditedBy: 'skipped',
            summary: 'Auditoría semántica LLM omitida en mode="fix" sobre fichero ya auditado (validado por guardrails estáticos + checkCommand).',
          }
        : await auditGeneratedFileContractWithLlm({
            jobId: record.jobId,
            filePath: targetPath,
            fileKind: effectiveFileKind,
            mode: record.mode,
            content: cand.content,
            exportsToDefine: effectiveExportsToDefine,
            consumedContracts: effectiveConsumedContracts,
            resolvedDependencies: auditDependencies,
            allowedExternalPackages: effectiveAllowedExternalPackages,
            modelProfile: auditModelProfile,
            signal: this.enrichment.signal,
          })

      const combinedIssues = Array.from(new Set([...staticVal.issues, ...contractAudit.issues]))
      return {
        validation: {
          ok: staticVal.ok && contractAudit.verdict === 'PASS',
          issues: combinedIssues,
        },
        staticIssues: staticVal.issues,
        contractAudit,
        combinedIssues,
      }
    }

    let candidate = extractTarget(streamRes.contentBuffer || '')
    let latestFinishReason = streamRes.finishReason
    if (!candidate) {
      trace('subagent.file_worker.empty_output', {
        jobId: record.jobId,
        targetPath,
        kind,
        finishReason: streamRes.finishReason,
        reasoningChars: streamRes.reasoningChars,
        contentChars: (streamRes.contentBuffer || '').length,
        toolCallsCount: streamRes.toolCalls.length,
      })
    }

    let evalState = await evaluateCandidate(candidate, latestFinishReason, 'coding')
    let validation = evalState.validation
    let contractAudit = evalState.contractAudit

    // Hasta 2 auto-reparaciones quirúrgicas si el validador estático o el auditor contractual detectan errores;
    // en el último reintento, si persiste la misma firma de error, escalar el auditor a perfil `primary`.
    const MAX_SELF_REPAIR_ATTEMPTS = 2
    let previousIssueSig = validation.issues.join('|')
    for (let repairAttempt = 1; repairAttempt <= MAX_SELF_REPAIR_ATTEMPTS && !validation.ok; repairAttempt++) {
      trace('subagent.file_worker.static_self_repair', {
        jobId: record.jobId,
        targetPath,
        kind,
        repairAttempt,
        issues: validation.issues,
      })
      const emptyReasoningHint =
        !candidate && streamRes.reasoningChars > 0
          ? [
              'IMPORTANTE: Tu respuesta anterior se agotó en razonamiento interno sin emitir el bloque de código. Omite razonamientos extensos y escribe el código fuente inmediatamente.',
            ]
          : []
      const repairPrompt = [
        `Tu respuesta anterior para "${targetPath}" falló la verificación contractual/estática previa a escritura (intento ${repairAttempt}/${MAX_SELF_REPAIR_ATTEMPTS}) por los siguientes motivos exactos:`,
        ...validation.issues.map((iss, idx) => `${idx + 1}. ${iss}`),
        ...emptyReasoningHint,
        '',
        `Devuelve AHORA la versión COMPLETA y CORREGIDA de "${targetPath}" resolviendo TODOS los puntos anteriores, usando EXCLUSIVAMENTE el formato:`,
        `<<<FILE:${targetPath}>>>`,
        `(código completo corregido)`,
        `<<<END_FILE>>>`,
      ].join('\n')

      try {
        // Escalado progresivo:
        // - Pasada 1 + self_repair_1 -> `coding` (rápido y paralelo, concurrencia 3).
        // - Ficheros `test` y `barrel` permanecen siempre en `coding` para evitar colas seriales
        //   de 10+ min en `primary` (`maxConcurrency: 1`, thinking) sobre pruebas/barriles.
        // - `self_repair_2` en `source`/`types` -> `primary` con prompt compacto (`compactMode: true`)
        //   e instrucción de concisión para evitar prompts de >70 KB y razonamientos desbocados.
        const canEscalateToPrimary =
          kind !== 'test' &&
          effectiveFileKind !== 'test' &&
          effectiveFileKind !== 'barrel' &&
          !(!candidate && streamRes.reasoningChars > 0)
        const repairModelProfile: LlmModelProfile =
          repairAttempt >= MAX_SELF_REPAIR_ATTEMPTS && canEscalateToPrimary ? 'primary' : 'coding'
        const repairBasePrompts =
          repairModelProfile === 'primary' ? buildPromptsForStep(true) : activePrompts
        const assistantDraftCap = repairModelProfile === 'primary' ? 20000 : 36000
        const primaryConciseHint =
          repairModelProfile === 'primary'
            ? '\nIMPORTANTE: Sé conciso en tu razonamiento interno (sin divagar); aplica directamente las correcciones enumeradas y emite el fichero completo.'
            : ''
        const repairRes = await invokeOnce(
          `_self_repair_${repairAttempt}`,
          [
            { role: 'system', content: repairBasePrompts.systemPrompt },
            { role: 'user', content: repairBasePrompts.userPrompt },
            ...(candidate?.content
              ? [
                  {
                    role: 'assistant' as const,
                    content: `<<<FILE:${targetPath}>>>\n${truncateForSubagentBudget(candidate.content, assistantDraftCap)}\n<<<END_FILE>>>`,
                  },
                ]
              : []),
            { role: 'user', content: `${repairPrompt}${primaryConciseHint}` },
          ],
          repairBasePrompts.promptCacheKey,
          repairModelProfile,
        )
        const repairedCandidate = extractTarget(repairRes.contentBuffer || '')
        if (repairedCandidate) {
          // Escalar auditoría a `primary` solo para `source` en el último reintento si persiste el mismo error
          const auditProfile: LlmModelProfile =
            effectiveFileKind === 'source' &&
            repairAttempt === MAX_SELF_REPAIR_ATTEMPTS &&
            previousIssueSig.length > 0
              ? 'primary'
              : 'coding'
          const nextEval = await evaluateCandidate(
            repairedCandidate,
            repairRes.finishReason,
            auditProfile,
          )
          if (
            nextEval.validation.ok ||
            nextEval.validation.issues.length <= validation.issues.length
          ) {
            candidate = repairedCandidate
            evalState = nextEval
            validation = nextEval.validation
            contractAudit = nextEval.contractAudit
            latestFinishReason = repairRes.finishReason
            previousIssueSig = validation.issues.join('|')
          }
        }
      } catch (repairErr) {
        trace('subagent.file_worker.static_self_repair_error', {
          jobId: record.jobId,
          targetPath,
          repairAttempt,
          error: repairErr instanceof Error ? repairErr.message : String(repairErr),
        })
      }
    }

    if (!candidate || !candidate.content.trim() || !isValidSourceCodeForPath(targetPath, candidate.content)) {
      throw new Error(
        validation.issues.length > 0
          ? validation.issues.join(' | ')
          : `La salida del sub-agente no contuvo código fuente válido para "${targetPath}".`,
      )
    }

    // Bloqueo SIMÉTRICO (`source` y `test`) SOLO para fallos objetivos/deterministas:
    // truncamiento fatal, errores bloqueantes del validador estático determinista, o incumplimientos
    // duros del auditor (`missingOrDriftedExports` / `disallowedExternalPackages`).
    // Si únicamente persisten avisos blandos del auditor LLM (`missingValidationsOrFailureModes` o
    // detalles finos de `invalidInternalImports` tras agotar `self_repair`), persistir a disco con
    // trazabilidad de avisos para no abortar en cascada ficheros dependientes y dejar que el compilador
    // y los tests reales (`checkCommand` + `testCommand` en Fase 2.3) verifiquen y reparen con evidencia real.
    const hasFatalTruncation =
      validation.issues.some(
        (i) =>
          i.includes('truncada antes de cerrar') ||
          i.includes('Falta el cierre <<<END_FILE>>>') ||
          i.includes('Código incompleto o truncado'),
      ) && (latestFinishReason === 'length' || Boolean(candidate.unclosedMarker))
    if (hasFatalTruncation) {
      throw new Error(`Código incompleto o truncado en "${targetPath}": ${validation.issues.join(' | ')}`)
    }

    const blockingStaticIssues = evalState.staticIssues.filter(isBlockingDeterministicStaticIssue)
    const nonBlockingStaticIssues = evalState.staticIssues.filter(
      (iss) => !isBlockingDeterministicStaticIssue(iss),
    )
    const { hardIssues: hardAuditIssues, softIssues: softAuditIssues } =
      classifyContractAuditFailures(contractAudit)

    if (blockingStaticIssues.length > 0 || hardAuditIssues.length > 0) {
      const reasonList = Array.from(new Set([...hardAuditIssues, ...blockingStaticIssues]))
      throw new Error(
        `Validación contractual/estática bloqueante en "${targetPath}" (${effectiveFileKind}): ${reasonList.join(' | ')}`,
      )
    }

    const residualSoftWarnings = Array.from(
      new Set([...nonBlockingStaticIssues, ...softAuditIssues]),
    )
    if (residualSoftWarnings.length > 0) {
      trace('subagent.file_worker.persisted_with_soft_audit_warnings', {
        jobId: record.jobId,
        targetPath,
        fileKind: effectiveFileKind,
        softAuditWarningsCount: residualSoftWarnings.length,
        softAuditWarnings: residualSoftWarnings,
      })
    }

    return {
      path: targetPath,
      content: candidate.content,
      kind,
      ...(residualSoftWarnings.length > 0 ? { softAuditWarnings: residualSoftWarnings } : {}),
    }
  }

  private async executeJob(record: SubagentJobRecord, task: SubagentFileTaskInput): Promise<void> {
    const requestedPaths = [record.sourcePath, record.testPath].filter((p): p is string => Boolean(p))
    try {
      // 1. Esperar dependencias internas (sin ciclos) y cargar su código real (del pool o de disco)
      const resolvedDependencies: ResolvedDependencyContext[] = []
      const seenDepPaths = new Set<string>()

      if (record.dependsOnFiles.length > 0) {
        const depJobsToWait: Array<{ depPath: string; job: SubagentJobRecord }> = []
        const diskOnlyDeps: string[] = []

        for (const depPath of record.dependsOnFiles) {
          const depJobId = this.jobIdsByFilePath.get(depPath.toLowerCase())
          if (depJobId && depJobId !== record.jobId) {
            const depJob = this.jobsById.get(depJobId)
            if (depJob && !this.wouldCreateDependencyCycle(record.jobId, depJobId)) {
              depJobsToWait.push({ depPath, job: depJob })
              continue
            }
          }
          diskOnlyDeps.push(depPath)
        }

        if (depJobsToWait.length > 0) {
          await Promise.allSettled(depJobsToWait.map((d) => d.job.promise))
          for (const { depPath, job: dj } of depJobsToWait) {
            const matchedFile =
              dj.writtenFiles.find((wf) => wf.path.toLowerCase() === depPath.toLowerCase()) ||
              dj.writtenFiles.find((wf) => wf.path === dj.sourcePath)

            if (matchedFile) {
              seenDepPaths.add(matchedFile.path.toLowerCase())
              resolvedDependencies.push({
                path: matchedFile.path,
                exports: dj.exportedSymbols,
                content: matchedFile.content,
              })
            } else if (dj.status === 'failed') {
              // Verificar si existía previamente en disco; si no, fallar rápido para no generar código alucinado
              const diskFallback = await readWorkspaceFile(depPath).catch(() => null)
              if (diskFallback?.content) {
                seenDepPaths.add(depPath.toLowerCase())
                resolvedDependencies.push({
                  path: depPath,
                  exports: [],
                  content: diskFallback.content,
                })
              } else {
                throw new Error(
                  `Dependencia requerida "${depPath}" falló (${dj.error || 'error desconocido'}) y no existe en disco.`,
                )
              }
            }
          }
        }

        // Cargar dependencias ya existentes en disco (de otros componentes del DAG o rondas previas)
        for (const depPath of diskOnlyDeps) {
          if (seenDepPaths.has(depPath.toLowerCase())) continue
          const readRes = await readWorkspaceFile(depPath).catch(() => null)
          if (readRes?.content) {
            seenDepPaths.add(depPath.toLowerCase())
            const miniDigest = extractComponentInterfaceDigest({
              component: {
                id: record.componentId,
                name: record.componentId,
                description: '',
                dependsOn: [],
                status: 'IN_BUILD',
                files: [{ path: depPath, content: readRes.content }],
              },
            })
            resolvedDependencies.push({
              path: depPath,
              exports: miniDigest.files.flatMap((df) => df.exports || []).slice(0, 120),
              content: readRes.content,
            })
          }
        }
      }

      record.status = 'running'

      // 2. En modo 'fix' (Fase 5 / incrementalCheck), leer automáticamente el contenido actual del fichero en disco
      let existingSourceContent: string | undefined
      let existingTestContent: string | undefined
      if (record.mode === 'fix') {
        if (record.sourcePath) {
          const readRes = await readWorkspaceFile(record.sourcePath).catch(() => null)
          if (readRes?.content) existingSourceContent = readRes.content
        }
        if (record.testPath) {
          const readRes = await readWorkspaceFile(record.testPath).catch(() => null)
          if (readRes?.content) existingTestContent = readRes.content
        }

        // 2b. Enriquecer `resolvedDependencies` con los imports locales reales que el fichero existente
        // ya usa en disco (p. ej. `domain-rules.constants.ts` importando `./domain-rules.types.ts` aunque
        // el `.spec.json` original tuviese `dependsOnFiles: []`).
        const extractLocalRelativeSpecifiers = (code: string): string[] => {
          const specs: string[] = []
          const jsImportRe = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+['"](\.[^'"]+)['"]/g
          let m: RegExpExecArray | null
          while ((m = jsImportRe.exec(code)) !== null) {
            if (m[1]) specs.push(m[1].trim())
          }
          const pyRelImportRe = /^\s*from\s+(\.[A-Za-z0-9_.]*)\s+import\b/gm
          while ((m = pyRelImportRe.exec(code)) !== null) {
            if (m[1]) {
              const dots = m[1].match(/^\.+/)?.[0].length || 1
              const modPart = m[1].slice(dots).replace(/\./g, '/')
              const prefix = dots === 1 ? './' : '../'.repeat(dots - 1)
              if (modPart) specs.push(`${prefix}${modPart}.py`)
            }
          }
          return Array.from(new Set(specs))
        }

        const existingPairs: Array<{ filePath: string; content: string }> = []
        if (record.sourcePath && existingSourceContent) {
          existingPairs.push({ filePath: record.sourcePath, content: existingSourceContent })
        }
        if (record.testPath && existingTestContent) {
          existingPairs.push({ filePath: record.testPath, content: existingTestContent })
        }
        for (const pair of existingPairs) {
          const localSpecs = extractLocalRelativeSpecifiers(pair.content)
          for (const spec of localSpecs) {
            const rawResolved = resolveRelativePathFromFile(pair.filePath, spec)
            const candidates = [
              rawResolved,
              `${rawResolved}.ts`,
              `${rawResolved}.tsx`,
              rawResolved.replace(/\.js$/i, '.ts'),
              `${rawResolved}/index.ts`,
            ]
            for (const cand of candidates) {
              const normCand = normalizePosixDir(cand)
              if (seenDepPaths.has(normCand.toLowerCase())) break
              const depDisk = await readWorkspaceFile(normCand).catch(() => null)
              if (depDisk?.content) {
                seenDepPaths.add(normCand.toLowerCase())
                const miniDigest = extractComponentInterfaceDigest({
                  component: {
                    id: record.componentId,
                    name: record.componentId,
                    description: '',
                    dependsOn: [],
                    status: 'IN_BUILD',
                    files: [{ path: normCand, content: depDisk.content }],
                  },
                })
                resolvedDependencies.push({
                  path: normCand,
                  exports: miniDigest.files.flatMap((df) => df.exports || []).slice(0, 120),
                  content: depDisk.content,
                })
                if (!record.dependsOnFiles.some((d) => d.toLowerCase() === normCand.toLowerCase())) {
                  record.dependsOnFiles.push(normCand)
                }
                break
              }
            }
          }
        }
      }

      // 2c. Resolución transitiva de 1 salto para dependencias que son `barrel` (p. ej. `tests/.../index.test.ts`
      // importando únicamente `src/.../index.ts`): si una dependencia solo re-exporta símbolos desde módulos
      // hermanos locales, cargar esos módulos origen (hasta 4 ficheros) para que el sub-agente de tests
      // vea claves reales de constantes y formas exactas en lugar de inferirlas a ciegas.
      if (record.testPath && resolvedDependencies.length > 0) {
        const barrelReExportRe = /(?:export|import)\s+(?:type\s+)?[\s\S]*?\s+from\s+['"](\.[^'"]+)['"]/g
        const extraBarrelDeps: ResolvedDependencyContext[] = []
        const MAX_TRANSITIVE_BARREL_DEPS = 6
        for (const dep of resolvedDependencies) {
          if (extraBarrelDeps.length >= MAX_TRANSITIVE_BARREL_DEPS) break
          const depContent = dep.content || ''
          if (!depContent.trim()) continue
          const isLikelyBarrel =
            /(?:^|\/)(?:index|__init__|mod)\.[a-z0-9]+$/i.test(dep.path) ||
            /^\s*export\s+(?:type\s+)?(?:\*|\{[^}]+\})\s+from\s+['"]\./m.test(depContent)
          if (!isLikelyBarrel) continue
          barrelReExportRe.lastIndex = 0
          let bm: RegExpExecArray | null
          while ((bm = barrelReExportRe.exec(depContent)) !== null) {
            if (extraBarrelDeps.length >= MAX_TRANSITIVE_BARREL_DEPS) break
            const spec = (bm[1] || '').trim()
            if (!spec) continue
            const rawResolved = resolveRelativePathFromFile(dep.path, spec)
            const candidates = [
              rawResolved,
              `${rawResolved}.ts`,
              `${rawResolved}.tsx`,
              rawResolved.replace(/\.js$/i, '.ts'),
            ]
            for (const cand of candidates) {
              const normCand = normalizePosixDir(cand)
              if (seenDepPaths.has(normCand.toLowerCase())) break
              const originDisk = await readWorkspaceFile(normCand).catch(() => null)
              if (originDisk?.content) {
                seenDepPaths.add(normCand.toLowerCase())
                const miniDigest = extractComponentInterfaceDigest({
                  component: {
                    id: record.componentId,
                    name: record.componentId,
                    description: '',
                    dependsOn: [],
                    status: 'IN_BUILD',
                    files: [{ path: normCand, content: originDisk.content }],
                  },
                })
                extraBarrelDeps.push({
                  path: normCand,
                  exports: miniDigest.files.flatMap((df) => df.exports || []).slice(0, 80),
                  content: originDisk.content,
                })
                break
              }
            }
          }
        }
        if (extraBarrelDeps.length > 0) {
          resolvedDependencies.push(...extraBarrelDeps)
        }
      }

      const written: GeneratedComponentFile[] = []
      const stepErrors: string[] = []
      const softAuditWarningsByKind: { source: string[]; test: string[] } = {
        source: [],
        test: [],
      }
      let sourcePartialSpec: { path: string; markdown: string } | undefined
      let testPartialSpec: { path: string; markdown: string } | undefined

      if (customSubagentRunner) {
        // Persistir [file].partial.spec.md ANTES de invocar al sub-agente (tanto funcionalidad como prueba unitaria)
        if (record.sourcePath) {
          sourcePartialSpec = await this.ensurePartialSpecPersisted({
            record,
            task,
            filePath: record.sourcePath,
            kind: 'source',
            resolvedDependencies,
          })
        }
        if (record.testPath) {
          testPartialSpec = await this.ensurePartialSpecPersisted({
            record,
            task,
            filePath: record.testPath,
            kind: 'test',
            resolvedDependencies,
          })
        }
        // Ruta determinista de pruebas unitarias con runner inyectado
        const customConsumerRefs =
          record.mode === 'fix' && record.sourcePath
            ? findConsumerImportedSymbols(record.sourcePath, this.enrichment.projectFiles)
            : []
        const { systemPrompt, userPrompt } = buildSubagentPrompts({
          task,
          mode: record.mode,
          sourcePath: record.sourcePath,
          testPath: record.testPath,
          enrichment: this.enrichment,
          existingSourceContent,
          existingTestContent,
          resolvedDependencies,
          consumerRefs: customConsumerRefs,
          partialSpecMarkdown: sourcePartialSpec?.markdown || testPartialSpec?.markdown,
          partialSpecPath: sourcePartialSpec?.path || testPartialSpec?.path,
        })
        const customRes = await customSubagentRunner({
          jobId: record.jobId,
          task,
          systemPrompt,
          userPrompt,
          enrichment: this.enrichment,
        })
        let parsedFiles: Array<{ path: string; content: string; kind: 'source' | 'test' }> = []
        if (customRes.sourceCode && record.sourcePath) {
          parsedFiles.push({
            path: record.sourcePath,
            content: extractCleanSourceCode(customRes.sourceCode, record.sourcePath),
            kind: 'source',
          })
        }
        if (customRes.testCode && record.testPath) {
          parsedFiles.push({
            path: record.testPath,
            content: extractCleanSourceCode(customRes.testCode, record.testPath),
            kind: 'test',
          })
        }
        if (parsedFiles.length === 0 && customRes.content) {
          parsedFiles = parseSubagentOutputFiles({
            rawContent: customRes.content,
            sourcePath: record.sourcePath,
            testPath: record.testPath,
          })
        }
        for (const pf of parsedFiles) {
          if (!pf.content.trim() || !isValidSourceCodeForPath(pf.path, pf.content)) {
            stepErrors.push(`Contenido inválido descartado para "${pf.path}".`)
            continue
          }
          if (hasSubagentContractAuditorOverride()) {
            const pfKind: SpecFileKind =
              task.file_kind || (pf.kind === 'test' ? 'test' : 'source')
            const auditRes = await auditGeneratedFileContractWithLlm({
              jobId: record.jobId,
              filePath: pf.path,
              fileKind: pfKind,
              mode: record.mode,
              content: pf.content,
              exportsToDefine: task.exports_to_define || [],
              consumedContracts: task.consumed_contracts || [],
              resolvedDependencies,
              allowedExternalPackages:
                task.allowed_external_packages ??
                this.enrichment.allowedExternalPackages ??
                this.enrichment.codingRules?.allowedExternalPackages,
              modelProfile: 'coding',
              signal: this.enrichment.signal,
            })
            if (auditRes.verdict === 'FAIL') {
              const { hardIssues, softIssues } = classifyContractAuditFailures(auditRes)
              if (hardIssues.length > 0) {
                stepErrors.push(
                  `Auditoría contractual bloqueante en "${pf.path}" (${pfKind}): ${hardIssues.join(' | ')}`,
                )
                continue
              }
              if (softIssues.length > 0) {
                if (pf.kind === 'test') softAuditWarningsByKind.test.push(...softIssues)
                else softAuditWarningsByKind.source.push(...softIssues)
                trace('subagent.file_worker.persisted_with_soft_audit_warnings', {
                  jobId: record.jobId,
                  targetPath: pf.path,
                  fileKind: pfKind,
                  softAuditWarningsCount: softIssues.length,
                  softAuditWarnings: softIssues,
                })
              }
            }
          }
          const persistedFile = await this.persistSingleFile(record, pf)
          written.push(persistedFile)
        }
      } else {
        // Ruta LLM real: ejecución atómica 1-fichero-por-llamada (primero código fuente, luego test con el código real)
        let persistedSourceFile: GeneratedComponentFile | undefined
        if (record.sourcePath) {
          sourcePartialSpec = await this.ensurePartialSpecPersisted({
            record,
            task,
            filePath: record.sourcePath,
            kind: 'source',
            resolvedDependencies,
          })
          const generatedSource = await this.generateSingleTargetWithLlm({
            record,
            task,
            targetPath: record.sourcePath,
            kind: 'source',
            existingContent: existingSourceContent,
            resolvedDependencies,
            partialSpecMarkdown: sourcePartialSpec.markdown,
            partialSpecPath: sourcePartialSpec.path,
          })
          if (generatedSource.softAuditWarnings?.length) {
            softAuditWarningsByKind.source.push(...generatedSource.softAuditWarnings)
          }
          persistedSourceFile = await this.persistSingleFile(record, generatedSource)
          written.push(persistedSourceFile)
        }

        if (record.testPath) {
          const testDeps = [...resolvedDependencies]
          if (persistedSourceFile) {
            const srcDigest = extractComponentInterfaceDigest({
              component: {
                id: record.componentId,
                name: record.componentId,
                description: '',
                dependsOn: [],
                status: 'IN_BUILD',
                files: [persistedSourceFile],
              },
            })
            testDeps.push({
              path: persistedSourceFile.path,
              exports: srcDigest.files.flatMap((df) => df.exports || []).slice(0, 24),
              content: persistedSourceFile.content,
            })
          }
          testPartialSpec = await this.ensurePartialSpecPersisted({
            record,
            task,
            filePath: record.testPath,
            kind: 'test',
            resolvedDependencies: testDeps,
          })
          try {
            const generatedTest = await this.generateSingleTargetWithLlm({
              record,
              task,
              targetPath: record.testPath,
              kind: 'test',
              existingContent: existingTestContent,
              resolvedDependencies: testDeps,
              partialSpecMarkdown: testPartialSpec.markdown,
              partialSpecPath: testPartialSpec.path,
            })
            if (generatedTest.softAuditWarnings?.length) {
              softAuditWarningsByKind.test.push(...generatedTest.softAuditWarnings)
            }
            const persistedTest = await this.persistSingleFile(record, generatedTest)
            written.push(persistedTest)
          } catch (testErr) {
            stepErrors.push(
              `Test "${record.testPath}": ${testErr instanceof Error ? testErr.message : String(testErr)}`,
            )
          }
        }
      }

      // 5. Extraer firmas reales exportadas si se escribió código fuente (incluso si el test falló, el fuente queda disponible)
      const sourceWritten = written.find((f) => f.path === record.sourcePath)
      if (sourceWritten) {
        const miniDigest = extractComponentInterfaceDigest({
          component: {
            id: record.componentId,
            name: record.componentId,
            description: '',
            dependsOn: [],
            status: 'IN_BUILD',
            files: [sourceWritten],
          },
        })
        record.exportedSymbols = miniDigest.files.flatMap((df) => df.exports || []).slice(0, 120)
      }
      record.writtenFiles = written

      // Verificar completitud estricta: TODOS los ficheros solicitados en este job deben haberse escrito
      const writtenPathSet = new Set(written.map((w) => w.path.toLowerCase()))
      const missingRequested = requestedPaths.filter((p) => !writtenPathSet.has(p.toLowerCase()))
      if (missingRequested.length > 0) {
        throw new Error(
          stepErrors.length > 0
            ? stepErrors.join(' | ')
            : `Faltaron por persistir fichero(s) solicitados: ${missingRequested.join(', ')}.`,
        )
      }

      const allSoftWarnings = Array.from(
        new Set([...softAuditWarningsByKind.source, ...softAuditWarningsByKind.test]),
      )
      record.softAuditWarnings = allSoftWarnings
      record.status = 'completed'
      record.finishedAt = Date.now()
      const baseSummaryLine = formatSubagentCompletionLine({
        mode: record.mode,
        writtenPaths: written.map((w) => w.path),
      })
      record.summaryLine =
        allSoftWarnings.length > 0
          ? `${baseSummaryLine} (persistido con ${allSoftWarnings.length} aviso(s) residuales de auditoría LLM para verificación por compilador/tests)`
          : baseSummaryLine

      if (record.sourcePath) {
        await this.appendExecutionLogForFile({
          record,
          filePath: record.sourcePath,
          kind: 'source',
          partialSpecPath:
            sourcePartialSpec?.path ||
            buildPhase2FileSpecDocPath(record.sourcePath, 'partial.spec.md', this.enrichment.projectRootDir),
          status: 'completed',
          exportedSymbols: record.exportedSymbols,
          softAuditWarnings:
            softAuditWarningsByKind.source.length > 0 ? softAuditWarningsByKind.source : undefined,
        })
      }
      if (record.testPath) {
        await this.appendExecutionLogForFile({
          record,
          filePath: record.testPath,
          kind: 'test',
          partialSpecPath:
            testPartialSpec?.path ||
            buildPhase2FileSpecDocPath(record.testPath, 'partial.spec.md', this.enrichment.projectRootDir),
          status: 'completed',
          softAuditWarnings:
            softAuditWarningsByKind.test.length > 0 ? softAuditWarningsByKind.test : undefined,
        })
      }

      trace('subagent.file_worker.completed', {
        jobId: record.jobId,
        componentId: record.componentId,
        mode: record.mode,
        files: written.map((w) => w.path),
        partialSpecPaths: record.partialSpecPaths,
        executionLogPaths: record.executionLogPaths,
        durationMs: record.finishedAt - record.startedAt,
      })
      this.enrichment.onStatusLine?.(record.summaryLine, record)
    } catch (err) {
      record.status = 'failed'
      record.finishedAt = Date.now()
      record.error = err instanceof Error ? err.message : String(err)
      record.summaryLine = formatSubagentCompletionLine({
        mode: record.mode,
        writtenPaths: record.writtenFiles.map((w) => w.path),
        error: record.error,
        requestedPaths,
      })

      if (record.sourcePath) {
        const srcWritten = record.writtenFiles.some((wf) => wf.path === record.sourcePath)
        await this.appendExecutionLogForFile({
          record,
          filePath: record.sourcePath,
          kind: 'source',
          partialSpecPath: buildPhase2FileSpecDocPath(
            record.sourcePath,
            'partial.spec.md',
            this.enrichment.projectRootDir,
          ),
          status: srcWritten ? 'completed' : 'failed',
          exportedSymbols: record.exportedSymbols,
          error: srcWritten ? undefined : record.error,
        })
      }
      if (record.testPath) {
        const tstWritten = record.writtenFiles.some((wf) => wf.path === record.testPath)
        await this.appendExecutionLogForFile({
          record,
          filePath: record.testPath,
          kind: 'test',
          partialSpecPath: buildPhase2FileSpecDocPath(
            record.testPath,
            'partial.spec.md',
            this.enrichment.projectRootDir,
          ),
          status: tstWritten ? 'completed' : 'failed',
          error: tstWritten ? undefined : record.error,
        })
      }

      trace('subagent.file_worker.failed', {
        jobId: record.jobId,
        componentId: record.componentId,
        mode: record.mode,
        writtenCount: record.writtenFiles.length,
        error: record.error,
      })
      this.enrichment.onStatusLine?.(record.summaryLine, record)
    }
  }

  private getJobsForComponent(componentId?: string): SubagentJobRecord[] {
    const all = Array.from(this.jobsById.values())
    const clean = (componentId || '').trim()
    if (!clean || clean === '__all__' || clean === '*') return all
    const filtered = all.filter((j) => j.componentId.toLowerCase() === clean.toLowerCase())
    return filtered.length > 0 ? filtered : all
  }

  /**
   * Espera bloqueante hasta que `pending === 0` o venza el timeout (por defecto 30s).
   * Nunca lanza error por timeout: devuelve cuántos sub-agentes siguen trabajando.
   */
  async waitForWorking(componentId: string, timeoutMs?: number): Promise<SubagentWorkingSnapshot> {
    const effectiveTimeout = getEffectiveSubagentWorkingTimeoutMs(
      timeoutMs ?? this.enrichment.workingTimeoutMs,
    )
    const jobs = this.getJobsForComponent(componentId)
    const pendingJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'running')

    let timedOut = false
    if (pendingJobs.length > 0) {
      let timerId: ReturnType<typeof setTimeout> | undefined
      const timeoutPromise = new Promise<'timeout'>((resolve) => {
        timerId = setTimeout(() => resolve('timeout'), effectiveTimeout)
      })
      const donePromise = Promise.allSettled(pendingJobs.map((j) => j.promise)).then(() => 'done' as const)
      const winner = await Promise.race([donePromise, timeoutPromise])
      if (timerId !== undefined) clearTimeout(timerId)
      timedOut = winner === 'timeout'
    }

    const refreshed = this.getJobsForComponent(componentId)
    const queued = refreshed.filter((j) => j.status === 'queued').length
    const running = refreshed.filter((j) => j.status === 'running').length
    const pending = queued + running
    const completed = refreshed.filter((j) => j.status === 'completed')
    const writtenPathSet = new Set<string>()
    for (const job of refreshed) {
      for (const wf of job.writtenFiles) {
        writtenPathSet.add(wf.path.toLowerCase())
      }
    }
    const failed = refreshed.filter((j) => {
      if (j.status !== 'failed') return false
      const req = [j.sourcePath, j.testPath].filter((p): p is string => Boolean(p))
      // Si un reintento posterior ya escribió todos los ficheros de este job, considerarlo subsanado
      if (req.length > 0 && req.every((p) => writtenPathSet.has(p.toLowerCase()))) {
        return false
      }
      return true
    })

    const completedFiles: SubagentWorkingSnapshot['completedFiles'] = []
    for (const job of [...completed, ...failed]) {
      for (const wf of job.writtenFiles) {
        completedFiles.push({
          path: wf.path,
          kind: wf.path === job.testPath ? 'test' : 'source',
          ...(wf.path === job.sourcePath && job.exportedSymbols.length > 0
            ? { exportedSymbols: job.exportedSymbols }
            : {}),
        })
      }
    }

    const failedJobs = failed.map((j) => ({
      jobId: j.jobId,
      sourcePath: j.sourcePath,
      testPath: j.testPath,
      error: j.error || 'Error desconocido en sub-agente.',
    }))

    const summaryLines = [...completed, ...failed].map((j) => j.summaryLine).filter(Boolean)

    let message: string
    if (pending > 0) {
      message = `Quedan ${pending} sub-agentes trabajando (completados hasta ahora: ${completed.length}${
        failed.length > 0 ? `, fallidos: ${failed.length}` : ''
      }). Vuelve a invocar "${SUB_AGENT_WORKING_TOOL_NAME}" para seguir esperando.`
    } else if (refreshed.length === 0) {
      message = `No hay sub-agentes registrados todavía para "${componentId}". Debes invocar "${SUB_AGENT_TOOL_NAME}" por cada fichero del diseño.`
    } else if (failed.length > 0) {
      message = `Quedan 0 sub-agentes trabajando. Completados: ${completed.length}, fallidos: ${failed.length}. Revisa los ficheros fallidos o faltantes y vuelve a invocar "${SUB_AGENT_TOOL_NAME}" para subsanarlos.`
    } else {
      message = `Quedan 0 sub-agentes trabajando. Todos los sub-agentes finalizaron sin fallos (${completedFiles.length} fichero(s) escritos). Si todos los ficheros del diseño ya están creados, cierra inmediatamente redactando la especificación técnica final sin releer ficheros con fs_read_file (Fase 3 ejecutará la compilación y pruebas reales).`
    }

    return {
      componentId,
      pending,
      running,
      queued,
      completedCount: completed.length,
      failedCount: failed.length,
      timedOut: timedOut && pending > 0,
      completedFiles,
      failedJobs,
      summaryLines,
      message,
    }
  }

  /**
   * Espera a que todos los sub-agentes en curso finalicen (usado al cerrar el turno de Fase 2 / Fase 5)
   * y devuelve todos los archivos generados/corregidos deduplicados por ruta (última escritura gana).
   */
  async drainAndCollectFiles(componentId?: string): Promise<{
    files: GeneratedComponentFile[]
    summaryLines: string[]
    partialSpecPaths: string[]
    executionLogPaths: string[]
    softAuditWarningsByPath: Record<string, string[]>
    failedJobs: Array<{ jobId: string; sourcePath?: string; testPath?: string; error: string }>
    totalJobs: number
  }> {
    const jobs = this.getJobsForComponent(componentId)
    if (jobs.length > 0) {
      await Promise.allSettled(jobs.map((j) => j.promise))
    }
    const byPath = new Map<string, GeneratedComponentFile>()
    const summaryLines: string[] = []
    const partialSpecPathSet = new Set<string>()
    const executionLogPathSet = new Set<string>()
    const softAuditWarningsByPath: Record<string, string[]> = {}
    for (const job of jobs) {
      if (job.summaryLine) summaryLines.push(job.summaryLine)
      for (const p of job.partialSpecPaths || []) partialSpecPathSet.add(p)
      for (const l of job.executionLogPaths || []) executionLogPathSet.add(l)
      for (const wf of job.writtenFiles) {
        byPath.set(wf.path, wf)
        if (job.softAuditWarnings && job.softAuditWarnings.length > 0) {
          softAuditWarningsByPath[wf.path] = [...job.softAuditWarnings]
        }
      }
    }
    const writtenLower = new Set(Array.from(byPath.keys()).map((p) => p.toLowerCase()))
    const failedJobs: Array<{ jobId: string; sourcePath?: string; testPath?: string; error: string }> = []
    for (const job of jobs) {
      if (job.status === 'failed') {
        const req = [job.sourcePath, job.testPath].filter((p): p is string => Boolean(p))
        const superseded = req.length > 0 && req.every((p) => writtenLower.has(p.toLowerCase()))
        if (!superseded) {
          failedJobs.push({
            jobId: job.jobId,
            sourcePath: job.sourcePath,
            testPath: job.testPath,
            error: job.error || 'Error desconocido',
          })
        }
      }
    }
    return {
      files: Array.from(byPath.values()),
      summaryLines,
      partialSpecPaths: Array.from(partialSpecPathSet),
      executionLogPaths: Array.from(executionLogPathSet),
      softAuditWarningsByPath,
      failedJobs,
      totalJobs: jobs.length,
    }
  }

  getTaskSpecsByPath(): Record<string, SubagentFileTaskInput> {
    const out: Record<string, SubagentFileTaskInput> = {}
    for (const [k, v] of this.taskSpecsByPath.entries()) {
      out[k] = v
    }
    return out
  }

  getTotalJobCount(): number {
    return this.jobsById.size
  }

  getPendingCount(componentId?: string): number {
    return this.getJobsForComponent(componentId).filter(
      (j) => j.status === 'queued' || j.status === 'running',
    ).length
  }

  getFailedCount(componentId?: string): number {
    const jobs = this.getJobsForComponent(componentId)
    const writtenLower = new Set<string>()
    for (const j of jobs) {
      for (const wf of j.writtenFiles) {
        writtenLower.add(wf.path.toLowerCase())
      }
    }
    return jobs.filter((j) => {
      if (j.status !== 'failed') return false
      const req = [j.sourcePath, j.testPath].filter((p): p is string => Boolean(p))
      return !(req.length > 0 && req.every((p) => writtenLower.has(p.toLowerCase())))
    }).length
  }
}
