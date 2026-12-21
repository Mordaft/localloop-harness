import { z } from 'zod'
import type { OpenAiToolSpec } from '../../../llm/llm-client'
import type { ComponentNode, FileImplementationSpec } from '../../sdlc-state'
import {
  hasExplicitFileExtension,
  isExplicitRelativeImport,
  normalizePosixDir,
  resolveInternalSpecPath,
  resolvePosixRelativePath,
} from '../project-paths'

export const SUBMIT_COMPONENT_SPEC_TOOL_NAME = 'submit_component_spec'
export const SUBMIT_FIX_SPEC_TOOL_NAME = 'submit_fix_spec'
export const PATCH_COMPONENT_SPEC_TOOL_NAME = 'patch_component_spec'

export const SPEC_SCHEMA_VERSION = '2.0' as const

export const SpecDataRoleSchema = z.enum([
  'domain_entity',
  'value_object',
  'persistence_entity',
  'transport_dto',
  'presentation_view_model',
  'service_or_logic',
  'error_type',
  'config_or_constant',
])

export const SpecExportKindSchema = z.enum([
  'interface',
  'type',
  'class',
  'function',
  'const',
  'enum',
  'struct',
  'trait',
  'protocol',
  'record',
])

export const SpecFileKindSchema = z.enum([
  'source',
  'test',
  'types',
  'barrel',
  'entrypoint',
  'asset',
])

export const SpecLayerSchema = z.enum([
  'domain',
  'application',
  'infrastructure',
  'presentation',
  'test',
])

export const SpecImportSourceTypeSchema = z.enum([
  'internal_file',
  'external_package',
  'stdlib',
  'builtin',
])

export const SpecImportSymbolSchema = z.object({
  name: z.string().trim().min(1, 'El nombre del símbolo importado es obligatorio'),
  alias: z.string().trim().min(1).optional(),
  typeOnly: z.boolean().default(false),
})

export const SpecFileImportSchema = z.object({
  from: z.string().trim().min(1, 'La ruta o paquete origen del import es obligatorio'),
  sourceType: SpecImportSourceTypeSchema.default('internal_file'),
  ownerComponentId: z.string().trim().min(1).optional(),
  symbols: z.array(SpecImportSymbolSchema).min(1, 'Debe declarar al menos un símbolo importado'),
})

export const SpecFieldSchema = z.object({
  name: z.string().trim().min(1),
  type: z.string().trim().min(1),
  required: z.boolean().default(true),
  description: z.string().trim().optional(),
  constraints: z.string().trim().optional(),
})

export const SpecMethodParamSchema = z.object({
  name: z.string().trim().min(1),
  type: z.string().trim().min(1),
  optional: z.boolean().default(false),
})

export const SpecUsedEntityRefSchema = z.object({
  entityName: z.string().trim().min(1),
  role: SpecDataRoleSchema,
  usage: z.enum(['read', 'write', 'transform_in', 'transform_out', 'validate']),
})

export const SpecFailureModeSchema = z.object({
  condition: z.string().trim().min(3),
  mechanism: z.enum(['throw', 'return_result', 'return_null', 'http_status', 'ui_error_state']),
  errorTypeOrCode: z.string().trim().min(1),
})

export const SpecCollaboratorCallSchema = z.object({
  target: z.string().trim().min(1),
  when: z.string().trim().min(3),
  onFailure: z.string().trim().optional(),
})

export const SpecStorageContractSchema = z.object({
  storeKeyOrTable: z.string().trim().min(1),
  primaryKey: z.string().trim().min(1),
  uniqueKeys: z.array(z.string().trim().min(1)).default([]),
  emptyStateBehavior: z.string().trim().min(3),
  serializationNote: z.string().trim().optional(),
})

export const SpecStateLifecycleSchema = z.object({
  states: z.array(z.string().trim().min(1)).min(1),
  transitions: z.array(z.string().trim().min(3)).min(1),
})

export const SpecBusinessConstantSchema = z.object({
  name: z.string().trim().min(1),
  valueOrRule: z.string().trim().min(1),
  purpose: z.string().trim().min(3),
})

const METHOD_BEHAVIOR_FIELDS = {
  implementsFeatures: z.array(z.string().trim().min(1)).default([]),
  purpose: z.string().trim().optional(),
  behaviorSteps: z.array(z.string().trim().min(1)).default([]),
  usedDataEntities: z.array(SpecUsedEntityRefSchema).default([]),
  validations: z.array(z.string().trim().min(1)).default([]),
  failureModes: z.array(SpecFailureModeSchema).default([]),
  sideEffects: z.array(z.string().trim().min(1)).default([]),
  mappingRules: z.array(z.string().trim().min(1)).default([]),
  collaboratorCalls: z.array(SpecCollaboratorCallSchema).default([]),
}

export const SpecFunctionBehaviorSchema = z.object(METHOD_BEHAVIOR_FIELDS)

export const SpecMethodSchema = z.object({
  name: z.string().trim().min(1),
  params: z.array(SpecMethodParamSchema).default([]),
  returnType: z.string().trim().min(1),
  async: z.boolean().default(false),
  description: z.string().trim().optional(),
  ...METHOD_BEHAVIOR_FIELDS,
})

export const SpecExportSchema = z.object({
  name: z.string().trim().min(1, 'El nombre del símbolo exportado es obligatorio'),
  kind: SpecExportKindSchema,
  signature: z.string().trim().min(1, 'La firma exacta del símbolo exportado es obligatoria'),
  dataRole: SpecDataRoleSchema.optional(),
  isMarker: z.boolean().optional(),
  fields: z.array(SpecFieldSchema).optional(),
  methods: z.array(SpecMethodSchema).optional(),
  functionBehavior: SpecFunctionBehaviorSchema.optional(),
  storageContract: SpecStorageContractSchema.optional(),
  stateLifecycle: SpecStateLifecycleSchema.optional(),
  description: z.string().trim().optional(),
})

export const SpecTestCaseSchema = z.object({
  id: z.string().trim().min(1),
  targetSymbol: z.string().trim().min(1),
  scenario: z.string().trim().min(3),
  expectedOutcome: z.string().trim().min(3),
  category: z.enum(['nominal', 'edge', 'error']).default('nominal'),
})

export const SpecFileContractSchema = z.object({
  path: z.string().trim().min(1, 'La ruta del fichero es obligatoria'),
  kind: SpecFileKindSchema,
  layer: SpecLayerSchema,
  responsibility: z.string().trim().min(5, 'La responsabilidad del fichero es obligatoria'),
  dependsOnFiles: z.array(z.string().trim().min(1)).default([]),
  imports: z.array(SpecFileImportSchema).default([]),
  exports: z.array(SpecExportSchema).default([]),
  businessConstants: z.array(SpecBusinessConstantSchema).default([]),
  pairedTestPath: z.string().trim().min(1).optional(),
  sutPath: z.string().trim().min(1).optional(),
  testCases: z.array(SpecTestCaseSchema).optional(),
  constraints: z.array(z.string().trim().min(1)).optional(),
})

export const SpecUiPropSchema = z.object({
  name: z.string().trim().min(1),
  type: z.string().trim().min(1),
  required: z.boolean().default(true),
})

export const SpecUiEventSchema = z.object({
  name: z.string().trim().min(1),
  payloadType: z.string().trim().min(1),
})

export const SpecUiComponentSchema = z.object({
  componentName: z.string().trim().min(1),
  filePath: z.string().trim().min(1),
  purpose: z.string().trim().min(3),
  viewModelType: z.string().trim().optional(),
  visualHierarchy: z.string().trim().optional(),
  props: z.array(SpecUiPropSchema).default([]),
  states: z.array(z.string().trim().min(1)).default([]),
  events: z.array(SpecUiEventSchema).default([]),
  dataBindings: z.array(z.string().trim().min(1)).default([]),
  testSelectors: z.array(z.string().trim().min(1)).default([]),
})

export const SpecExternalDependencySchema = z.object({
  packageName: z.string().trim().min(1),
  importedSymbols: z.array(z.string().trim().min(1)).default([]),
  purpose: z.string().trim().min(1),
})

export const ComponentTechnicalSpecSchema = z.object({
  schemaVersion: z.literal(SPEC_SCHEMA_VERSION).default(SPEC_SCHEMA_VERSION),
  componentId: z.string().trim().min(1),
  projectId: z.string().trim().min(1).default('default'),
  projectRootDir: z.string().trim().default('.'),
  archStandard: z.string().trim().min(1).default('MODULAR_MONOLITH'),
  dependsOnComponents: z.array(z.string().trim().min(1)).default([]),
  summary: z.object({
    purpose: z.string().trim().min(5, 'El propósito del componente es obligatorio'),
    approachName: z.string().trim().min(2).default('Diseño Modular'),
    invariants: z.array(z.string().trim().min(3)).default([]),
  }),
  externalDependencies: z.array(SpecExternalDependencySchema).default([]),
  files: z.array(SpecFileContractSchema).min(1, 'El componente debe declarar al menos un fichero'),
  uiComponents: z.array(SpecUiComponentSchema).optional(),
})

export type SpecDataRole = z.infer<typeof SpecDataRoleSchema>
export type SpecUsedEntityRef = z.infer<typeof SpecUsedEntityRefSchema>
export type SpecFailureMode = z.infer<typeof SpecFailureModeSchema>
export type SpecCollaboratorCall = z.infer<typeof SpecCollaboratorCallSchema>
export type SpecStorageContract = z.infer<typeof SpecStorageContractSchema>
export type SpecStateLifecycle = z.infer<typeof SpecStateLifecycleSchema>
export type SpecBusinessConstant = z.infer<typeof SpecBusinessConstantSchema>
export type SpecFunctionBehavior = z.infer<typeof SpecFunctionBehaviorSchema>
export type SpecMethod = z.infer<typeof SpecMethodSchema>
export type SpecExportKind = z.infer<typeof SpecExportKindSchema>
export type SpecFileKind = z.infer<typeof SpecFileKindSchema>
export type SpecLayer = z.infer<typeof SpecLayerSchema>
export type SpecImportSymbol = z.infer<typeof SpecImportSymbolSchema>
export type SpecFileImport = z.infer<typeof SpecFileImportSchema>
export type SpecExport = z.infer<typeof SpecExportSchema>
export type SpecTestCase = z.infer<typeof SpecTestCaseSchema>
export type SpecFileContract = z.infer<typeof SpecFileContractSchema>
export type SpecUiComponent = z.infer<typeof SpecUiComponentSchema>
export type ComponentTechnicalSpec = z.infer<typeof ComponentTechnicalSpecSchema>

export const PreservedContractRefSchema = z.object({
  filePath: z.string().trim().min(1),
  symbolName: z.string().trim().min(1),
  kind: SpecExportKindSchema.optional(),
  consumerComponentIds: z.array(z.string().trim().min(1)).default([]),
})

export const FixFilePatchSchema = z.object({
  filePath: z.string().trim().min(1),
  defects: z.array(z.string().trim().min(1)).min(1),
  changesRequired: z.array(z.string().trim().min(1)).min(1),
  updatedExports: z.array(SpecExportSchema).optional(),
  updatedImports: z.array(SpecFileImportSchema).optional(),
  addedTestCases: z.array(SpecTestCaseSchema).optional(),
})

export const ComponentFixSpecSchema = z.object({
  schemaVersion: z.literal(SPEC_SCHEMA_VERSION).default(SPEC_SCHEMA_VERSION),
  componentId: z.string().trim().min(1),
  projectId: z.string().trim().min(1).default('default'),
  projectRootDir: z.string().trim().default('.'),
  cycleNumber: z.number().int().min(1).default(1),
  baseSpecPath: z.string().trim().min(1),
  reason: z.string().trim().min(3),
  targetFiles: z.array(z.string().trim().min(1)).min(1),
  preservedContracts: z.array(PreservedContractRefSchema).default([]),
  filePatches: z.array(FixFilePatchSchema).min(1),
})

export type PreservedContractRef = z.infer<typeof PreservedContractRefSchema>
export type FixFilePatch = z.infer<typeof FixFilePatchSchema>
export type ComponentFixSpec = z.infer<typeof ComponentFixSpecSchema>

export const ResolvedConsumedContractSchema = z.object({
  fromPath: z.string().trim().min(1),
  relativeImportPath: z.string().trim().min(1),
  ownerComponentId: z.string().trim().min(1).optional(),
  symbols: z.array(
    z.object({
      name: z.string().trim().min(1),
      alias: z.string().trim().optional(),
      typeOnly: z.boolean().default(false),
      kind: SpecExportKindSchema.optional(),
      dataRole: SpecDataRoleSchema.optional(),
      description: z.string().trim().optional(),
      signature: z.string().trim().optional(),
      isMarker: z.boolean().optional(),
      fields: z.array(SpecFieldSchema).optional(),
      methods: z.array(SpecMethodSchema).optional(),
      functionBehavior: SpecFunctionBehaviorSchema.optional(),
      storageContract: SpecStorageContractSchema.optional(),
      stateLifecycle: SpecStateLifecycleSchema.optional(),
    }),
  ),
})

export const PartialFileSpecJsonSchema = z.object({
  schemaVersion: z.literal(SPEC_SCHEMA_VERSION).default(SPEC_SCHEMA_VERSION),
  generatedAt: z.string().trim().min(1),
  componentId: z.string().trim().min(1),
  projectId: z.string().trim().default('default'),
  filePath: z.string().trim().min(1),
  kind: SpecFileKindSchema,
  layer: SpecLayerSchema,
  mode: z.enum(['create', 'fix']),
  responsibility: z.string().trim().min(1),
  dependsOnFiles: z.array(z.string()).default([]),
  exportsToDefine: z.array(SpecExportSchema).default([]),
  businessConstants: z.array(SpecBusinessConstantSchema).default([]),
  uiSpecs: z.array(SpecUiComponentSchema).default([]),
  consumedContracts: z.array(ResolvedConsumedContractSchema).default([]),
  externalImports: z.array(SpecFileImportSchema).default([]),
  sutPath: z.string().optional(),
  pairedTestPath: z.string().optional(),
  testCases: z.array(SpecTestCaseSchema).default([]),
  expectedTestScenarios: z.array(SpecTestCaseSchema).default([]),
  constraints: z.array(z.string()).default([]),
  fixContext: z
    .object({
      defects: z.array(z.string()),
      changesRequired: z.array(z.string()),
      preservedSymbols: z.array(z.string()),
    })
    .optional(),
})

export type ResolvedConsumedContract = z.infer<typeof ResolvedConsumedContractSchema>
export type PartialFileSpecJson = z.infer<typeof PartialFileSpecJsonSchema>

export interface DesignValidationIssue {
  id: string
  code:
    | 'SCHEMA_INVALID'
    | 'MISSING_FILE_EXTENSION'
    | 'PATH_OUTSIDE_PROJECT_ROOT'
    | 'DUPLICATE_FILE_PATH'
    | 'DUPLICATE_EXPORT_SYMBOL'
    | 'FORBIDDEN_SOURCE_CODE_IN_SPEC'
    | 'MISSING_PAIRED_TEST'
    | 'MISSING_TEST_SUT'
    | 'MISSING_TEST_CASES'
    | 'MISSING_SUT_IN_TEST_DEPENDENCIES'
    | 'MISSING_SUT_IN_TEST_IMPORTS'
    | 'TEST_TARGET_SYMBOL_NOT_EXPORTED'
    | 'EMPTY_EXPORTS'
    | 'EMPTY_BARREL_CONTRACT'
    | 'BARREL_EXPORT_NOT_IMPORTED'
    | 'INCOMPLETE_COMPOUND_EXPORT'
    | 'MISSING_DATA_ROLE'
    | 'INCOMPLETE_METHOD_BEHAVIOR'
    | 'MISSING_FAILURE_SEMANTICS'
    | 'UNCOVERED_PHASE1_FEATURE'
    | 'UNDECLARED_USED_DATA_ENTITY'
    | 'MISSING_PERSISTENCE_CONTRACT'
    | 'EMPTY_INVARIANTS'
    | 'UI_COMPONENT_FILE_NOT_FOUND'
    | 'INTRA_COMPONENT_CYCLE'
    | 'MISSING_DEPENDENCY_FILE'
    | 'IMPORT_MISSING_FROM_DEPENDS_ON_FILES'
    | 'MISMATCHED_IMPORT_OWNER_COMPONENT'
    | 'DUPLICATE_FILE_PATH_ACROSS_COMPONENTS'
    | 'MISSING_INTERNAL_IMPORT_FILE'
    | 'MISSING_EXPORTED_SYMBOL'
    | 'INCOMPATIBLE_TYPE_ONLY_IMPORT'
    | 'DAG_DEPENDENCY_VIOLATION'
    | 'MISSING_COMPONENT_IN_DEPENDS_ON'
    | 'CROSS_PROJECT_INTERNAL_IMPORT'
    | 'GLOBAL_FILE_DEPENDENCY_CYCLE'
    | 'UNDECLARED_EXTERNAL_DEPENDENCY'
    | 'DISALLOWED_EXTERNAL_PACKAGE'
    | 'SPEC_REGRESSION_DETECTED'
    | 'FIX_BROKEN_PRESERVED_CONTRACT'
  severity: 'ERROR' | 'WARNING'
  componentId: string
  targetComponentId?: string
  filePath?: string
  symbolName?: string
  message: string
  expected?: string
  actual?: string
  expectedImpact: string
}

export interface ContractMatrixRow {
  consumerComponentId: string
  consumerFilePath: string
  providerComponentId: string
  providerFilePath: string
  symbols: string[]
  status: 'VALID' | 'BROKEN'
}

export interface DesignCoordinationReportJson {
  schemaVersion: typeof SPEC_SCHEMA_VERSION
  coordinatedAt: string
  isRemediation: boolean
  cycleNumber?: number
  coordinatedComponentIds: string[]
  verdict: 'APPROVED' | 'HITL_REQUIRED'
  attemptsUsed: number
  staticValidationBefore: {
    errorCount: number
    warningCount: number
    issues: DesignValidationIssue[]
  }
  staticValidationAfter: {
    errorCount: number
    warningCount: number
    issues: DesignValidationIssue[]
  }
  updatedSpecPaths: string[]
  contractMatrix: ContractMatrixRow[]
  semanticNotes?: string
}

function normalizePathField(p: unknown): string {
  if (typeof p !== 'string') return ''
  return normalizePosixDir(p.trim())
}

function canonicalizeInternalRef(params: {
  rawRef: unknown
  fromFilePath?: string
  fromFileKind?: string
  sutPath?: string
  projectRootDir?: string
  sourceDir?: string
  localFileLookup: Map<string, { path: string; isBarrel: boolean; isTest: boolean }>
}): string {
  const { rawRef, fromFilePath, fromFileKind, sutPath, projectRootDir, sourceDir, localFileLookup } = params
  if (typeof rawRef !== 'string') return ''
  const trimmed = rawRef.trim().replace(/\\/g, '/')
  if (!trimmed) return ''

  const matched = resolveInternalSpecPath({
    rawTarget: trimmed,
    fromFilePath,
    fromFileKind,
    sutPath,
    projectRootDir,
    sourceDir,
    lookup: localFileLookup,
    isBarrel: (e) => e.isBarrel,
    isTestEntry: (e) => e.isTest,
  })
  if (matched) return matched.entry.path

  if (isExplicitRelativeImport(trimmed)) {
    // Si es un fichero de test con ruta `../` que apunta fuera del componente local,
    // preservar el `../` sin colapsarlo prematuramente para que Fase 2.2 pueda autocorregirlo
    // contra el índice global de todos los componentes y `sourceDir`.
    if (fromFileKind === 'test' && trimmed.startsWith('../')) {
      return trimmed
    }
    if (fromFilePath) {
      const resolved = resolvePosixRelativePath(fromFilePath, trimmed)
      if (resolved) return resolved
    }
    return trimmed
  }

  return normalizePosixDir(trimmed)
}

function normalizeSpecPaths(
  raw: Record<string, unknown>,
  options?: { sourceDir?: string },
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...raw }
  const projectRootDir =
    typeof copy.projectRootDir === 'string'
      ? normalizePosixDir(copy.projectRootDir.trim()) || '.'
      : ''
  if (typeof copy.projectRootDir === 'string') {
    copy.projectRootDir = projectRootDir
  }

  const localFileLookup = new Map<string, { path: string; isBarrel: boolean; isTest: boolean }>()
  if (Array.isArray(copy.files)) {
    for (const item of copy.files) {
      if (!item || typeof item !== 'object') continue
      const f = item as Record<string, unknown>
      if (typeof f.path === 'string') {
        const normPath = normalizePathField(f.path)
        if (normPath) {
          localFileLookup.set(normPath.toLowerCase(), {
            path: normPath,
            isBarrel: f.kind === 'barrel',
            isTest: f.kind === 'test',
          })
        }
      }
    }

    copy.files = copy.files.map((item) => {
      if (!item || typeof item !== 'object') return item
      const f = { ...(item as Record<string, unknown>) }
      const filePath = typeof f.path === 'string' ? normalizePathField(f.path) : ''
      const fileKind = typeof f.kind === 'string' ? f.kind : undefined
      if (typeof f.path === 'string') f.path = filePath
      if (typeof f.pairedTestPath === 'string') {
        f.pairedTestPath = canonicalizeInternalRef({
          rawRef: f.pairedTestPath,
          fromFilePath: filePath,
          fromFileKind: fileKind,
          projectRootDir,
          sourceDir: options?.sourceDir,
          localFileLookup,
        })
      }
      if (typeof f.sutPath === 'string') {
        f.sutPath = canonicalizeInternalRef({
          rawRef: f.sutPath,
          fromFilePath: filePath,
          fromFileKind: fileKind,
          projectRootDir,
          sourceDir: options?.sourceDir,
          localFileLookup,
        })
      }
      const resolvedSutPath = typeof f.sutPath === 'string' ? f.sutPath : undefined
      if (Array.isArray(f.dependsOnFiles)) {
        f.dependsOnFiles = f.dependsOnFiles
          .map((d) =>
            canonicalizeInternalRef({
              rawRef: d,
              fromFilePath: filePath,
              fromFileKind: fileKind,
              sutPath: resolvedSutPath,
              projectRootDir,
              sourceDir: options?.sourceDir,
              localFileLookup,
            }),
          )
          .filter(Boolean)
      }
      if (Array.isArray(f.imports)) {
        f.imports = f.imports.map((imp) => {
          if (!imp || typeof imp !== 'object') return imp
          const impObj = { ...(imp as Record<string, unknown>) }
          const isInternal =
            impObj.sourceType === undefined || impObj.sourceType === 'internal_file'
          if (isInternal && typeof impObj.from === 'string') {
            impObj.from = canonicalizeInternalRef({
              rawRef: impObj.from,
              fromFilePath: filePath,
              fromFileKind: fileKind,
              sutPath: resolvedSutPath,
              projectRootDir,
              sourceDir: options?.sourceDir,
              localFileLookup,
            })
          }
          if (Array.isArray(impObj.symbols)) {
            impObj.symbols = impObj.symbols.map((s) =>
              typeof s === 'string' ? { name: s.trim(), typeOnly: false } : s,
            )
          }
          return impObj
        })
      }
      if (Array.isArray(f.exports)) {
        f.exports = f.exports.map((exp) => {
          if (!exp || typeof exp !== 'object') return exp
          const expObj = { ...(exp as Record<string, unknown>) }
          if (Array.isArray(expObj.methods)) {
            expObj.methods = expObj.methods.map((m) => {
              if (!m || typeof m !== 'object') return m
              const mObj = { ...(m as Record<string, unknown>) }
              if (!mObj.purpose && typeof mObj.description === 'string' && mObj.description.trim()) {
                mObj.purpose = mObj.description.trim()
              }
              return mObj
            })
          }
          if (expObj.functionBehavior && typeof expObj.functionBehavior === 'object') {
            const fbObj = { ...(expObj.functionBehavior as Record<string, unknown>) }
            if (!fbObj.purpose && typeof expObj.description === 'string' && expObj.description.trim()) {
              fbObj.purpose = expObj.description.trim()
            }
            expObj.functionBehavior = fbObj
          }
          return expObj
        })
      }
      return f
    })
  }
  if (Array.isArray(copy.uiComponents)) {
    copy.uiComponents = copy.uiComponents.map((ui) => {
      if (!ui || typeof ui !== 'object') return ui
      const uiObj = { ...(ui as Record<string, unknown>) }
      if (typeof uiObj.filePath === 'string') {
        uiObj.filePath = canonicalizeInternalRef({
          rawRef: uiObj.filePath,
          projectRootDir,
          sourceDir: options?.sourceDir,
          localFileLookup,
        })
      }
      return uiObj
    })
  }
  return copy
}

export function extractJsonObjectFromText(rawText: string): unknown | null {
  const cleaned = String(rawText || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
  if (!cleaned) return null

  const tryParse = (candidate: string): unknown | null => {
    try {
      return JSON.parse(candidate)
    } catch {
      return null
    }
  }

  const direct = tryParse(cleaned)
  if (direct && typeof direct === 'object') return direct

  const fenceMatch = cleaned.match(/```(?:json|jsonc|json5)?\s*\n([\s\S]*?)```/i)
  if (fenceMatch?.[1]) {
    const fenced = tryParse(fenceMatch[1].trim())
    if (fenced && typeof fenced === 'object') return fenced
  }

  const firstBrace = cleaned.indexOf('{')
  const lastBrace = cleaned.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = tryParse(cleaned.slice(firstBrace, lastBrace + 1))
    if (sliced && typeof sliced === 'object') return sliced
  }

  return null
}

function formatZodIssues(issues: z.ZodIssue[]): string[] {
  return issues.map((issue) => {
    const pathStr = issue.path.length > 0 ? issue.path.join('.') : '<root>'
    return `${pathStr}: ${issue.message}`
  })
}

export function parseComponentTechnicalSpec(
  rawInput: unknown,
  defaults?: {
    componentId?: string
    projectId?: string
    projectRootDir?: string
    sourceDir?: string
    archStandard?: string
    dependsOnComponents?: string[]
  },
): { ok: true; data: ComponentTechnicalSpec } | { ok: false; errors: string[] } {
  let obj: unknown = rawInput
  if (typeof obj === 'string') {
    obj = extractJsonObjectFromText(obj)
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, errors: ['La entrada no es un objeto JSON válido de ComponentTechnicalSpec.'] }
  }

  const rawObj = obj as Record<string, unknown>
  const unwrapped =
    rawObj.spec && typeof rawObj.spec === 'object' && !Array.isArray(rawObj.spec)
      ? (rawObj.spec as Record<string, unknown>)
      : rawObj

  // Guardia anti-vaciado silencioso (Intento 1 y recarga): no permitir que archivos con
  // `exports`/`imports`/`dependsOnFiles` omitidos o malformados se conviertan en [] silenciosamente.
  if (Array.isArray(unwrapped.files) && unwrapped.files.length > 0) {
    const rawStructureErrors: string[] = []
    let hasAnyCodeContractFile = false
    let allCodeContractFilesEmpty = true
    for (let idx = 0; idx < unwrapped.files.length; idx++) {
      const item = unwrapped.files[idx]
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const f = item as Record<string, unknown>
      const kind = typeof f.kind === 'string' ? f.kind : ''
      if (f.exports !== undefined && !Array.isArray(f.exports)) {
        rawStructureErrors.push(`files[${idx}].exports debe ser un array.`)
      }
      if (f.imports !== undefined && !Array.isArray(f.imports)) {
        rawStructureErrors.push(`files[${idx}].imports debe ser un array.`)
      }
      if (f.dependsOnFiles !== undefined && !Array.isArray(f.dependsOnFiles)) {
        rawStructureErrors.push(`files[${idx}].dependsOnFiles debe ser un array.`)
      }
      if (kind === 'source' || kind === 'types' || kind === 'barrel') {
        hasAnyCodeContractFile = true
        if (f.exports === undefined) {
          rawStructureErrors.push(
            `files[${idx}].exports es obligatorio para ficheros kind="${kind}" (no puede omitirse silenciosamente).`,
          )
        }
        const expLen = Array.isArray(f.exports) ? f.exports.length : 0
        const impLen = Array.isArray(f.imports) ? f.imports.length : 0
        const depLen = Array.isArray(f.dependsOnFiles) ? f.dependsOnFiles.length : 0
        if (expLen > 0 || impLen > 0 || depLen > 0) {
          allCodeContractFilesEmpty = false
        }
      }
    }
    if (hasAnyCodeContractFile && allCodeContractFilesEmpty) {
      rawStructureErrors.push(
        'files[] contiene ficheros de código/tipos/barrel pero todos carecen de exports, imports y dependsOnFiles (spec vaciado rechazado en parseo).',
      )
    }
    if (rawStructureErrors.length > 0) {
      return { ok: false, errors: rawStructureErrors }
    }
  }

  // Nunca permitir que un `dependsOnComponents: []` u omitido vacíe silenciosamente el DAG recibido en `defaults`
  const incomingDependsOn = Array.isArray(unwrapped.dependsOnComponents)
    ? unwrapped.dependsOnComponents.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
    : []
  const effectiveDependsOn =
    incomingDependsOn.length > 0
      ? incomingDependsOn
      : defaults?.dependsOnComponents && defaults.dependsOnComponents.length > 0
        ? [...defaults.dependsOnComponents]
        : []

  const merged: Record<string, unknown> = {
    ...(defaults?.componentId ? { componentId: defaults.componentId } : {}),
    ...(defaults?.projectId ? { projectId: defaults.projectId } : {}),
    ...(defaults?.projectRootDir ? { projectRootDir: defaults.projectRootDir } : {}),
    ...(defaults?.archStandard ? { archStandard: defaults.archStandard } : {}),
    ...unwrapped,
    schemaVersion: SPEC_SCHEMA_VERSION,
    dependsOnComponents: effectiveDependsOn,
  }

  const normalized = normalizeSpecPaths(merged, { sourceDir: defaults?.sourceDir })
  const parsed = ComponentTechnicalSpecSchema.safeParse(normalized)
  if (!parsed.success) {
    return { ok: false, errors: formatZodIssues(parsed.error.issues) }
  }
  return { ok: true, data: parsed.data }
}

export function parseComponentFixSpec(
  rawInput: unknown,
  defaults?: {
    componentId?: string
    projectId?: string
    projectRootDir?: string
    cycleNumber?: number
    baseSpecPath?: string
  },
): { ok: true; data: ComponentFixSpec } | { ok: false; errors: string[] } {
  let obj: unknown = rawInput
  if (typeof obj === 'string') {
    obj = extractJsonObjectFromText(obj)
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, errors: ['La entrada no es un objeto JSON válido de ComponentFixSpec.'] }
  }

  const rawObj = obj as Record<string, unknown>
  const unwrapped =
    rawObj.fixSpec && typeof rawObj.fixSpec === 'object' && !Array.isArray(rawObj.fixSpec)
      ? (rawObj.fixSpec as Record<string, unknown>)
      : rawObj

  const merged: Record<string, unknown> = {
    ...(defaults?.componentId ? { componentId: defaults.componentId } : {}),
    ...(defaults?.projectId ? { projectId: defaults.projectId } : {}),
    ...(defaults?.projectRootDir ? { projectRootDir: defaults.projectRootDir } : {}),
    ...(defaults?.cycleNumber ? { cycleNumber: defaults.cycleNumber } : {}),
    ...(defaults?.baseSpecPath ? { baseSpecPath: defaults.baseSpecPath } : {}),
    ...unwrapped,
    schemaVersion: SPEC_SCHEMA_VERSION,
  }

  const fixProjectRootDir =
    typeof merged.projectRootDir === 'string'
      ? normalizePosixDir(merged.projectRootDir.trim()) || '.'
      : ''
  const emptyLookup = new Map<string, { path: string; isBarrel: boolean; isTest: boolean }>()

  if (Array.isArray(merged.targetFiles)) {
    merged.targetFiles = merged.targetFiles.map((f) => normalizePathField(f)).filter(Boolean)
  }
  if (Array.isArray(merged.filePatches)) {
    merged.filePatches = merged.filePatches.map((fp) => {
      if (!fp || typeof fp !== 'object') return fp
      const p = { ...(fp as Record<string, unknown>) }
      const patchFilePath = typeof p.filePath === 'string' ? normalizePathField(p.filePath) : ''
      if (typeof p.filePath === 'string') p.filePath = patchFilePath
      if (Array.isArray(p.updatedImports)) {
        p.updatedImports = p.updatedImports.map((imp) => {
          if (!imp || typeof imp !== 'object') return imp
          const impObj = { ...(imp as Record<string, unknown>) }
          const isInternal =
            impObj.sourceType === undefined || impObj.sourceType === 'internal_file'
          if (isInternal && typeof impObj.from === 'string') {
            impObj.from = canonicalizeInternalRef({
              rawRef: impObj.from,
              fromFilePath: patchFilePath,
              projectRootDir: fixProjectRootDir,
              localFileLookup: emptyLookup,
            })
          }
          return impObj
        })
      }
      return p
    })
  }
  if (Array.isArray(merged.preservedContracts)) {
    merged.preservedContracts = merged.preservedContracts.map((pc) => {
      if (!pc || typeof pc !== 'object') return pc
      const c = { ...(pc as Record<string, unknown>) }
      if (typeof c.filePath === 'string') c.filePath = normalizePathField(c.filePath)
      return c
    })
  }

  const parsed = ComponentFixSpecSchema.safeParse(merged)
  if (!parsed.success) {
    return { ok: false, errors: formatZodIssues(parsed.error.issues) }
  }
  return { ok: true, data: parsed.data }
}

export function deriveFileInventoryFromSpec(spec: ComponentTechnicalSpec): FileImplementationSpec[] {
  return spec.files.map((f) => ({
    path: f.path,
    projectId: spec.projectId,
    moduleOrPackage: f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : spec.projectRootDir,
    classesOrSymbols: f.exports.map((e) => e.name),
    responsibility: f.responsibility,
    dddLayer: f.layer,
    internalDependencies: Array.from(
      new Set([
        ...f.dependsOnFiles,
        ...f.imports.filter((i) => i.sourceType === 'internal_file').map((i) => i.from),
      ]),
    ),
    externalApiDependencies: f.imports
      .filter((i) => i.sourceType === 'external_package')
      .map((i) => i.from),
  }))
}

export function buildDefaultComponentTechnicalSpec(params: {
  comp: ComponentNode
  projectId: string
  projectRootDir: string
  sourceDir: string
  testDir: string
  fileExtension: string
  archStandard: string
  approachName?: string
  isUiComp?: boolean
  dependencySpecs?: ComponentTechnicalSpec[]
}): ComponentTechnicalSpec {
  const {
    comp,
    projectId,
    projectRootDir,
    sourceDir,
    testDir,
    fileExtension,
    archStandard,
    approachName = 'Diseño Modular Determinista',
    isUiComp = false,
    dependencySpecs = [],
  } = params

  const ext = fileExtension.startsWith('.') ? fileExtension : `.${fileExtension}`
  const pascalClass =
    comp.id
      .split(/[^a-zA-Z0-9]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join('') || 'Component'

  const primaryPath = normalizePosixDir(
    comp.targetPath && hasExplicitFileExtension(comp.targetPath)
      ? comp.targetPath
      : `${sourceDir}/${comp.id}${ext}`,
  )
  const testPath = normalizePosixDir(`${testDir}/${comp.id}.test${ext}`)

  const serviceName = `${pascalClass}Service`
  const dtoName = `${pascalClass}Result`

  // Wire valid imports from dependency specs when available so cross-component validation passes cleanly
  const depImports: SpecFileImport[] = []
  const depFiles: string[] = []
  for (const depSpec of dependencySpecs) {
    const depPrimary = depSpec.files.find((f) => f.kind === 'source' && f.exports.length > 0)
    if (!depPrimary) continue
    const firstExport = depPrimary.exports[0]
    depFiles.push(depPrimary.path)
    depImports.push({
      from: depPrimary.path,
      sourceType: 'internal_file',
      ownerComponentId: depSpec.componentId,
      symbols: [
        {
          name: firstExport.name,
          typeOnly: firstExport.kind === 'interface' || firstExport.kind === 'type',
        },
      ],
    })
  }

  const featureIds =
    comp.functionalities && comp.functionalities.length > 0
      ? comp.functionalities.map((f) => f.id)
      : ['F1']

  return {
    schemaVersion: SPEC_SCHEMA_VERSION,
    componentId: comp.id,
    projectId: projectId || 'default',
    projectRootDir: normalizePosixDir(projectRootDir || '.') || '.',
    archStandard: archStandard || 'MODULAR_MONOLITH',
    dependsOnComponents: [...(comp.dependsOn || [])],
    summary: {
      purpose: comp.description || `Implementación del componente ${comp.name}`,
      approachName,
      invariants: [
        `Mantener contratos públicos estables y tipados para ${comp.name}.`,
        'Validar entradas y manejar errores de forma determinista.',
      ],
    },
    externalDependencies: [],
    files: [
      {
        path: primaryPath,
        kind: 'source',
        layer: isUiComp ? 'presentation' : 'domain',
        responsibility: comp.description || `Lógica principal de ${comp.name}`,
        dependsOnFiles: depFiles,
        imports: depImports,
        exports: [
          {
            name: dtoName,
            kind: 'interface',
            signature: `interface ${dtoName} { ok: boolean; data: string }`,
            dataRole: isUiComp ? 'presentation_view_model' : 'transport_dto',
            fields: [
              { name: 'ok', type: 'boolean', required: true, description: 'Indica si la operación finalizó correctamente.' },
              { name: 'data', type: 'string', required: true, description: 'Carga resultante normalizada.' },
            ],
            description: `Resultado estructurado devuelto por ${serviceName}.`,
          },
          {
            name: serviceName,
            kind: 'class',
            signature: `class ${serviceName} { execute(input: string): ${dtoName} }`,
            dataRole: 'service_or_logic',
            methods: [
              {
                name: 'execute',
                params: [{ name: 'input', type: 'string', optional: false }],
                returnType: dtoName,
                async: false,
                implementsFeatures: featureIds,
                purpose: `Valida la entrada y ejecuta la operación principal de ${comp.name}.`,
                behaviorSteps: [
                  '1. Normalizar input con trim',
                  '2. Validar que input no esté vacío',
                  `3. Construir y devolver ${dtoName} con ok=true`,
                ],
                usedDataEntities: [
                  {
                    entityName: dtoName,
                    role: isUiComp ? 'presentation_view_model' : 'transport_dto',
                    usage: 'transform_out',
                  },
                ],
                validations: ['input trimmed debe ser no vacío'],
                failureModes: [
                  {
                    condition: 'input vacío o solo espacios',
                    mechanism: 'throw',
                    errorTypeOrCode: 'Error("INVALID_INPUT")',
                  },
                ],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            ],
            description: `Servicio principal que implementa las funcionalidades de ${comp.name}.`,
          },
        ],
        businessConstants: [],
        pairedTestPath: testPath,
      },
      {
        path: testPath,
        kind: 'test',
        layer: 'test',
        responsibility: `Suite de pruebas unitarias para ${primaryPath} (cobertura >85%).`,
        dependsOnFiles: [primaryPath],
        imports: [
          {
            from: primaryPath,
            sourceType: 'internal_file',
            ownerComponentId: comp.id,
            symbols: [{ name: serviceName, typeOnly: false }],
          },
        ],
        exports: [],
        businessConstants: [],
        sutPath: primaryPath,
        testCases: [
          {
            id: 'TC-1',
            targetSymbol: serviceName,
            scenario: `Ejecución nominal de ${serviceName}.execute con entrada válida`,
            expectedOutcome: 'Devuelve resultado con ok=true y datos consistentes',
            category: 'nominal',
          },
          {
            id: 'TC-2',
            targetSymbol: serviceName,
            scenario: `Manejo de entrada vacía o inválida en ${serviceName}.execute`,
            expectedOutcome: 'Lanza Error("INVALID_INPUT") de forma determinista',
            category: 'error',
          },
        ],
      },
    ],
    ...(isUiComp
      ? {
          uiComponents: [
            {
              componentName: `${pascalClass}View`,
              filePath: primaryPath,
              purpose: `Componente visual principal de ${comp.name}`,
              viewModelType: dtoName,
              visualHierarchy: 'Contenedor -> Cabecera -> Contenido -> Estado',
              props: [{ name: 'initialState', type: 'string', required: false }],
              states: ['idle', 'loading', 'ready', 'error'],
              events: [{ name: 'onAction', payloadType: 'string' }],
              dataBindings: [`Muestra ${dtoName}.data en el cuerpo y estado de error cuando ok=false`],
              testSelectors: [`[data-testid="${comp.id}-root"]`, `[data-testid="${comp.id}-action"]`],
            },
          ],
        }
      : {}),
  }
}

export function buildDefaultComponentFixSpec(params: {
  comp: ComponentNode
  projectId: string
  projectRootDir: string
  cycleNumber: number
  baseSpecPath: string
  reason: string
  targetFiles: string[]
  defectsByPath?: Record<string, string[]>
  defaultDefectsSummary?: string
  remediationInstructions?: string
  baseSpec?: ComponentTechnicalSpec | null
}): ComponentFixSpec {
  const targets = params.targetFiles.map((f) => normalizePosixDir(f)).filter(Boolean)
  const effectiveTargets = targets.length > 0 ? targets : [normalizePosixDir(params.comp.targetPath || `${params.comp.id}.ts`)]
  const preservedContracts: PreservedContractRef[] = []

  if (params.baseSpec) {
    for (const file of params.baseSpec.files) {
      if (!effectiveTargets.some((t) => t.toLowerCase() === file.path.toLowerCase())) continue
      for (const exp of file.exports) {
        preservedContracts.push({
          filePath: file.path,
          symbolName: exp.name,
          kind: exp.kind,
          consumerComponentIds: [],
        })
      }
    }
  }

  return {
    schemaVersion: SPEC_SCHEMA_VERSION,
    componentId: params.comp.id,
    projectId: params.projectId || 'default',
    projectRootDir: normalizePosixDir(params.projectRootDir || '.') || '.',
    cycleNumber: params.cycleNumber,
    baseSpecPath: params.baseSpecPath,
    reason: params.reason || 'Remediación planificada desde Fase 5.',
    targetFiles: effectiveTargets,
    preservedContracts,
    filePatches: effectiveTargets.map((fp) => {
      const defects = params.defectsByPath?.[fp] || []
      return {
        filePath: fp,
        defects: defects.length > 0 ? defects : [params.defaultDefectsSummary || params.reason || 'Corregir defectos reportados en Fase 5.'],
        changesRequired: [
          params.remediationInstructions?.trim() ||
            `Aplicar corrección quirúrgica en ${fp} preservando contratos públicos y símbolos consumidos.`,
        ],
      }
    }),
  }
}

const DATA_ROLE_ENUM = [
  'domain_entity',
  'value_object',
  'persistence_entity',
  'transport_dto',
  'presentation_view_model',
  'service_or_logic',
  'error_type',
  'config_or_constant',
]

const METHOD_BEHAVIOR_JSON_PROPERTIES: Record<string, unknown> = {
  implementsFeatures: {
    type: 'array',
    items: { type: 'string' },
    description: 'IDs de funcionalidades de Fase 1 que implementa (ej. ["F1"], o ["INTERNAL"] para utilidades internas).',
  },
  purpose: {
    type: 'string',
    description: '1 frase clara explicando qué hace el método/función (0 código fuente).',
  },
  behaviorSteps: {
    type: 'array',
    items: { type: 'string' },
    description: 'Flujo ordenado de ejecución en 2-6 pasos telegráficos en lenguaje natural (0 código fuente).',
  },
  usedDataEntities: {
    type: 'array',
    description: 'Entidades/tipos del modelo de datos usados por el método, indicando su rol (persistencia, transporte, presentación, dominio...) y tipo de uso.',
    items: {
      type: 'object',
      properties: {
        entityName: { type: 'string', description: 'Nombre exacto del tipo/entidad usado.' },
        role: { type: 'string', enum: DATA_ROLE_ENUM, description: 'Rol del modelo de datos.' },
        usage: {
          type: 'string',
          enum: ['read', 'write', 'transform_in', 'transform_out', 'validate'],
          description: 'Cómo interviene la entidad en este método.',
        },
      },
      required: ['entityName', 'role', 'usage'],
    },
  },
  validations: {
    type: 'array',
    items: { type: 'string' },
    description: 'Lista telegráfica de validaciones, precondiciones y reglas de negocio que aplica el método.',
  },
  failureModes: {
    type: 'array',
    description: 'Semántica exacta de errores (obligatorio si validations no está vacío): condición, mecanismo y tipo/código exacto.',
    items: {
      type: 'object',
      properties: {
        condition: { type: 'string', description: 'Condición exacta que dispara el fallo.' },
        mechanism: {
          type: 'string',
          enum: ['throw', 'return_result', 'return_null', 'http_status', 'ui_error_state'],
          description: 'Mecanismo exacto de reporte del error.',
        },
        errorTypeOrCode: { type: 'string', description: 'Clase/código exacto del error o valor devuelto (ej. "ValidationError(\'EMPTY_TITLE\')", "null", "409").' },
      },
      required: ['condition', 'mechanism', 'errorTypeOrCode'],
    },
  },
  sideEffects: {
    type: 'array',
    items: { type: 'string' },
    description: 'Efectos secundarios explícitos: ["pure"] si es puro o lista telegráfica (persistencia, eventos, I/O, mutación de estado).',
  },
  mappingRules: {
    type: 'array',
    items: { type: 'string' },
    description: 'Opcional. Reglas de transformación entre capas (campos derivados/fórmulas, defaults, normalizaciones, campos ocultados en DTO/UI).',
  },
  collaboratorCalls: {
    type: 'array',
    description: 'Opcional. Invocaciones concretas a métodos de dependencias y qué hacer si fallan o devuelven vacío.',
    items: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Símbolo y método invocado (ej. "TaskRepository.save").' },
        when: { type: 'string', description: 'Paso o condición en la que se invoca.' },
        onFailure: { type: 'string', description: 'Cómo actuar si falla o devuelve vacío.' },
      },
      required: ['target', 'when'],
    },
  },
}

const FLAT_SPEC_PARAMETERS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    componentId: { type: 'string', description: 'Identificador exacto del componente.' },
    projectId: { type: 'string', description: 'Identificador del proyecto propietario.' },
    projectRootDir: { type: 'string', description: 'Carpeta raíz del proyecto (ej. "shop-app" o ".").' },
    archStandard: { type: 'string', description: 'Estándar arquitectónico fijado en Fase 0.' },
    dependsOnComponents: {
      type: 'array',
      items: { type: 'string' },
      description: 'IDs exactos de componentes de los que depende (debe coincidir con el DAG).',
    },
    summary: {
      type: 'object',
      properties: {
        purpose: { type: 'string', description: 'Propósito conciso del componente (1-2 frases, sin prosa larga).' },
        approachName: { type: 'string', description: 'Nombre breve del enfoque de diseño.' },
        invariants: {
          type: 'array',
          items: { type: 'string' },
          description: 'Invariantes verificables de negocio y dominio.',
        },
      },
      required: ['purpose', 'approachName', 'invariants'],
    },
    externalDependencies: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          packageName: { type: 'string' },
          importedSymbols: { type: 'array', items: { type: 'string' } },
          purpose: { type: 'string' },
        },
        required: ['packageName', 'purpose'],
      },
    },
    files: {
      type: 'array',
      description: 'Inventario cerrado de ficheros (código fuente + pruebas unitarias) con contratos exactos.',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Ruta relativa con extensión explícita acotada a projectRootDir.' },
          kind: {
            type: 'string',
            enum: ['source', 'test', 'types', 'barrel', 'entrypoint', 'asset'],
            description:
              'source (lógica con exports y test emparejado), types (tipos/contratos con exports), barrel (re-exportador), test (pruebas unitarias), entrypoint (punto de entrada raíz sin exports obligatorios), asset (fichero declarativo/estático sin exports ni test).',
          },
          layer: { type: 'string', enum: ['domain', 'application', 'infrastructure', 'presentation', 'test'] },
          responsibility: { type: 'string', description: 'Responsabilidad técnica concisa del fichero (sin código fuente).' },
          dependsOnFiles: {
            type: 'array',
            items: { type: 'string' },
            description: 'Rutas exactas relativas a la raíz del workspace (mismo formato que files[].path) de ficheros internos de los que depende este fichero. Debe incluir todo fichero importado con sourceType="internal_file".',
          },
          imports: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                from: { type: 'string', description: 'Ruta exacta de fichero interno relativa a la raíz del workspace (mismo formato que files[].path), módulo de stdlib o nombre de paquete externo permitido en Fase 1.5.' },
                sourceType: {
                  type: 'string',
                  enum: ['internal_file', 'external_package', 'stdlib', 'builtin'],
                  description:
                    'internal_file (fichero del proyecto), external_package (paquete de terceros declarado en Fase 1.5), stdlib/builtin (biblioteca estándar del lenguaje/runtime, exenta de allowedExternalPackages).',
                },
                ownerComponentId: { type: 'string', description: 'ID del componente propietario si sourceType es internal_file.' },
                symbols: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      name: { type: 'string' },
                      alias: { type: 'string' },
                      typeOnly: { type: 'boolean' },
                    },
                    required: ['name', 'typeOnly'],
                  },
                },
              },
              required: ['from', 'sourceType', 'symbols'],
            },
          },
          exports: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                kind: {
                  type: 'string',
                  enum: ['interface', 'type', 'class', 'function', 'const', 'enum', 'struct', 'trait', 'protocol', 'record'],
                },
                dataRole: {
                  type: 'string',
                  enum: DATA_ROLE_ENUM,
                  description:
                    'Obligatorio en interface/type/class/struct/record/enum: clasifica si es domain_entity, value_object, persistence_entity, transport_dto, presentation_view_model, service_or_logic, error_type o config_or_constant.',
                },
                description: {
                  type: 'string',
                  description: '1 frase clara explicando qué representa o hace este símbolo (0 código).',
                },
                signature: { type: 'string', description: 'Firma exacta del tipo/función/clase exportada.' },
                isMarker: {
                  type: 'boolean',
                  description: 'true solo para interfaces/traits/tipos marcador intencionalmente vacíos sin fields ni methods.',
                },
                storageContract: {
                  type: 'object',
                  description: 'Recomendado cuando dataRole="persistence_entity": clave/tabla, PK, claves únicas y estado inicial vacío.',
                  properties: {
                    storeKeyOrTable: { type: 'string' },
                    primaryKey: { type: 'string' },
                    uniqueKeys: { type: 'array', items: { type: 'string' } },
                    emptyStateBehavior: { type: 'string' },
                    serializationNote: { type: 'string' },
                  },
                  required: ['storeKeyOrTable', 'primaryKey', 'emptyStateBehavior'],
                },
                stateLifecycle: {
                  type: 'object',
                  description: 'Opcional. Máquina de estados cuando la entidad tiene ciclo de vida.',
                  properties: {
                    states: { type: 'array', items: { type: 'string' } },
                    transitions: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['states', 'transitions'],
                },
                fields: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      name: { type: 'string' },
                      type: { type: 'string' },
                      required: { type: 'boolean' },
                      description: { type: 'string', description: 'Significado funcional del campo.' },
                      constraints: { type: 'string', description: 'Opcional. Restricciones (rango, formato, trim, oculto en DTO/UI).' },
                    },
                    required: ['name', 'type', 'required', 'description'],
                  },
                },
                methods: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      name: { type: 'string' },
                      params: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            name: { type: 'string' },
                            type: { type: 'string' },
                            optional: { type: 'boolean' },
                          },
                          required: ['name', 'type'],
                        },
                      },
                      returnType: { type: 'string' },
                      async: { type: 'boolean' },
                      ...METHOD_BEHAVIOR_JSON_PROPERTIES,
                    },
                    required: ['name', 'params', 'returnType', 'implementsFeatures', 'purpose', 'behaviorSteps', 'usedDataEntities', 'validations', 'failureModes', 'sideEffects'],
                  },
                },
                functionBehavior: {
                  type: 'object',
                  description: 'Obligatorio cuando kind="function" en ficheros source: describe el comportamiento completo de la función exportada.',
                  properties: METHOD_BEHAVIOR_JSON_PROPERTIES,
                  required: ['implementsFeatures', 'purpose', 'behaviorSteps', 'usedDataEntities', 'validations', 'failureModes', 'sideEffects'],
                },
              },
              required: ['name', 'kind', 'signature', 'description'],
            },
          },
          businessConstants: {
            type: 'array',
            description: 'Opcional. Constantes y límites de negocio explícitos compartidos entre código y pruebas.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                valueOrRule: { type: 'string' },
                purpose: { type: 'string' },
              },
              required: ['name', 'valueOrRule', 'purpose'],
            },
          },
          pairedTestPath: { type: 'string', description: 'Ruta del fichero de test emparejado (obligatorio si kind es source).' },
          sutPath: { type: 'string', description: 'Ruta del fichero bajo prueba (obligatorio si kind es test).' },
          testCases: {
            type: 'array',
            description: 'Casos de prueba obligatorios si kind es test.',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                targetSymbol: { type: 'string', description: 'Nombre exacto del símbolo exportado en sutPath.' },
                scenario: { type: 'string' },
                expectedOutcome: { type: 'string' },
                category: { type: 'string', enum: ['nominal', 'edge', 'error'] },
              },
              required: ['id', 'targetSymbol', 'scenario', 'expectedOutcome', 'category'],
            },
          },
          constraints: { type: 'array', items: { type: 'string' } },
        },
        required: ['path', 'kind', 'layer', 'responsibility', 'dependsOnFiles', 'imports', 'exports'],
      },
    },
    uiComponents: {
      type: 'array',
      description: 'Solo si el componente expone interfaz visual UI.',
      items: {
        type: 'object',
        properties: {
          componentName: { type: 'string' },
          filePath: { type: 'string' },
          purpose: { type: 'string' },
          viewModelType: { type: 'string', description: 'Nombre del tipo presentation_view_model que consume esta vista.' },
          visualHierarchy: { type: 'string' },
          props: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                type: { type: 'string' },
                required: { type: 'boolean' },
              },
              required: ['name', 'type', 'required'],
            },
          },
          states: { type: 'array', items: { type: 'string' } },
          events: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                payloadType: { type: 'string' },
              },
              required: ['name', 'payloadType'],
            },
          },
          dataBindings: {
            type: 'array',
            items: { type: 'string' },
            description: 'Cómo se muestran los campos del viewModel y qué renderiza en estados empty/loading/error.',
          },
          testSelectors: {
            type: 'array',
            items: { type: 'string' },
            description: 'Selectores estables (data-testid, roles ARIA) compartidos entre UI y tests.',
          },
        },
        required: ['componentName', 'filePath', 'purpose', 'props', 'states', 'events', 'dataBindings', 'testSelectors'],
      },
    },
  },
  required: ['componentId', 'summary', 'files'],
}

export function getPhase2DesignToolSpecs(isRemediation = false): OpenAiToolSpec[] {
  if (isRemediation) {
    return [
      {
        type: 'function',
        function: {
          name: SUBMIT_FIX_SPEC_TOOL_NAME,
          description:
            'Entrega la especificación determinista de remediación en JSON (`ComponentFixSpec`) para un componente replanificado desde Fase 5. Debe preservar los contratos públicos consumidos y detallar cada parche por fichero objetivo sin incluir código fuente.',
          parameters: {
            type: 'object',
            properties: {
              componentId: { type: 'string' },
              reason: { type: 'string' },
              targetFiles: { type: 'array', items: { type: 'string' } },
              preservedContracts: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    filePath: { type: 'string' },
                    symbolName: { type: 'string' },
                    kind: {
                      type: 'string',
                      enum: ['interface', 'type', 'class', 'function', 'const', 'enum', 'struct', 'trait', 'protocol', 'record'],
                    },
                    consumerComponentIds: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['filePath', 'symbolName'],
                },
              },
              filePatches: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    filePath: { type: 'string' },
                    defects: { type: 'array', items: { type: 'string' } },
                    changesRequired: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['filePath', 'defects', 'changesRequired'],
                },
              },
            },
            required: ['componentId', 'reason', 'targetFiles', 'filePatches'],
          },
        },
      },
    ]
  }

  return [
    {
      type: 'function',
      function: {
        name: SUBMIT_COMPONENT_SPEC_TOOL_NAME,
        description:
          'Entrega la especificación técnica determinista en JSON (`ComponentTechnicalSpec`) del componente. Sustituye por completo la prosa Markdown: define inventario cerrado de ficheros (código + pruebas), imports/exports exactos con firmas, dependencias de ficheros y casos de prueba. Se valida inmediatamente con Zod y reglas estáticas.',
        parameters: FLAT_SPEC_PARAMETERS_SCHEMA,
      },
    },
  ]
}

export function getPhase2CoordinatorToolSpecs(): OpenAiToolSpec[] {
  return [
    {
      type: 'function',
      function: {
        name: PATCH_COMPONENT_SPEC_TOOL_NAME,
        description:
          'Actualiza de forma atómica y validada el contrato JSON (`<compId>.spec.json`) de un componente específico para corregir errores deterministas de alineación, imports, exports, rutas o completitud detectados en Fase 2.2. Se valida con Zod antes de persistirse en disco.',
        parameters: {
          type: 'object',
          properties: {
            componentId: {
              type: 'string',
              description: 'Identificador exacto del componente cuyo contrato JSON se actualiza.',
            },
            rationale: {
              type: 'string',
              description: 'Motivo breve de la corrección aplicada.',
            },
            spec: FLAT_SPEC_PARAMETERS_SCHEMA,
          },
          required: ['componentId', 'rationale', 'spec'],
        },
      },
    },
  ]
}
