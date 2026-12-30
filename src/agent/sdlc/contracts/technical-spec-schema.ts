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
import {
  deepUnwrapStringifiedJson,
  formatMalformedJsonDiagnostics,
  repairJsonString,
} from './json-repair'

export const SUBMIT_COMPONENT_SPEC_TOOL_NAME = 'submit_component_spec'
export const SUBMIT_FIX_SPEC_TOOL_NAME = 'submit_fix_spec'
export const PATCH_COMPONENT_SPEC_TOOL_NAME = 'patch_component_spec'
export const UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME = 'upsert_component_file_spec'
export const FINALIZE_COMPONENT_SPEC_TOOL_NAME = 'finalize_component_spec'
export const UPSERT_FIX_FILE_PATCH_TOOL_NAME = 'upsert_fix_file_patch'
export const FINALIZE_FIX_SPEC_TOOL_NAME = 'finalize_fix_spec'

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

export const SpecSharedConventionSchema = z.object({
  name: z.string().trim().min(1),
  rule: z.string().trim().min(3),
  canonicalValues: z.array(z.string().trim().min(1)).optional(),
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
  implementsContracts: z.array(z.string().trim().min(1)).optional(),
  allowedValues: z.array(z.string().trim().min(1)).optional(),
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
    sharedConventions: z.array(SpecSharedConventionSchema).optional(),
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
export type SpecSharedConvention = z.infer<typeof SpecSharedConventionSchema>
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

export const ConsumedMethodSignatureSchema = z.object({
  name: z.string().trim().min(1),
  params: z.array(SpecMethodParamSchema).default([]),
  returnType: z.string().trim().min(1),
  async: z.boolean().default(false),
})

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
      allowedValues: z.array(z.string().trim().min(1)).optional(),
      fields: z.array(SpecFieldSchema).optional(),
      methods: z.array(ConsumedMethodSignatureSchema).optional(),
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
  sharedConventions: z.array(SpecSharedConventionSchema).optional(),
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
    | 'OVERSIZED_SOURCE_FILE'
    | 'EMPTY_BARREL_CONTRACT'
    | 'BARREL_EXPORT_NOT_IMPORTED'
    | 'INCOMPLETE_COMPOUND_EXPORT'
    | 'INCOMPLETE_INTERFACE_IMPLEMENTATION'
    | 'INCONSISTENT_ENUM_CATALOG_CONSTANT'
    | 'MISSING_DATA_ROLE'
    | 'INCOMPLETE_METHOD_BEHAVIOR'
    | 'MISSING_FAILURE_SEMANTICS'
    | 'UNDECLARED_ERROR_CODE'
    | 'INCONSISTENT_SHARED_CONVENTION'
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
        const canonPaired = canonicalizeInternalRef({
          rawRef: f.pairedTestPath,
          fromFilePath: filePath,
          fromFileKind: fileKind,
          projectRootDir,
          sourceDir: options?.sourceDir,
          localFileLookup,
        })
        if (canonPaired) {
          f.pairedTestPath = canonPaired
        } else {
          delete f.pairedTestPath
        }
      }
      if (typeof f.sutPath === 'string') {
        const canonSut = canonicalizeInternalRef({
          rawRef: f.sutPath,
          fromFilePath: filePath,
          fromFileKind: fileKind,
          projectRootDir,
          sourceDir: options?.sourceDir,
          localFileLookup,
        })
        if (canonSut) {
          f.sutPath = canonSut
        } else {
          delete f.sutPath
        }
      }
      const resolvedSutPath = typeof f.sutPath === 'string' ? f.sutPath : undefined
      const resolvedPairedTestPath = typeof f.pairedTestPath === 'string' ? f.pairedTestPath : undefined
      if (Array.isArray(f.dependsOnFiles)) {
        const selfKey = filePath.toLowerCase()
        const pairedKey = resolvedPairedTestPath?.toLowerCase()
        const normalizedDeps = f.dependsOnFiles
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
          .filter((d): d is string => {
            if (!d) return false
            const low = d.toLowerCase()
            // Evitar auto-dependencia del propio fichero y ciclos `src -> pairedTest -> src`
            if (selfKey && low === selfKey) return false
            if (fileKind !== 'test' && pairedKey && low === pairedKey) return false
            return true
          })
        f.dependsOnFiles = Array.from(new Set(normalizedDeps))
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
          if (typeof impObj.ownerComponentId === 'string' && !impObj.ownerComponentId.trim()) {
            delete impObj.ownerComponentId
          }
          if (Array.isArray(impObj.symbols)) {
            impObj.symbols = impObj.symbols.map((s) => {
              if (typeof s === 'string') return { name: s.trim(), typeOnly: false }
              if (s && typeof s === 'object' && !Array.isArray(s)) {
                const sObj = { ...(s as Record<string, unknown>) }
                if (typeof sObj.alias === 'string' && !sObj.alias.trim()) {
                  delete sObj.alias
                }
                return sObj
              }
              return s
            })
          }
          return impObj
        })
      }
      if (Array.isArray(f.exports)) {
        f.exports = f.exports.map((exp) => {
          if (!exp || typeof exp !== 'object') return exp
          const expObj = { ...(exp as Record<string, unknown>) }
          if (typeof expObj.dataRole === 'string' && !expObj.dataRole.trim()) {
            delete expObj.dataRole
          }
          if (Array.isArray(expObj.fields)) {
            expObj.fields = expObj.fields.map((fl) => {
              if (!fl || typeof fl !== 'object') return fl
              const flObj = { ...(fl as Record<string, unknown>) }
              if (typeof flObj.constraints === 'string' && !flObj.constraints.trim()) {
                delete flObj.constraints
              }
              return flObj
            })
          }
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
      if (typeof uiObj.viewModelType === 'string' && !uiObj.viewModelType.trim()) {
        delete uiObj.viewModelType
      }
      if (typeof uiObj.visualHierarchy === 'string' && !uiObj.visualHierarchy.trim()) {
        delete uiObj.visualHierarchy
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
    const res = repairJsonString(candidate)
    return res.ok ? res.value : null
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

  const deepUnwrapped = deepUnwrapStringifiedJson(obj as Record<string, unknown>)
  if (deepUnwrapped.malformedFields.length > 0) {
    return {
      ok: false,
      errors: formatMalformedJsonDiagnostics(deepUnwrapped.malformedFields),
    }
  }

  const rawObj = deepUnwrapped.value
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

function inferDataRoleForExport(exp: SpecExport, fileLayer: SpecLayer): SpecDataRole {
  const name = exp.name.trim()
  if (exp.kind === 'class') {
    if (/(?:Error|Exception)$/i.test(name)) return 'error_type'
    if (exp.methods && exp.methods.length > 0) return 'service_or_logic'
    if (fileLayer === 'infrastructure' && /(?:Record|Row|Entity|Table|Store|Schema)$/i.test(name)) {
      return 'persistence_entity'
    }
    return 'domain_entity'
  }
  if (/(?:Error|Exception|Fault)$/i.test(name)) return 'error_type'
  if (/(?:ViewModel|Props|UiState|ScreenState|ViewState)$/i.test(name) || fileLayer === 'presentation') {
    return 'presentation_view_model'
  }
  if (/(?:Dto|DTO|Result|Input|Output|Request|Response|Payload|Params|Args|Command|Query|Event)$/i.test(name)) {
    return 'transport_dto'
  }
  if (/(?:Config|Options|Settings|Constants|Defaults)$/i.test(name)) {
    return 'config_or_constant'
  }
  if (fileLayer === 'infrastructure' || /(?:Record|Row|Table|Schema|Persisted|Storage)$/i.test(name)) {
    return 'persistence_entity'
  }
  if (exp.kind === 'enum' || exp.kind === 'type') {
    return 'value_object'
  }
  return 'domain_entity'
}

function extractRootPackageName(rawFrom: string): string {
  const clean = rawFrom.trim()
  if (!clean) return ''
  if (clean.startsWith('@')) {
    const parts = clean.split('/')
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : clean
  }
  return clean.split('/')[0]
}

/**
 * Auto-deriva de forma 100% determinista los campos estructuralmente redundantes en un
 * `ComponentTechnicalSpec` ya validado por Zod para evitar reintentos destructivos por olvidos
 * mecánicos (sin inventar lógica de negocio ni cobertura falsa de funcionalidades `implementsFeatures`):
 *  1. Sincroniza `dependsOnFiles[]` desde `imports[]` (`sourceType === "internal_file"`).
 *  2. Enlaza `sutPath` en `dependsOnFiles[]` e `imports[]` de ficheros `kind === "test"`.
 *  3. Sincroniza `externalDependencies[]` desde `imports[]` (`sourceType === "external_package"`).
 *  4. Completa `dataRole` ausente en tipos compuestos/enums según nombre y capa.
 *  5. Completa `purpose` (desde `description`/`behaviorSteps[0]`), `sideEffects` (por defecto `["pure"]`
 *     o `["calls_collaborator"]`) y `failureModes` (cuando el método declaró `validations[]` reales pero
 *     omitió el array de fallos).
 */
export function autoCompleteRedundantSpecFields(
  spec: ComponentTechnicalSpec,
  options?: { sourceDir?: string },
): {
  spec: ComponentTechnicalSpec
  autoCompletions: string[]
} {
  const cloned: ComponentTechnicalSpec = structuredClone(spec)
  const autoCompletions: string[] = []
  const rootDir = normalizePosixDir(cloned.projectRootDir || '.')

  const fileByKey = new Map<string, SpecFileContract>()
  for (const f of cloned.files) {
    fileByKey.set(normalizePosixDir(f.path).toLowerCase(), f)
  }

  const knownExternalPkgLower = new Set(
    (cloned.externalDependencies || []).map((d) => d.packageName.trim().toLowerCase()),
  )
  const DATA_ROLE_KINDS = new Set<SpecExportKind>(['interface', 'type', 'class', 'struct', 'record', 'enum'])

  // 0. Índice de símbolos de error del propio componente (`dataRole === 'error_type'` o clase/struct/tipo *Error/*Exception/*Fault)
  //    para auto-enlazar `imports[]` + `dependsOnFiles[]` cuando otro fichero los referencia en `failureModes[]`
  //    (evita el Catch-22 en Fase 2.3 donde el fichero debe lanzar `StorageError` sin tener `./storage-errors.ts` en dependencias).
  const localErrorSymbols = new Map<string, { filePath: string; fileKey: string; kind: SpecExportKind; name: string }>()
  for (const f of cloned.files) {
    if (f.kind === 'test' || f.kind === 'barrel' || f.kind === 'asset') continue
    const fKey = normalizePosixDir(f.path).toLowerCase()
    for (const exp of f.exports) {
      const isErrorSymbol =
        exp.dataRole === 'error_type' ||
        ((exp.kind === 'class' || exp.kind === 'struct' || exp.kind === 'record' || exp.kind === 'type' || exp.kind === 'interface') &&
          /(?:Error|Exception|Fault)$/.test(exp.name))
      if (isErrorSymbol && !localErrorSymbols.has(exp.name)) {
        localErrorSymbols.set(exp.name, { filePath: f.path, fileKey: fKey, kind: exp.kind, name: exp.name })
      }
    }
  }

  for (const file of cloned.files) {
    const fileKeyLower = normalizePosixDir(file.path).toLowerCase()
    const existingDepsLower = new Set(file.dependsOnFiles.map((d) => normalizePosixDir(d).toLowerCase()))

    // 0b. Auto-enlazar símbolos de error del propio componente referenciados en `failureModes[]`
    if (file.kind !== 'test' && file.kind !== 'barrel' && file.kind !== 'asset' && localErrorSymbols.size > 0) {
      const failureTexts: string[] = []
      for (const exp of file.exports) {
        for (const fm of exp.functionBehavior?.failureModes || []) {
          if (fm.errorTypeOrCode) failureTexts.push(fm.errorTypeOrCode)
        }
        for (const m of exp.methods || []) {
          for (const fm of m.failureModes || []) {
            if (fm.errorTypeOrCode) failureTexts.push(fm.errorTypeOrCode)
          }
        }
      }
      if (failureTexts.length > 0) {
        const joinedFailures = failureTexts.join('\n')
        const localExportNames = new Set(file.exports.map((e) => e.name))
        for (const errSym of localErrorSymbols.values()) {
          if (errSym.fileKey === fileKeyLower) continue
          if (localExportNames.has(errSym.name)) continue
          const escaped = errSym.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          if (!new RegExp(`\\b${escaped}\\b`).test(joinedFailures)) continue

          // Evitar introducir un ciclo directo si el fichero de error ya depende de este fichero
          const errOwnerFile = fileByKey.get(errSym.fileKey)
          const wouldCycle =
            Boolean(
              errOwnerFile?.dependsOnFiles.some((d) => normalizePosixDir(d).toLowerCase() === fileKeyLower) ||
                errOwnerFile?.imports.some(
                  (i) => i.sourceType === 'internal_file' && normalizePosixDir(i.from).toLowerCase() === fileKeyLower,
                ),
            )
          if (wouldCycle) continue

          const isTypeOnly = errSym.kind === 'interface' || errSym.kind === 'type'
          const existingImp = file.imports.find(
            (i) =>
              i.sourceType === 'internal_file' &&
              normalizePosixDir(i.from).toLowerCase() === errSym.fileKey,
          )
          if (existingImp) {
            if (!existingImp.symbols.some((s) => s.name === errSym.name)) {
              existingImp.symbols.push({ name: errSym.name, typeOnly: isTypeOnly })
              autoCompletions.push(
                `imports.error_type: añadido "${errSym.name}" desde "${errSym.filePath}" en "${file.path}" (usado en failureModes[])`,
              )
            }
          } else {
            file.imports.push({
              from: errSym.filePath,
              sourceType: 'internal_file',
              ownerComponentId: cloned.componentId,
              symbols: [{ name: errSym.name, typeOnly: isTypeOnly }],
            })
            autoCompletions.push(
              `imports.error_type: enlazado "${errSym.filePath}" (${errSym.name}) en "${file.path}" (usado en failureModes[])`,
            )
          }
          if (!existingDepsLower.has(errSym.fileKey)) {
            file.dependsOnFiles.push(errSym.filePath)
            existingDepsLower.add(errSym.fileKey)
            autoCompletions.push(
              `dependsOnFiles: añadido "${errSym.filePath}" en "${file.path}" por error_type "${errSym.name}" en failureModes[]`,
            )
          }
        }
      }
    }

    // 1. Derivar `dependsOnFiles[]` desde `imports[]` internos
    for (const imp of file.imports) {
      if (imp.sourceType === 'internal_file') {
        const resolved = resolveInternalSpecPath({
          rawTarget: imp.from,
          fromFilePath: file.path,
          fromFileKind: file.kind,
          sutPath: file.sutPath,
          projectRootDir: rootDir,
          sourceDir: options?.sourceDir,
          lookup: fileByKey,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        const depPath = resolved ? resolved.entry.path : normalizePosixDir(imp.from)
        const depKey = depPath.toLowerCase()
        if (depPath && depKey !== normalizePosixDir(file.path).toLowerCase() && !existingDepsLower.has(depKey)) {
          file.dependsOnFiles.push(depPath)
          existingDepsLower.add(depKey)
          autoCompletions.push(`dependsOnFiles: añadido "${depPath}" en "${file.path}" desde imports[]`)
        }
      } else if (imp.sourceType === 'external_package') {
        // 3. Derivar `externalDependencies[]` desde imports externos
        const pkgName = extractRootPackageName(imp.from)
        if (pkgName && !knownExternalPkgLower.has(pkgName.toLowerCase())) {
          cloned.externalDependencies.push({
            packageName: pkgName,
            importedSymbols: imp.symbols.map((s) => s.name),
            purpose: `Paquete externo importado por ${file.path}.`,
          })
          knownExternalPkgLower.add(pkgName.toLowerCase())
          autoCompletions.push(`externalDependencies: registrado "${pkgName}" desde imports[] de "${file.path}"`)
        }
      }
    }

    // 2. Auto-enlazar `sutPath` en ficheros `kind === "test"`
    if (file.kind === 'test' && file.sutPath) {
      const sutMatch = resolveInternalSpecPath({
        rawTarget: file.sutPath,
        fromFilePath: file.path,
        fromFileKind: file.kind,
        projectRootDir: rootDir,
        sourceDir: options?.sourceDir,
        lookup: fileByKey,
        isBarrel: (e) => e.kind === 'barrel',
        isTestEntry: (e) => e.kind === 'test',
      })
      if (sutMatch) {
        const sut = sutMatch.entry
        if (!existingDepsLower.has(sutMatch.key)) {
          file.dependsOnFiles.push(sut.path)
          existingDepsLower.add(sutMatch.key)
          autoCompletions.push(`test.dependsOnFiles: añadido sutPath "${sut.path}" en "${file.path}"`)
        }

        const alreadyImportsSut = file.imports.some((imp) => {
          if (imp.sourceType !== 'internal_file') return false
          const impMatch = resolveInternalSpecPath({
            rawTarget: imp.from,
            fromFilePath: file.path,
            fromFileKind: file.kind,
            sutPath: file.sutPath,
            projectRootDir: rootDir,
            sourceDir: options?.sourceDir,
            lookup: fileByKey,
            isBarrel: (e) => e.kind === 'barrel',
            isTestEntry: (e) => e.kind === 'test',
          })
          if (!impMatch) return false
          if (impMatch.key === sutMatch.key) return true
          if (impMatch.entry.kind === 'barrel') {
            return impMatch.entry.imports.some((bImp) => {
              if (bImp.sourceType !== 'internal_file') return false
              const bMatch = resolveInternalSpecPath({
                rawTarget: bImp.from,
                fromFilePath: impMatch.entry.path,
                fromFileKind: impMatch.entry.kind,
                projectRootDir: rootDir,
                sourceDir: options?.sourceDir,
                lookup: fileByKey,
                isBarrel: (e) => e.kind === 'barrel',
                isTestEntry: (e) => e.kind === 'test',
              })
              return bMatch?.key === sutMatch.key
            })
          }
          return false
        })

        if (!alreadyImportsSut && sut.exports.length > 0) {
          const sutExportsByName = new Map(sut.exports.map((e) => [e.name, e]))
          const targetBaseNames = Array.from(
            new Set(
              (file.testCases || [])
                .map((tc) => tc.targetSymbol.split('.')[0].trim())
                .filter((name) => sutExportsByName.has(name)),
            ),
          )
          const symbolsToImport =
            targetBaseNames.length > 0
              ? targetBaseNames.map((name) => {
                  const exp = sutExportsByName.get(name)!
                  return {
                    name,
                    typeOnly: exp.kind === 'interface' || exp.kind === 'type',
                  }
                })
              : [
                  {
                    name: (sut.exports.find((e) => e.kind !== 'interface' && e.kind !== 'type') || sut.exports[0]).name,
                    typeOnly:
                      (sut.exports.find((e) => e.kind !== 'interface' && e.kind !== 'type') || sut.exports[0]).kind ===
                        'interface' ||
                      (sut.exports.find((e) => e.kind !== 'interface' && e.kind !== 'type') || sut.exports[0]).kind ===
                        'type',
                  },
                ]
          file.imports.push({
            from: sut.path,
            sourceType: 'internal_file',
            ownerComponentId: cloned.componentId,
            symbols: symbolsToImport,
          })
          autoCompletions.push(
            `test.imports: enlazado sutPath "${sut.path}" (${symbolsToImport.map((s) => s.name).join(', ')}) en "${file.path}"`,
          )
        }
      }
    }

      if (file.kind === 'barrel' && file.imports.length > 0) {
        const importedEntries: Array<{
          exportedName: string
          sourceName: string
          typeOnly: boolean
          sourceExport?: SpecExport
        }> = []
        const importedNameSet = new Set<string>()
        for (const imp of file.imports) {
          const impMatch =
            imp.sourceType === 'internal_file'
              ? resolveInternalSpecPath({
                  rawTarget: imp.from,
                  fromFilePath: file.path,
                  fromFileKind: file.kind,
                  projectRootDir: rootDir,
                  sourceDir: options?.sourceDir,
                  lookup: fileByKey,
                  isBarrel: (e) => e.kind === 'barrel',
                  isTestEntry: (e) => e.kind === 'test',
                })
              : null
          const sourceExportsByName = new Map<string, SpecExport>(
            (impMatch?.entry.exports || []).map((e) => [e.name, e]),
          )
          for (const sym of imp.symbols) {
            if (sym.name === '*') {
              for (const srcExp of impMatch?.entry.exports || []) {
                if (!importedNameSet.has(srcExp.name)) {
                  importedNameSet.add(srcExp.name)
                  importedEntries.push({
                    exportedName: srcExp.name,
                    sourceName: srcExp.name,
                    typeOnly: Boolean(sym.typeOnly || srcExp.kind === 'interface' || srcExp.kind === 'type'),
                    sourceExport: srcExp,
                  })
                }
              }
              continue
            }
            const exportedName = (sym.alias || sym.name).trim()
            if (!exportedName || importedNameSet.has(exportedName)) continue
            importedNameSet.add(exportedName)
            importedEntries.push({
              exportedName,
              sourceName: sym.name,
              typeOnly: Boolean(sym.typeOnly),
              sourceExport: sourceExportsByName.get(sym.name),
            })
          }
        }

        if (importedEntries.length > 0) {
          const invalidPlaceholderExports = file.exports.filter((e) => !importedNameSet.has(e.name))
          if (invalidPlaceholderExports.length > 0) {
            const keptExports = file.exports.filter((e) => importedNameSet.has(e.name))
            const keptNames = new Set(keptExports.map((e) => e.name))
            const expandedExports: SpecExport[] = [...keptExports]
            for (const entry of importedEntries) {
              if (keptNames.has(entry.exportedName)) continue
              const src = entry.sourceExport
              expandedExports.push({
                name: entry.exportedName,
                kind: src?.kind ?? (entry.typeOnly ? 'type' : 'const'),
                ...(src?.dataRole ? { dataRole: src.dataRole } : {}),
                signature:
                  src?.signature ??
                  `export ${entry.typeOnly ? 'type ' : ''}{ ${entry.sourceName === entry.exportedName ? entry.exportedName : `${entry.sourceName} as ${entry.exportedName}`} }`,
                description:
                  src?.description ??
                  `Re-exportación pública de ${entry.exportedName} desde ${file.path}.`,
              })
              keptNames.add(entry.exportedName)
            }
            file.exports = expandedExports
            autoCompletions.push(
              `barrel.exports: reconciliado(s) placeholder(s) [${invalidPlaceholderExports.map((e) => e.name).join(', ')}] en "${file.path}" con ${expandedExports.length} símbolo(s) reales de imports[]`,
            )
          }
        }
      }

    // 4 & 5. Completar `dataRole` y defaults semánticos menores en métodos/funciones reales
    if (file.kind !== 'barrel' && file.kind !== 'test') {
      for (const exp of file.exports) {
        if (DATA_ROLE_KINDS.has(exp.kind) && !exp.dataRole) {
          const inferred = inferDataRoleForExport(exp, file.layer)
          exp.dataRole = inferred
          autoCompletions.push(`dataRole: inferido "${inferred}" para "${exp.name}" en "${file.path}"`)
        }

        const completeBehaviorDefaults = (
          beh: {
            purpose?: string
            description?: string
            behaviorSteps: string[]
            validations: string[]
            failureModes: Array<{
              condition: string
              mechanism: 'throw' | 'return_result' | 'return_null' | 'http_status' | 'ui_error_state'
              errorTypeOrCode: string
            }>
            sideEffects: string[]
            collaboratorCalls: Array<{ target: string; when: string; onFailure?: string }>
          },
          ownerLabel: string,
          fallbackDescription?: string,
        ) => {
          if (!beh.purpose?.trim()) {
            const fallbackPurpose =
              beh.description?.trim() || fallbackDescription?.trim() || beh.behaviorSteps[0]?.trim()
            if (fallbackPurpose) {
              beh.purpose = fallbackPurpose
              autoCompletions.push(`purpose: rellenado desde descripción/paso 1 en ${ownerLabel}`)
            }
          }
          if (beh.behaviorSteps.length > 0 && beh.sideEffects.length === 0) {
            const defaultEffect =
              beh.collaboratorCalls.length > 0
                ? `Invoca ${beh.collaboratorCalls.map((c) => c.target).join(', ')}`
                : 'pure'
            beh.sideEffects.push(defaultEffect)
            autoCompletions.push(`sideEffects: asignado ["${defaultEffect}"] en ${ownerLabel}`)
          }
          if (beh.validations.length > 0 && beh.failureModes.length === 0) {
            beh.failureModes.push({
              condition: beh.validations[0].length >= 3 ? beh.validations[0] : 'Incumplimiento de validación de entrada',
              mechanism: 'throw',
              errorTypeOrCode: 'Error("VALIDATION_ERROR")',
            })
            autoCompletions.push(`failureModes: derivado desde validations[0] en ${ownerLabel}`)
          }
        }

        if (exp.methods && exp.methods.length > 0) {
          for (const method of exp.methods) {
            completeBehaviorDefaults(method, `${exp.name}.${method.name}`)
          }
        }
        if (exp.kind === 'function' && exp.functionBehavior) {
          completeBehaviorDefaults(exp.functionBehavior, exp.name, exp.description)
        }
      }
    }
  }

  return { spec: cloned, autoCompletions }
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

  const deepUnwrappedFix = deepUnwrapStringifiedJson(obj as Record<string, unknown>)
  if (deepUnwrappedFix.malformedFields.length > 0) {
    return {
      ok: false,
      errors: formatMalformedJsonDiagnostics(deepUnwrappedFix.malformedFields),
    }
  }

  const rawObj = deepUnwrappedFix.value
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

  if (Array.isArray(merged.targetFiles)) {
    merged.targetFiles = merged.targetFiles.map((f) => normalizePathField(f)).filter(Boolean)
  }
  if (Array.isArray(merged.filePatches)) {
    merged.filePatches = flattenAndNormalizeFixFilePatches(merged.filePatches, fixProjectRootDir)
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

function looksLikeMisplacedFixPatchObject(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const o = raw as Record<string, unknown>
  if (typeof o.filePath !== 'string' || !o.filePath.trim()) return false
  if (typeof o.signature === 'string') return false
  return (
    Array.isArray(o.defects) ||
    Array.isArray(o.changesRequired) ||
    Array.isArray(o.updatedExports) ||
    Array.isArray(o.updatedImports)
  )
}

function normalizeFixCollaboratorCall(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const c = { ...(raw as Record<string, unknown>) }
  if (typeof c.target !== 'string' || !c.target.trim()) {
    const altTarget = c.callee ?? c.symbol ?? c.method ?? c.name ?? c.collaborator
    if (typeof altTarget === 'string' && altTarget.trim()) c.target = altTarget.trim()
  }
  if (typeof c.when !== 'string' || !c.when.trim()) {
    const altWhen = c.purpose ?? c.condition ?? c.reason ?? c.context ?? c.trigger ?? c.usage
    c.when =
      typeof altWhen === 'string' && altWhen.trim()
        ? altWhen.trim()
        : 'Durante la ejecución nominal de la operación.'
  }
  return c
}

function normalizeFixBehaviorBlock(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const b = { ...(raw as Record<string, unknown>) }
  if (Array.isArray(b.collaboratorCalls)) {
    b.collaboratorCalls = b.collaboratorCalls.map(normalizeFixCollaboratorCall)
  }
  return b
}

function normalizeFixExport(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const e = { ...(raw as Record<string, unknown>) }
  if (e.functionBehavior) e.functionBehavior = normalizeFixBehaviorBlock(e.functionBehavior)
  if (Array.isArray(e.methods)) {
    e.methods = e.methods.map(normalizeFixBehaviorBlock)
  }
  return e
}

function normalizeFixTestCase(raw: unknown, idx: number): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const tc = { ...(raw as Record<string, unknown>) }
  if (typeof tc.id !== 'string' || !tc.id.trim()) {
    const altId = tc.testId ?? tc.caseId ?? tc.name
    tc.id = typeof altId === 'string' && altId.trim() ? altId.trim() : `FIX-TC-${idx + 1}`
  }
  if (typeof tc.targetSymbol !== 'string' || !tc.targetSymbol.trim()) {
    const altSym = tc.symbol ?? tc.target ?? tc.sut ?? tc.functionName ?? tc.method
    if (typeof altSym === 'string' && altSym.trim()) tc.targetSymbol = altSym.trim()
  }
  if (typeof tc.scenario !== 'string' || tc.scenario.trim().length < 3) {
    const altScen = tc.description ?? tc.given ?? tc.title ?? tc.when ?? tc.case
    if (typeof altScen === 'string' && altScen.trim().length >= 3) tc.scenario = altScen.trim()
  }
  if (typeof tc.expectedOutcome !== 'string' || tc.expectedOutcome.trim().length < 3) {
    const altExp = tc.expected ?? tc.expectedResult ?? tc.then ?? tc.assertion ?? tc.outcome
    if (typeof altExp === 'string' && altExp.trim().length >= 3) tc.expectedOutcome = altExp.trim()
  }
  if (tc.category !== 'nominal' && tc.category !== 'edge' && tc.category !== 'error') {
    tc.category = 'nominal'
  }
  return tc
}

/**
 * Normaliza y sanea recursivamente `filePatches[]` en contratos de remediación (100 % agnóstico):
 * rescata parches hermanos (`{ filePath, defects, changesRequired, ... }`) que el LLM haya anidado
 * accidentalmente dentro de `updatedExports` / `updatedImports` / `addedTestCases` por pérdida de
 * cierre `]` en JSON largos, y eleva bloques `addedTestCases` / `updatedImports` desplazados al
 * nivel del parche propietario.
 */
function flattenAndNormalizeFixFilePatches(
  rawPatches: unknown[],
  fixProjectRootDir: string,
): unknown[] {
  const emptyLookup = new Map<string, { path: string; isBarrel: boolean; isTest: boolean }>()
  const outPatches: unknown[] = []

  const processPatch = (fp: unknown): void => {
    if (!fp || typeof fp !== 'object' || Array.isArray(fp)) {
      outPatches.push(fp)
      return
    }
    const p = { ...(fp as Record<string, unknown>) }
    const patchFilePath = typeof p.filePath === 'string' ? normalizePathField(p.filePath) : ''
    if (typeof p.filePath === 'string') p.filePath = patchFilePath

    const rescuedSiblings: unknown[] = []
    const hoistedTestCases: unknown[] = []
    const hoistedImports: unknown[] = []

    if (Array.isArray(p.updatedExports)) {
      const cleanedExports: unknown[] = []
      for (const item of p.updatedExports) {
        if (looksLikeMisplacedFixPatchObject(item)) {
          rescuedSiblings.push(item)
          continue
        }
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const exObj = { ...(item as Record<string, unknown>) }
          if (Array.isArray(exObj.addedTestCases)) {
            for (const tc of exObj.addedTestCases) {
              if (looksLikeMisplacedFixPatchObject(tc)) rescuedSiblings.push(tc)
              else hoistedTestCases.push(tc)
            }
            delete exObj.addedTestCases
          }
          if (Array.isArray(exObj.updatedImports)) {
            for (const imp of exObj.updatedImports) {
              if (looksLikeMisplacedFixPatchObject(imp)) rescuedSiblings.push(imp)
              else hoistedImports.push(imp)
            }
            delete exObj.updatedImports
          }
          if (
            typeof exObj.name !== 'string' &&
            typeof exObj.signature !== 'string' &&
            Object.keys(exObj).length === 0
          ) {
            continue
          }
          cleanedExports.push(normalizeFixExport(exObj))
        } else {
          cleanedExports.push(item)
        }
      }
      p.updatedExports = cleanedExports
    }

    const rawImports = [
      ...(Array.isArray(p.updatedImports) ? p.updatedImports : []),
      ...hoistedImports,
    ]
    if (rawImports.length > 0 || Array.isArray(p.updatedImports)) {
      const cleanedImports: unknown[] = []
      for (const imp of rawImports) {
        if (looksLikeMisplacedFixPatchObject(imp)) {
          rescuedSiblings.push(imp)
          continue
        }
        if (!imp || typeof imp !== 'object' || Array.isArray(imp)) {
          cleanedImports.push(imp)
          continue
        }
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
        cleanedImports.push(impObj)
      }
      p.updatedImports = cleanedImports
    }

    const rawTestCases = [
      ...(Array.isArray(p.addedTestCases) ? p.addedTestCases : []),
      ...hoistedTestCases,
    ]
    if (rawTestCases.length > 0 || Array.isArray(p.addedTestCases)) {
      const cleanedTestCases: unknown[] = []
      for (const tc of rawTestCases) {
        if (looksLikeMisplacedFixPatchObject(tc)) {
          rescuedSiblings.push(tc)
          continue
        }
        cleanedTestCases.push(normalizeFixTestCase(tc, cleanedTestCases.length))
      }
      p.addedTestCases = cleanedTestCases
    }

    outPatches.push(p)
    for (const sib of rescuedSiblings) {
      processPatch(sib)
    }
  }

  for (const fp of rawPatches) {
    processPatch(fp)
  }
  return outPatches
}

/**
 * Parsea y valida uno o varios parches de fichero (`FixFilePatch`) para la entrega incremental
 * en remediación (`upsert_fix_file_patch`), incluyendo el saneamiento estructural recursivo.
 */
export function parseFixFilePatches(
  rawPatchOrList: unknown,
  defaults?: { projectRootDir?: string },
): { ok: true; data: FixFilePatch[] } | { ok: false; errors: string[] } {
  let target: unknown = rawPatchOrList
  if (typeof target === 'string') {
    const rep = repairJsonString(target)
    if (!rep.ok) {
      return {
        ok: false,
        errors: [
          `filePatch: JSON inválido${typeof rep.position === 'number' ? ` cerca de la posición ${rep.position}` : ''} (${rep.error})${rep.snippet ? ` | fragmento: "...${rep.snippet}..."` : ''}`,
        ],
      }
    }
    target = rep.value
  }
  const list = Array.isArray(target) ? target : [target]
  if (list.length === 0) {
    return { ok: false, errors: ['filePatches: debe incluir al menos un parche válido.'] }
  }
  const unwrappedList: unknown[] = []
  for (const item of list) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const unwrapped = deepUnwrapStringifiedJson(item as Record<string, unknown>)
      if (unwrapped.malformedFields.length > 0) {
        return { ok: false, errors: formatMalformedJsonDiagnostics(unwrapped.malformedFields) }
      }
      unwrappedList.push(unwrapped.value)
    } else {
      unwrappedList.push(item)
    }
  }
  const projectRootDir =
    typeof defaults?.projectRootDir === 'string'
      ? normalizePosixDir(defaults.projectRootDir.trim()) || '.'
      : ''
  const flattened = flattenAndNormalizeFixFilePatches(unwrappedList, projectRootDir)
  const validPatches: FixFilePatch[] = []
  const errors: string[] = []
  for (let i = 0; i < flattened.length; i++) {
    const parsed = FixFilePatchSchema.safeParse(flattened[i])
    if (parsed.success) {
      validPatches.push(parsed.data)
    } else {
      const prefix = flattened.length > 1 ? `filePatches.${i}.` : ''
      for (const issue of formatZodIssues(parsed.error.issues)) {
        errors.push(`${prefix}${issue}`)
      }
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors }
  }
  return { ok: true, data: validPatches }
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
        sharedConventions: {
          type: 'array',
          description:
            'Opcional pero recomendado: convenciones y valores canónicos compartidos entre ficheros hermanos y componentes consumidores (prefijos de IDs/variables/claves, unidades canónicas, catálogos cerrados de identificadores).',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Nombre corto de la convención (ej. "Prefijo de identificadores", "Unidad tipográfica").' },
              rule: { type: 'string', description: 'Regla exacta aplicable a todos los ficheros del componente y sus consumidores.' },
              canonicalValues: {
                type: 'array',
                items: { type: 'string' },
                description: 'Opcional. Lista cerrada de valores/IDs canónicos exactos que deben respetarse literalmente.',
              },
            },
            required: ['name', 'rule'],
          },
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
                implementsContracts: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Recomendado (agnóstico a lenguaje) cuando una clase/struct/record implementa una o más interfaces, traits, protocols o contratos de servicio: nombres exactos de esos contratos para validar que todos sus métodos obligatorios existan en methods[].',
                },
                allowedValues: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Recomendado para enums, tipos unión cerrados y dataRole="error_type": lista explícita y agnóstica de los valores literales/códigos permitidos (se valida determinísticamente contra failureModes[]).',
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

export function getPhase2DesignToolSpecs(
  isRemediation = false,
  options?: { compactFilesRef?: boolean },
): OpenAiToolSpec[] {
  const flatFileItemProps = (
    (FLAT_SPEC_PARAMETERS_SCHEMA.properties as Record<string, any>).files.items.properties
  ) as Record<string, Record<string, unknown>>

  if (isRemediation) {
    const fixPatchItemSchema = {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Ruta exacta de un fichero existente en el contrato base (.spec.json) del componente.',
        },
        defects: { type: 'array', items: { type: 'string' } },
        changesRequired: { type: 'array', items: { type: 'string' } },
        updatedExports: {
          ...flatFileItemProps.exports,
          description:
            'Opcional. Exports nuevos o actualizados (esquema completo SpecExport; en collaboratorCalls usar { target, when }) que se fusionan de forma conservadora sobre el contrato base.',
        },
        updatedImports: {
          ...flatFileItemProps.imports,
          description:
            'Opcional. Imports nuevos o actualizados (esquema completo SpecFileImport: { from, sourceType, ownerComponentId?, symbols: [{ name, typeOnly }] }) que se fusionan sobre el fichero.',
        },
        addedTestCases: {
          ...flatFileItemProps.testCases,
          description:
            'Opcional. Casos de prueba adicionales (esquema completo SpecTestCase: { id, targetSymbol, scenario, expectedOutcome, category }) para cubrir la corrección.',
        },
      },
      required: ['filePath', 'defects', 'changesRequired'],
    }

    return [
      {
        type: 'function',
        function: {
          name: SUBMIT_FIX_SPEC_TOOL_NAME,
          description: options?.compactFilesRef
            ? 'Atajo monolítico SOLO para remediaciones pequeñas (1–2 ficheros). Para 3 o más ficheros objetivo usa SIEMPRE `upsert_fix_file_patch` (lotes de 1–2 ficheros) y cierra con `finalize_fix_spec` para evitar errores de formato JSON.'
            : 'Entrega la especificación determinista de remediación en JSON (`ComponentFixSpec`) para un componente replanificado desde Fase 5. Debe preservar los contratos públicos consumidos y detallar cada parche por fichero objetivo sin incluir código fuente.',
          parameters: {
            type: 'object',
            properties: {
              componentId: { type: 'string' },
              reason: { type: 'string' },
              targetFiles: { type: 'array', items: { type: 'string' } },
              preservedContracts: {
                type: 'array',
                description:
                  'Opcional. Símbolos exportados reales del contrato base (.spec.json) que deben preservarse (usa únicamente identificadores exactos existentes en .spec.json, nunca frases descriptivas ni rutas inexistentes; se enriquece automáticamente desde el grafo).',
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
              filePatches: options?.compactFilesRef
                ? {
                    type: 'array',
                    items: { type: 'object' },
                    description:
                      'Solo para remediaciones pequeñas (1–2 ficheros): usa exactamente el esquema FixFilePatch definido en upsert_fix_file_patch.filePatches[]. Para 3 o más ficheros usa SIEMPRE upsert_fix_file_patch (lotes de 1–2 ficheros) + finalize_fix_spec.',
                  }
                : {
                    type: 'array',
                    items: fixPatchItemSchema,
                  },
            },
            required: ['componentId', 'reason', 'targetFiles', 'filePatches'],
          },
        },
      },
    ]
  }

  const flatProps = FLAT_SPEC_PARAMETERS_SCHEMA.properties as Record<string, unknown>
  const parametersSchema = options?.compactFilesRef
    ? {
        type: 'object',
        properties: {
          componentId: flatProps.componentId,
          projectId: flatProps.projectId,
          projectRootDir: flatProps.projectRootDir,
          archStandard: flatProps.archStandard,
          dependsOnComponents: flatProps.dependsOnComponents,
          summary: flatProps.summary,
          externalDependencies: flatProps.externalDependencies,
          files: {
            type: 'array',
            items: { type: 'object' },
            description:
              'Solo para componentes muy pequeños (1–2 ficheros): usa exactamente el esquema SpecFileContract definido en upsert_component_file_spec.files[]. Para 3 o más ficheros usa SIEMPRE upsert_component_file_spec (lotes de 1–3 ficheros) + finalize_component_spec.',
          },
          uiComponents: {
            type: 'array',
            items: { type: 'object' },
            description: 'Opcional. Mismo esquema uiComponents[] definido en upsert_component_file_spec.',
          },
        },
        required: ['componentId', 'summary', 'files'],
      }
    : FLAT_SPEC_PARAMETERS_SCHEMA

  return [
    {
      type: 'function',
      function: {
        name: SUBMIT_COMPONENT_SPEC_TOOL_NAME,
        description: options?.compactFilesRef
          ? 'Atajo monolítico SOLO para componentes muy pequeños (1–2 ficheros). Para componentes con 3 o más ficheros usa SIEMPRE `upsert_component_file_spec` (lotes de 1–3 ficheros) y cierra con `finalize_component_spec` para evitar errores de formato JSON.'
          : 'Entrega la especificación técnica determinista en JSON (`ComponentTechnicalSpec`) del componente. Sustituye por completo la prosa Markdown: define inventario cerrado de ficheros (código + pruebas), imports/exports exactos con firmas, dependencias de ficheros y casos de prueba. Se valida inmediatamente con Zod y reglas estáticas.',
        parameters: parametersSchema,
      },
    },
  ]
}

/**
 * Parsea y valida individualmente un fichero de contrato (`SpecFileContract`) para la entrega
 * incremental/modular (`upsert_component_file_spec`), aplicando desempaquetado y reparación
 * determinista de JSON y normalización de rutas.
 */
export function parseSpecFileContract(
  rawFile: unknown,
  defaults?: {
    componentId?: string
    projectRootDir?: string
    sourceDir?: string
  },
): { ok: true; data: SpecFileContract } | { ok: false; errors: string[] } {
  let obj: unknown = rawFile
  if (typeof obj === 'string') {
    const rep = repairJsonString(obj)
    if (!rep.ok) {
      return {
        ok: false,
        errors: [
          `file: JSON inválido${typeof rep.position === 'number' ? ` cerca de la posición ${rep.position}` : ''} (${rep.error})${rep.snippet ? ` | fragmento: "...${rep.snippet}..."` : ''}`,
        ],
      }
    }
    obj = rep.value
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, errors: ['file: debe ser un objeto SpecFileContract válido.'] }
  }

  const unwrapped = deepUnwrapStringifiedJson(obj as Record<string, unknown>)
  if (unwrapped.malformedFields.length > 0) {
    return { ok: false, errors: formatMalformedJsonDiagnostics(unwrapped.malformedFields) }
  }

  const f = { ...unwrapped.value }
  const kind = typeof f.kind === 'string' ? f.kind : ''
  const rawErrors: string[] = []
  if (f.exports !== undefined && !Array.isArray(f.exports)) {
    rawErrors.push('file.exports debe ser un array.')
  }
  if (f.imports !== undefined && !Array.isArray(f.imports)) {
    rawErrors.push('file.imports debe ser un array.')
  }
  if (f.dependsOnFiles !== undefined && !Array.isArray(f.dependsOnFiles)) {
    rawErrors.push('file.dependsOnFiles debe ser un array.')
  }
  if ((kind === 'source' || kind === 'types' || kind === 'barrel') && f.exports === undefined) {
    rawErrors.push(`file.exports es obligatorio para ficheros kind="${kind}".`)
  }
  if (rawErrors.length > 0) {
    return { ok: false, errors: rawErrors }
  }

  // Reutilizar la normalización canónica de rutas pasando un envoltorio temporal
  const tempWrapper = normalizeSpecPaths(
    {
      projectRootDir: defaults?.projectRootDir || '.',
      files: [f],
    },
    { sourceDir: defaults?.sourceDir },
  )
  const normalizedFile = Array.isArray(tempWrapper.files) ? tempWrapper.files[0] : f
  const parsed = SpecFileContractSchema.safeParse(normalizedFile)
  if (!parsed.success) {
    return { ok: false, errors: formatZodIssues(parsed.error.issues) }
  }
  return { ok: true, data: parsed.data }
}

export function getPhase2IncrementalDesignToolSpecs(): OpenAiToolSpec[] {
  const flatProps = FLAT_SPEC_PARAMETERS_SCHEMA.properties as Record<string, unknown>
  const filesProp = flatProps.files as { items: Record<string, unknown> }
  return [
    {
      type: 'function',
      function: {
        name: UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME,
        description:
          'RECOMENDADO para componentes con varios ficheros: registra o actualiza de forma incremental 1 a 3 ficheros en `files[]` dentro del borrador en curso del componente (Fase 2.1). Cada fichero se valida inmediatamente con Zod y queda persistido en disco: si un fichero falla, los anteriores NO se pierden. Envía `summary` en la primera llamada (o en `finalize_component_spec`).',
        parameters: {
          type: 'object',
          properties: {
            componentId: flatProps.componentId,
            summary: flatProps.summary,
            dependsOnComponents: flatProps.dependsOnComponents,
            externalDependencies: flatProps.externalDependencies,
            uiComponents: flatProps.uiComponents,
            files: {
              type: 'array',
              description:
                'Lote pequeño de 1 a 3 ficheros (`SpecFileContract`, ej. 1 fichero `source` y su `test` emparejado, o 2 ficheros de dominio) a registrar o actualizar por `path`.',
              items: filesProp.items,
            },
            removeFilePaths: {
              type: 'array',
              items: { type: 'string' },
              description: 'Opcional. Rutas de ficheros previamente registrados que deseas eliminar del borrador.',
            },
          },
          required: ['componentId'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: FINALIZE_COMPONENT_SPEC_TOOL_NAME,
        description:
          'Ensambla y valida (Zod + auto-completado + Nivel 1) el contrato completo del componente a partir de todos los ficheros ya registrados con `upsert_component_file_spec`. Si falta algún ajuste en 1 o 2 ficheros, conserva el borrador íntegro y te devuelve los errores exactos para parchear solo esos ficheros.',
        parameters: {
          type: 'object',
          properties: {
            componentId: flatProps.componentId,
            summary: flatProps.summary,
            dependsOnComponents: flatProps.dependsOnComponents,
            externalDependencies: flatProps.externalDependencies,
            uiComponents: flatProps.uiComponents,
          },
          required: ['componentId'],
        },
      },
    },
  ]
}

export function getPhase2IncrementalFixToolSpecs(): OpenAiToolSpec[] {
  const flatFileItemProps = (
    (FLAT_SPEC_PARAMETERS_SCHEMA.properties as Record<string, any>).files.items.properties
  ) as Record<string, Record<string, unknown>>

  const preservedContractsProp = {
    type: 'array',
    description:
      'Opcional. Símbolos exportados reales del contrato base (.spec.json) que deben preservarse (se enriquece automáticamente desde el grafo).',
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
  }

  return [
    {
      type: 'function',
      function: {
        name: UPSERT_FIX_FILE_PATCH_TOOL_NAME,
        description:
          'RECOMENDADO para remediaciones con 3 o más ficheros objetivo: registra o actualiza de forma incremental 1 a 2 parches en `filePatches[]` dentro del borrador de remediación en curso. Cada parche se valida inmediatamente con Zod y contra el contrato base (.spec.json): si un fichero falla, los parches ya guardados NO se pierden. Envía `reason` y `targetFiles` en la primera llamada (o en `finalize_fix_spec`).',
        parameters: {
          type: 'object',
          properties: {
            componentId: { type: 'string' },
            reason: { type: 'string' },
            targetFiles: { type: 'array', items: { type: 'string' } },
            preservedContracts: preservedContractsProp,
            filePatches: {
              type: 'array',
              description:
                'Lote pequeño de 1 a 2 parches (`FixFilePatch`) a registrar o actualizar por `filePath`. Usa únicamente rutas reales existentes en el contrato base (.spec.json).',
              items: {
                type: 'object',
                properties: {
                  filePath: {
                    type: 'string',
                    description: 'Ruta exacta de un fichero existente en el contrato base (.spec.json) del componente.',
                  },
                  defects: { type: 'array', items: { type: 'string' } },
                  changesRequired: { type: 'array', items: { type: 'string' } },
                  updatedExports: {
                    ...flatFileItemProps.exports,
                    description:
                      'Opcional. Exports nuevos o actualizados (esquema completo SpecExport; en collaboratorCalls usar { target, when }) que se fusionan de forma conservadora sobre el contrato base.',
                  },
                  updatedImports: {
                    ...flatFileItemProps.imports,
                    description:
                      'Opcional. Imports nuevos o actualizados (esquema completo SpecFileImport: { from, sourceType, ownerComponentId?, symbols: [{ name, typeOnly }] }) que se fusionan sobre el fichero.',
                  },
                  addedTestCases: {
                    ...flatFileItemProps.testCases,
                    description:
                      'Opcional. Casos de prueba adicionales (esquema completo SpecTestCase: { id, targetSymbol, scenario, expectedOutcome, category }) para cubrir la corrección.',
                  },
                },
                required: ['filePath', 'defects', 'changesRequired'],
              },
            },
            removeFilePaths: {
              type: 'array',
              items: { type: 'string' },
              description: 'Opcional. Rutas de parches previamente registrados que deseas eliminar del borrador.',
            },
          },
          required: ['componentId'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: FINALIZE_FIX_SPEC_TOOL_NAME,
        description:
          'Ensambla y valida (Zod + verificación de rutas reales contra .spec.json + preservación de contratos) el `ComponentFixSpec` completo a partir de todos los parches ya registrados con `upsert_fix_file_patch`. Si falta algún ajuste, conserva los parches válidos en el borrador y devuelve los errores exactos.',
        parameters: {
          type: 'object',
          properties: {
            componentId: { type: 'string' },
            reason: { type: 'string' },
            targetFiles: { type: 'array', items: { type: 'string' } },
            preservedContracts: preservedContractsProp,
          },
          required: ['componentId'],
        },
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
