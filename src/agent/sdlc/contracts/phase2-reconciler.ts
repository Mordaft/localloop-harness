import { trace } from '../../../diagnostics'
import type { OpenAiToolSpec } from '../../../llm/llm-client'
import type {
  ComponentInterfaceDigest,
  ComponentNode,
  ProjectCodingRulesProfile,
  ProjectWorkspaceSpec,
  SDLCStateType,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { normalizePosixDir } from '../project-paths'
import { deepUnwrapStringifiedJson } from './json-repair'
import {
  autoCompleteRedundantSpecFields,
  SpecExportSchema,
  SpecFieldSchema,
  SpecMethodSchema,
  type ComponentFixSpec,
  type ComponentTechnicalSpec,
  type DesignValidationIssue,
  type SpecExport,
  type SpecFileContract,
} from './technical-spec-schema'
import {
  scoreSymbolNameSimilarity,
  validateGlobalSpecsCoherence,
  type GlobalValidationResult,
} from './spec-validator'

export const REMAP_CONTRACT_IMPORT_TOOL_NAME = 'remap_contract_import'
export const UPSERT_CONTRACT_EXPORT_TOOL_NAME = 'upsert_contract_export'
export const PATCH_CONTRACT_FILE_REF_TOOL_NAME = 'patch_contract_file_ref'
export const FINISH_RECONCILIATION_TOOL_NAME = 'finish_reconciliation'

export interface Phase2ReconcilerBatchResult {
  updatedSpecsByComponent: Record<string, ComponentTechnicalSpec>
  modifiedComponentIds: string[]
  appliedPatchesCount: number
  beforeErrorCount: number
  afterErrorCount: number
  traceNotes: string[]
}

export type Phase2ReconcilerRunnerOverride = (params: {
  componentId: string
  issues: DesignValidationIssue[]
  promptContext: string
  workingSpecs: Record<string, ComponentTechnicalSpec>
  applyTool: (
    toolName: string,
    args: Record<string, unknown>,
  ) => { ok: boolean; message: string; mutatedComponentIds?: string[] }
}) => Promise<void>

let phase2ReconcilerRunnerOverride: Phase2ReconcilerRunnerOverride | null = null

export function setPhase2ReconcilerRunnerOverride(
  override: Phase2ReconcilerRunnerOverride | null,
): void {
  phase2ReconcilerRunnerOverride = override
}

export function hasPhase2ReconcilerRunnerOverride(): boolean {
  return phase2ReconcilerRunnerOverride !== null
}

function normKey(filePath: string): string {
  return normalizePosixDir(filePath || '').toLowerCase()
}

function isPureTypeKind(kind?: string): boolean {
  return kind === 'interface' || kind === 'type' || kind === 'trait' || kind === 'protocol'
}

function buildTransitiveDagAncestors(
  componentsGraph: Record<string, ComponentNode>,
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  const visit = (id: string, visited: Set<string>): Set<string> => {
    if (result.has(id)) return result.get(id)!
    const ancestors = new Set<string>()
    const node = componentsGraph[id]
    if (node) {
      for (const dep of node.dependsOn || []) {
        if (!dep || visited.has(dep)) continue
        ancestors.add(dep)
        const nextVisited = new Set(visited)
        nextVisited.add(dep)
        for (const grand of visit(dep, nextVisited)) {
          ancestors.add(grand)
        }
      }
    }
    result.set(id, ancestors)
    return ancestors
  }
  for (const id of Object.keys(componentsGraph)) {
    visit(id, new Set([id]))
  }
  return result
}

export function getPhase2ReconcilerToolSpecs(): OpenAiToolSpec[] {
  return [
    {
      type: 'function',
      function: {
        name: REMAP_CONTRACT_IMPORT_TOOL_NAME,
        description:
          'Remapea un import interno roto en un fichero consumidor hacia la ruta real y/o el símbolo equivalente real ya exportado en el proveedor (o dentro del mismo componente). Sincroniza automáticamente dependsOnFiles[] y dependsOnComponents[].',
        parameters: {
          type: 'object',
          properties: {
            consumerComponentId: {
              type: 'string',
              description: 'ID exacto del componente consumidor cuyo fichero importa el símbolo.',
            },
            consumerFilePath: {
              type: 'string',
              description: 'Ruta exacta del fichero consumidor a actualizar.',
            },
            oldFrom: {
              type: 'string',
              description: 'Ruta origen actual (rota o incorrecta) en imports[].',
            },
            oldSymbol: {
              type: 'string',
              description: 'Nombre del símbolo actual que falla en imports[].',
            },
            newFrom: {
              type: 'string',
              description: 'Ruta exacta del fichero real que exporta el símbolo destino.',
            },
            newSymbol: {
              type: 'string',
              description:
                'Nombre exacto del símbolo equivalente en newFrom (omitir si mantiene el mismo nombre).',
            },
            typeOnly: {
              type: 'boolean',
              description:
                'true si el símbolo destino es un contrato de solo tipo (interface/type/trait/protocol) y el lenguaje del proyecto exige imports de solo tipo.',
            },
          },
          required: ['consumerComponentId', 'consumerFilePath', 'oldFrom', 'oldSymbol', 'newFrom'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: UPSERT_CONTRACT_EXPORT_TOOL_NAME,
        description:
          'Añade o actualiza quirúrgicamente un símbolo exportado (type, interface, struct, trait, protocol, record, enum, const, function, class) o un método/campo dentro de un tipo compuesto existente, tanto en un componente PROVEEDOR como en el propio componente, cuando el símbolo es una necesidad legítima sin equivalente existente.',
        parameters: {
          type: 'object',
          properties: {
            targetComponentId: {
              type: 'string',
              description: 'ID exacto del componente dueño del fichero donde se añadirá el export o miembro.',
            },
            targetFilePath: {
              type: 'string',
              description: 'Ruta exacta de un fichero existente (kind !== "test") en targetComponentId.',
            },
            exportSpec: {
              type: 'object',
              description:
                'Contrato completo SpecExport ({ name, kind, signature, dataRole, description, fields?, methods?, functionBehavior?, isMarker? }) para añadir o reemplazar un export de nivel superior.',
            },
            parentExportName: {
              type: 'string',
              description:
                'Nombre de un símbolo compuesto ya exportado (class/interface/struct/trait/protocol/record) en targetFilePath cuando solo quieres añadir o actualizar un método o campo suyo.',
            },
            methodSpec: {
              type: 'object',
              description:
                'Contrato SpecMethod ({ name, params, returnType, async?, purpose, behaviorSteps, validations, failureModes, sideEffects, usedDataEntities?, implementsFeatures? }) a añadir/actualizar en parentExportName.',
            },
            fieldSpec: {
              type: 'object',
              description:
                'Contrato SpecField ({ name, type, required?, description?, constraints? }) a añadir/actualizar en parentExportName.',
            },
          },
          required: ['targetComponentId', 'targetFilePath'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: PATCH_CONTRACT_FILE_REF_TOOL_NAME,
        description:
          'Limpia un import o dependencia inexistente/obsoleta en un fichero concreto, o corrige targetSymbol de un caso de prueba para que apunte a un símbolo realmente exportado.',
        parameters: {
          type: 'object',
          properties: {
            componentId: { type: 'string' },
            filePath: { type: 'string' },
            removeImport: {
              type: 'object',
              properties: {
                from: { type: 'string' },
                symbol: { type: 'string' },
              },
              required: ['from'],
            },
            removeDependsOnFile: { type: 'string' },
            updateTestCaseTarget: {
              type: 'object',
              properties: {
                testCaseId: { type: 'string' },
                newTargetSymbol: { type: 'string' },
              },
              required: ['testCaseId', 'newTargetSymbol'],
            },
          },
          required: ['componentId', 'filePath'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: FINISH_RECONCILIATION_TOOL_NAME,
        description:
          'Cierra la ronda de reconciliación quirúrgica cuando todos los errores del componente han quedado resueltos.',
        parameters: {
          type: 'object',
          properties: {
            summary: {
              type: 'string',
              description: 'Resumen breve de los parches aplicados.',
            },
          },
          required: ['summary'],
        },
      },
    },
  ]
}

function findFileInSpec(
  spec: ComponentTechnicalSpec,
  filePath: string,
): SpecFileContract | undefined {
  const k = normKey(filePath)
  return spec.files.find((f) => normKey(f.path) === k)
}

function findGlobalFile(
  workingSpecs: Record<string, ComponentTechnicalSpec>,
  filePath: string,
): { componentId: string; file: SpecFileContract } | undefined {
  const k = normKey(filePath)
  for (const [compId, spec] of Object.entries(workingSpecs)) {
    const found = spec.files.find((f) => normKey(f.path) === k)
    if (found) return { componentId: compId, file: found }
  }
  return undefined
}

function inferDefaultFeatureId(
  targetFile: SpecFileContract,
  targetSpec: ComponentTechnicalSpec,
  compNode?: ComponentNode,
): string {
  for (const exp of targetFile.exports) {
    const f1 = exp.functionBehavior?.implementsFeatures?.[0]?.trim()
    if (f1) return f1
    for (const m of exp.methods || []) {
      const mf = m.implementsFeatures?.[0]?.trim()
      if (mf) return mf
    }
  }
  for (const f of targetSpec.files) {
    for (const exp of f.exports) {
      const f1 = exp.functionBehavior?.implementsFeatures?.[0]?.trim()
      if (f1) return f1
      for (const m of exp.methods || []) {
        const mf = m.implementsFeatures?.[0]?.trim()
        if (mf) return mf
      }
    }
  }
  const graphFeat = compNode?.functionalities?.[0]?.id?.trim()
  return graphFeat || 'F1'
}

function normalizeRawExportForReconciler(
  raw: Record<string, unknown>,
  defaultFeatureId: string,
): Record<string, unknown> {
  const unwrapped = deepUnwrapStringifiedJson(raw).value
  const copy: Record<string, unknown> =
    unwrapped && typeof unwrapped === 'object' && !Array.isArray(unwrapped)
      ? { ...(unwrapped as Record<string, unknown>) }
      : { ...raw }
  const kind = typeof copy.kind === 'string' ? copy.kind.trim() : 'type'
  if (typeof copy.dataRole === 'string' && !copy.dataRole.trim()) {
    delete copy.dataRole
  }
  if (!copy.dataRole) {
    if (kind === 'const') copy.dataRole = 'config_or_constant'
    else if (kind === 'function' || kind === 'class') copy.dataRole = 'service_or_logic'
    else copy.dataRole = 'value_object'
  }
  if (kind === 'function') {
    const fb: Record<string, unknown> =
      copy.functionBehavior && typeof copy.functionBehavior === 'object'
        ? { ...(copy.functionBehavior as Record<string, unknown>) }
        : { purpose: String(copy.description || `Ejecutar ${copy.name || 'operación'}`) }
    if (!fb.purpose || typeof fb.purpose !== 'string') {
      fb.purpose = String(copy.description || `Ejecutar ${copy.name || 'operación'}`)
    }
    if (!Array.isArray(fb.implementsFeatures) || fb.implementsFeatures.length === 0) {
      fb.implementsFeatures = [defaultFeatureId]
    }
    if (!Array.isArray(fb.behaviorSteps) || fb.behaviorSteps.length === 0) {
      fb.behaviorSteps = [String(fb.purpose)]
    }
    if (!Array.isArray(fb.validations) || fb.validations.length === 0) {
      fb.validations = ['Entradas validadas según la firma tipada del contrato']
    }
    if (!Array.isArray(fb.failureModes) || fb.failureModes.length === 0) {
      fb.failureModes = [
        {
          condition: 'Entrada inválida o fuera de contrato',
          mechanism: 'throw',
          errorTypeOrCode: 'INVALID_CONTRACT_INPUT',
        },
      ]
    }
    if (!Array.isArray(fb.sideEffects) || fb.sideEffects.length === 0) {
      fb.sideEffects = ['pure']
    }
    copy.functionBehavior = fb
  }
  return copy
}

function normalizeRawMethodForReconciler(
  raw: Record<string, unknown>,
  defaultFeatureId: string,
): Record<string, unknown> {
  const unwrapped = deepUnwrapStringifiedJson(raw).value
  const copy: Record<string, unknown> =
    unwrapped && typeof unwrapped === 'object' && !Array.isArray(unwrapped)
      ? { ...(unwrapped as Record<string, unknown>) }
      : { ...raw }
  if (!Array.isArray(copy.params)) copy.params = []
  if (!copy.returnType || typeof copy.returnType !== 'string') copy.returnType = 'void'
  if (!copy.purpose || typeof copy.purpose !== 'string') {
    copy.purpose = `Ejecutar ${copy.name || 'operación'}`
  }
  if (!Array.isArray(copy.implementsFeatures) || copy.implementsFeatures.length === 0) {
    copy.implementsFeatures = [defaultFeatureId]
  }
  if (!Array.isArray(copy.behaviorSteps) || copy.behaviorSteps.length === 0) {
    copy.behaviorSteps = [String(copy.purpose)]
  }
  if (!Array.isArray(copy.validations) || copy.validations.length === 0) {
    copy.validations = ['Parámetros validados conforme a la firma del contrato']
  }
  if (!Array.isArray(copy.failureModes) || copy.failureModes.length === 0) {
    copy.failureModes = [
      {
        condition: 'Estado o parámetros inválidos',
        mechanism: 'throw',
        errorTypeOrCode: 'INVALID_CONTRACT_INPUT',
      },
    ]
  }
  if (!Array.isArray(copy.sideEffects) || copy.sideEffects.length === 0) {
    copy.sideEffects = ['pure']
  }
  return copy
}

/**
 * Ejecuta una operación atómica del reconciliador sobre `workingSpecs` en memoria,
 * validando inmediatamente que la referencia destino sea real y coherente con el DAG.
 */
/**
 * Combina conservadoramente un export entrante del reconciliador sobre uno ya aprobado en Fase 2.1
 * para impedir que una corrección cruzada pierda fields[], methods[], allowedValues[] o semántica previa.
 */
function mergeExistingExportConservatively(existing: SpecExport, incoming: SpecExport): SpecExport {
  const mergedFields = [...(existing.fields || [])]
  for (const incField of incoming.fields || []) {
    const fi = mergedFields.findIndex((f) => f.name === incField.name)
    if (fi >= 0) mergedFields[fi] = incField
    else mergedFields.push(incField)
  }

  const mergedMethods = [...(existing.methods || [])]
  for (const incMethod of incoming.methods || []) {
    const mi = mergedMethods.findIndex((m) => m.name === incMethod.name)
    if (mi >= 0) mergedMethods[mi] = incMethod
    else mergedMethods.push(incMethod)
  }

  const mergedAllowedValues = Array.from(
    new Set([...(existing.allowedValues || []), ...(incoming.allowedValues || [])]),
  )

  const keepExistingFb =
    Boolean(existing.functionBehavior) &&
    (!incoming.functionBehavior ||
      ((existing.functionBehavior?.behaviorSteps?.length || 0) > 0 &&
        (incoming.functionBehavior.behaviorSteps?.length || 0) === 0))

  return {
    ...existing,
    ...incoming,
    ...(mergedFields.length > 0 ? { fields: mergedFields } : {}),
    ...(mergedMethods.length > 0 ? { methods: mergedMethods } : {}),
    ...(mergedAllowedValues.length > 0 ? { allowedValues: mergedAllowedValues } : {}),
    ...(keepExistingFb
      ? { functionBehavior: existing.functionBehavior }
      : incoming.functionBehavior
        ? { functionBehavior: incoming.functionBehavior }
        : existing.functionBehavior
          ? { functionBehavior: existing.functionBehavior }
          : {}),
    ...(incoming.storageContract
      ? { storageContract: incoming.storageContract }
      : existing.storageContract
        ? { storageContract: existing.storageContract }
        : {}),
    ...(incoming.stateLifecycle
      ? { stateLifecycle: incoming.stateLifecycle }
      : existing.stateLifecycle
        ? { stateLifecycle: existing.stateLifecycle }
        : {}),
  }
}

export function applyReconcilerToolOperation(params: {
  workingSpecs: Record<string, ComponentTechnicalSpec>
  componentsGraph: Record<string, ComponentNode>
  projects?: ProjectWorkspaceSpec[]
  projectCodingRules?: Record<string, ProjectCodingRulesProfile>
  toolName: string
  args: Record<string, unknown>
}): { ok: boolean; message: string; mutatedComponentIds?: string[] } {
  const {
    workingSpecs,
    componentsGraph,
    projects = [],
    projectCodingRules = {},
    toolName,
    args,
  } = params
  const dagAncestors = buildTransitiveDagAncestors(componentsGraph)

  const resolveEnforceTypeOnly = (compId: string, spec: ComponentTechnicalSpec): boolean => {
    const comp = componentsGraph[compId]
    const ownerProject =
      projects.find((p) => p.projectId === (comp?.projectId || spec.projectId)) ||
      projects.find((p) => p.componentIds?.includes(compId))
    const codingRules =
      (ownerProject?.projectId ? projectCodingRules[ownerProject.projectId] : undefined) ||
      (comp?.projectId ? projectCodingRules[comp.projectId] : undefined) ||
      ownerProject?.codingRules
    return codingRules?.requiresExplicitTypeOnlyImports !== false
  }

  if (toolName === REMAP_CONTRACT_IMPORT_TOOL_NAME) {
    const consumerCompId = String(args.consumerComponentId || '').trim()
    const consumerFilePath = String(args.consumerFilePath || '').trim()
    const oldFrom = String(args.oldFrom || '').trim()
    const oldSymbol = String(args.oldSymbol || '').trim()
    const newFrom = String(args.newFrom || '').trim()
    const newSymbol = String(args.newSymbol || oldSymbol).trim()
    const explicitTypeOnly = typeof args.typeOnly === 'boolean' ? args.typeOnly : undefined

    const consumerSpec = workingSpecs[consumerCompId]
    if (!consumerSpec) {
      return { ok: false, message: `Componente consumidor "${consumerCompId}" no encontrado.` }
    }
    const consumerFile = findFileInSpec(consumerSpec, consumerFilePath)
    if (!consumerFile) {
      return {
        ok: false,
        message: `Fichero "${consumerFilePath}" no existe en "${consumerCompId}".`,
      }
    }
    const targetInfo = findGlobalFile(workingSpecs, newFrom)
    if (!targetInfo) {
      return {
        ok: false,
        message: `El fichero destino "${newFrom}" no existe en ninguna especificación del proyecto.`,
      }
    }
    const allowed = dagAncestors.get(consumerCompId) || new Set<string>()
    if (targetInfo.componentId !== consumerCompId && !allowed.has(targetInfo.componentId)) {
      return {
        ok: false,
        message: `"${consumerCompId}" no puede importar desde "${targetInfo.componentId}" (no está en su DAG dependsOn).`,
      }
    }
    const targetExport =
      newSymbol === '*'
        ? { name: '*', kind: undefined }
        : targetInfo.file.exports.find((e) => e.name === newSymbol)
    if (!targetExport) {
      return {
        ok: false,
        message: `El símbolo "${newSymbol}" no existe en "${targetInfo.file.path}". Exports disponibles: [${targetInfo.file.exports
          .slice(0, 14)
          .map((e) => e.name)
          .join(', ')}]. Si el símbolo no tiene equivalente, usa ${UPSERT_CONTRACT_EXPORT_TOOL_NAME} primero.`,
      }
    }

    const oldFromKey = normKey(oldFrom)
    let removedFromOld = false
    let preservedAlias: string | undefined
    let prevTypeOnly = false
    const nextImports: SpecFileContract['imports'] = []
    let emptiedOldFrom = false

    for (const imp of consumerFile.imports) {
      if (imp.sourceType !== 'internal_file' || normKey(imp.from) !== oldFromKey) {
        nextImports.push(imp)
        continue
      }
      const remainingSyms = imp.symbols.filter((s) => {
        if (s.name === oldSymbol) {
          removedFromOld = true
          preservedAlias = s.alias
          prevTypeOnly = s.typeOnly
          return false
        }
        return true
      })
      if (remainingSyms.length > 0) {
        nextImports.push({ ...imp, symbols: remainingSyms })
      } else if (removedFromOld) {
        emptiedOldFrom = true
      } else {
        nextImports.push(imp)
      }
    }

    const enforceTypeOnly = resolveEnforceTypeOnly(consumerCompId, consumerSpec)
    const resolvedTypeOnly =
      explicitTypeOnly !== undefined
        ? explicitTypeOnly
        : enforceTypeOnly
          ? prevTypeOnly || isPureTypeKind(targetExport.kind)
          : prevTypeOnly
    const newFromKey = normKey(targetInfo.file.path)
    const existingNewImp = nextImports.find(
      (i) => i.sourceType === 'internal_file' && normKey(i.from) === newFromKey,
    )
    const newSymEntry = {
      name: newSymbol,
      typeOnly: resolvedTypeOnly,
      ...(preservedAlias ? { alias: preservedAlias } : {}),
    }
    if (existingNewImp) {
      if (!existingNewImp.symbols.some((s) => s.name === newSymbol)) {
        existingNewImp.symbols.push(newSymEntry)
      }
    } else {
      nextImports.push({
        from: targetInfo.file.path,
        sourceType: 'internal_file',
        ownerComponentId: targetInfo.componentId,
        symbols: [newSymEntry],
      })
    }
    consumerFile.imports = nextImports

    const activeImportKeys = new Set(
      consumerFile.imports.filter((i) => i.sourceType === 'internal_file').map((i) => normKey(i.from)),
    )
    const sutKey = consumerFile.sutPath ? normKey(consumerFile.sutPath) : ''
    let nextDeps = consumerFile.dependsOnFiles.filter((d) => {
      const dk = normKey(d)
      if (emptiedOldFrom && dk === oldFromKey && !activeImportKeys.has(dk) && dk !== sutKey) {
        return false
      }
      return true
    })
    if (!nextDeps.some((d) => normKey(d) === newFromKey)) {
      nextDeps.push(targetInfo.file.path)
    }
    consumerFile.dependsOnFiles = nextDeps

    if (
      targetInfo.componentId !== consumerCompId &&
      !consumerSpec.dependsOnComponents.includes(targetInfo.componentId)
    ) {
      consumerSpec.dependsOnComponents.push(targetInfo.componentId)
    }

    return {
      ok: true,
      message: `Remapeado "${oldSymbol}" (${oldFrom}) -> "${newSymbol}" (${targetInfo.file.path}) en ${consumerFile.path}.`,
      mutatedComponentIds: [consumerCompId],
    }
  }

  if (toolName === UPSERT_CONTRACT_EXPORT_TOOL_NAME) {
    const targetCompId = String(args.targetComponentId || '').trim()
    const targetFilePath = String(args.targetFilePath || '').trim()
    const targetSpec = workingSpecs[targetCompId]
    if (!targetSpec) {
      return { ok: false, message: `Componente destino "${targetCompId}" no encontrado.` }
    }
    const targetFile = findFileInSpec(targetSpec, targetFilePath)
    if (!targetFile || targetFile.kind === 'test') {
      const validPaths = targetSpec.files
        .filter((f) => f.kind !== 'test')
        .map((f) => f.path)
        .join(', ')
      return {
        ok: false,
        message: `Fichero "${targetFilePath}" no existe (o es test) en "${targetCompId}". Ficheros válidos: [${validPaths}].`,
      }
    }

    const parentExportName =
      typeof args.parentExportName === 'string' ? args.parentExportName.trim() : ''
    if (parentExportName && (args.methodSpec || args.fieldSpec)) {
      const parentExp = targetFile.exports.find((e) => e.name === parentExportName)
      if (!parentExp) {
        return {
          ok: false,
          message: `Export padre "${parentExportName}" no existe en "${targetFile.path}". Exports existentes: [${targetFile.exports
            .slice(0, 14)
            .map((e) => e.name)
            .join(', ')}].`,
        }
      }
      const defaultFeatureId = inferDefaultFeatureId(
        targetFile,
        targetSpec,
        componentsGraph[targetCompId],
      )
      if (args.methodSpec && typeof args.methodSpec === 'object') {
        const normalizedMethod = normalizeRawMethodForReconciler(
          args.methodSpec as Record<string, unknown>,
          defaultFeatureId,
        )
        const parsedMethod = SpecMethodSchema.safeParse(normalizedMethod)
        if (!parsedMethod.success) {
          return {
            ok: false,
            message: `methodSpec inválido: ${parsedMethod.error.issues
              .map((i) => `${i.path.join('.')}: ${i.message}`)
              .join('; ')}`,
          }
        }
        const methods = [...(parentExp.methods || [])]
        const idx = methods.findIndex((m) => m.name === parsedMethod.data.name)
        if (idx >= 0) methods[idx] = parsedMethod.data
        else methods.push(parsedMethod.data)
        parentExp.methods = methods
      }
      if (args.fieldSpec && typeof args.fieldSpec === 'object') {
        const parsedField = SpecFieldSchema.safeParse(
          deepUnwrapStringifiedJson(args.fieldSpec as Record<string, unknown>).value,
        )
        if (!parsedField.success) {
          return {
            ok: false,
            message: `fieldSpec inválido: ${parsedField.error.issues
              .map((i) => `${i.path.join('.')}: ${i.message}`)
              .join('; ')}`,
          }
        }
        const fields = [...(parentExp.fields || [])]
        const idx = fields.findIndex((f) => f.name === parsedField.data.name)
        if (idx >= 0) fields[idx] = parsedField.data
        else fields.push(parsedField.data)
        parentExp.fields = fields
      }
      autoCompleteRedundantSpecFields(targetSpec)
      return {
        ok: true,
        message: `Actualizado miembro en "${parentExportName}" dentro de "${targetFile.path}" (${targetCompId}).`,
        mutatedComponentIds: [targetCompId],
      }
    }

    if (args.exportSpec && typeof args.exportSpec === 'object') {
      const defaultFeatureId = inferDefaultFeatureId(
        targetFile,
        targetSpec,
        componentsGraph[targetCompId],
      )
      const normalizedExp = normalizeRawExportForReconciler(
        args.exportSpec as Record<string, unknown>,
        defaultFeatureId,
      )
      const parsedExp = SpecExportSchema.safeParse(normalizedExp)
      if (!parsedExp.success) {
        return {
          ok: false,
          message: `exportSpec inválido: ${parsedExp.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`,
        }
      }
      const expData: SpecExport = parsedExp.data
      const idx = targetFile.exports.findIndex((e) => e.name === expData.name)
      const mergedExisting = idx >= 0
      if (idx >= 0) {
        targetFile.exports[idx] = mergeExistingExportConservatively(targetFile.exports[idx], expData)
      } else {
        targetFile.exports.push(expData)
      }
      autoCompleteRedundantSpecFields(targetSpec)
      return {
        ok: true,
        message: mergedExisting
          ? `Export "${expData.name}" (${expData.kind}) actualizado con merge conservador en "${targetFile.path}" (${targetCompId}).`
          : `Export "${expData.name}" (${expData.kind}) registrado en "${targetFile.path}" (${targetCompId}).`,
        mutatedComponentIds: [targetCompId],
      }
    }

    return {
      ok: false,
      message: 'Debes proporcionar `exportSpec` o bien `parentExportName` + (`methodSpec` / `fieldSpec`).',
    }
  }

  if (toolName === PATCH_CONTRACT_FILE_REF_TOOL_NAME) {
    const compId = String(args.componentId || '').trim()
    const filePath = String(args.filePath || '').trim()
    const spec = workingSpecs[compId]
    if (!spec) return { ok: false, message: `Componente "${compId}" no encontrado.` }
    const file = findFileInSpec(spec, filePath)
    if (!file) return { ok: false, message: `Fichero "${filePath}" no existe en "${compId}".` }

    const changes: string[] = []
    if (args.removeImport && typeof args.removeImport === 'object') {
      const rm = args.removeImport as { from?: string; symbol?: string }
      const fromKey = normKey(String(rm.from || ''))
      const symName = rm.symbol ? String(rm.symbol).trim() : undefined
      let emptied = false
      const nextImports: SpecFileContract['imports'] = []
      for (const imp of file.imports) {
        if (normKey(imp.from) !== fromKey) {
          nextImports.push(imp)
          continue
        }
        if (!symName) {
          emptied = true
          changes.push(`eliminado import completo "${imp.from}"`)
          continue
        }
        const rem = imp.symbols.filter((s) => s.name !== symName)
        if (rem.length === 0) {
          emptied = true
          changes.push(`eliminado import vacío "${imp.from}" (símbolo "${symName}")`)
        } else {
          nextImports.push({ ...imp, symbols: rem })
          changes.push(`eliminado símbolo "${symName}" de "${imp.from}"`)
        }
      }
      file.imports = nextImports
      if (emptied) {
        const sutKey = file.sutPath ? normKey(file.sutPath) : ''
        file.dependsOnFiles = file.dependsOnFiles.filter(
          (d) => normKey(d) !== fromKey || normKey(d) === sutKey,
        )
      }
    }

    if (typeof args.removeDependsOnFile === 'string' && args.removeDependsOnFile.trim()) {
      const rmDepKey = normKey(args.removeDependsOnFile)
      const beforeLen = file.dependsOnFiles.length
      file.dependsOnFiles = file.dependsOnFiles.filter((d) => normKey(d) !== rmDepKey)
      if (file.dependsOnFiles.length < beforeLen) {
        changes.push(`eliminada dependencia "${args.removeDependsOnFile}"`)
      }
    }

    if (args.updateTestCaseTarget && typeof args.updateTestCaseTarget === 'object') {
      const upd = args.updateTestCaseTarget as { testCaseId?: string; newTargetSymbol?: string }
      const tcId = String(upd.testCaseId || '').trim()
      const newTarget = String(upd.newTargetSymbol || '').trim()
      const tc = (file.testCases || []).find((t) => t.id === tcId)
      if (!tc) {
        return { ok: false, message: `Caso de prueba "${tcId}" no existe en "${file.path}".` }
      }
      tc.targetSymbol = newTarget
      changes.push(`testCase "${tcId}" -> "${newTarget}"`)
    }

    if (changes.length === 0) {
      return { ok: false, message: 'No se aplicó ningún cambio con los parámetros recibidos.' }
    }
    return {
      ok: true,
      message: `Parche aplicado en ${file.path}: ${changes.join('; ')}.`,
      mutatedComponentIds: [compId],
    }
  }

  return { ok: false, message: `Herramienta desconocida "${toolName}".` }
}

/**
 * Construye un micro-contexto quirúrgico (~3k-8k tokens) para reconciliar los errores
 * de un único componente sin inyectar el `.spec.json` completo de 200 KB ni todos los
 * exports del proyecto.
 */
export function buildReconcilerPromptForComponent(params: {
  componentId: string
  compIssues: DesignValidationIssue[]
  specsByComponent: Record<string, ComponentTechnicalSpec>
  componentsGraph: Record<string, ComponentNode>
}): string {
  const { componentId, compIssues, specsByComponent, componentsGraph } = params
  const spec = specsByComponent[componentId]
  const cappedIssues = compIssues.slice(0, 25)

  const affectedFileKeys = new Set<string>()
  const missingSymbols: string[] = []
  const failingTestCaseIds = new Set<string>()
  const involvedProviderIds = new Set<string>([componentId])

  for (const dep of componentsGraph[componentId]?.dependsOn || []) {
    if (
      compIssues.some(
        (i) =>
          i.code === 'MISSING_INTERNAL_IMPORT_FILE' ||
          i.code === 'MISSING_DEPENDENCY_FILE' ||
          i.targetComponentId === dep,
      )
    ) {
      involvedProviderIds.add(dep)
    }
  }
  for (const iss of cappedIssues) {
    if (iss.filePath) affectedFileKeys.add(normKey(iss.filePath))
    if (iss.targetComponentId) involvedProviderIds.add(iss.targetComponentId)
    if (iss.symbolName) missingSymbols.push(iss.symbolName)
    else if (iss.actual && !iss.actual.includes('/')) missingSymbols.push(iss.actual)
    const tcMatch = iss.message.match(/caso de prueba "([^"]+)"/i)
    if (tcMatch?.[1]) failingTestCaseIds.add(tcMatch[1])
  }

  const affectedFilesSummary = (spec?.files || [])
    .filter((f) => affectedFileKeys.has(normKey(f.path)))
    .map((f) => {
      // Si es test con errores de targetSymbol, incluir también los métodos de las clases importadas locales
      const base: Record<string, unknown> = {
        path: f.path,
        kind: f.kind,
        dependsOnFiles: f.dependsOnFiles,
        imports: f.imports,
        exports: f.exports.map((e) => ({
          name: e.name,
          kind: e.kind,
          ...(e.methods?.length ? { methods: e.methods.map((m) => m.name) } : {}),
        })),
      }
      if (f.kind === 'test' && f.testCases?.length) {
        const failingTcs = f.testCases.filter((tc) => failingTestCaseIds.has(tc.id))
        base.failingTestCases = failingTcs.length > 0 ? failingTcs.slice(0, 15) : f.testCases.slice(0, 10)
      }
      return base
    })

  // Inventario compacto de ficheros + candidatos exportados ordenados por similitud léxica
  const providerInventories: Array<Record<string, unknown>> = []
  const MAX_CANDIDATE_CHARS = 8_000
  let usedCandidateChars = 0

  for (const provId of involvedProviderIds) {
    const provSpec = specsByComponent[provId]
    if (!provSpec) continue
    const nonTestFiles = provSpec.files.filter((f) => f.kind !== 'test')
    const allProvExports: Array<{
      filePath: string
      name: string
      kind: string
      signature: string
      description?: string
      methods?: string[]
      score: number
    }> = []

    for (const f of nonTestFiles) {
      for (const exp of f.exports) {
        let bestScore = 0
        for (const ms of missingSymbols) {
          bestScore = Math.max(bestScore, scoreSymbolNameSimilarity(exp.name, ms))
        }
        // También dar puntos si el fichero es mencionado en algún error o es un fichero de tipos/servicio
        if (bestScore === 0 && affectedFileKeys.has(normKey(f.path))) bestScore = 15
        allProvExports.push({
          filePath: f.path,
          name: exp.name,
          kind: exp.kind,
          signature: exp.signature.slice(0, 140),
          ...(exp.description ? { description: exp.description.slice(0, 120) } : {}),
          ...(exp.methods?.length ? { methods: exp.methods.map((m) => m.name).slice(0, 20) } : {}),
          score: bestScore,
        })
      }
    }

    allProvExports.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.name.localeCompare(b.name)))
    const selectedCandidates = allProvExports.slice(0, 18).map(({ score: _s, ...rest }) => rest)

    const entry = {
      componentId: provId,
      availableFiles: nonTestFiles.map((f) => ({ path: f.path, kind: f.kind })),
      topCandidateExports: selectedCandidates,
    }
    const serializedLen = JSON.stringify(entry).length
    if (usedCandidateChars + serializedLen <= MAX_CANDIDATE_CHARS || providerInventories.length === 0) {
      providerInventories.push(entry)
      usedCandidateChars += serializedLen
    }
  }

  return [
    `[RECONCILIACIÓN QUIRÚRGICA DE CONTRATOS JSON — COMPONENTE \`${componentId}\` (${cappedIssues.length} error(es))]`,
    `Tu ÚNICA tarea es resolver estos errores de coherencia determinista aplicando parches atómicos y mínimos sin reescribir contratos sanos.`,
    `### Reglas de decisión (en orden de prioridad):`,
    `1. **Equivalente ya existente (preferido):** si el proveedor (o el propio componente) ya expone un símbolo equivalente con nombre parecido (p. ej. distinto prefijo o alias pero idéntica semántica) o en otro fichero real del catálogo \`availableFiles\`, invoca \`${REMAP_CONTRACT_IMPORT_TOOL_NAME}\`.`,
    `2. **Capacidad legítima ausente en proveedor o tipo compuesto local:** si el símbolo o miembro NO tiene equivalente y el consumidor realmente lo requiere (p. ej. una operación o contrato público compartido en el módulo proveedor, o un miembro omitido en una entidad/servicio local), invoca \`${UPSERT_CONTRACT_EXPORT_TOOL_NAME}\` sobre el fichero real correspondiente (puede ser del componente proveedor o del propio \`${componentId}\`). Si el consumidor importaba una ruta inexistente, añade el export en un fichero real del proveedor y luego usa \`${REMAP_CONTRACT_IMPORT_TOOL_NAME}\` para apuntar a él.`,
    `3. **Limpieza / test desalineado:** si un import/dependencia es muerto o un test apunta a un símbolo inexistente cuyo equivalente ya existe, usa \`${PATCH_CONTRACT_FILE_REF_TOOL_NAME}\`.`,
    `4. Cuando termines los parches necesarios, invoca \`${FINISH_RECONCILIATION_TOOL_NAME}\`.`,
    `### Errores detectados:`,
    '```json\n' +
      JSON.stringify(
        cappedIssues.map((i) => ({
          code: i.code,
          filePath: i.filePath,
          targetComponentId: i.targetComponentId,
          symbolName: i.symbolName,
          actual: i.actual,
          message: i.message,
        })),
        null,
        2,
      ) +
      '\n```',
    `### Ficheros afectados de \`${componentId}\`:`,
    '```json\n' + JSON.stringify(affectedFilesSummary, null, 2) + '\n```',
    `### Inventario de ficheros y exports candidatos (propios y proveedores implicados):`,
    '```json\n' + JSON.stringify(providerInventories, null, 2) + '\n```',
  ].join('\n\n')
}

/**
 * Capa 2 de Fase 2.2: Sub-agente reconciliador quirúrgico de contratos JSON.
 * Opera componente por componente (en orden del DAG) con contexto micro-acotado (~4k-8k tokens),
 * herramientas de parche bidireccional (consumidor <-> proveedor) y guardrail anti-regresión estricto:
 * un lote SOLO se confirma si reduce estrictamente `errorCount` global y NO introduce errores
 * en ningún componente previamente sano.
 */
export async function reconcileCoherenceIssuesWithSubagent(params: {
  state: SDLCStateType
  specsByComponent: Record<string, ComponentTechnicalSpec>
  fixSpecsByComponent?: Record<string, ComponentFixSpec>
  verifiedDigestsByComponent?: Record<string, ComponentInterfaceDigest>
  pendingComponentIds: string[]
  initialValidation: GlobalValidationResult
  maxComponentsPerPass?: number
}): Promise<Phase2ReconcilerBatchResult> {
  const {
    state,
    specsByComponent,
    fixSpecsByComponent = {},
    verifiedDigestsByComponent = {},
    pendingComponentIds,
    initialValidation,
    maxComponentsPerPass = 12,
  } = params

  const graph = state.componentsGraph || {}
  const workingSpecs: Record<string, ComponentTechnicalSpec> = structuredClone(specsByComponent)
  const modifiedComponentIds = new Set<string>()
  const traceNotes: string[] = []
  let appliedPatchesCount = 0

  const validateNow = (candidateMap: Record<string, ComponentTechnicalSpec>): GlobalValidationResult =>
    validateGlobalSpecsCoherence({
      specsByComponent: candidateMap,
      fixSpecsByComponent,
      verifiedDigestsByComponent,
      componentsGraph: graph,
      declaredDependencies: state.declaredDependencies,
      declaredDevDependencies: state.declaredDevDependencies,
      projects: state.projects,
      projectCodingRules: state.projectCodingRules,
    })

  let currentValidation = initialValidation
  const pendingSet = new Set(pendingComponentIds)
  const dagOrder = Object.keys(graph)
  const orderedAffectedIds = dagOrder.filter(
    (id) =>
      pendingSet.has(id) &&
      currentValidation.issues.some((i) => i.severity === 'ERROR' && i.componentId === id),
  )

  const reconcilerTools = getPhase2ReconcilerToolSpecs()
  const systemPrompt =
    'Eres un Sub-Agente Reconciliador de Contratos JSON (Fase 2.2 de LocalLoop). ' +
    'Tu especialidad es cruzar definiciones JSON entre componentes proveedores y consumidores para resolver errores exactos de imports, rutas, símbolos equivalentes y exports/métodos faltantes mediante parches atómicos mínimos. ' +
    'NO existen herramientas de lectura ni búsqueda en disco (fs_read_file, fs_list_dir, engram_search, web_guidance ni MCP): toda la superficie real de proveedores y consumidores ya está cargada en este prompt. ' +
    'NUNCA inventes rutas inexistentes, NO elimines definiciones válidas previas ni escribas código fuente ejecutable. Usa exclusivamente las 4 herramientas de parche atómico y cierra con finish_reconciliation.'

  for (const compId of orderedAffectedIds.slice(0, maxComponentsPerPass)) {
    const compBlockingErrors = currentValidation.issues.filter(
      (i) => i.severity === 'ERROR' && i.componentId === compId,
    )
    if (compBlockingErrors.length === 0) continue

    const cleanComponentsBefore = new Set<string>(
      Object.keys(workingSpecs).filter(
        (cid) => !currentValidation.issues.some((i) => i.severity === 'ERROR' && i.componentId === cid),
      ),
    )

    const candidateSpecs: Record<string, ComponentTechnicalSpec> = structuredClone(workingSpecs)
    const batchMutatedIds = new Set<string>()
    let batchPatches = 0

    const promptContext = buildReconcilerPromptForComponent({
      componentId: compId,
      compIssues: compBlockingErrors,
      specsByComponent: candidateSpecs,
      componentsGraph: graph,
    })

    const applyTool = (toolName: string, args: Record<string, unknown>) => {
      const res = applyReconcilerToolOperation({
        workingSpecs: candidateSpecs,
        componentsGraph: graph,
        projects: state.projects,
        projectCodingRules: state.projectCodingRules,
        toolName,
        args,
      })
      if (res.ok && res.mutatedComponentIds) {
        batchPatches++
        for (const mid of res.mutatedComponentIds) batchMutatedIds.add(mid)
      }
      return res
    }

    try {
      if (phase2ReconcilerRunnerOverride) {
        await phase2ReconcilerRunnerOverride({
          componentId: compId,
          issues: compBlockingErrors,
          promptContext,
          workingSpecs: candidateSpecs,
          applyTool,
        })
      } else {
        await streamLlmPhase({
          sessionId: state.sessionId,
          workspacePath: state.workspacePath,
          phaseName: `Fase 2.2: Reconciliador JSON (${compId})`,
          sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
          roleId: 'Design_Coordinator',
          systemPrompt,
          userPrompt: promptContext,
          tools: reconcilerTools,
          includeRoleMcp: false,
          stableToolCatalog: false,
          maxToolIterations: 24,
          acceptedTerminalToolNames: [FINISH_RECONCILIATION_TOOL_NAME],
          customToolHandler: async (toolName, args) => {
            if (toolName === FINISH_RECONCILIATION_TOOL_NAME) {
              return {
                output: JSON.stringify({
                  status: 'accepted',
                  summary: String(args.summary || 'Reconciliación completada'),
                }),
                acceptedTerminal: true,
              }
            }
            const res = applyTool(toolName, args)
            if (!res.ok) {
              return {
                output: JSON.stringify({
                  status: 'validation_error',
                  error: res.message,
                }),
                isIterative: true,
              }
            }
            return {
              output: JSON.stringify({
                status: 'ok',
                message: res.message,
              }),
              isIterative: true,
            }
          },
          defaultFallback: () => ({
            content: 'Reconciliación omitida en modo offline.',
          }),
        })
      }
    } catch (recErr) {
      trace(`[SDLCGraph] Reconciliador JSON (${compId}) falló: ${recErr}`)
      traceNotes.push(`${compId}: error ejecutando sub-agente reconciliador (${String(recErr)})`)
      continue
    }

    if (batchPatches === 0 || batchMutatedIds.size === 0) {
      traceNotes.push(`${compId}: sin parches aplicados`)
      continue
    }

    // Guardrail anti-regresión determinista estricto:
    // Aceptar el lote SOLO si baja el errorCount global y NO rompe ningún componente previamente sano.
    const candidateValidation = validateNow(candidateSpecs)
    const brokenPreviouslyClean = Array.from(cleanComponentsBefore).filter((cid) =>
      candidateValidation.issues.some((i) => i.severity === 'ERROR' && i.componentId === cid),
    )

    if (
      candidateValidation.errorCount < currentValidation.errorCount &&
      brokenPreviouslyClean.length === 0
    ) {
      const reducedBy = currentValidation.errorCount - candidateValidation.errorCount
      for (const mid of batchMutatedIds) {
        workingSpecs[mid] = candidateSpecs[mid]
        modifiedComponentIds.add(mid)
      }
      appliedPatchesCount += batchPatches
      currentValidation = candidateValidation
      trace(
        `[SDLCGraph] Reconciliador JSON (${compId}): CONFIRMADO (${batchPatches} parche(s), errores globales ${initialValidation.errorCount} -> ${currentValidation.errorCount}, -${reducedBy}, modificados: [${Array.from(batchMutatedIds).join(', ')}]).`,
      )
      traceNotes.push(
        `${compId}: -${reducedBy} error(es) (${batchPatches} parche(s) en [${Array.from(batchMutatedIds).join(', ')}])`,
      )
    } else {
      trace(
        `[SDLCGraph] Reconciliador JSON (${compId}): REVERTIDO por guardrail anti-regresión (errores ${currentValidation.errorCount} -> ${candidateValidation.errorCount}, sanos rotos: [${brokenPreviouslyClean.join(', ')}]).`,
      )
      traceNotes.push(
        `${compId}: lote revertido por guardrail anti-regresión (${currentValidation.errorCount} -> ${candidateValidation.errorCount})`,
      )
    }
  }

  return {
    updatedSpecsByComponent: workingSpecs,
    modifiedComponentIds: Array.from(modifiedComponentIds),
    appliedPatchesCount,
    beforeErrorCount: initialValidation.errorCount,
    afterErrorCount: currentValidation.errorCount,
    traceNotes,
  }
}
