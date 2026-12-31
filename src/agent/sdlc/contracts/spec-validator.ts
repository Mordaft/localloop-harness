import type {
  ComponentFunctionalitySpec,
  ComponentInterfaceDigest,
  ComponentNode,
  ProjectCodingRulesProfile,
  ProjectWorkspaceSpec,
} from '../../sdlc-state'
import type { SubagentFileTaskInput } from '../execution/subagent-file-worker'
import {
  hasExplicitFileExtension,
  isExplicitRelativeImport,
  normalizePosixDir,
  resolveInternalSpecPath,
  resolvePosixRelativePath,
} from '../project-paths'
import {
  SPEC_SCHEMA_VERSION,
  type ComponentFixSpec,
  type ComponentTechnicalSpec,
  type ContractMatrixRow,
  type DesignValidationIssue,
  type PartialFileSpecJson,
  type ResolvedConsumedContract,
  type SpecDataRole,
  type SpecExport,
  type SpecExportKind,
  type SpecFileContract,
  type SpecFileKind,
  type SpecFunctionBehavior,
  type SpecMethod,
  type SpecSharedConvention,
  type SpecTestCase,
} from './technical-spec-schema'

export interface ComponentSpecValidationContext {
  projectRootDir?: string
  sourceDir?: string
  testDir?: string
  codingRules?: ProjectCodingRulesProfile
  expectedPhase1Features?: ComponentFunctionalitySpec[]
}

export interface GlobalValidationResult {
  ok: boolean
  errorCount: number
  warningCount: number
  issues: DesignValidationIssue[]
  contractMatrix: ContractMatrixRow[]
}

const SOURCE_CODE_SNIPPET_RE =
  /(?:```(?:ts|typescript|tsx|js|javascript|jsx|py|python|go|rs|cs|java|html|css)\b|^\s*(?:export\s+(?:default\s+)?(?:(?:async\s+)?function|class|const|let)\s+\w+\s*[{(=\n]|import\s+\{[^}]+\}\s+from\s+['"]|def\s+[a-zA-Z_]\w*\s*\(|func\s+(?:\([^)]+\)\s*)?[A-Za-z_]\w*\s*\(|(?:pub\s+)?fn\s+[a-z_]\w*\s*\(|public\s+(?:sealed\s+|abstract\s+)?class\s+[A-Z]\w*))/m

function normKey(filePath: string): string {
  return normalizePosixDir(filePath || '').toLowerCase()
}

const COMPOUND_EXPORT_KINDS = new Set<SpecExportKind>([
  'interface',
  'class',
  'struct',
  'trait',
  'protocol',
  'record',
])

function isCallableFieldType(t: string): boolean {
  return /=>|\([^)]*\)\s*(?::|->)|^(?:Function|Callable|Func<|Action<|Fn\()/i.test(t.trim())
}

function collectInterfaceRequiredMembers(
  files: SpecFileContract[],
): Map<string, { filePath: string; requiredMembers: string[] }> {
  const map = new Map<string, { filePath: string; requiredMembers: string[] }>()
  for (const file of files) {
    if (file.kind === 'test' || file.kind === 'barrel') continue
    for (const exp of file.exports) {
      if (
        exp.kind !== 'interface' &&
        exp.kind !== 'trait' &&
        exp.kind !== 'protocol' &&
        exp.kind !== 'type'
      ) {
        continue
      }
      const reqMembers = new Set<string>()
      for (const m of exp.methods || []) {
        if (m.name?.trim()) reqMembers.add(m.name.trim())
      }
      for (const f of exp.fields || []) {
        if (f.required !== false && f.name?.trim() && isCallableFieldType(f.type || '')) {
          reqMembers.add(f.name.trim())
        }
      }
      if (reqMembers.size > 0) {
        map.set(exp.name, {
          filePath: file.path,
          requiredMembers: Array.from(reqMembers),
        })
      }
    }
  }
  return map
}

function extractImplementedContractsForExport(exp: SpecExport): string[] {
  const found = new Set<string>()
  // 1. Fuente canónica 100 % estructural y agnóstica a lenguaje
  for (const raw of exp.implementsContracts || []) {
    const clean = raw.trim().replace(/<[^>]*>/g, '')
    if (clean && clean !== exp.name) found.add(clean)
  }
  // 2. Respaldo desde `signature` para contratos heredados sin `implementsContracts[]`
  const sig = String(exp.signature || '')
  const implClause = /\bimplements\s+([^{;]+)/.exec(sig)
  if (implClause?.[1]) {
    for (const raw of implClause[1].split(',')) {
      const clean = raw.trim().replace(/<[^>]*>/g, '').split(/\s+/)[0]?.trim()
      if (clean && clean !== exp.name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(clean)) {
        found.add(clean)
      }
    }
  }
  const rustImpl =
    /\bimpl(?:<[^>]*>)?\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]*>)?\s+for\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
      sig,
    )
  if (rustImpl?.[1] && rustImpl[2] === exp.name) {
    found.add(rustImpl[1])
  }
  const colonImpl = new RegExp(
    `\\b(?:class|struct|record)\\s+${exp.name}(?:<[^>]*>)?\\s*:\\s*([^{\\n]+)`,
  ).exec(sig)
  if (colonImpl?.[1]) {
    for (const raw of colonImpl[1].split(',')) {
      const clean = raw
        .trim()
        .replace(/<[^>]*>/g, '')
        .replace(/\([^)]*\)/g, '')
        .split(/\s+/)[0]
        ?.trim()
      if (clean && clean !== exp.name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(clean)) {
        found.add(clean)
      }
    }
  }
  return Array.from(found)
}

const DATA_ROLE_REQUIRED_KINDS = new Set<SpecExportKind>([
  'interface',
  'type',
  'class',
  'struct',
  'record',
  'enum',
])

const STANDARD_BUILTIN_TYPE_NAMES = new Set<string>([
  'string',
  'number',
  'boolean',
  'void',
  'null',
  'undefined',
  'unknown',
  'any',
  'never',
  'object',
  'symbol',
  'bigint',
  'int',
  'float',
  'double',
  'bool',
  'str',
  'bytes',
  'byte',
  'rune',
  'error',
  'array',
  'record',
  'map',
  'set',
  'promise',
  'date',
  'regexp',
  'url',
  'uint8array',
  'buffer',
  'htmlelement',
  'element',
  'event',
  'partial',
  'readonly',
  'pick',
  'omit',
  'required',
  'list',
  'dict',
  'tuple',
  'optional',
  'result',
  'option',
  'vec',
  'hashmap',
  'context',
  'datetime',
  'uuid',
  'json',
])

function extractBaseEntityName(rawName: string): string {
  return rawName
    .trim()
    .replace(/\[\]$/g, '')
    .replace(/^readonly\s+/i, '')
    .replace(/<[\s\S]*>$/g, '')
    .trim()
}

function isPureTypeKind(kind?: SpecExportKind): boolean {
  return kind === 'interface' || kind === 'type' || kind === 'trait' || kind === 'protocol'
}

function splitIdentifierTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0)
}

/**
 * Puntúa la similitud léxica entre un símbolo pedido y un candidato exportado (0..100).
 * Prioriza coincidencia exacta case-insensitive, prefijo/subcadena y solapamiento de tokens camelCase/snake_case.
 */
export function scoreSymbolNameSimilarity(candidate: string, target: string): number {
  const cleanTarget = target.includes('.') ? target.split('.').pop()!.trim() : target.trim()
  const cLow = candidate.trim().toLowerCase()
  const tLow = cleanTarget.toLowerCase()
  if (!cLow || !tLow) return 0
  if (cLow === tLow) return 100
  let score = 0
  if (cLow.startsWith(tLow) || tLow.startsWith(cLow)) score += 45
  else if (cLow.includes(tLow) || tLow.includes(cLow)) score += 32

  const cTokens = splitIdentifierTokens(candidate)
  const tTokens = splitIdentifierTokens(cleanTarget)
  if (cTokens.length > 0 && tTokens.length > 0) {
    const cSet = new Set(cTokens)
    let shared = 0
    for (const tok of tTokens) {
      if (cSet.has(tok)) shared++
    }
    if (shared > 0) {
      score += Math.round((shared / Math.max(cTokens.length, tTokens.length)) * 50)
      if (cTokens[cTokens.length - 1] === tTokens[tTokens.length - 1]) score += 12
    }
  }
  return Math.min(99, score)
}

/**
 * Formatea una vista compacta de símbolos disponibles priorizando los más parecidos al símbolo buscado.
 * Evita que errores repetidos con 50+ símbolos disparen el consumo de tokens de `[U4]` en reintentos.
 */
export function formatAvailableExportsPreview(
  availableNames: string[],
  targetSymbol: string,
  maxItems = 14,
): string {
  const unique = Array.from(new Set(availableNames.filter(Boolean)))
  if (unique.length === 0) return 'ninguno'
  if (unique.length <= maxItems) return unique.join(', ')

  const ranked = [...unique].sort((a, b) => {
    const diff = scoreSymbolNameSimilarity(b, targetSymbol) - scoreSymbolNameSimilarity(a, targetSymbol)
    return diff !== 0 ? diff : a.localeCompare(b)
  })
  const shown = ranked.slice(0, maxItems)
  const remaining = unique.length - shown.length
  return `${shown.join(', ')}, ... (+${remaining} más)`
}

const VALID_MEMBER_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/

function matchesExportTargetSymbol(
  targetSymbol: string,
  availableExports: Array<{
    name: string
    kind?: SpecExportKind
    signature?: string
    fields?: Array<{ name: string }>
    methods?: Array<{ name: string }>
    fromVerifiedDigest?: boolean
  }>,
  allKnownExports?: Array<{
    name: string
    kind?: SpecExportKind
    fields?: Array<{ name: string }>
    methods?: Array<{ name: string }>
  }>,
): boolean {
  const clean = targetSymbol.trim()
  if (!clean) return false
  if (availableExports.some((e) => e.name === clean)) return true

  // Matiz 4: aceptar notación cualificada `ExportName.methodName` / `ExportName.fieldName`
  // incluyendo factory functions (`createService().method`) y objetos/constantes exportados (`api.method`).
  const dotIdx = clean.indexOf('.')
  if (dotIdx > 0 && dotIdx < clean.length - 1) {
    const parentName = clean.slice(0, dotIdx).trim()
    const memberName = clean.slice(dotIdx + 1).trim()
    const parentExp = availableExports.find((e) => e.name === parentName)
    if (!parentExp) return false
    if (parentExp.fromVerifiedDigest) return true
    if (parentExp.methods?.some((m) => m.name === memberName)) return true
    if (parentExp.fields?.some((f) => f.name === memberName)) return true

    // Factory functions (`kind === 'function'`) o constantes/objetos de servicio (`kind === 'const'`)
    // no declaran `methods[]` propios, pero devuelven o contienen una instancia con métodos/campos.
    if (
      (parentExp.kind === 'function' || parentExp.kind === 'const') &&
      VALID_MEMBER_IDENTIFIER_RE.test(memberName)
    ) {
      const lookupPool = allKnownExports && allKnownExports.length > 0 ? allKnownExports : availableExports
      const sig = parentExp.signature || ''
      if (sig) {
        const referencedTypes = lookupPool.filter(
          (candidate) =>
            candidate.name !== parentExp.name &&
            ((candidate.methods && candidate.methods.length > 0) ||
              (candidate.fields && candidate.fields.length > 0)) &&
            new RegExp(`\\b${candidate.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(sig),
        )
        if (referencedTypes.length > 0) {
          return referencedTypes.some(
            (t) =>
              t.methods?.some((m) => m.name === memberName) ||
              t.fields?.some((f) => f.name === memberName),
          )
        }
      }
      return true
    }
  }
  return false
}

function matchesAllowedPackage(importFrom: string, allowedSet: Set<string>): boolean {
  const clean = importFrom.trim().toLowerCase()
  if (!clean || allowedSet.size === 0) return false
  if (allowedSet.has(clean)) return true
  const normUnderscore = clean.replace(/-/g, '_')
  for (const pkg of allowedSet) {
    if (pkg === clean) return true
    if (pkg.replace(/-/g, '_') === normUnderscore) return true
    if (clean.startsWith(`${pkg}/`) || clean.startsWith(`${pkg}.`)) return true
    const pkgUnder = pkg.replace(/-/g, '_')
    if (normUnderscore.startsWith(`${pkgUnder}/`) || normUnderscore.startsWith(`${pkgUnder}.`)) {
      return true
    }
  }
  return false
}

function formatMethodBehaviorBrief(behavior?: SpecFunctionBehavior): string {
  if (!behavior) return ''
  const segs: string[] = []
  if (behavior.purpose) segs.push(`purpose: ${behavior.purpose}`)
  if (behavior.implementsFeatures?.length) segs.push(`features: [${behavior.implementsFeatures.join(', ')}]`)
  if (behavior.usedDataEntities?.length) {
    segs.push(
      `entities: [${behavior.usedDataEntities.map((u) => `${u.entityName}:${u.role}(${u.usage})`).join(', ')}]`,
    )
  }
  if (behavior.behaviorSteps?.length) segs.push(`steps: [${behavior.behaviorSteps.join(' -> ')}]`)
  if (behavior.validations?.length) segs.push(`validations: [${behavior.validations.join('; ')}]`)
  if (behavior.failureModes?.length) {
    segs.push(
      `failures: [${behavior.failureModes.map((fm) => `${fm.condition} => ${fm.mechanism} ${fm.errorTypeOrCode}`).join('; ')}]`,
    )
  }
  if (behavior.sideEffects?.length) segs.push(`sideEffects: [${behavior.sideEffects.join('; ')}]`)
  if (behavior.mappingRules?.length) segs.push(`mapping: [${behavior.mappingRules.join('; ')}]`)
  if (behavior.collaboratorCalls?.length) {
    segs.push(
      `calls: [${behavior.collaboratorCalls.map((c) => `${c.target} (${c.when}${c.onFailure ? `; fail: ${c.onFailure}` : ''})`).join('; ')}]`,
    )
  }
  return segs.join(' | ')
}

const GENERIC_NON_CATALOG_UPPER_TOKENS = new Set([
  'VALIDATION_ERROR',
  'TYPE_ERROR',
  'RANGE_ERROR',
  'SYNTAX_ERROR',
  'REFERENCE_ERROR',
  'ABORT_ERROR',
  'DOM_EXCEPTION',
  'HTTP_200',
  'HTTP_201',
  'HTTP_204',
  'HTTP_400',
  'HTTP_401',
  'HTTP_403',
  'HTTP_404',
  'HTTP_409',
  'HTTP_422',
  'HTTP_429',
  'HTTP_500',
  'HTTP_502',
  'HTTP_503',
  'UTF_8',
  'ISO_8601',
  'WCAG_AA',
  'WCAG_AAA',
  'ARIA_LIVE',
  'LOCAL_STORAGE',
  'SESSION_STORAGE',
  'INDEXED_DB',
])

/**
 * Extrae determinísticamente (100 % agnóstico a lenguaje) los valores cerrados declarados
 * en un símbolo exportado (`allowedValues[]` explícito o literales/miembros cerrados en `signature`).
 */
export function extractClosedAllowedValuesFromExport(exp: SpecExport): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (v: string) => {
    const clean = v.trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    out.push(clean)
  }

  if (exp.allowedValues && exp.allowedValues.length > 0) {
    for (const v of exp.allowedValues) push(v)
    return out
  }

  const isClosedCandidate =
    exp.dataRole === 'error_type' ||
    exp.kind === 'enum' ||
    /ErrorCode|ErrorCodes|ErrorKind|ErrorType/i.test(exp.name)
  if (!isClosedCandidate || !exp.signature) return out

  // 1) Literales entrecomillados en uniones / Literal[...] / enums con valores string
  for (const m of exp.signature.matchAll(/['"]([A-Za-z][A-Za-z0-9_.:-]{1,64})['"]/g)) {
    push(m[1])
  }

  // 2) Miembros dentro de llaves `{ A, B, C }` en enums de lenguajes tipados
  if (out.length === 0 && exp.kind === 'enum') {
    const braceMatch = exp.signature.match(/\{([^}]+)\}/)
    if (braceMatch?.[1]) {
      for (const part of braceMatch[1].split(',')) {
        const token = part.trim().split(/[\s=(:]/)[0]?.trim()
        if (token && /^[A-Z][A-Za-z0-9_]+$/.test(token)) {
          push(token)
        }
      }
    }
  }

  return out
}

const ERROR_CONVENTION_TOPIC_RE =
  /\b(error(?:es|s)?|fallo(?:s)?|failure(?:s)?|fault(?:s)?|c[oó]digos?\s+de\s+error|error\s*codes?)\b/i

function isErrorCodeSharedConvention(
  conv: SpecSharedConvention,
  knownErrorCodes: Set<string>,
  errorSourceSymbols: Set<string>,
  localErrorClassNames: Set<string>,
): boolean {
  const headerAndRule = `${conv.name || ''} ${conv.rule || ''}`
  if (ERROR_CONVENTION_TOPIC_RE.test(headerAndRule)) return true
  for (const sym of errorSourceSymbols) {
    if (sym && headerAndRule.includes(sym)) return true
  }
  for (const cls of localErrorClassNames) {
    if (cls && headerAndRule.includes(cls)) return true
  }
  if (knownErrorCodes.size >= 2 && Array.isArray(conv.canonicalValues)) {
    let overlap = 0
    for (const cv of conv.canonicalValues) {
      if (knownErrorCodes.has(cv.trim())) overlap++
      if (overlap >= 2) return true
    }
  }
  return false
}

export interface ClosedErrorCodeCatalog {
  codes: Set<string>
  sourceSymbols: string[]
  localErrorClassNames: Set<string>
  knownNonErrorIdentifiers: Set<string>
}

function collectClosedErrorCodeCatalog(specs: ComponentTechnicalSpec[]): ClosedErrorCodeCatalog {
  const codes = new Set<string>()
  const sourceSymbolsSet = new Set<string>()
  const localErrorClassNames = new Set<string>()
  const knownNonErrorIdentifiers = new Set<string>()

  // Paso 1: recopilar el catálogo cerrado real (`error_type`) e identificadores no-error de ficheros.
  for (const sp of specs) {
    for (const f of sp.files) {
      for (const c of f.businessConstants || []) {
        knownNonErrorIdentifiers.add(c.name.trim())
      }
      for (const tc of f.testCases || []) {
        knownNonErrorIdentifiers.add(tc.id.trim().replace(/-/g, '_'))
      }
      for (const exp of f.exports) {
        knownNonErrorIdentifiers.add(exp.name.trim())
        if (exp.dataRole === 'error_type' && exp.kind === 'class') {
          localErrorClassNames.add(exp.name.trim())
        }
        const isErrorCodeCatalog =
          (exp.dataRole === 'error_type' || /ErrorCode|ErrorCodes|ErrorKind/i.test(exp.name)) &&
          exp.kind !== 'class' &&
          exp.kind !== 'interface'
        const values = extractClosedAllowedValuesFromExport(exp)
        if (!isErrorCodeCatalog) {
          // Literales válidos de enums/uniones cerradas que NO son de error (ej. estados de dominio,
          // acciones UI/flujo) no deben marcarse como códigos de error no declarados al citarse en tests.
          for (const v of values) knownNonErrorIdentifiers.add(v)
          continue
        }
        if (values.length >= 2) {
          sourceSymbolsSet.add(exp.name)
          for (const v of values) codes.add(v)
        }
      }
    }
  }

  // Paso 2: añadir valores canónicos de convenciones compartidas que NO traten sobre códigos de error.
  // Si una convención compartida enumera códigos de error divergentes del catálogo cerrado `error_type`,
  // NO debe enmascarar `UNDECLARED_ERROR_CODE` en `failureModes[]` ni en `testCases[]`.
  for (const sp of specs) {
    for (const conv of sp.summary?.sharedConventions || []) {
      if (isErrorCodeSharedConvention(conv, codes, sourceSymbolsSet, localErrorClassNames)) {
        continue
      }
      for (const cv of conv.canonicalValues || []) {
        const trimmed = cv.trim()
        if (trimmed) knownNonErrorIdentifiers.add(trimmed)
      }
    }
  }

  return {
    codes,
    sourceSymbols: Array.from(sourceSymbolsSet),
    localErrorClassNames,
    knownNonErrorIdentifiers,
  }
}

export function collectClosedErrorCatalogFromFiles(
  files: SpecFileContract[],
  sharedConventions?: SpecSharedConvention[],
): ClosedErrorCodeCatalog {
  return collectClosedErrorCodeCatalog([
    {
      schemaVersion: SPEC_SCHEMA_VERSION,
      componentId: '__staged__',
      projectId: 'default',
      projectRootDir: '.',
      archStandard: 'MODULAR_SOLUTION',
      dependsOnComponents: [],
      summary: {
        purpose: 'staged',
        approachName: 'staged',
        invariants: [],
        ...(sharedConventions && sharedConventions.length > 0 ? { sharedConventions } : {}),
      },
      externalDependencies: [],
      files,
    },
  ])
}

export interface StagedFileCoherenceResult {
  blockingErrors: string[]
  coherenceAlerts: string[]
  errorCatalog: {
    sourceSymbols: string[]
    codes: string[]
  } | null
}

/**
 * Validación temprana determinista (100 % agnóstica a tecnología) de un fichero recién enviado
 * mediante `upsert_component_file_spec` frente al resto de ficheros ya guardados en el borrador:
 * - Detecta al instante `UNDECLARED_ERROR_CODE` contra el catálogo cerrado `error_type` ya registrado.
 * - Si el fichero es `test`, valida inmediatamente sus imports y `testCases[].targetSymbol` contra
 *   los ficheros ya guardados (bloqueando tests desalineados antes de persistirlos).
 * - Si el fichero es `source`/`types`/`barrel`, avisa mediante `coherenceAlerts` de cualquier desajuste
 *   con ficheros hermanos (tests o consumidores) ya presentes en el borrador para alinearlos sin
 *   esperar hasta `finalize_component_spec`.
 */
export function validateStagedFileAgainstDraft(params: {
  componentId: string
  file: SpecFileContract
  stagedFiles: SpecFileContract[]
  dependsOnComponents: string[]
  sharedConventions?: SpecSharedConvention[]
  projectRootDir?: string
  sourceDir?: string
}): StagedFileCoherenceResult {
  const {
    componentId,
    file,
    stagedFiles,
    dependsOnComponents,
    sharedConventions,
    projectRootDir = '',
    sourceDir,
  } = params
  const blockingErrors: string[] = []
  const coherenceAlerts: string[] = []
  const fileKey = normKey(file.path)
  const otherStaged = stagedFiles.filter((f) => normKey(f.path) !== fileKey)
  const allFiles = [...otherStaged, file]

  const stagedLookup = new Map<string, SpecFileContract>()
  for (const sf of otherStaged) {
    stagedLookup.set(normKey(sf.path), sf)
  }

  // 1. Validar códigos de error contra catálogo cerrado ya registrado en el borrador (o en este fichero)
  const catalog = collectClosedErrorCatalogFromFiles(allFiles, sharedConventions)
  const errorCatalogSummary =
    catalog.codes.size >= 2
      ? {
          sourceSymbols: catalog.sourceSymbols,
          codes: Array.from(catalog.codes),
        }
      : null

  if (catalog.codes.size >= 2) {
    const allowedPreview = Array.from(catalog.codes).join(', ')
    const canValidateUnscopedCodes = dependsOnComponents.length === 0
    const mentionsLocalErrorClass = (text: string): boolean =>
      Array.from(catalog.localErrorClassNames).some((cls) => text.includes(cls))

    if (file.kind === 'source' || file.kind === 'entrypoint' || file.kind === 'types') {
      const checkFms = (
        ownerLabel: string,
        fms: Array<{ condition: string; mechanism: string; errorTypeOrCode: string }> | undefined,
      ) => {
        for (const fm of fms || []) {
          if (!canValidateUnscopedCodes && !mentionsLocalErrorClass(fm.errorTypeOrCode)) continue
          const refs = extractReferencedErrorCodes(
            fm.errorTypeOrCode,
            catalog.knownNonErrorIdentifiers,
          )
          for (const codeRef of refs) {
            if (!catalog.codes.has(codeRef)) {
              blockingErrors.push(
                `[UNDECLARED_ERROR_CODE] "${ownerLabel}" en "${file.path}" declara failureMode con código "${codeRef}", pero no existe en el catálogo cerrado de errores de "${componentId}" (${catalog.sourceSymbols.join(', ')}: [${allowedPreview}]). Usa exactamente uno de esos códigos (o actualiza primero el tipo de error cerrado).`,
              )
            }
          }
        }
      }
      for (const exp of file.exports) {
        if (exp.functionBehavior) checkFms(exp.name, exp.functionBehavior.failureModes)
        for (const m of exp.methods || []) checkFms(`${exp.name}.${m.name}`, m.failureModes)
      }
    } else if (file.kind === 'test' && canValidateUnscopedCodes) {
      for (const tc of file.testCases || []) {
        if (tc.category !== 'error') continue
        const refs = extractReferencedErrorCodes(tc.expectedOutcome, catalog.knownNonErrorIdentifiers)
        for (const codeRef of refs) {
          if (!catalog.codes.has(codeRef)) {
            blockingErrors.push(
              `[UNDECLARED_ERROR_CODE] El caso de prueba "${tc.id}" en "${file.path}" espera el código de error "${codeRef}", pero no existe en el catálogo cerrado de errores de "${componentId}" (${catalog.sourceSymbols.join(', ')}: [${allowedPreview}]).`,
            )
          }
        }
      }
    }
  }

  const rootDir = normalizePosixDir(projectRootDir)
  const resolveInLookup = (
    rawTarget: string,
    fromFile: SpecFileContract,
    lookup: Map<string, SpecFileContract>,
  ) =>
    resolveInternalSpecPath({
      rawTarget,
      fromFilePath: fromFile.path,
      fromFileKind: fromFile.kind,
      sutPath: fromFile.sutPath,
      projectRootDir: rootDir,
      sourceDir,
      lookup,
      isBarrel: (e) => e.kind === 'barrel',
      isTestEntry: (e) => e.kind === 'test',
    })

  // 2. Comprobación directa: imports internos (y targetSymbol si es test) contra ficheros ya guardados
  const resolvedImportedStaged: SpecFileContract[] = []
  let hasUnresolvedInternalImport = false
  for (const imp of file.imports) {
    if (imp.sourceType !== 'internal_file') continue
    const match = resolveInLookup(imp.from, file, stagedLookup)
    if (!match) {
      hasUnresolvedInternalImport = true
      continue
    }
    resolvedImportedStaged.push(match.entry)
    const targetExportNames = match.entry.exports.map((e) => e.name)
    const targetExportSet = new Set(targetExportNames)
    for (const sym of imp.symbols) {
      if (sym.name === '*') continue
      if (!targetExportSet.has(sym.name)) {
        const preview = formatAvailableExportsPreview(targetExportNames, sym.name)
        const msg = `[MISSING_EXPORTED_SYMBOL] "${file.path}" importa el símbolo "${sym.name}" desde "${match.entry.path}", pero sus exports actuales son [${preview}].`
        if (file.kind === 'test') {
          blockingErrors.push(msg)
        } else {
          coherenceAlerts.push(
            `${msg} Ajusta el import o añade "${sym.name}" en "${match.entry.path}" antes de invocar finalize_component_spec.`,
          )
        }
      }
    }
  }

  if (file.kind === 'test' && file.sutPath) {
    const sutMatch = resolveInLookup(file.sutPath, file, stagedLookup)
    if (sutMatch && !hasUnresolvedInternalImport) {
      const candidateExports =
        resolvedImportedStaged.length > 0
          ? resolvedImportedStaged.flatMap((f) => f.exports)
          : sutMatch.entry.exports
      const availableNames = Array.from(new Set(candidateExports.map((e) => e.name)))
      const allKnownExports = allFiles.flatMap((f) => f.exports)
      for (const tc of file.testCases || []) {
        if (!matchesExportTargetSymbol(tc.targetSymbol, candidateExports, allKnownExports)) {
          const preview = formatAvailableExportsPreview(availableNames, tc.targetSymbol)
          blockingErrors.push(
            `[TEST_TARGET_SYMBOL_NOT_EXPORTED] El caso de prueba "${tc.id}" en "${file.path}" apunta al símbolo "${tc.targetSymbol}", pero los ficheros importados solo exportan [${preview}].`,
          )
        }
      }
    }
  }

  // 3. Comprobación inversa: cuando se guarda un source/types/barrel, detectar tests o hermanos
  //    ya presentes en el borrador que importen o prueben símbolos ausentes en esta nueva versión.
  if (file.kind === 'source' || file.kind === 'types' || file.kind === 'barrel') {
    const selfLookup = new Map<string, SpecFileContract>([[fileKey, file]])
    const fileExportNames = file.exports.map((e) => e.name)
    const fileExportSet = new Set(fileExportNames)
    const fullLookup = new Map<string, SpecFileContract>(stagedLookup)
    fullLookup.set(fileKey, file)
    const allKnownExports = allFiles.flatMap((f) => f.exports)

    for (const other of otherStaged) {
      const missingImported = new Set<string>()
      const missingTested = new Set<string>()
      for (const imp of other.imports) {
        if (imp.sourceType !== 'internal_file') continue
        const m = resolveInLookup(imp.from, other, selfLookup)
        if (!m) continue
        for (const sym of imp.symbols) {
          if (sym.name !== '*' && !fileExportSet.has(sym.name)) {
            missingImported.add(sym.name)
          }
        }
      }
      if (other.kind === 'test' && other.sutPath) {
        const sutM = resolveInLookup(other.sutPath, other, selfLookup)
        if (sutM) {
          const otherImported: SpecFileContract[] = []
          let otherHasUnresolved = false
          for (const imp of other.imports) {
            if (imp.sourceType !== 'internal_file') continue
            const m = resolveInLookup(imp.from, other, fullLookup)
            if (m) otherImported.push(m.entry)
            else otherHasUnresolved = true
          }
          if (!otherHasUnresolved) {
            const candidateExps =
              otherImported.length > 0 ? otherImported.flatMap((f) => f.exports) : file.exports
            for (const tc of other.testCases || []) {
              if (!matchesExportTargetSymbol(tc.targetSymbol, candidateExps, allKnownExports)) {
                missingTested.add(tc.targetSymbol)
              }
            }
          }
        }
      }

      const combinedMissing = Array.from(new Set([...missingImported, ...missingTested]))
      if (combinedMissing.length > 0) {
        const preview = formatAvailableExportsPreview(fileExportNames, combinedMissing[0])
        coherenceAlerts.push(
          `[SIBLING_ALIGNMENT_REQUIRED] El fichero ya guardado "${other.path}" referencia símbolo(s) inexistentes en "${file.path}": [${combinedMissing.join(', ')}] (exports actuales de "${file.path}": [${preview}]). Actualiza "${other.path}" con upsert_component_file_spec antes de invocar finalize_component_spec.`,
        )
      }
    }
  }

  return {
    blockingErrors,
    coherenceAlerts,
    errorCatalog: errorCatalogSummary,
  }
}

function extractReferencedErrorCodes(
  text: string,
  knownNonErrorIdentifiers: Set<string>,
): string[] {
  if (!text) return []
  const found: string[] = []
  const seen = new Set<string>()
  const pushIfCode = (raw: string) => {
    const clean = raw.trim()
    if (!clean || seen.has(clean)) return
    if (knownNonErrorIdentifiers.has(clean)) return
    if (GENERIC_NON_CATALOG_UPPER_TOKENS.has(clean)) return
    seen.add(clean)
    found.push(clean)
  }

  // 1) Códigos UPPER_SNAKE_CASE entrecomillados (p. ej. Error('INVALID_COLOR_VALUE'))
  for (const m of text.matchAll(/['"]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)['"]/g)) {
    pushIfCode(m[1])
  }
  // 2) Códigos UPPER_SNAKE_CASE sin comillas (p. ej. "código COLOR_NOT_IN_PALETTE")
  for (const m of text.matchAll(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g)) {
    pushIfCode(m[1])
  }
  return found
}

function formatExportSignatureWithMembers(exp: {
  name: string
  kind?: SpecExportKind
  dataRole?: SpecDataRole
  description?: string
  signature?: string
  isMarker?: boolean
  allowedValues?: string[]
  fields?: Array<{ name: string; type: string; required?: boolean; description?: string; constraints?: string }>
  methods?: Array<SpecMethod | {
    name: string
    params?: Array<{ name: string; type: string; optional?: boolean }>
    returnType: string
    async?: boolean
  }>
  functionBehavior?: SpecFunctionBehavior
  storageContract?: {
    storeKeyOrTable: string
    primaryKey: string
    uniqueKeys?: string[]
    emptyStateBehavior: string
    serializationNote?: string
  }
  stateLifecycle?: {
    states: string[]
    transitions: string[]
  }
}): string {
  const parts: string[] = []
  if (exp.dataRole) parts.push(`[role=${exp.dataRole}]`)
  if (exp.signature) parts.push(exp.signature)
  if (exp.allowedValues && exp.allowedValues.length > 0) {
    parts.push(`allowedValues: [${exp.allowedValues.join(', ')}]`)
  }
  if (exp.description) parts.push(`desc: ${exp.description}`)
  if (exp.storageContract) {
    parts.push(
      `storage: { key/table=${exp.storageContract.storeKeyOrTable}, pk=${exp.storageContract.primaryKey}${exp.storageContract.uniqueKeys?.length ? `, unique=[${exp.storageContract.uniqueKeys.join(', ')}]` : ''}, empty=${exp.storageContract.emptyStateBehavior}${exp.storageContract.serializationNote ? `, ser=${exp.storageContract.serializationNote}` : ''} }`,
    )
  }
  if (exp.stateLifecycle) {
    parts.push(
      `lifecycle: { states=[${exp.stateLifecycle.states.join(', ')}], transitions=[${exp.stateLifecycle.transitions.join('; ')}] }`,
    )
  }
  if (exp.fields && exp.fields.length > 0) {
    parts.push(
      `fields: { ${exp.fields
        .map(
          (f) =>
            `${f.name}${f.required === false ? '?' : ''}: ${f.type}${f.description || f.constraints ? ` (${[f.description, f.constraints].filter(Boolean).join('; ')})` : ''}`,
        )
        .join('; ')} }`,
    )
  }
  if (exp.methods && exp.methods.length > 0) {
    parts.push(
      `methods: { ${exp.methods
        .map((m) => {
          const baseSig = `${m.async ? 'async ' : ''}${m.name}(${(m.params || [])
            .map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`)
            .join(', ')}): ${m.returnType}`
          const beh = formatMethodBehaviorBrief('behaviorSteps' in m ? m : undefined)
          return beh ? `${baseSig} [ ${beh} ]` : baseSig
        })
        .join('; ')} }`,
    )
  }
  if (exp.functionBehavior) {
    const beh = formatMethodBehaviorBrief(exp.functionBehavior)
    if (beh) parts.push(`behavior: [ ${beh} ]`)
  }
  if (exp.isMarker) parts.push('[marker]')
  return parts.join(' | ')
}

export function computeRelativeImportFromTo(fromFile: string, toFile: string): string {
  const fromParts = normalizePosixDir(fromFile).split('/').filter(Boolean)
  const toParts = normalizePosixDir(toFile).split('/').filter(Boolean)
  fromParts.pop() // remove filename
  let i = 0
  while (i < fromParts.length && i < toParts.length - 1 && fromParts[i] === toParts[i]) {
    i++
  }
  const ups = fromParts.length - i
  const rest = toParts.slice(i)
  const prefix = ups === 0 ? './' : '../'.repeat(ups)
  return `${prefix}${rest.join('/')}`
}

function detectFileGraphCycles(
  adjacency: Map<string, string[]>,
): Array<{ cycle: string[] }> {
  const visited = new Set<string>()
  const stack = new Set<string>()
  const path: string[] = []
  const cycles: Array<{ cycle: string[] }> = []

  const dfs = (node: string): void => {
    visited.add(node)
    stack.add(node)
    path.push(node)

    for (const next of adjacency.get(node) || []) {
      if (!adjacency.has(next)) continue
      if (stack.has(next)) {
        const startIdx = path.indexOf(next)
        cycles.push({ cycle: [...path.slice(startIdx), next] })
      } else if (!visited.has(next)) {
        dfs(next)
      }
    }

    path.pop()
    stack.delete(node)
  }

  for (const node of adjacency.keys()) {
    if (!visited.has(node)) dfs(node)
  }
  return cycles
}

/**
 * Validación Determinista Nivel 1 (0 LLM):
 * Verifica completitud interna, convenciones de rutas/plataforma (Fase 1.5), ausencia de código fuente
 * embebido, emparejamiento código <-> tests, símbolos bajo prueba y aciclicidad intra-componente.
 */
const utf8Encoder = new TextEncoder()

/**
 * Umbral máximo (en bytes UTF-8 del objeto JSON de `files[]`) para un fichero `kind === 'source'`
 * con lógica comportamental. En las pruebas empíricas, los ficheros por debajo de ~12 KB de spec
 * se generan sin fallos; superar 24 KB produce ficheros monolíticos (>36-48 KB de código) que
 * disparan ciclos lentos de auto-reparación. 100 % agnóstico a tecnología y sin contar métodos.
 */
export const MAX_SOURCE_FILE_SPEC_BYTES = 24 * 1024

export function measureSourceFileSpecOversize(
  file: SpecFileContract,
  maxBytes: number = MAX_SOURCE_FILE_SPEC_BYTES,
): { oversized: boolean; specBytes: number; maxBytes: number } {
  if (file.kind !== 'source') {
    return { oversized: false, specBytes: 0, maxBytes }
  }
  const isPureDeclarativeCatalog =
    file.exports.length > 0 &&
    file.exports.every(
      (exp) =>
        exp.dataRole === 'config_or_constant' ||
        exp.dataRole === 'error_type' ||
        exp.kind === 'const' ||
        exp.kind === 'type' ||
        exp.kind === 'interface' ||
        exp.kind === 'enum',
    )
  if (isPureDeclarativeCatalog) {
    return { oversized: false, specBytes: 0, maxBytes }
  }
  const specBytes = utf8Encoder.encode(JSON.stringify(file)).length
  return { oversized: specBytes > maxBytes, specBytes, maxBytes }
}

/**
 * Determina de forma 100 % agnóstica si un export con `dataRole === "persistence_entity"` es una
 * entidad de persistencia concreta que debe declarar `storageContract` (`storeKeyOrTable`,
 * `primaryKey`, `emptyStateBehavior`), excluyendo uniones/aliases/callbacks (`kind: "type"`),
 * marcadores (`isMarker`) e interfaces/clases base abstractas extendidas por entidades hijas
 * del mismo fichero.
 */
export function requiresPersistenceStorageContract(
  exp: SpecExport,
  siblingExports: SpecExport[] = [],
): boolean {
  if (exp.dataRole !== 'persistence_entity') return false
  if (!COMPOUND_EXPORT_KINDS.has(exp.kind)) return false
  if (exp.isMarker) return false
  if (!exp.fields || exp.fields.length === 0) return false
  if (/\babstract\s+class\b/i.test(exp.signature || '')) return false
  const escaped = exp.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const childExtendsRe = new RegExp(`\\bextends\\s+${escaped}\\b`)
  const isBaseForConcreteSibling = siblingExports.some(
    (other) =>
      other.name !== exp.name &&
      other.dataRole === 'persistence_entity' &&
      COMPOUND_EXPORT_KINDS.has(other.kind) &&
      childExtendsRe.test(other.signature || ''),
  )
  if (isBaseForConcreteSibling) return false
  return true
}

export function validateComponentSpecLevel1(
  spec: ComponentTechnicalSpec,
  ctx: ComponentSpecValidationContext = {},
): DesignValidationIssue[] {
  const issues: DesignValidationIssue[] = []
  let seq = 1
  const pushIssue = (partial: Omit<DesignValidationIssue, 'id'>): void => {
    issues.push({
      id: `L1-${spec.componentId}-${seq++}`,
      ...partial,
    })
  }

  const rootDir = normalizePosixDir(ctx.projectRootDir || spec.projectRootDir || '')
  const enforceRootPrefix = Boolean(rootDir && rootDir !== '.')
  const fileByKey = new Map<string, SpecFileContract>()

  // 0. Verificar que no haya bloques de código fuente en campos descriptivos y validar invariants
  if (!spec.summary.invariants || spec.summary.invariants.length === 0) {
    pushIssue({
      code: 'EMPTY_INVARIANTS',
      severity: 'WARNING',
      componentId: spec.componentId,
      message: `El componente "${spec.componentId}" no declara invariantes en summary.invariants[].`,
      expected: 'Al menos 1 invariante verificable de negocio/dominio',
      actual: '[]',
      expectedImpact: 'Reduce las restricciones deterministas disponibles para sub-agentes y pruebas.',
    })
  }
  const proseFields: Array<{ label: string; text: string }> = [
    { label: 'summary.purpose', text: spec.summary.purpose },
    ...spec.summary.invariants.map((inv, idx) => ({ label: `summary.invariants[${idx}]`, text: inv })),
  ]
  for (const pf of proseFields) {
    if (SOURCE_CODE_SNIPPET_RE.test(pf.text)) {
      pushIssue({
        code: 'FORBIDDEN_SOURCE_CODE_IN_SPEC',
        severity: 'ERROR',
        componentId: spec.componentId,
        message: `El campo "${pf.label}" contiene código fuente ejecutable prohibido en Fase 2.`,
        expectedImpact: 'Contamina el contrato determinista y viola el guardrail de cero código en Diseño Técnico.',
      })
    }
  }

  // 1. Validar rutas, duplicados y exports por fichero
  for (const file of spec.files) {
    const key = normKey(file.path)
    if (!hasExplicitFileExtension(file.path)) {
      pushIssue({
        code: 'MISSING_FILE_EXTENSION',
        severity: 'ERROR',
        componentId: spec.componentId,
        filePath: file.path,
        message: `El fichero "${file.path}" carece de extensión explícita.`,
        expected: 'Ruta relativa con extensión explícita (ej. .ts, .py, .go, .cs)',
        actual: file.path,
        expectedImpact: 'Imposibilita generar el archivo correctamente en Fase 2.3 y resolver imports.',
      })
    }

    if (enforceRootPrefix && !key.startsWith(`${rootDir.toLowerCase()}/`)) {
      pushIssue({
        code: 'PATH_OUTSIDE_PROJECT_ROOT',
        severity: 'ERROR',
        componentId: spec.componentId,
        filePath: file.path,
        message: `El fichero "${file.path}" está fuera de la carpeta raíz del proyecto "${rootDir}/".`,
        expected: `${rootDir}/...`,
        actual: file.path,
        expectedImpact: 'Violación del aislamiento multi-proyecto; bloqueará la escritura en Fase 2.3.',
      })
    }

    if (fileByKey.has(key)) {
      pushIssue({
        code: 'DUPLICATE_FILE_PATH',
        severity: 'ERROR',
        componentId: spec.componentId,
        filePath: file.path,
        message: `Ruta de fichero duplicada "${file.path}" dentro del componente "${spec.componentId}".`,
        expectedImpact: 'Dos sub-agentes sobrescribirían el mismo fichero generando resultados inconsistentes.',
      })
    } else {
      fileByKey.set(key, file)
    }

    if (SOURCE_CODE_SNIPPET_RE.test(file.responsibility)) {
      pushIssue({
        code: 'FORBIDDEN_SOURCE_CODE_IN_SPEC',
        severity: 'ERROR',
        componentId: spec.componentId,
        filePath: file.path,
        message: `El campo responsibility de "${file.path}" contiene código fuente embebido.`,
        expectedImpact: 'Viola el guardrail de cero código fuente en especificaciones de Fase 2.',
      })
    }

    const checkNoCode = (label: string, text: string | undefined, filePath?: string, symbolName?: string) => {
      if (text && SOURCE_CODE_SNIPPET_RE.test(text)) {
        pushIssue({
          code: 'FORBIDDEN_SOURCE_CODE_IN_SPEC',
          severity: 'ERROR',
          componentId: spec.componentId,
          ...(filePath ? { filePath } : {}),
          ...(symbolName ? { symbolName } : {}),
          message: `El campo "${label}"${filePath ? ` en "${filePath}"` : ''} contiene código fuente ejecutable prohibido en Fase 2.`,
          expectedImpact: 'Viola el guardrail de cero código fuente en especificaciones de Fase 2.',
        })
      }
    }

    const validateBehaviorBlock = (params: {
      behavior: SpecFunctionBehavior | undefined
      ownerLabel: string
      filePath: string
      symbolName: string
      requireCompleteBehavior: boolean
      knownSymbolNamesLower: Set<string>
      coveredFeatureIdsLower: Set<string>
    }) => {
      const {
        behavior,
        ownerLabel,
        filePath,
        symbolName,
        requireCompleteBehavior,
        knownSymbolNamesLower,
        coveredFeatureIdsLower,
      } = params

      if (!behavior) {
        if (requireCompleteBehavior) {
          pushIssue({
            code: 'INCOMPLETE_METHOD_BEHAVIOR',
            severity: 'ERROR',
            componentId: spec.componentId,
            filePath,
            symbolName,
            message: `${ownerLabel} en "${filePath}" debe declarar su comportamiento estructurado (implementsFeatures, purpose, behaviorSteps, sideEffects).`,
            expected: 'purpose, behaviorSteps[], implementsFeatures[] y sideEffects[] no vacíos',
            actual: 'ausente',
            expectedImpact: 'Sin semántica explícita el sub-agente de código inventa la lógica de negocio.',
          })
        }
        return
      }

      for (const fid of behavior.implementsFeatures || []) {
        coveredFeatureIdsLower.add(fid.trim().toLowerCase())
      }

      checkNoCode(`${ownerLabel}.purpose`, behavior.purpose, filePath, symbolName)
      for (let i = 0; i < (behavior.behaviorSteps || []).length; i++) {
        checkNoCode(`${ownerLabel}.behaviorSteps[${i}]`, behavior.behaviorSteps[i], filePath, symbolName)
      }
      for (let i = 0; i < (behavior.validations || []).length; i++) {
        checkNoCode(`${ownerLabel}.validations[${i}]`, behavior.validations[i], filePath, symbolName)
      }
      for (let i = 0; i < (behavior.mappingRules || []).length; i++) {
        checkNoCode(`${ownerLabel}.mappingRules[${i}]`, behavior.mappingRules[i], filePath, symbolName)
      }
      for (let i = 0; i < (behavior.sideEffects || []).length; i++) {
        checkNoCode(`${ownerLabel}.sideEffects[${i}]`, behavior.sideEffects[i], filePath, symbolName)
      }
      for (let i = 0; i < (behavior.failureModes || []).length; i++) {
        checkNoCode(`${ownerLabel}.failureModes[${i}].condition`, behavior.failureModes[i].condition, filePath, symbolName)
      }
      for (let i = 0; i < (behavior.collaboratorCalls || []).length; i++) {
        checkNoCode(`${ownerLabel}.collaboratorCalls[${i}].when`, behavior.collaboratorCalls[i].when, filePath, symbolName)
        checkNoCode(`${ownerLabel}.collaboratorCalls[${i}].onFailure`, behavior.collaboratorCalls[i].onFailure, filePath, symbolName)
      }

      if (requireCompleteBehavior) {
        const missingParts: string[] = []
        if (!behavior.purpose?.trim()) missingParts.push('purpose')
        if (!behavior.behaviorSteps || behavior.behaviorSteps.length === 0) missingParts.push('behaviorSteps[]')
        if (!behavior.implementsFeatures || behavior.implementsFeatures.length === 0) missingParts.push('implementsFeatures[]')
        if (!behavior.sideEffects || behavior.sideEffects.length === 0) missingParts.push('sideEffects[]')
        if (missingParts.length > 0) {
          pushIssue({
            code: 'INCOMPLETE_METHOD_BEHAVIOR',
            severity: 'ERROR',
            componentId: spec.componentId,
            filePath,
            symbolName,
            message: `${ownerLabel} en "${filePath}" tiene comportamiento incompleto; faltan: ${missingParts.join(', ')}.`,
            expected: 'purpose, behaviorSteps[], implementsFeatures[] y sideEffects[] no vacíos',
            actual: `faltan: ${missingParts.join(', ')}`,
            expectedImpact: 'El sub-agente carecerá de pasos deterministas, trazabilidad funcional o efectos secundarios claros.',
          })
        }
      }

      if ((behavior.validations?.length || 0) > 0 && (behavior.failureModes?.length || 0) === 0) {
        pushIssue({
          code: 'MISSING_FAILURE_SEMANTICS',
          severity: 'ERROR',
          componentId: spec.componentId,
          filePath,
          symbolName,
          message: `${ownerLabel} en "${filePath}" declara ${behavior.validations.length} validación(es) pero no declara failureModes[] (cómo y qué error emite al fallar).`,
          expected: 'Al menos 1 entrada en failureModes[] con condition, mechanism y errorTypeOrCode',
          actual: 'failureModes: []',
          expectedImpact: 'Desajuste garantizado entre código fuente y tests sobre excepciones vs valores de retorno.',
        })
      }

      for (const ue of behavior.usedDataEntities || []) {
        const baseName = extractBaseEntityName(ue.entityName).toLowerCase()
        if (!baseName) continue
        if (!knownSymbolNamesLower.has(baseName) && !STANDARD_BUILTIN_TYPE_NAMES.has(baseName)) {
          pushIssue({
            code: 'UNDECLARED_USED_DATA_ENTITY',
            severity: 'ERROR',
            componentId: spec.componentId,
            filePath,
            symbolName,
            message: `${ownerLabel} en "${filePath}" referencia la entidad "${ue.entityName}" (rol="${ue.role}") en usedDataEntities[], pero no figura en exports[], imports[], businessConstants[] ni sharedConventions[] del fichero.`,
            expected: 'Entidad exportada en el componente, importada en imports[], declarada en businessConstants[]/sharedConventions[] o tipo estándar',
            actual: ue.entityName,
            expectedImpact: 'Tipo/constante fantasma o import faltante para el sub-agente de codificación.',
          })
        }
      }
    }

    const coveredFeatureIdsLower = new Set<string>()
    const knownComponentExportsLower = new Set<string>()
    for (const f of spec.files) {
      for (const e of f.exports) knownComponentExportsLower.add(e.name.trim().toLowerCase())
      for (const bc of f.businessConstants || []) {
        if (bc.name?.trim()) knownComponentExportsLower.add(bc.name.trim().toLowerCase())
      }
    }
    for (const sc of spec.summary.sharedConventions || []) {
      if (sc.name?.trim()) knownComponentExportsLower.add(sc.name.trim().toLowerCase())
    }

    const fileKnownSymbolsLower = new Set<string>(knownComponentExportsLower)
    for (const imp of file.imports) {
      for (const sym of imp.symbols) {
        fileKnownSymbolsLower.add(sym.name.trim().toLowerCase())
        if (sym.alias) fileKnownSymbolsLower.add(sym.alias.trim().toLowerCase())
      }
    }

    for (let cIdx = 0; cIdx < (file.businessConstants || []).length; cIdx++) {
      checkNoCode(`businessConstants[${cIdx}].purpose`, file.businessConstants[cIdx].purpose, file.path)
    }

    const seenExports = new Set<string>()
    for (const exp of file.exports) {
      if (seenExports.has(exp.name)) {
        pushIssue({
          code: 'DUPLICATE_EXPORT_SYMBOL',
          severity: 'ERROR',
          componentId: spec.componentId,
          filePath: file.path,
          symbolName: exp.name,
          message: `Símbolo exportado duplicado "${exp.name}" en "${file.path}".`,
          expectedImpact: 'Error de compilación por redeclaración de símbolo exportado.',
        })
      }
      seenExports.add(exp.name)

      checkNoCode(`exports[${exp.name}].description`, exp.description, file.path, exp.name)
      for (const fl of exp.fields || []) {
        checkNoCode(`exports[${exp.name}].fields[${fl.name}].description`, fl.description, file.path, exp.name)
        checkNoCode(`exports[${exp.name}].fields[${fl.name}].constraints`, fl.constraints, file.path, exp.name)
      }
      if (exp.storageContract) {
        checkNoCode(`exports[${exp.name}].storageContract.emptyStateBehavior`, exp.storageContract.emptyStateBehavior, file.path, exp.name)
        checkNoCode(`exports[${exp.name}].storageContract.serializationNote`, exp.storageContract.serializationNote, file.path, exp.name)
      }
      for (let tIdx = 0; tIdx < (exp.stateLifecycle?.transitions || []).length; tIdx++) {
        checkNoCode(`exports[${exp.name}].stateLifecycle.transitions[${tIdx}]`, exp.stateLifecycle!.transitions[tIdx], file.path, exp.name)
      }

      if (file.kind !== 'barrel') {
        if (DATA_ROLE_REQUIRED_KINDS.has(exp.kind) && !exp.dataRole) {
          pushIssue({
            code: 'MISSING_DATA_ROLE',
            severity: 'ERROR',
            componentId: spec.componentId,
            filePath: file.path,
            symbolName: exp.name,
            message: `El símbolo "${exp.name}" (kind="${exp.kind}") en "${file.path}" debe declarar dataRole (domain_entity | value_object | persistence_entity | transport_dto | presentation_view_model | service_or_logic | error_type | config_or_constant).`,
            expected: 'dataRole explícito',
            actual: 'ausente',
            expectedImpact: 'Sin rol de datos explícito el sub-agente confunde entidades de persistencia, transporte (DTO) y presentación.',
          })
        }

        if (requiresPersistenceStorageContract(exp, file.exports) && !exp.storageContract) {
          pushIssue({
            code: 'MISSING_PERSISTENCE_CONTRACT',
            severity: 'ERROR',
            componentId: spec.componentId,
            filePath: file.path,
            symbolName: exp.name,
            message: `La entidad de persistencia concreta "${exp.name}" en "${file.path}" debe declarar storageContract (storeKeyOrTable, primaryKey, emptyStateBehavior).`,
            expected: 'storageContract con clave/tabla, PK y comportamiento ante estado vacío',
            actual: 'ausente',
            expectedImpact: 'Sin storageContract explícito, el sub-agente de persistencia/tests puede inventar nombres de tablas, claves primarias o estados vacíos incompatibles.',
          })
        }
      }

      // B.4: Completitud estructural de contratos compuestos salvo `isMarker: true`
      // (en ficheros `barrel`, los símbolos son re-exportaciones validadas en su fichero origen)
      if (
        file.kind !== 'barrel' &&
        COMPOUND_EXPORT_KINDS.has(exp.kind) &&
        !exp.isMarker &&
        (!exp.fields || exp.fields.length === 0) &&
        (!exp.methods || exp.methods.length === 0)
      ) {
        pushIssue({
          code: 'INCOMPLETE_COMPOUND_EXPORT',
          severity: 'ERROR',
          componentId: spec.componentId,
          filePath: file.path,
          symbolName: exp.name,
          message: `El símbolo compuesto "${exp.name}" (kind="${exp.kind}") en "${file.path}" debe declarar fields[] y/o methods[] no vacíos (o marcar isMarker: true si es un marcador intencionalmente vacío).`,
          expected: 'fields[] y/o methods[] no vacíos, o isMarker: true',
          actual: 'fields: [], methods: [], isMarker: false',
          expectedImpact: 'Sin miembros explícitos, consumidores y sub-agentes inventan propiedades o métodos incompatibles.',
        })
      }

      // Validación semántica v2.0 de métodos y funciones exportadas
      if (file.kind !== 'barrel') {
        if (exp.methods && exp.methods.length > 0) {
          const requireCompleteOnMethods = file.kind === 'source' && exp.kind === 'class'
          for (const method of exp.methods) {
            validateBehaviorBlock({
              behavior: method,
              ownerLabel: `Método "${exp.name}.${method.name}"`,
              filePath: file.path,
              symbolName: `${exp.name}.${method.name}`,
              requireCompleteBehavior: requireCompleteOnMethods,
              knownSymbolNamesLower: fileKnownSymbolsLower,
              coveredFeatureIdsLower,
            })
          }
        }
        if (exp.kind === 'function') {
          validateBehaviorBlock({
            behavior: exp.functionBehavior,
            ownerLabel: `Función "${exp.name}"`,
            filePath: file.path,
            symbolName: exp.name,
            requireCompleteBehavior: file.kind === 'source',
            knownSymbolNamesLower: fileKnownSymbolsLower,
            coveredFeatureIdsLower,
          })
        }
      }
    }

    // B.3: Completitud mínima por `kind` (`entrypoint` y `asset` quedan exentos de exports obligatorios)
    if (file.kind === 'source' || file.kind === 'types') {
      if (file.exports.length === 0) {
        pushIssue({
          code: 'EMPTY_EXPORTS',
          severity: 'ERROR',
          componentId: spec.componentId,
          filePath: file.path,
          message: `El fichero "${file.path}" (kind="${file.kind}") tiene exports: []. Todo fichero source/types debe declarar al menos un símbolo exportado (usa kind="entrypoint" o "asset" si no exporta símbolos).`,
          expected: 'exports.length > 0',
          actual: 'exports: []',
          expectedImpact: 'Un contrato vacío impide verificar consumidores y provoca deriva silenciosa en sub-agentes.',
        })
      }
    }

    // B.3b: Límite determinista de tamaño por fichero `source` (agnóstico a tecnología, sin contar métodos)
    if (file.kind === 'source') {
      const oversize = measureSourceFileSpecOversize(file)
      if (oversize.oversized) {
        const actualKb = (oversize.specBytes / 1024).toFixed(1)
        const maxKb = (oversize.maxBytes / 1024).toFixed(0)
        pushIssue({
          code: 'OVERSIZED_SOURCE_FILE',
          severity: 'ERROR',
          componentId: spec.componentId,
          filePath: file.path,
          message: `El contrato JSON del fichero source "${file.path}" ocupa ${actualKb} KB (${oversize.specBytes} bytes), superando el límite máximo de ${maxKb} KB (${oversize.maxBytes} bytes). Divide este fichero en 2 o más módulos cohesivos (recomendado <= 12 KB de spec por fichero) y actualiza sus imports/dependsOnFiles y tests emparejados.`,
          expected: `<= ${maxKb} KB (${oversize.maxBytes} bytes) de contrato JSON por fichero source`,
          actual: `${actualKb} KB (${oversize.specBytes} bytes)`,
          expectedImpact: 'Un fichero source sobredimensionado genera archivos monolíticos difíciles de sintetizar y auditar, disparando ciclos costosos de auto-reparación en Fase 2.3.',
        })
      }
    }

    if (file.kind === 'barrel') {
      if (
        file.dependsOnFiles.length === 0 ||
        file.imports.length === 0 ||
        file.exports.length === 0
      ) {
        pushIssue({
          code: 'EMPTY_BARREL_CONTRACT',
          severity: 'ERROR',
          componentId: spec.componentId,
          filePath: file.path,
          message: `El fichero barrel "${file.path}" debe declarar dependsOnFiles[], imports[] y exports[] no vacíos.`,
          expected: 'dependsOnFiles.length > 0, imports.length > 0 y exports.length > 0',
          actual: `dependsOnFiles=${file.dependsOnFiles.length}, imports=${file.imports.length}, exports=${file.exports.length}`,
          expectedImpact: 'Un barrel vacío no expone la fachada del módulo y rompe las importaciones por directorio.',
        })
      } else {
        const hasWildcardImport = file.imports.some((imp) =>
          imp.symbols.some((s) => s.name === '*'),
        )
        if (!hasWildcardImport) {
          const importedNames = new Set<string>()
          for (const imp of file.imports) {
            for (const s of imp.symbols) {
              importedNames.add(s.alias || s.name)
              importedNames.add(s.name)
            }
          }
          for (const exp of file.exports) {
            if (!importedNames.has(exp.name)) {
              pushIssue({
                code: 'BARREL_EXPORT_NOT_IMPORTED',
                severity: 'ERROR',
                componentId: spec.componentId,
                filePath: file.path,
                symbolName: exp.name,
                message: `El barrel "${file.path}" exporta "${exp.name}", pero dicho símbolo no proviene de ninguno de sus imports[].`,
                expected: `Símbolo presente en imports[] del barrel: [${Array.from(importedNames).join(', ')}]`,
                actual: exp.name,
                expectedImpact: 'Un barrel solo debe re-exportar símbolos importados explícitamente.',
              })
            }
          }
        }
      }
    }
  }

  // 2. Completitud código <-> tests y coherencia local `imports` <-> `dependsOnFiles`
  for (const file of spec.files) {
    const resolvedLocalDeps = new Set<string>()
    for (const dep of file.dependsOnFiles) {
      const depMatch = resolveInternalSpecPath({
        rawTarget: dep,
        fromFilePath: file.path,
        fromFileKind: file.kind,
        sutPath: file.sutPath,
        projectRootDir: rootDir,
        sourceDir: ctx.sourceDir,
        lookup: fileByKey,
        isBarrel: (e) => e.kind === 'barrel',
        isTestEntry: (e) => e.kind === 'test',
      })
      if (depMatch) resolvedLocalDeps.add(depMatch.key)
    }
    for (const imp of file.imports) {
      if (imp.sourceType !== 'internal_file') continue
      const impMatch = resolveInternalSpecPath({
        rawTarget: imp.from,
        fromFilePath: file.path,
        fromFileKind: file.kind,
        sutPath: file.sutPath,
        projectRootDir: rootDir,
        sourceDir: ctx.sourceDir,
        lookup: fileByKey,
        isBarrel: (e) => e.kind === 'barrel',
        isTestEntry: (e) => e.kind === 'test',
      })
      if (impMatch && !resolvedLocalDeps.has(impMatch.key)) {
        pushIssue({
          code: 'IMPORT_MISSING_FROM_DEPENDS_ON_FILES',
          severity: 'ERROR',
          componentId: spec.componentId,
          filePath: file.path,
          message: `"${file.path}" importa el fichero interno "${impMatch.entry.path}", pero no lo declara en dependsOnFiles[].`,
          expected: `Incluir "${impMatch.entry.path}" en dependsOnFiles[]`,
          actual: `[${file.dependsOnFiles.join(', ')}]`,
          expectedImpact: 'El planificador de sub-agentes podría ejecutar el consumidor en paralelo antes que el proveedor.',
        })
      }

      // Capa 0 (Nivel 1): validar símbolos importados entre ficheros del MISMO componente
      // para detectar errores intra-componente ya en Fase 2.1 antes de llegar a Fase 2.2.
      if (impMatch) {
        const targetFile = impMatch.entry
        const targetExportsByName = new Map<string, SpecExport>()
        for (const te of targetFile.exports) {
          targetExportsByName.set(te.name, te)
        }
        const targetExportNames = Array.from(targetExportsByName.keys())
        const enforceLocalTypeOnly = ctx.codingRules?.requiresExplicitTypeOnlyImports === true

        for (const sym of imp.symbols) {
          if (sym.name === '*') {
            if (targetFile.exports.length === 0) {
              pushIssue({
                code: 'MISSING_EXPORTED_SYMBOL',
                severity: 'ERROR',
                componentId: spec.componentId,
                targetComponentId: spec.componentId,
                filePath: file.path,
                symbolName: sym.name,
                message: `"${file.path}" (${spec.componentId}) importa "*" desde "${targetFile.path}" (${spec.componentId}), pero dicho fichero no declara ningún símbolo exportado.`,
                expected: 'Al menos un símbolo exportado en el módulo destino',
                actual: '*',
                expectedImpact: 'Re-exportación o namespace vacío sin símbolos disponibles.',
              })
            }
            continue
          }
          const exported = targetExportsByName.get(sym.name)
          if (!exported) {
            const preview = formatAvailableExportsPreview(targetExportNames, sym.name)
            pushIssue({
              code: 'MISSING_EXPORTED_SYMBOL',
              severity: 'ERROR',
              componentId: spec.componentId,
              targetComponentId: spec.componentId,
              filePath: file.path,
              symbolName: sym.name,
              message: `"${file.path}" (${spec.componentId}) importa el símbolo "${sym.name}" desde "${targetFile.path}" (${spec.componentId}), pero no existe en sus exports [${preview}].`,
              expected: `Uno de: [${preview}]`,
              actual: sym.name,
              expectedImpact: 'Error garantizado de símbolo no exportado (TS2305 / ImportError) en compilación.',
            })
          } else if (enforceLocalTypeOnly && !sym.typeOnly && isPureTypeKind(exported.kind)) {
            pushIssue({
              code: 'INCOMPATIBLE_TYPE_ONLY_IMPORT',
              severity: 'ERROR',
              componentId: spec.componentId,
              targetComponentId: spec.componentId,
              filePath: file.path,
              symbolName: sym.name,
              message: `"${file.path}" importa "${sym.name}" con typeOnly=false, pero en "${targetFile.path}" está declarado como "${exported.kind}" (solo tipo).`,
              expected: 'typeOnly: true',
              actual: 'typeOnly: false',
              expectedImpact: 'Fallo de compilación bajo verbatimModuleSyntax / isolatedModules.',
            })
          }
        }
      }
    }

    if (file.kind === 'source') {
      if (!file.pairedTestPath) {
        pushIssue({
          code: 'MISSING_PAIRED_TEST',
          severity: 'ERROR',
          componentId: spec.componentId,
          filePath: file.path,
          message: `El fichero de código "${file.path}" no declara pairedTestPath.`,
          expected: 'Ruta de fichero de prueba unitaria declarada en files[] con kind="test"',
          expectedImpact: 'El fichero quedaría sin pruebas unitarias incumpliendo el umbral de cobertura (>85%).',
        })
      } else {
        const pairedMatch = resolveInternalSpecPath({
          rawTarget: file.pairedTestPath,
          fromFilePath: file.path,
          projectRootDir: rootDir,
          lookup: fileByKey,
          isBarrel: (e) => e.kind === 'barrel',
        })
        const paired = pairedMatch?.entry
        if (!paired || paired.kind !== 'test') {
          pushIssue({
            code: 'MISSING_PAIRED_TEST',
            severity: 'ERROR',
            componentId: spec.componentId,
            filePath: file.path,
            message: `El pairedTestPath "${file.pairedTestPath}" declarado por "${file.path}" no existe en files[] como kind="test".`,
            expected: `Entrada en files[] con path="${file.pairedTestPath}" y kind="test"`,
            actual: paired ? `kind="${paired.kind}"` : 'ausente',
            expectedImpact: 'Fase 2.3 no podrá generar la suite unitaria emparejada.',
          })
        }
      }
    }

    if (file.kind === 'test') {
      if (!file.sutPath) {
        pushIssue({
          code: 'MISSING_TEST_SUT',
          severity: 'ERROR',
          componentId: spec.componentId,
          filePath: file.path,
          message: `El fichero de pruebas "${file.path}" no declara sutPath.`,
          expectedImpact: 'El sub-agente de tests no tendrá referencia determinista al fichero bajo prueba.',
        })
      } else {
        const sutMatch = resolveInternalSpecPath({
          rawTarget: file.sutPath,
          fromFilePath: file.path,
          fromFileKind: file.kind,
          projectRootDir: rootDir,
          sourceDir: ctx.sourceDir,
          lookup: fileByKey,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        const sut = sutMatch?.entry
        if (!sut) {
          pushIssue({
            code: 'MISSING_TEST_SUT',
            severity: 'ERROR',
            componentId: spec.componentId,
            filePath: file.path,
            message: `El sutPath "${file.sutPath}" referenciado por "${file.path}" no existe en files[] de "${spec.componentId}".`,
            expectedImpact: 'La suite unitaria importaría un fichero inexistente.',
          })
        } else {
          // B.3: sutPath debe estar en dependsOnFiles y (directamente o vía barrel) en imports
          if (!resolvedLocalDeps.has(sutMatch.key)) {
            pushIssue({
              code: 'MISSING_SUT_IN_TEST_DEPENDENCIES',
              severity: 'ERROR',
              componentId: spec.componentId,
              filePath: file.path,
              message: `El fichero de pruebas "${file.path}" declara sutPath="${sut.path}", pero no lo incluye en dependsOnFiles[].`,
              expected: `Incluir "${sut.path}" en dependsOnFiles[]`,
              actual: `[${file.dependsOnFiles.join(', ')}]`,
              expectedImpact: 'El sub-agente de tests podría ejecutarse antes que el fichero bajo prueba.',
            })
          }

          const importedLocalFiles: SpecFileContract[] = []
          let importsSutOrBarrel = false
          for (const imp of file.imports) {
            if (imp.sourceType !== 'internal_file') continue
            const impMatch = resolveInternalSpecPath({
              rawTarget: imp.from,
              fromFilePath: file.path,
              fromFileKind: file.kind,
              sutPath: file.sutPath,
              projectRootDir: rootDir,
              sourceDir: ctx.sourceDir,
              lookup: fileByKey,
              isBarrel: (e) => e.kind === 'barrel',
              isTestEntry: (e) => e.kind === 'test',
            })
            if (!impMatch) continue
            importedLocalFiles.push(impMatch.entry)
            if (impMatch.key === sutMatch.key) {
              importsSutOrBarrel = true
            } else if (impMatch.entry.kind === 'barrel') {
              // Permitir importación del SUT a través de un barrel que re-exporta dicho sutPath
              const barrelImportsSut = impMatch.entry.imports.some((bImp) => {
                if (bImp.sourceType !== 'internal_file') return false
                const bMatch = resolveInternalSpecPath({
                  rawTarget: bImp.from,
                  fromFilePath: impMatch.entry.path,
                  fromFileKind: impMatch.entry.kind,
                  projectRootDir: rootDir,
                  sourceDir: ctx.sourceDir,
                  lookup: fileByKey,
                  isBarrel: (e) => e.kind === 'barrel',
                  isTestEntry: (e) => e.kind === 'test',
                })
                return bMatch?.key === sutMatch.key
              })
              if (barrelImportsSut) importsSutOrBarrel = true
            }
          }

          if (!importsSutOrBarrel) {
            pushIssue({
              code: 'MISSING_SUT_IN_TEST_IMPORTS',
              severity: 'ERROR',
              componentId: spec.componentId,
              filePath: file.path,
              message: `El fichero de pruebas "${file.path}" declara sutPath="${sut.path}", pero no lo importa en imports[] (ni directamente ni mediante un barrel que lo re-exporte).`,
              expected: `Importar "${sut.path}" en imports[]`,
              actual: `[${file.imports.map((i) => i.from).join(', ')}]`,
              expectedImpact: 'El sub-agente de tests carece del contrato importado del SUT.',
            })
          }

          const testCases = file.testCases || []
          if (testCases.length === 0) {
            pushIssue({
              code: 'MISSING_TEST_CASES',
              severity: 'ERROR',
              componentId: spec.componentId,
              filePath: file.path,
              message: `El fichero de pruebas "${file.path}" debe declarar al menos un caso en testCases[].`,
              expectedImpact: 'Pruebas unitarias insuficientes o genéricas sin validación de contratos reales.',
            })
          } else {
            // B.3 + Matiz 4: validar targetSymbol contra exports[] de cualquiera de los ficheros importados
            // (o del SUT si aún no fue importado, sin bypass cuando exports esté vacío).
            const candidateExports =
              importedLocalFiles.length > 0
                ? importedLocalFiles.flatMap((f) => f.exports)
                : sut.exports
            const hasCrossComponentImport = file.imports.some((imp) => {
              if (imp.sourceType !== 'internal_file') return false
              return !resolveInternalSpecPath({
                rawTarget: imp.from,
                fromFilePath: file.path,
                fromFileKind: file.kind,
                sutPath: file.sutPath,
                projectRootDir: rootDir,
                sourceDir: ctx.sourceDir,
                lookup: fileByKey,
                isBarrel: (e) => e.kind === 'barrel',
                isTestEntry: (e) => e.kind === 'test',
              })
            })
            if (!hasCrossComponentImport) {
              const availableNames = Array.from(new Set(candidateExports.map((e) => e.name)))
              const allComponentExports = spec.files.flatMap((f) => f.exports)
              for (const tc of testCases) {
                if (!matchesExportTargetSymbol(tc.targetSymbol, candidateExports, allComponentExports)) {
                  const preview = formatAvailableExportsPreview(availableNames, tc.targetSymbol)
                  pushIssue({
                    code: 'TEST_TARGET_SYMBOL_NOT_EXPORTED',
                    severity: 'ERROR',
                    componentId: spec.componentId,
                    filePath: file.path,
                    symbolName: tc.targetSymbol,
                    message: `El caso de prueba "${tc.id}" en "${file.path}" apunta al símbolo "${tc.targetSymbol}", pero los ficheros importados solo exportan [${preview}].`,
                    expected: preview !== 'ninguno' ? preview : 'Al menos un símbolo exportado',
                    actual: tc.targetSymbol,
                    expectedImpact: 'Error de compilación/importación en pruebas unitarias.',
                  })
                }
              }
            }
          }
        }
      }
    }
  }

  // 3. Validar uiComponents[].filePath y cero código en dataBindings
  for (const ui of spec.uiComponents || []) {
    for (let bIdx = 0; bIdx < (ui.dataBindings || []).length; bIdx++) {
      if (SOURCE_CODE_SNIPPET_RE.test(ui.dataBindings[bIdx])) {
        pushIssue({
          code: 'FORBIDDEN_SOURCE_CODE_IN_SPEC',
          severity: 'ERROR',
          componentId: spec.componentId,
          filePath: ui.filePath,
          symbolName: ui.componentName,
          message: `El campo uiComponents[${ui.componentName}].dataBindings[${bIdx}] contiene código fuente prohibido en Fase 2.`,
          expectedImpact: 'Viola el guardrail de cero código fuente en especificaciones de Fase 2.',
        })
      }
    }
    const uiMatch = resolveInternalSpecPath({
      rawTarget: ui.filePath,
      projectRootDir: rootDir,
      lookup: fileByKey,
      isBarrel: (e) => e.kind === 'barrel',
    })
    if (!uiMatch) {
      pushIssue({
        code: 'UI_COMPONENT_FILE_NOT_FOUND',
        severity: 'ERROR',
        componentId: spec.componentId,
        filePath: ui.filePath,
        symbolName: ui.componentName,
        message: `El componente UI "${ui.componentName}" referencia filePath "${ui.filePath}", ausente en files[].`,
        expectedImpact: 'El componente visual especificado nunca se implementaría en Fase 2.3.',
      })
    }
  }

  // 3b. Validación de cobertura funcional 1:1 (Fase 1 -> Fase 2): todas las funcionalidades
  // aprobadas en Fase 1 para este componente deben aparecer referenciadas en `implementsFeatures[]`.
  if (ctx.expectedPhase1Features && ctx.expectedPhase1Features.length > 0) {
    const allCoveredFeaturesLower = new Set<string>()
    for (const file of spec.files) {
      if (file.kind === 'test' || file.kind === 'barrel') continue
      for (const exp of file.exports) {
        for (const m of exp.methods || []) {
          for (const fid of m.implementsFeatures || []) {
            allCoveredFeaturesLower.add(fid.trim().toLowerCase())
          }
        }
        for (const fid of exp.functionBehavior?.implementsFeatures || []) {
          allCoveredFeaturesLower.add(fid.trim().toLowerCase())
        }
      }
    }
    for (const feat of ctx.expectedPhase1Features) {
      const featIdClean = feat.id.trim()
      if (!featIdClean) continue
      if (!allCoveredFeaturesLower.has(featIdClean.toLowerCase())) {
        pushIssue({
          code: 'UNCOVERED_PHASE1_FEATURE',
          severity: 'ERROR',
          componentId: spec.componentId,
          message: `La funcionalidad de Fase 1 "${featIdClean}" (${feat.name}) no está cubierta por ningún método o función en implementsFeatures[] de "${spec.componentId}".`,
          expected: `Incluir "${featIdClean}" en implementsFeatures[] del método o función que la implementa`,
          actual: `cubiertas: [${Array.from(allCoveredFeaturesLower).join(', ') || 'ninguna'}]`,
          expectedImpact: 'Una funcionalidad aprobada por negocio en Fase 1 quedaría sin diseñar ni implementar.',
        })
      }
    }
  }

  // 3c. Validación determinista (100 % agnóstica) de códigos de error en failureModes[] y testCases[]
  // contra el catálogo cerrado de códigos de error (`allowedValues` / unión cerrada) del componente.
  const localErrorCatalog = collectClosedErrorCodeCatalog([spec])
  if (localErrorCatalog.codes.size >= 2) {
    const allowedPreview = Array.from(localErrorCatalog.codes).join(', ')
    const canValidateUnscopedCodes = (spec.dependsOnComponents || []).length === 0
    const mentionsLocalErrorClass = (text: string): boolean =>
      Array.from(localErrorCatalog.localErrorClassNames).some((cls) => text.includes(cls))

    for (const file of spec.files) {
      if (file.kind === 'source' || file.kind === 'entrypoint' || file.kind === 'types') {
        for (const exp of file.exports) {
          const checkFailureModesList = (
            ownerLabel: string,
            fms: Array<{ condition: string; mechanism: string; errorTypeOrCode: string }> | undefined,
          ) => {
            for (const fm of fms || []) {
              if (!canValidateUnscopedCodes && !mentionsLocalErrorClass(fm.errorTypeOrCode)) continue
              const refs = extractReferencedErrorCodes(
                fm.errorTypeOrCode,
                localErrorCatalog.knownNonErrorIdentifiers,
              )
              for (const codeRef of refs) {
                if (!localErrorCatalog.codes.has(codeRef)) {
                  pushIssue({
                    code: 'UNDECLARED_ERROR_CODE',
                    severity: 'ERROR',
                    componentId: spec.componentId,
                    filePath: file.path,
                    symbolName: `${ownerLabel}:${codeRef}`,
                    message: `"${ownerLabel}" en "${file.path}" declara failureMode con código "${codeRef}", pero no existe en el catálogo cerrado de errores de "${spec.componentId}" (${localErrorCatalog.sourceSymbols.join(', ')}: [${allowedPreview}]).`,
                    expected: `Uno de: [${allowedPreview}] (o añadir "${codeRef}" a allowedValues del tipo de error)`,
                    actual: codeRef,
                    expectedImpact:
                      'Contradicción contractual que provoca fallos de tipo/compilación o casts inseguros en Fase 2.3.',
                  })
                }
              }
            }
          }
          if (exp.functionBehavior) {
            checkFailureModesList(exp.name, exp.functionBehavior.failureModes)
          }
          for (const m of exp.methods || []) {
            checkFailureModesList(`${exp.name}.${m.name}`, m.failureModes)
          }
        }
      } else if (file.kind === 'test' && canValidateUnscopedCodes) {
        for (const tc of file.testCases || []) {
          if (tc.category !== 'error') continue
          const refs = extractReferencedErrorCodes(
            tc.expectedOutcome,
            localErrorCatalog.knownNonErrorIdentifiers,
          )
          for (const codeRef of refs) {
            if (!localErrorCatalog.codes.has(codeRef)) {
              pushIssue({
                code: 'UNDECLARED_ERROR_CODE',
                severity: 'ERROR',
                componentId: spec.componentId,
                filePath: file.path,
                symbolName: `${tc.id}:${codeRef}`,
                message: `El caso de prueba "${tc.id}" en "${file.path}" espera el código de error "${codeRef}", pero no existe en el catálogo cerrado de errores de "${spec.componentId}" (${localErrorCatalog.sourceSymbols.join(', ')}: [${allowedPreview}]).`,
                expected: `Uno de: [${allowedPreview}]`,
                actual: codeRef,
                expectedImpact:
                  'Las pruebas unitarias esperarán un código de error inexistente respecto al contrato real.',
              })
            }
          }
        }
      }
    }
    // Validar también que ninguna sharedConvention de códigos de error contradiga al catálogo cerrado
    const errorSourceSymbolsSet = new Set(localErrorCatalog.sourceSymbols)
    for (const conv of spec.summary?.sharedConventions || []) {
      if (
        !isErrorCodeSharedConvention(
          conv,
          localErrorCatalog.codes,
          errorSourceSymbolsSet,
          localErrorCatalog.localErrorClassNames,
        )
      ) {
        continue
      }
      const divergentCodes: string[] = []
      for (const cv of conv.canonicalValues || []) {
        const clean = cv.trim()
        if (
          /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(clean) &&
          !localErrorCatalog.codes.has(clean) &&
          !localErrorCatalog.knownNonErrorIdentifiers.has(clean) &&
          !GENERIC_NON_CATALOG_UPPER_TOKENS.has(clean)
        ) {
          divergentCodes.push(clean)
        }
      }
      if (divergentCodes.length > 0) {
        pushIssue({
          code: 'INCONSISTENT_SHARED_CONVENTION',
          severity: 'ERROR',
          componentId: spec.componentId,
          symbolName: conv.name,
          message: `Contradicción entre summary.sharedConventions["${conv.name}"] y el catálogo cerrado de errores (${localErrorCatalog.sourceSymbols.join(', ')}): declara código(s) inexistentes [${divergentCodes.join(', ')}].`,
          expected: `Alinear canonicalValues con [${allowedPreview}]`,
          actual: `[${divergentCodes.join(', ')}]`,
          expectedImpact:
            'Induce a los ficheros hermanos y pruebas a usar códigos de error que no existen en el tipo cerrado del componente.',
        })
      }
    }
  }

  // 3d. Coherencia determinista (100 % agnóstica) entre `summary.sharedConventions[]`, literales
  //     fijos en `fields[].type` y rangos declarados en `businessConstants[]`:
  //     - Evita contradicciones internas como `TableDefinition.unit: 'wu'` frente a `sharedConventions: ['px']`
  //     - Evita contradicciones de escala como `sharedConventions: 0..1` frente a `businessConstants: 0..100`
  const componentConventions = spec.summary?.sharedConventions || []
  if (componentConventions.length > 0) {
    const tokenizeTopic = (text: string): Set<string> =>
      new Set(
        text
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 4 && !['para', 'como', 'este', 'esta', 'todo', 'toda', 'solo', 'siempre', 'nunca', 'valor', 'valores', 'campo', 'tipo', 'with', 'from', 'that', 'this', 'must', 'only'].includes(w)),
      )
    const hasTopicOverlap = (a: Set<string>, b: Set<string>): boolean => {
      for (const w of a) {
        if (b.has(w)) return true
        // Coincidencia por raíz común de 5+ caracteres (p. ej. unidad/unit, volumen/volume)
        if (w.length >= 5) {
          const stem = w.slice(0, 4)
          for (const bw of b) {
            if (bw.length >= 4 && bw.startsWith(stem)) return true
          }
        }
      }
      return false
    }

    for (const conv of componentConventions) {
      const convTopic = tokenizeTopic(`${conv.name} ${conv.rule}`)
      const canonicalVals = (conv.canonicalValues || []).map((v) => v.trim()).filter(Boolean)

      // (a) Convención de valor literal único (p. ej. unidad canónica = ['px']) frente a `field.type: "'wu'"`
      if (canonicalVals.length === 1 && !/^\d+(?:\.\d+)?$/.test(canonicalVals[0])) {
        const expectedLit = canonicalVals[0]
        for (const file of spec.files) {
          if (file.kind === 'test') continue
          for (const exp of file.exports) {
            for (const field of exp.fields || []) {
              const singleLitMatch = field.type.trim().match(/^['"]([A-Za-z0-9._:-]{1,32})['"]$/)
              if (!singleLitMatch?.[1]) continue
              const fieldLit = singleLitMatch[1]
              if (fieldLit === expectedLit) continue
              const fieldTopic = tokenizeTopic(`${field.name} ${field.description || ''} ${exp.name}`)
              if (hasTopicOverlap(convTopic, fieldTopic)) {
                pushIssue({
                  code: 'INCONSISTENT_SHARED_CONVENTION',
                  severity: 'ERROR',
                  componentId: spec.componentId,
                  filePath: file.path,
                  symbolName: `${exp.name}.${field.name}`,
                  message: `Contradicción interna en "${file.path}": el campo "${exp.name}.${field.name}" fija el literal '${fieldLit}', pero la convención compartida "${conv.name}" exige el valor canónico '${expectedLit}'.`,
                  expected: `Referenciar la constante/tipo canónico o usar literalmente '${expectedLit}'`,
                  actual: `'${fieldLit}'`,
                  expectedImpact: 'Provoca errores de compilación (comparación de literales disjuntos) o fallos en cascada en tiempo de ejecución.',
                })
              }
            }
          }
        }
      }

      // (b) Contradicción de escala normalizada 0..1 frente a porcentajes 0..100 en businessConstants[]
      const convTextLower = `${conv.name} ${conv.rule}`.toLowerCase()
      const convDeclaresUnitInterval =
        (canonicalVals.includes('0') && canonicalVals.includes('1') && !canonicalVals.includes('100')) ||
        /\b(?:0\s*(?:a|\.\.|-)\s*1\b|\[0\s*,\s*1\]|normalizad[ao]\s+de\s+0\s+a\s+1)/i.test(convTextLower)
      if (convDeclaresUnitInterval) {
        for (const file of spec.files) {
          for (const bc of file.businessConstants || []) {
            const bcText = `${bc.name} ${bc.valueOrRule} ${bc.purpose || ''}`
            const bcTopic = tokenizeTopic(bcText)
            const bcDeclaresPercentScale = /\b0\s*(?:\.\.|a|-)\s*100\b/.test(bc.valueOrRule)
            if (bcDeclaresPercentScale && hasTopicOverlap(convTopic, bcTopic)) {
              pushIssue({
                code: 'INCONSISTENT_SHARED_CONVENTION',
                severity: 'ERROR',
                componentId: spec.componentId,
                filePath: file.path,
                symbolName: bc.name,
                message: `Contradicción de escala en "${file.path}": businessConstant "${bc.name}" declara "${bc.valueOrRule}" (0..100), pero la convención compartida "${conv.name}" exige escala normalizada 0..1.`,
                expected: 'Alinear la escala numérica entre sharedConventions[] y businessConstants[]',
                actual: bc.valueOrRule,
                expectedImpact: 'Provoca desajustes entre valores por defecto, clamping del servicio y aserciones de pruebas.',
              })
            }
          }
        }
      }
    }
  }

  // 3e. Completitud de implementación de interfaces/traits/protocols (100 % agnóstico):
  //     Fuente canónica estructural `implementsContracts[]` (más detección de respaldo en `signature`).
  //     Si una `class`/`struct`/`record` declara implementar una interfaz/trait/protocol/type del
  //     componente, todos los métodos obligatorios de dicha interfaz deben existir en la clase implementadora.
  {
    const interfaceContractsByName = collectInterfaceRequiredMembers(spec.files)

    for (const file of spec.files) {
      if (file.kind === 'test' || file.kind === 'barrel') continue
      for (const exp of file.exports) {
        if (exp.kind !== 'class' && exp.kind !== 'struct' && exp.kind !== 'record') continue
        const contracts = extractImplementedContractsForExport(exp)
        if (contracts.length === 0) continue
        const implementedMembers = new Set<string>([
          ...(exp.methods || []).map((m) => m.name.trim()),
          ...(exp.fields || []).map((f) => f.name.trim()),
        ])
        for (const ifaceName of contracts) {
          const iface = interfaceContractsByName.get(ifaceName)
          if (!iface) continue
          const missing = iface.requiredMembers.filter((m) => !implementedMembers.has(m))
          if (missing.length > 0) {
            pushIssue({
              code: 'INCOMPLETE_INTERFACE_IMPLEMENTATION',
              severity: 'ERROR',
              componentId: spec.componentId,
              filePath: file.path,
              symbolName: exp.name,
              message: `La implementación "${exp.name}" en "${file.path}" declara implementar "${ifaceName}" (${iface.filePath}), pero omite método(s) obligatorio(s) en methods[]: [${missing.join(', ')}].`,
              expected: `Declarar en "${exp.name}.methods[]" todos los métodos de "${ifaceName}": [${iface.requiredMembers.join(', ')}]`,
              actual: `faltan: [${missing.join(', ')}]`,
              expectedImpact:
                'Error garantizado de compilación (interfaz/contrato no implementado) y fallos en pruebas que invocan esos métodos.',
            })
          }
        }
      }
    }
  }

  // 3f. Coherencia entre tipos unión cerrados (`allowedValues[]` / literales en firma) y constantes de
  //     catálogo hermanas (`LINK_KINDS` ↔ `LinkKind`, `CARD_PRIORITIES` ↔ `CardPriority`) dentro del componente.
  {
    const normalizeCatalogStem = (rawName: string): string => {
      let s = rawName.replace(/[^A-Za-z0-9]/g, '').toLowerCase()
      s = s.replace(/(?:values|catalog|list|items)$/, '')
      if (s.endsWith('ies') && s.length > 4) {
        s = `${s.slice(0, -3)}y`
      } else if (s.endsWith('es') && s.length > 4 && /(?:ch|sh|x|z|ss)es$/.test(s)) {
        s = s.slice(0, -2)
      } else if (s.endsWith('s') && s.length > 3 && !s.endsWith('ss')) {
        s = s.slice(0, -1)
      }
      return s
    }

    const extractQuotedLiteralsFromUnion = (sig: string): string[] => {
      if (!sig.includes('|')) return []
      const matches = Array.from(sig.matchAll(/['"]([^'"\n]{1,64})['"]/g)).map((m) => m[1])
      return Array.from(new Set(matches))
    }

    const extractQuotedLiteralsFromConstArray = (sig: string): string[] => {
      const arrMatch = /\[([^\]]+)\]/.exec(sig)
      if (!arrMatch?.[1]) return []
      const matches = Array.from(arrMatch[1].matchAll(/['"]([^'"\n]{1,64})['"]/g)).map((m) => m[1])
      return Array.from(new Set(matches))
    }

    const unionCatalogsByStem = new Map<
      string,
      Array<{ name: string; filePath: string; values: string[] }>
    >()

    for (const file of spec.files) {
      if (file.kind === 'test' || file.kind === 'barrel') continue
      for (const exp of file.exports) {
        if (exp.kind !== 'type' && exp.kind !== 'enum') continue
        const vals =
          exp.allowedValues && exp.allowedValues.length >= 2
            ? Array.from(new Set(exp.allowedValues.map((v) => v.trim()).filter(Boolean)))
            : extractQuotedLiteralsFromUnion(exp.signature || '')
        if (vals.length < 2) continue
        const stem = normalizeCatalogStem(exp.name)
        if (stem.length < 4) continue
        const list = unionCatalogsByStem.get(stem) || []
        list.push({ name: exp.name, filePath: file.path, values: vals })
        unionCatalogsByStem.set(stem, list)
      }
    }

    for (const file of spec.files) {
      if (file.kind === 'test' || file.kind === 'barrel') continue
      for (const exp of file.exports) {
        if (exp.kind !== 'const') continue
        const constVals =
          exp.allowedValues && exp.allowedValues.length >= 2
            ? Array.from(new Set(exp.allowedValues.map((v) => v.trim()).filter(Boolean)))
            : extractQuotedLiteralsFromConstArray(exp.signature || '')
        if (constVals.length < 2) continue
        const stem = normalizeCatalogStem(exp.name)
        const matchingUnions = unionCatalogsByStem.get(stem)
        if (!matchingUnions || matchingUnions.length !== 1) continue
        const unionEntry = matchingUnions[0]
        const unionSet = new Set(unionEntry.values)
        const constSet = new Set(constVals)
        const extraInConst = constVals.filter((v) => !unionSet.has(v))
        const missingInConst = unionEntry.values.filter((v) => !constSet.has(v))
        if (extraInConst.length > 0 || missingInConst.length > 0) {
          pushIssue({
            code: 'INCONSISTENT_ENUM_CATALOG_CONSTANT',
            severity: 'ERROR',
            componentId: spec.componentId,
            filePath: file.path,
            symbolName: exp.name,
            message: `Contradicción de catálogo cerrado entre la constante "${exp.name}" (${file.path}) y el tipo "${unionEntry.name}" (${unionEntry.filePath}): la constante declara [${constVals.join(', ')}] pero el tipo declara [${unionEntry.values.join(', ')}].`,
            expected: `Alinear exactamente los valores literales de "${exp.name}" y "${unionEntry.name}"`,
            actual:
              [
                extraInConst.length > 0 ? `sobran en constante: [${extraInConst.join(', ')}]` : '',
                missingInConst.length > 0 ? `faltan en constante: [${missingInConst.join(', ')}]` : '',
              ]
                .filter(Boolean)
                .join('; '),
            expectedImpact:
              'Crea una contradicción irresoluble en Fase 2.3 (cualquier implementación contradice o bien al tipo o bien a la constante).',
          })
        }
      }
    }
  }

  // 4. Detección de ciclos intra-componente
  const intraAdj = new Map<string, string[]>()
  for (const file of spec.files) {
    const k = normKey(file.path)
    const deps = new Set<string>()
    for (const dep of file.dependsOnFiles) {
      const resolvedDep = resolveInternalSpecPath({
        rawTarget: dep,
        fromFilePath: file.path,
        fromFileKind: file.kind,
        sutPath: file.sutPath,
        projectRootDir: rootDir,
        sourceDir: ctx.sourceDir,
        lookup: fileByKey,
        isBarrel: (e) => e.kind === 'barrel',
        isTestEntry: (e) => e.kind === 'test',
      })
      if (resolvedDep) deps.add(resolvedDep.key)
    }
    for (const imp of file.imports) {
      if (imp.sourceType === 'internal_file') {
        const resolvedImp = resolveInternalSpecPath({
          rawTarget: imp.from,
          fromFilePath: file.path,
          fromFileKind: file.kind,
          sutPath: file.sutPath,
          projectRootDir: rootDir,
          sourceDir: ctx.sourceDir,
          lookup: fileByKey,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        if (resolvedImp) deps.add(resolvedImp.key)
      }
    }
    intraAdj.set(k, Array.from(deps))
  }

  for (const { cycle } of detectFileGraphCycles(intraAdj)) {
    pushIssue({
      code: 'INTRA_COMPONENT_CYCLE',
      severity: 'ERROR',
      componentId: spec.componentId,
      filePath: cycle[0],
      message: `Dependencia circular entre ficheros dentro de "${spec.componentId}": ${cycle.join(' -> ')}.`,
      expectedImpact: 'Impide el ordenamiento topológico de sub-agentes y provoca ciclos de imports en runtime.',
    })
  }

  return issues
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

/**
 * Validación Determinista Nivel 2 (0 LLM):
 * Construye el índice global de ficheros y símbolos exportados a partir de TODOS los `.spec.json`
 * (más `ComponentInterfaceDigest` de componentes `VERIFIED` en modo remediación) y verifica:
 *  - Nivel 1 en cada componente,
 *  - Cero colisiones de rutas entre componentes,
 *  - Resolución exacta de todos los imports internos (ruta + símbolo + compatibilidad typeOnly),
 *  - Alineación estricta con el DAG Fin-Inicio de Fase 1,
 *  - Ausencia de ciclos globales entre ficheros,
 *  - Preservación de contratos en modo fix (Fase 5).
 */
export function validateGlobalSpecsCoherence(params: {
  specsByComponent: Record<string, ComponentTechnicalSpec>
  fixSpecsByComponent?: Record<string, ComponentFixSpec>
  verifiedDigestsByComponent?: Record<string, ComponentInterfaceDigest>
  componentsGraph: Record<string, ComponentNode>
  declaredDependencies?: Record<string, string>
  declaredDevDependencies?: Record<string, string>
  projects?: ProjectWorkspaceSpec[]
  projectCodingRules?: Record<string, ProjectCodingRulesProfile>
}): GlobalValidationResult {
  const {
    specsByComponent,
    fixSpecsByComponent = {},
    verifiedDigestsByComponent = {},
    componentsGraph,
    projects = [],
    projectCodingRules = {},
  } = params

  const issues: DesignValidationIssue[] = []
  const contractMatrix: ContractMatrixRow[] = []
  let seq = 1
  const pushIssue = (partial: Omit<DesignValidationIssue, 'id'>): void => {
    issues.push({
      id: `L2-${seq++}`,
      ...partial,
    })
  }

  // 1. Ejecutar Nivel 1 sobre cada especificación activa
  for (const [compId, spec] of Object.entries(specsByComponent)) {
    const comp = componentsGraph[compId]
    const ownerProject =
      projects.find((p) => p.projectId === (comp?.projectId || spec.projectId)) ||
      projects.find((p) => p.componentIds?.includes(compId))
    const codingRules =
      (ownerProject?.projectId ? projectCodingRules[ownerProject.projectId] : undefined) ||
      (comp?.projectId ? projectCodingRules[comp.projectId] : undefined) ||
      ownerProject?.codingRules

    const l1Issues = validateComponentSpecLevel1(spec, {
      projectRootDir: comp?.projectRootDir || ownerProject?.rootDir || spec.projectRootDir,
      sourceDir: ownerProject?.sourceDirectory,
      testDir: ownerProject?.testDirectory,
      codingRules,
      expectedPhase1Features: comp?.functionalities,
    })
    issues.push(...l1Issues)
  }

  // 2. Índice global de ficheros y símbolos exportados
  interface GlobalExportEntry {
    name: string
    kind?: SpecExportKind
    signature?: string
    isMarker?: boolean
    fields?: Array<{ name: string; type: string; required?: boolean }>
    methods?: Array<{ name: string; returnType: string }>
    fromVerifiedDigest?: boolean
  }
  interface GlobalFileEntry {
    componentId: string
    projectId?: string
    projectRootDir?: string
    path: string
    kind?: SpecFileKind
    exportsByName: Map<string, GlobalExportEntry>
    fromVerifiedDigest: boolean
  }
  const globalIndex = new Map<string, GlobalFileEntry>()

  // 2a. Indexar componentes VERIFIED desde ComponentInterfaceDigest (solo si no están en specsByComponent)
  for (const [compId, digest] of Object.entries(verifiedDigestsByComponent)) {
    if (specsByComponent[compId]) continue
    const compNode = componentsGraph[compId]
    for (const df of digest.files || []) {
      const k = normKey(df.path)
      if (!k) continue
      const exportsByName = new Map<string, GlobalExportEntry>()
      for (const sym of df.exports || []) {
        exportsByName.set(sym, { name: sym, fromVerifiedDigest: true })
      }
      globalIndex.set(k, {
        componentId: compId,
        projectId: compNode?.projectId,
        projectRootDir: normalizePosixDir(compNode?.projectRootDir),
        path: normalizePosixDir(df.path),
        exportsByName,
        fromVerifiedDigest: true,
      })
    }
  }

  // 2b. Indexar todos los specs activos y detectar colisiones entre componentes
  for (const [compId, spec] of Object.entries(specsByComponent)) {
    const compNode = componentsGraph[compId]
    const ownerProject =
      projects.find((p) => p.projectId === (compNode?.projectId || spec.projectId)) ||
      projects.find((p) => p.componentIds?.includes(compId))
    const resolvedProjectId = compNode?.projectId || ownerProject?.projectId || spec.projectId
    const resolvedProjectRoot = normalizePosixDir(
      compNode?.projectRootDir || ownerProject?.rootDir || spec.projectRootDir,
    )
    for (const file of spec.files) {
      const k = normKey(file.path)
      const existing = globalIndex.get(k)
      if (existing && existing.componentId !== compId) {
        pushIssue({
          code: 'DUPLICATE_FILE_PATH_ACROSS_COMPONENTS',
          severity: 'ERROR',
          componentId: compId,
          targetComponentId: existing.componentId,
          filePath: file.path,
          message: `Colisión de fichero: "${file.path}" está declarado tanto en "${existing.componentId}" como en "${compId}".`,
          expectedImpact: 'Dos componentes sobrescribirían el mismo archivo en Fase 2.3.',
        })
        continue
      }
      const exportsByName = new Map<string, GlobalExportEntry>()
      for (const exp of file.exports) {
        exportsByName.set(exp.name, {
          name: exp.name,
          kind: exp.kind,
          signature: exp.signature,
          isMarker: exp.isMarker,
          fields: exp.fields,
          methods: exp.methods,
          fromVerifiedDigest: false,
        })
      }
      globalIndex.set(k, {
        componentId: compId,
        projectId: resolvedProjectId,
        projectRootDir: resolvedProjectRoot,
        path: normalizePosixDir(file.path),
        kind: file.kind,
        exportsByName,
        fromVerifiedDigest: false,
      })
    }
  }

  const dagAncestors = buildTransitiveDagAncestors(componentsGraph)
  const globalAdj = new Map<string, string[]>()

  const hasIssueAlready = (code: DesignValidationIssue['code'], compId: string, filePath?: string, sym?: string) =>
    issues.some(
      (i) =>
        i.code === code &&
        i.componentId === compId &&
        (filePath === undefined || i.filePath === filePath) &&
        (sym === undefined || i.symbolName === sym),
    )

  // 3. Validar cada import interno, externo, dependsOnFiles y alineación DAG
  for (const [compId, spec] of Object.entries(specsByComponent)) {
    const comp = componentsGraph[compId]
    const ownerProject =
      projects.find((p) => p.projectId === (comp?.projectId || spec.projectId)) ||
      projects.find((p) => p.componentIds?.includes(compId))
    const codingRules =
      (ownerProject?.projectId ? projectCodingRules[ownerProject.projectId] : undefined) ||
      (comp?.projectId ? projectCodingRules[comp.projectId] : undefined) ||
      ownerProject?.codingRules
    const specProjectId = comp?.projectId || ownerProject?.projectId || spec.projectId
    const specRootDir = normalizePosixDir(comp?.projectRootDir || ownerProject?.rootDir || spec.projectRootDir)
    const specSourceDir = ownerProject?.sourceDirectory
    const allowedAncestors = dagAncestors.get(compId) || new Set<string>()
    const specDependsOnSet = new Set((spec.dependsOnComponents || []).map((d) => d.trim()).filter(Boolean))
    const specExternalPkgs = new Set(spec.externalDependencies.map((d) => d.packageName.toLowerCase()))
    // Decisión 1: allowedExternalPackages estrictamente desde Fase 1.5 (manifiesto real instalado)
    const phase15AllowedPkgsRaw =
      codingRules?.allowedExternalPackages ?? ownerProject?.allowedExternalPackages
    const enforcePhase15ExternalPkgs = Array.isArray(phase15AllowedPkgsRaw)
    const phase15AllowedPkgsSet = new Set(
      (phase15AllowedPkgsRaw || []).map((p) => p.trim().toLowerCase()).filter(Boolean),
    )
    const enforceTypeOnlyCheck = codingRules?.requiresExplicitTypeOnlyImports !== false

    for (const file of spec.files) {
      const fileKey = normKey(file.path)
      const adjTargets = new Set<string>()
      const resolvedDependsOnKeys = new Set<string>()
      const importedGlobalTargets: GlobalFileEntry[] = []

      // 3a. dependsOnFiles
      for (const depFile of file.dependsOnFiles) {
        const resolvedDep = resolveInternalSpecPath({
          rawTarget: depFile,
          fromFilePath: file.path,
          fromFileKind: file.kind,
          sutPath: file.sutPath,
          projectRootDir: specRootDir,
          sourceDir: specSourceDir,
          lookup: globalIndex,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        if (!resolvedDep) {
          pushIssue({
            code: 'MISSING_DEPENDENCY_FILE',
            severity: 'ERROR',
            componentId: compId,
            filePath: file.path,
            message: `"${file.path}" declara dependsOnFiles "${depFile}", pero ese fichero no existe en ninguna especificación del proyecto.`,
            expected: 'Ruta exacta declarada en files[] de este componente o de una dependencia DAG',
            actual: depFile,
            expectedImpact: 'El planificador de sub-agentes no podrá resolver la dependencia ni inyectar su contrato.',
          })
          continue
        }
        const target = resolvedDep.entry
        resolvedDependsOnKeys.add(resolvedDep.key)
        adjTargets.add(resolvedDep.key)
        if (target.componentId !== compId && !allowedAncestors.has(target.componentId)) {
          pushIssue({
            code: 'DAG_DEPENDENCY_VIOLATION',
            severity: 'ERROR',
            componentId: compId,
            targetComponentId: target.componentId,
            filePath: file.path,
            message: `"${file.path}" (${compId}) depende de "${target.path}" (${target.componentId}), pero "${target.componentId}" no es una dependencia declarada en el DAG de "${compId}".`,
            expected: `Dependencia declarada en DAG: [${Array.from(allowedAncestors).join(', ') || 'ninguna'}]`,
            actual: target.componentId,
            expectedImpact: 'Rompe el orden Fin-Inicio del DAG y provocará fallos en compilación/construcción.',
          })
        }
      }

      // 3b. imports
      const barrelReachableExports = new Set<string>()
      for (const imp of file.imports) {
        // Matiz 1: stdlib y builtin están exentos de allowedExternalPackages
        if (imp.sourceType === 'stdlib' || imp.sourceType === 'builtin') continue

        if (imp.sourceType === 'external_package') {
          if (!matchesAllowedPackage(imp.from, specExternalPkgs)) {
            pushIssue({
              code: 'UNDECLARED_EXTERNAL_DEPENDENCY',
              severity: 'ERROR',
              componentId: compId,
              filePath: file.path,
              message: `"${file.path}" importa el paquete externo "${imp.from}" sin declararlo en externalDependencies[] del componente.`,
              expected: `Declarar "${imp.from}" en externalDependencies[] (si está permitido en Fase 1.5)`,
              actual: imp.from,
              expectedImpact: 'Inconsistencia de contrato externo que deriva en paquetes no gestionados.',
            })
          }
          if (enforcePhase15ExternalPkgs && !matchesAllowedPackage(imp.from, phase15AllowedPkgsSet)) {
            pushIssue({
              code: 'DISALLOWED_EXTERNAL_PACKAGE',
              severity: 'ERROR',
              componentId: compId,
              filePath: file.path,
              message: `"${file.path}" importa el paquete externo "${imp.from}", que NO figura en allowedExternalPackages de Fase 1.5 [${Array.from(phase15AllowedPkgsSet).join(', ') || 'ninguno'}].`,
              expected:
                phase15AllowedPkgsSet.size > 0
                  ? `Uno de: [${Array.from(phase15AllowedPkgsSet).join(', ')}] (o usar sourceType="stdlib" si es biblioteca estándar)`
                  : 'Ningún paquete de terceros permitido; usar solo ficheros internos o stdlib',
              actual: imp.from,
              expectedImpact: 'Error garantizado de paquete no instalado (ModuleNotFoundError / TS2307 / Cargo/Go/NuGet missing package).',
            })
          }
          continue
        }

        // sourceType === 'internal_file'
        const resolvedImport = resolveInternalSpecPath({
          rawTarget: imp.from,
          fromFilePath: file.path,
          fromFileKind: file.kind,
          sutPath: file.sutPath,
          projectRootDir: specRootDir,
          sourceDir: specSourceDir,
          lookup: globalIndex,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        if (!resolvedImport) {
          pushIssue({
            code: 'MISSING_INTERNAL_IMPORT_FILE',
            severity: 'ERROR',
            componentId: compId,
            targetComponentId: imp.ownerComponentId,
            filePath: file.path,
            message: `"${file.path}" (${compId}) importa desde "${imp.from}", pero ese fichero no existe en ninguna especificación ni componente VERIFIED.`,
            expected: 'Ruta exacta de un fichero declarado en files[]',
            actual: imp.from,
            expectedImpact: 'Error garantizado de módulo no encontrado (TS2307 / ModuleNotFoundError) en Fase 3.',
          })
          contractMatrix.push({
            consumerComponentId: compId,
            consumerFilePath: file.path,
            providerComponentId: imp.ownerComponentId || 'UNKNOWN',
            providerFilePath: imp.from,
            symbols: imp.symbols.map((s) => s.name),
            status: 'BROKEN',
          })
          continue
        }

        const targetKey = resolvedImport.key
        const target = resolvedImport.entry
        adjTargets.add(targetKey)
        importedGlobalTargets.push(target)

        let rowBroken = false

        // B.1: Coherencia de ownerComponentId cuando está declarado
        if (imp.ownerComponentId && imp.ownerComponentId.trim() !== target.componentId) {
          rowBroken = true
          pushIssue({
            code: 'MISMATCHED_IMPORT_OWNER_COMPONENT',
            severity: 'ERROR',
            componentId: compId,
            targetComponentId: target.componentId,
            filePath: file.path,
            message: `"${file.path}" declara ownerComponentId="${imp.ownerComponentId}" para "${target.path}", pero su propietario real es "${target.componentId}".`,
            expected: target.componentId,
            actual: imp.ownerComponentId,
            expectedImpact: 'Rompe la trazabilidad de dependencias entre componentes y el desbloqueo del DAG.',
          })
        }

        // B.2: Coherencia `imports` internos <-> `dependsOnFiles` en el índice global
        if (
          !resolvedDependsOnKeys.has(targetKey) &&
          !hasIssueAlready('IMPORT_MISSING_FROM_DEPENDS_ON_FILES', compId, file.path)
        ) {
          rowBroken = true
          pushIssue({
            code: 'IMPORT_MISSING_FROM_DEPENDS_ON_FILES',
            severity: 'ERROR',
            componentId: compId,
            targetComponentId: target.componentId,
            filePath: file.path,
            message: `"${file.path}" importa el fichero interno "${target.path}", pero no lo incluye en dependsOnFiles[].`,
            expected: `Incluir "${target.path}" en dependsOnFiles[]`,
            actual: `[${file.dependsOnFiles.join(', ')}]`,
            expectedImpact: 'El planificador de sub-agentes podría ejecutar el fichero sin esperar a su proveedor.',
          })
        }

        // B.6 (Aclaración 1 + Matiz 2): bloquear `internal_file` cruzando proyectos distintos
        const crossesDistinctProjectId =
          Boolean(specProjectId && target.projectId) &&
          specProjectId !== 'default' &&
          target.projectId !== 'default' &&
          specProjectId !== target.projectId
        const crossesDistinctRoot =
          Boolean(specRootDir && target.projectRootDir) &&
          specRootDir.toLowerCase() !== target.projectRootDir!.toLowerCase()
        if (crossesDistinctProjectId || crossesDistinctRoot) {
          rowBroken = true
          pushIssue({
            code: 'CROSS_PROJECT_INTERNAL_IMPORT',
            severity: 'ERROR',
            componentId: compId,
            targetComponentId: target.componentId,
            filePath: file.path,
            message: `"${file.path}" (proyecto "${specProjectId || specRootDir}") importa con sourceType="internal_file" el fichero "${target.path}" de otro proyecto ("${target.projectId || target.projectRootDir}"). Las relaciones entre proyectos deben ir por contrato/API, no por importación de ficheros internos.`,
            expected: `Import interno dentro del mismo proyecto ("${specProjectId || specRootDir}")`,
            actual: target.projectId || target.projectRootDir,
            expectedImpact: 'Acoplamiento ilegal entre proyectos separados que rompe compilación y despliegue independiente.',
          })
        }

        if (target.componentId !== compId && !allowedAncestors.has(target.componentId)) {
          rowBroken = true
          pushIssue({
            code: 'DAG_DEPENDENCY_VIOLATION',
            severity: 'ERROR',
            componentId: compId,
            targetComponentId: target.componentId,
            filePath: file.path,
            message: `"${file.path}" (${compId}) importa desde "${target.path}" perteneciente a "${target.componentId}", que no está en dependsOn de "${compId}".`,
            expected: `Dependencias permitidas en DAG: [${Array.from(allowedAncestors).join(', ') || 'ninguna'}]`,
            actual: target.componentId,
            expectedImpact: 'Inversión de dependencias respecto a la arquitectura de Fase 1.',
          })
        }

        // Matiz 2: todo componente externo usado en `imports` debe figurar en `spec.dependsOnComponents`
        if (target.componentId !== compId && !specDependsOnSet.has(target.componentId)) {
          rowBroken = true
          pushIssue({
            code: 'MISSING_COMPONENT_IN_DEPENDS_ON',
            severity: 'ERROR',
            componentId: compId,
            targetComponentId: target.componentId,
            filePath: file.path,
            message: `"${file.path}" (${compId}) importa desde "${target.path}" (${target.componentId}), pero "${target.componentId}" no figura en dependsOnComponents[] de "${compId}".`,
            expected: `Incluir "${target.componentId}" en dependsOnComponents[]`,
            actual: `[${spec.dependsOnComponents.join(', ')}]`,
            expectedImpact: 'Desconexión del grafo de dependencias del contrato JSON respecto a sus imports reales.',
          })
        }

        for (const sym of imp.symbols) {
          // Soporte para imports/re-exports wildcard o namespace (`export * from '...'` / `import * as ns`)
          if (sym.name === '*') {
            if (target.exportsByName.size === 0 && !target.fromVerifiedDigest) {
              rowBroken = true
              if (!hasIssueAlready('MISSING_EXPORTED_SYMBOL', compId, file.path, sym.name)) {
                pushIssue({
                  code: 'MISSING_EXPORTED_SYMBOL',
                  severity: 'ERROR',
                  componentId: compId,
                  targetComponentId: target.componentId,
                  filePath: file.path,
                  symbolName: sym.name,
                  message: `"${file.path}" (${compId}) importa "*" desde "${target.path}" (${target.componentId}), pero dicho fichero no declara ningún símbolo exportado.`,
                  expected: 'Al menos un símbolo exportado en el módulo destino',
                  actual: '*',
                  expectedImpact: 'Re-exportación o namespace vacío sin símbolos disponibles.',
                })
              }
            } else {
              for (const expName of target.exportsByName.keys()) {
                barrelReachableExports.add(expName)
              }
            }
            continue
          }

          barrelReachableExports.add(sym.alias || sym.name)
          barrelReachableExports.add(sym.name)

          const exported = target.exportsByName.get(sym.name)
          if (!exported) {
            rowBroken = true
            if (!hasIssueAlready('MISSING_EXPORTED_SYMBOL', compId, file.path, sym.name)) {
              const available = Array.from(target.exportsByName.keys())
              const preview = formatAvailableExportsPreview(available, sym.name)
              pushIssue({
                code: 'MISSING_EXPORTED_SYMBOL',
                severity: 'ERROR',
                componentId: compId,
                targetComponentId: target.componentId,
                filePath: file.path,
                symbolName: sym.name,
                message: `"${file.path}" (${compId}) importa el símbolo "${sym.name}" desde "${target.path}" (${target.componentId}), pero no existe en sus exports [${preview}].`,
                expected: `Uno de: [${preview}]`,
                actual: sym.name,
                expectedImpact: 'Error garantizado de símbolo no exportado (TS2305 / ImportError) en compilación.',
              })
            }
          } else if (enforceTypeOnlyCheck && !sym.typeOnly && isPureTypeKind(exported.kind)) {
            rowBroken = true
            if (!hasIssueAlready('INCOMPATIBLE_TYPE_ONLY_IMPORT', compId, file.path, sym.name)) {
              pushIssue({
                code: 'INCOMPATIBLE_TYPE_ONLY_IMPORT',
                severity: 'ERROR',
                componentId: compId,
                targetComponentId: target.componentId,
                filePath: file.path,
                symbolName: sym.name,
                message: `"${file.path}" importa "${sym.name}" con typeOnly=false, pero en "${target.path}" está declarado como "${exported.kind}" (solo tipo).`,
                expected: 'typeOnly: true',
                actual: 'typeOnly: false',
                expectedImpact: 'Fallo de compilación bajo verbatimModuleSyntax / isolatedModules.',
              })
            }
          }
        }

        if (target.componentId !== compId) {
          contractMatrix.push({
            consumerComponentId: compId,
            consumerFilePath: file.path,
            providerComponentId: target.componentId,
            providerFilePath: target.path,
            symbols: imp.symbols.map((s) => s.name),
            status: rowBroken ? 'BROKEN' : 'VALID',
          })
        }
      }

      // B.3 (L2): validar re-exports de barrel incluyendo wildcards `*` resueltos globalmente
      if (file.kind === 'barrel' && file.imports.length > 0 && file.exports.length > 0) {
        for (const exp of file.exports) {
          if (
            !barrelReachableExports.has(exp.name) &&
            !hasIssueAlready('BARREL_EXPORT_NOT_IMPORTED', compId, file.path, exp.name)
          ) {
            pushIssue({
              code: 'BARREL_EXPORT_NOT_IMPORTED',
              severity: 'ERROR',
              componentId: compId,
              filePath: file.path,
              symbolName: exp.name,
              message: `El barrel "${file.path}" exporta "${exp.name}", pero ningún módulo importado expone ese símbolo.`,
              expected: `Símbolo alcanzable desde imports[]: [${Array.from(barrelReachableExports).join(', ') || 'ninguno'}]`,
              actual: exp.name,
              expectedImpact: 'Re-exportación rota en el punto de entrada del paquete/módulo.',
            })
          }
        }
      }

      // B.3 + Matiz 4 (L2): validar testCases[].targetSymbol contra todos los ficheros importados en el índice global
      if (file.kind === 'test' && file.testCases && file.testCases.length > 0 && importedGlobalTargets.length > 0) {
        const allImportedExports: GlobalExportEntry[] = importedGlobalTargets.flatMap((t) =>
          Array.from(t.exportsByName.values()),
        )
        const allComponentExports = spec.files.flatMap((f) => f.exports)
        const availableNames = Array.from(new Set(allImportedExports.map((e) => e.name)))
        for (const tc of file.testCases) {
          if (
            !matchesExportTargetSymbol(tc.targetSymbol, allImportedExports, allComponentExports) &&
            !hasIssueAlready('TEST_TARGET_SYMBOL_NOT_EXPORTED', compId, file.path, tc.targetSymbol)
          ) {
            const preview = formatAvailableExportsPreview(availableNames, tc.targetSymbol)
            pushIssue({
              code: 'TEST_TARGET_SYMBOL_NOT_EXPORTED',
              severity: 'ERROR',
              componentId: compId,
              filePath: file.path,
              symbolName: tc.targetSymbol,
              message: `El caso de prueba "${tc.id}" en "${file.path}" apunta al símbolo "${tc.targetSymbol}", pero los ficheros importados solo exportan [${preview}].`,
              expected: preview !== 'ninguno' ? preview : 'Símbolo exportado por un fichero importado',
              actual: tc.targetSymbol,
              expectedImpact: 'Error de compilación/importación en pruebas unitarias.',
            })
          }
        }
      }

      globalAdj.set(fileKey, Array.from(adjTargets))
    }
  }

  // 3b. Validación global de códigos de error cerrados en componentes con dependencias (cubre también errores de proveedores)
  for (const [compId, spec] of Object.entries(specsByComponent)) {
    const scopeSpecs: ComponentTechnicalSpec[] = [spec]
    for (const depCompId of dagAncestors.get(compId) || new Set<string>()) {
      const depSpec = specsByComponent[depCompId]
      if (depSpec) scopeSpecs.push(depSpec)
    }
    const scopedCatalog = collectClosedErrorCodeCatalog(scopeSpecs)
    if (scopedCatalog.codes.size < 2) continue
    const allowedPreview = Array.from(scopedCatalog.codes).join(', ')

    for (const file of spec.files) {
      if (file.kind === 'source' || file.kind === 'entrypoint' || file.kind === 'types') {
        for (const exp of file.exports) {
          const checkFailureModesList = (
            ownerLabel: string,
            fms: Array<{ condition: string; mechanism: string; errorTypeOrCode: string }> | undefined,
          ) => {
            for (const fm of fms || []) {
              const refs = extractReferencedErrorCodes(
                fm.errorTypeOrCode,
                scopedCatalog.knownNonErrorIdentifiers,
              )
              for (const codeRef of refs) {
                if (
                  !scopedCatalog.codes.has(codeRef) &&
                  !hasIssueAlready('UNDECLARED_ERROR_CODE', compId, file.path, `${ownerLabel}:${codeRef}`)
                ) {
                  pushIssue({
                    code: 'UNDECLARED_ERROR_CODE',
                    severity: 'ERROR',
                    componentId: compId,
                    filePath: file.path,
                    symbolName: `${ownerLabel}:${codeRef}`,
                    message: `"${ownerLabel}" en "${file.path}" (${compId}) declara failureMode con código "${codeRef}", pero no existe en el catálogo cerrado de errores disponible (${scopedCatalog.sourceSymbols.join(', ')}: [${allowedPreview}]).`,
                    expected: `Uno de: [${allowedPreview}]`,
                    actual: codeRef,
                    expectedImpact:
                      'Contradicción contractual que provoca errores de compilación o casts inseguros en Fase 2.3.',
                  })
                }
              }
            }
          }
          if (exp.functionBehavior) {
            checkFailureModesList(exp.name, exp.functionBehavior.failureModes)
          }
          for (const m of exp.methods || []) {
            checkFailureModesList(`${exp.name}.${m.name}`, m.failureModes)
          }
        }
      } else if (file.kind === 'test') {
        for (const tc of file.testCases || []) {
          if (tc.category !== 'error') continue
          const refs = extractReferencedErrorCodes(
            tc.expectedOutcome,
            scopedCatalog.knownNonErrorIdentifiers,
          )
          for (const codeRef of refs) {
            if (
              !scopedCatalog.codes.has(codeRef) &&
              !hasIssueAlready('UNDECLARED_ERROR_CODE', compId, file.path, `${tc.id}:${codeRef}`)
            ) {
              pushIssue({
                code: 'UNDECLARED_ERROR_CODE',
                severity: 'ERROR',
                componentId: compId,
                filePath: file.path,
                symbolName: `${tc.id}:${codeRef}`,
                message: `El caso de prueba "${tc.id}" en "${file.path}" (${compId}) espera el código de error "${codeRef}", pero no existe en el catálogo cerrado de errores disponible (${scopedCatalog.sourceSymbols.join(', ')}: [${allowedPreview}]).`,
                expected: `Uno de: [${allowedPreview}]`,
                actual: codeRef,
                expectedImpact:
                  'Las pruebas unitarias esperarán un código de error inexistente respecto al contrato real.',
              })
            }
          }
        }
      }
    }
  }

  // 4. Detección de ciclos globales entre ficheros
  for (const { cycle } of detectFileGraphCycles(globalAdj)) {
    const firstEntry = globalIndex.get(cycle[0])
    pushIssue({
      code: 'GLOBAL_FILE_DEPENDENCY_CYCLE',
      severity: 'ERROR',
      componentId: firstEntry?.componentId || 'GLOBAL',
      filePath: firstEntry?.path || cycle[0],
      message: `Ciclo global de dependencias entre ficheros: ${cycle.map((k) => globalIndex.get(k)?.path || k).join(' -> ')}.`,
      expectedImpact: 'Rompe la construcción determinista en orden topológico y genera ciclos de módulos.',
    })
  }

  // 5. Validar preservación de contratos en fixSpecs (Fase 5)
  for (const [compId, rawFixSpec] of Object.entries(fixSpecsByComponent)) {
    const activeSpec = specsByComponent[compId]
    if (!activeSpec) continue
    const { fixSpec } = sanitizeAndEnrichFixSpecPreservedContracts({
      fixSpec: rawFixSpec,
      baseSpec: activeSpec,
      allSpecsByComponent: specsByComponent,
      preserveExistingNonGhostEntries: true,
    })
    const patchedSpec = applyFixSpecPatchesToComponentSpec(activeSpec, fixSpec)
    const patchedFilesByKey = new Map<string, SpecFileContract>()
    for (const f of patchedSpec.files) {
      patchedFilesByKey.set(normKey(f.path), f)
    }

    for (const preserved of fixSpec.preservedContracts || []) {
      if (!VALID_CONTRACT_SYMBOL_RE.test(preserved.symbolName.trim())) continue
      const resolvedPatched = resolveInternalSpecPath({
        rawTarget: preserved.filePath,
        projectRootDir: activeSpec.projectRootDir,
        lookup: patchedFilesByKey,
        isBarrel: (e) => e.kind === 'barrel',
      })
      const target = resolvedPatched?.entry
      const exp = target?.exports.find((e) => e.name === preserved.symbolName)
      const kindMismatch =
        Boolean(exp && preserved.kind && exp.kind && !areCompatiblePreservedKinds(preserved.kind, exp.kind))
      if (!exp || kindMismatch) {
        pushIssue({
          code: 'FIX_BROKEN_PRESERVED_CONTRACT',
          severity: 'ERROR',
          componentId: compId,
          filePath: preserved.filePath,
          symbolName: preserved.symbolName,
          message: `La remediación de "${compId}" rompió el contrato preservado "${preserved.symbolName}" en "${preserved.filePath}".`,
          expected: `${preserved.symbolName}${preserved.kind ? ` (${preserved.kind})` : ''}`,
          actual: exp ? `${exp.name} (${exp.kind || 'unknown'})` : 'eliminado',
          expectedImpact: 'Rompe componentes VERIFIED consumidores en Fase 3.',
        })
      }
    }
  }

  // 5b. Validar implementación completa de contratos (implementsContracts[]) entre componentes del DAG
  {
    const globalInterfacesByName = new Map<
      string,
      { componentId: string; filePath: string; requiredMembers: string[] }
    >()
    for (const [cid, sp] of Object.entries(specsByComponent)) {
      const localMap = collectInterfaceRequiredMembers(sp.files)
      for (const [ifaceName, info] of localMap.entries()) {
        if (!globalInterfacesByName.has(ifaceName)) {
          globalInterfacesByName.set(ifaceName, {
            componentId: cid,
            filePath: info.filePath,
            requiredMembers: info.requiredMembers,
          })
        }
      }
    }

    for (const [compId, sp] of Object.entries(specsByComponent)) {
      for (const file of sp.files) {
        if (file.kind === 'test' || file.kind === 'barrel') continue
        for (const exp of file.exports) {
          if (exp.kind !== 'class' && exp.kind !== 'struct' && exp.kind !== 'record') continue
          const contracts = extractImplementedContractsForExport(exp)
          if (contracts.length === 0) continue
          const implementedMembers = new Set<string>([
            ...(exp.methods || []).map((m) => m.name.trim()),
            ...(exp.fields || []).map((f) => f.name.trim()),
          ])
          for (const ifaceName of contracts) {
            const iface = globalInterfacesByName.get(ifaceName)
            if (!iface || iface.componentId === compId) continue
            const missing = iface.requiredMembers.filter((m) => !implementedMembers.has(m))
            if (
              missing.length > 0 &&
              !hasIssueAlready('INCOMPLETE_INTERFACE_IMPLEMENTATION', compId, file.path, exp.name)
            ) {
              pushIssue({
                code: 'INCOMPLETE_INTERFACE_IMPLEMENTATION',
                severity: 'ERROR',
                componentId: compId,
                targetComponentId: iface.componentId,
                filePath: file.path,
                symbolName: exp.name,
                message: `La implementación "${exp.name}" en "${file.path}" (${compId}) declara implementar "${ifaceName}" de "${iface.componentId}" (${iface.filePath}), pero omite método(s) obligatorio(s): [${missing.join(', ')}].`,
                expected: `Declarar en "${exp.name}.methods[]" todos los métodos de "${ifaceName}": [${iface.requiredMembers.join(', ')}]`,
                actual: `faltan: [${missing.join(', ')}]`,
                expectedImpact:
                  'Error de compilación o contrato incompleto entre componentes del DAG.',
              })
            }
          }
        }
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === 'ERROR').length
  const warningCount = issues.filter((i) => i.severity === 'WARNING').length

  return {
    ok: errorCount === 0,
    errorCount,
    warningCount,
    issues,
    contractMatrix,
  }
}

/**
 * Ordena determinísticamente los ficheros de un componente en orden topológico:
 * primero types/barrel/source respetando `dependsOnFiles` e `imports` internos,
 * y finalmente sus ficheros `test` emparejados.
 */
export function topologicalSortSpecFiles(files: SpecFileContract[]): SpecFileContract[] {
  const byKey = new Map<string, SpecFileContract>()
  for (const f of files) {
    byKey.set(normKey(f.path), f)
  }

  const nonTests = files.filter((f) => f.kind !== 'test')
  const tests = files.filter((f) => f.kind === 'test')

  const ordered: SpecFileContract[] = []
  const visited = new Set<string>()
  const visiting = new Set<string>()

  const visit = (f: SpecFileContract): void => {
    const k = normKey(f.path)
    if (visited.has(k) || visiting.has(k)) return
    visiting.add(k)

    const depKeys = new Set<string>()
    for (const dep of f.dependsOnFiles) {
      const resolved = resolveInternalSpecPath({
        rawTarget: dep,
        fromFilePath: f.path,
        fromFileKind: f.kind,
        sutPath: f.sutPath,
        lookup: byKey,
        isBarrel: (e) => e.kind === 'barrel',
        isTestEntry: (e) => e.kind === 'test',
      })
      if (resolved) depKeys.add(resolved.key)
    }
    for (const imp of f.imports) {
      if (imp.sourceType !== 'internal_file') continue
      const resolved = resolveInternalSpecPath({
        rawTarget: imp.from,
        fromFilePath: f.path,
        fromFileKind: f.kind,
        sutPath: f.sutPath,
        lookup: byKey,
        isBarrel: (e) => e.kind === 'barrel',
        isTestEntry: (e) => e.kind === 'test',
      })
      if (resolved) depKeys.add(resolved.key)
    }
    for (const dk of depKeys) {
      const depFile = byKey.get(dk)
      if (depFile && depFile.kind !== 'test') {
        visit(depFile)
      }
    }

    visiting.delete(k)
    visited.add(k)
    ordered.push(f)
  }

  for (const f of nonTests) visit(f)
  for (const t of tests) ordered.push(t)
  return ordered
}

/**
 * Compila determinísticamente (0 LLM) un `PartialFileSpecJson` y un `SubagentFileTaskInput`
 * para un fichero concreto a partir de `<compId>.spec.json`, inyectando las firmas exactas
 * de todos los símbolos importados desde el resto de especificaciones JSON o digests.
 */
const VALID_CONTRACT_SYMBOL_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/

const STRUCTURAL_TYPE_EXPORT_KINDS = new Set<SpecExportKind>([
  'type',
  'interface',
  'record',
  'struct',
])

function areCompatiblePreservedKinds(
  expectedKind: SpecExportKind,
  actualKind: SpecExportKind,
): boolean {
  if (expectedKind === actualKind) return true
  return (
    STRUCTURAL_TYPE_EXPORT_KINDS.has(expectedKind) &&
    STRUCTURAL_TYPE_EXPORT_KINDS.has(actualKind)
  )
}

export interface SanitizedFixSpecResult {
  fixSpec: ComponentFixSpec
  sanitizationNotes: string[]
}

/**
 * Sanea y enriquece determinísticamente (0 LLM, 100 % agnóstico a tecnología)
 * `ComponentFixSpec.preservedContracts[]` frente al `.spec.json` base y a los consumidores reales
 * del grafo:
 * - Descarta entradas en prosa (no-identificadores, ej. `"barrel ..."`) y rutas fantasma inexistentes
 *   que no son consumidas por ningún otro componente.
 * - Normaliza `filePath` y `kind` al contrato real de `baseSpec` (evitando falsos positivos `interface` vs `type`).
 * - Añade automáticamente los exports reales de `baseSpec` que son importados por otros componentes
 *   del grafo para garantizar la protección determinista de contratos consumidos.
 */
export function sanitizeAndEnrichFixSpecPreservedContracts(params: {
  fixSpec: ComponentFixSpec
  baseSpec?: ComponentTechnicalSpec | null
  allSpecsByComponent?: Record<string, ComponentTechnicalSpec>
  /**
   * Cuando es `true` (en Fase 2.2), conserva entradas con identificador válido sobre ficheros reales
   * que figuren como consumidos por otros componentes o que ya existan en `baseSpec`, para detectar
   * eliminaciones reales de símbolos preservados.
   */
  preserveExistingNonGhostEntries?: boolean
}): SanitizedFixSpecResult {
  const { fixSpec, baseSpec, allSpecsByComponent, preserveExistingNonGhostEntries = false } = params
  if (!baseSpec || baseSpec.files.length === 0) {
    return { fixSpec, sanitizationNotes: [] }
  }

  const sanitizationNotes: string[] = []
  const baseFilesByKey = new Map<string, SpecFileContract>()
  const symbolLocations = new Map<
    string,
    Array<{ filePath: string; kind: SpecExportKind; isBarrel: boolean }>
  >()

  for (const f of baseSpec.files) {
    baseFilesByKey.set(normKey(f.path), f)
    if (f.kind === 'test') continue
    for (const exp of f.exports) {
      const list = symbolLocations.get(exp.name) || []
      list.push({ filePath: f.path, kind: exp.kind, isBarrel: f.kind === 'barrel' })
      symbolLocations.set(exp.name, list)
    }
  }

  // Recopilar qué ficheros y símbolos de este componente son consumidos realmente por otros componentes
  const consumedByOtherComponents = new Map<string, Set<string>>() // `${normPath}::${symbol}` -> consumerCompIds
  const consumedFileKeys = new Set<string>()
  if (allSpecsByComponent) {
    for (const [otherCompId, otherSpec] of Object.entries(allSpecsByComponent)) {
      if (otherCompId === fixSpec.componentId) continue
      for (const otherFile of otherSpec.files) {
        for (const imp of otherFile.imports) {
          if (imp.sourceType !== 'internal_file') continue
          const resolved = resolveInternalSpecPath({
            rawTarget: imp.from,
            fromFilePath: otherFile.path,
            fromFileKind: otherFile.kind,
            sutPath: otherFile.sutPath,
            projectRootDir: otherSpec.projectRootDir,
            lookup: baseFilesByKey,
            isBarrel: (e) => e.kind === 'barrel',
            isTestEntry: (e) => e.kind === 'test',
          })
          if (!resolved) continue
          consumedFileKeys.add(resolved.key)
          const targetFile = resolved.entry
          for (const sym of imp.symbols) {
            if (sym.name === '*') {
              for (const exp of targetFile.exports) {
                const k = `${resolved.key}::${exp.name}`
                const set = consumedByOtherComponents.get(k) || new Set<string>()
                set.add(otherCompId)
                consumedByOtherComponents.set(k, set)
              }
            } else {
              const k = `${resolved.key}::${sym.name}`
              const set = consumedByOtherComponents.get(k) || new Set<string>()
              set.add(otherCompId)
              consumedByOtherComponents.set(k, set)
            }
          }
        }
      }
    }
  }

  const dedupMap = new Map<
    string,
    {
      filePath: string
      symbolName: string
      kind?: SpecExportKind
      consumerComponentIds: Set<string>
    }
  >()

  const upsertPreserved = (entry: {
    filePath: string
    symbolName: string
    kind?: SpecExportKind
    consumerComponentIds?: string[]
  }) => {
    const key = `${normKey(entry.filePath)}::${entry.symbolName}`
    const existing = dedupMap.get(key)
    if (existing) {
      if (!existing.kind && entry.kind) existing.kind = entry.kind
      for (const cid of entry.consumerComponentIds || []) existing.consumerComponentIds.add(cid)
      return
    }
    dedupMap.set(key, {
      filePath: entry.filePath,
      symbolName: entry.symbolName,
      ...(entry.kind ? { kind: entry.kind } : {}),
      consumerComponentIds: new Set(entry.consumerComponentIds || []),
    })
  }

  for (const preserved of fixSpec.preservedContracts || []) {
    const symName = (preserved.symbolName || '').trim()
    if (!VALID_CONTRACT_SYMBOL_RE.test(symName)) {
      sanitizationNotes.push(
        `preservedContracts: descartada entrada descriptiva no-identificador "${symName}" en "${preserved.filePath}"`,
      )
      continue
    }

    const resolvedFile = resolveInternalSpecPath({
      rawTarget: preserved.filePath,
      projectRootDir: baseSpec.projectRootDir,
      lookup: baseFilesByKey,
      isBarrel: (e) => e.kind === 'barrel',
    })

    if (resolvedFile) {
      const realExp = resolvedFile.entry.exports.find((e) => e.name === symName)
      if (realExp) {
        if (preserved.kind && preserved.kind !== realExp.kind) {
          sanitizationNotes.push(
            `preservedContracts: normalizado kind de "${symName}" en "${resolvedFile.entry.path}" (${preserved.kind} -> ${realExp.kind})`,
          )
        }
        upsertPreserved({
          filePath: resolvedFile.entry.path,
          symbolName: realExp.name,
          kind: realExp.kind,
          consumerComponentIds: preserved.consumerComponentIds,
        })
        continue
      }
      // Si el símbolo fue reubicado inequívocamente a otro fichero de baseSpec, normalizar su ruta
      const locs = symbolLocations.get(symName) || []
      const nonBarrelLocs = locs.filter((l) => !l.isBarrel)
      const uniqueLoc =
        nonBarrelLocs.length === 1
          ? nonBarrelLocs[0]
          : nonBarrelLocs.length === 0 && locs.length === 1
            ? locs[0]
            : null
      if (uniqueLoc) {
        sanitizationNotes.push(
          `preservedContracts: reubicado "${symName}" desde "${preserved.filePath}" a "${uniqueLoc.filePath}" (${uniqueLoc.kind})`,
        )
        upsertPreserved({
          filePath: uniqueLoc.filePath,
          symbolName: symName,
          kind: uniqueLoc.kind,
          consumerComponentIds: preserved.consumerComponentIds,
        })
        continue
      }

      // El fichero existe en baseSpec pero el símbolo NO existe en baseSpec:
      // solo conservar si un consumidor externo lo importa realmente (para detectar rotura real).
      const consumedKey = `${resolvedFile.key}::${symName}`
      const hasExternalConsumer =
        preserveExistingNonGhostEntries &&
        ((consumedByOtherComponents.get(consumedKey)?.size || 0) > 0 ||
          (preserved.consumerComponentIds?.length || 0) > 0)
      if (hasExternalConsumer) {
        upsertPreserved({
          filePath: resolvedFile.entry.path,
          symbolName: symName,
          kind: preserved.kind,
          consumerComponentIds: preserved.consumerComponentIds,
        })
      } else {
        sanitizationNotes.push(
          `preservedContracts: descartado símbolo inexistente en contrato base "${symName}" en "${resolvedFile.entry.path}"`,
        )
      }
      continue
    }

    // Ruta no encontrada en baseSpec: comprobar si el símbolo existe inequívocamente en baseSpec
    const locs = symbolLocations.get(symName) || []
    const nonBarrelLocs = locs.filter((l) => !l.isBarrel)
    const uniqueLoc =
      nonBarrelLocs.length === 1
        ? nonBarrelLocs[0]
        : nonBarrelLocs.length === 0 && locs.length === 1
          ? locs[0]
          : null
    if (uniqueLoc) {
      sanitizationNotes.push(
        `preservedContracts: resuelta ruta fantasma "${preserved.filePath}" -> "${uniqueLoc.filePath}" para "${symName}"`,
      )
      upsertPreserved({
        filePath: uniqueLoc.filePath,
        symbolName: symName,
        kind: uniqueLoc.kind,
        consumerComponentIds: preserved.consumerComponentIds,
      })
      continue
    }

    sanitizationNotes.push(
      `preservedContracts: descartada ruta fantasma inexistente en contrato base "${preserved.filePath}" (símbolo "${symName}")`,
    )
  }

  // Enriquecer determinísticamente con todos los símbolos de ficheros existentes en baseSpec
  // consumidos por otros componentes (incluso si el símbolo faltase en baseFile, para señalar la rotura en el proveedor)
  for (const [k, consumers] of consumedByOtherComponents.entries()) {
    const sepIdx = k.indexOf('::')
    if (sepIdx <= 0) continue
    const fileKey = k.slice(0, sepIdx)
    const symName = k.slice(sepIdx + 2)
    const baseFile = baseFilesByKey.get(fileKey)
    if (!baseFile) continue
    const realExp = baseFile.exports.find((e) => e.name === symName)
    upsertPreserved({
      filePath: baseFile.path,
      symbolName: realExp ? realExp.name : symName,
      kind: realExp?.kind,
      consumerComponentIds: Array.from(consumers),
    })
  }

  const sanitizedPreserved = Array.from(dedupMap.values()).map((e) => ({
    filePath: e.filePath,
    symbolName: e.symbolName,
    ...(e.kind ? { kind: e.kind } : {}),
    consumerComponentIds: Array.from(e.consumerComponentIds),
  }))

  return {
    fixSpec: {
      ...fixSpec,
      preservedContracts: sanitizedPreserved,
    },
    sanitizationNotes,
  }
}

/**
 * Valida determinísticamente (0 LLM, 100 % agnóstico) un `ComponentFixSpec` frente al `.spec.json`
 * base en Fase 2.1 antes de aceptarlo: rechaza rutas fantasma (`targetFiles` / `filePatches`) que no
 * existan en `baseSpec.files` (p. ej. el placeholder obsoleto `src/<ComponentId>.<ext>`) y devuelve
 * la lista exacta de rutas reales del contrato base para corrección inmediata en el mismo turno.
 */
export function validateFixSpecAgainstBaseSpec(params: {
  fixSpec: ComponentFixSpec
  baseSpec?: ComponentTechnicalSpec | null
}): { ok: boolean; errors: string[] } {
  const { fixSpec, baseSpec } = params
  if (!baseSpec || baseSpec.files.length === 0) {
    return { ok: true, errors: [] }
  }

  const baseFilesByKey = new Map<string, SpecFileContract>()
  for (const f of baseSpec.files) {
    baseFilesByKey.set(normKey(f.path), f)
  }
  const availablePathsPreview = baseSpec.files.map((f) => f.path).join(', ')
  const errors: string[] = []
  const seenInvalid = new Set<string>()

  const checkPath = (rawPath: string, fieldLabel: string) => {
    const resolved = resolveInternalSpecPath({
      rawTarget: rawPath,
      projectRootDir: baseSpec.projectRootDir,
      lookup: baseFilesByKey,
      isBarrel: (e) => e.kind === 'barrel',
      isTestEntry: (e) => e.kind === 'test',
    })
    if (!resolved) {
      const k = `${fieldLabel}::${normKey(rawPath)}`
      if (seenInvalid.has(k)) return
      seenInvalid.add(k)
      errors.push(
        `[INVALID_FIX_TARGET_FILE] ${fieldLabel} referencia la ruta "${rawPath}", que no existe en el contrato base "${fixSpec.baseSpecPath}" de "${fixSpec.componentId}". Usa únicamente rutas reales del contrato base: [${availablePathsPreview}].`,
      )
    }
  }

  for (const tf of fixSpec.targetFiles || []) {
    checkPath(tf, 'targetFiles[]')
  }
  for (const fp of fixSpec.filePatches || []) {
    checkPath(fp.filePath, 'filePatches[].filePath')
  }

  return { ok: errors.length === 0, errors }
}

function mergeSpecExportConservatively(
  existing: SpecExport,
  upd: SpecExport,
): SpecExport {
  const merged: SpecExport = {
    ...structuredClone(existing),
    ...structuredClone(upd),
  }

  // Preservar metadatos semánticos del contrato base si el parche diferencial los omitió
  if (!upd.dataRole && existing.dataRole) merged.dataRole = existing.dataRole
  if (!upd.description?.trim() && existing.description) merged.description = existing.description
  if (upd.isMarker === undefined && existing.isMarker !== undefined) merged.isMarker = existing.isMarker
  if (!upd.storageContract && existing.storageContract) {
    merged.storageContract = structuredClone(existing.storageContract)
  }
  if (!upd.stateLifecycle && existing.stateLifecycle) {
    merged.stateLifecycle = structuredClone(existing.stateLifecycle)
  }

  // Fusión conservadora de `fields[]` por nombre (nunca borrar campos existentes por omisión)
  if ((existing.fields && existing.fields.length > 0) || (upd.fields && upd.fields.length > 0)) {
    const nextFields = structuredClone(existing.fields || [])
    for (const f of upd.fields || []) {
      const fIdx = nextFields.findIndex((ef) => ef.name === f.name)
      if (fIdx >= 0) {
        nextFields[fIdx] = { ...nextFields[fIdx], ...structuredClone(f) }
      } else {
        nextFields.push(structuredClone(f))
      }
    }
    merged.fields = nextFields
  }

  // Fusión conservadora de `methods[]` por nombre (nunca amputar métodos existentes en interfaces/clases)
  if ((existing.methods && existing.methods.length > 0) || (upd.methods && upd.methods.length > 0)) {
    const nextMethods = structuredClone(existing.methods || [])
    for (const m of upd.methods || []) {
      const mIdx = nextMethods.findIndex((em) => em.name === m.name)
      if (mIdx >= 0) {
        const prevM = nextMethods[mIdx]
        nextMethods[mIdx] = {
          ...prevM,
          ...structuredClone(m),
          implementsFeatures:
            m.implementsFeatures && m.implementsFeatures.length > 0
              ? [...m.implementsFeatures]
              : prevM.implementsFeatures,
          behaviorSteps:
            m.behaviorSteps && m.behaviorSteps.length > 0 ? [...m.behaviorSteps] : prevM.behaviorSteps,
          usedDataEntities:
            m.usedDataEntities && m.usedDataEntities.length > 0
              ? structuredClone(m.usedDataEntities)
              : prevM.usedDataEntities,
          validations:
            m.validations && m.validations.length > 0 ? [...m.validations] : prevM.validations,
          failureModes:
            m.failureModes && m.failureModes.length > 0
              ? structuredClone(m.failureModes)
              : prevM.failureModes,
          sideEffects:
            m.sideEffects && m.sideEffects.length > 0 ? [...m.sideEffects] : prevM.sideEffects,
          mappingRules:
            m.mappingRules && m.mappingRules.length > 0 ? [...m.mappingRules] : prevM.mappingRules,
          collaboratorCalls:
            m.collaboratorCalls && m.collaboratorCalls.length > 0
              ? structuredClone(m.collaboratorCalls)
              : prevM.collaboratorCalls,
        }
      } else {
        nextMethods.push(structuredClone(m))
      }
    }
    merged.methods = nextMethods
  }

  // Fusión conservadora de `allowedValues[]` (unión ordenada; nunca vaciar el catálogo de códigos)
  if (
    (existing.allowedValues && existing.allowedValues.length > 0) ||
    (upd.allowedValues && upd.allowedValues.length > 0)
  ) {
    merged.allowedValues = Array.from(
      new Set([...(existing.allowedValues || []), ...(upd.allowedValues || [])]),
    )
  }

  // Fusión conservadora de `implementsContracts[]`
  if (
    (existing.implementsContracts && existing.implementsContracts.length > 0) ||
    (upd.implementsContracts && upd.implementsContracts.length > 0)
  ) {
    merged.implementsContracts = Array.from(
      new Set([...(existing.implementsContracts || []), ...(upd.implementsContracts || [])]),
    )
  }

  // Fusión conservadora de `functionBehavior`
  if (existing.functionBehavior && upd.functionBehavior) {
    const prevFb = existing.functionBehavior
    const nextFb = upd.functionBehavior
    merged.functionBehavior = {
      ...structuredClone(prevFb),
      ...structuredClone(nextFb),
      implementsFeatures:
        nextFb.implementsFeatures && nextFb.implementsFeatures.length > 0
          ? [...nextFb.implementsFeatures]
          : prevFb.implementsFeatures,
      behaviorSteps:
        nextFb.behaviorSteps && nextFb.behaviorSteps.length > 0
          ? [...nextFb.behaviorSteps]
          : prevFb.behaviorSteps,
      usedDataEntities:
        nextFb.usedDataEntities && nextFb.usedDataEntities.length > 0
          ? structuredClone(nextFb.usedDataEntities)
          : prevFb.usedDataEntities,
      validations:
        nextFb.validations && nextFb.validations.length > 0
          ? [...nextFb.validations]
          : prevFb.validations,
      failureModes:
        nextFb.failureModes && nextFb.failureModes.length > 0
          ? structuredClone(nextFb.failureModes)
          : prevFb.failureModes,
      sideEffects:
        nextFb.sideEffects && nextFb.sideEffects.length > 0
          ? [...nextFb.sideEffects]
          : prevFb.sideEffects,
      mappingRules:
        nextFb.mappingRules && nextFb.mappingRules.length > 0
          ? [...nextFb.mappingRules]
          : prevFb.mappingRules,
      collaboratorCalls:
        nextFb.collaboratorCalls && nextFb.collaboratorCalls.length > 0
          ? structuredClone(nextFb.collaboratorCalls)
          : prevFb.collaboratorCalls,
    }
  } else if (!upd.functionBehavior && existing.functionBehavior) {
    merged.functionBehavior = structuredClone(existing.functionBehavior)
  }

  return merged
}

/**
 * Proyecta de forma estrictamente conservadora los parches estructurales de un `ComponentFixSpec`
 * (`updatedExports`, `updatedImports`, `addedTestCases`) sobre una copia del `ComponentTechnicalSpec`
 * base (100 % agnóstico a tecnología):
 * - Fusiona `updatedExports` preservando `methods[]`, `fields[]`, `allowedValues[]`,
 *   `implementsContracts[]` y `functionBehavior` previos (sin borrados accidentales por omisión).
 * - Fusiona `updatedImports` conservando símbolos previos del mismo módulo y sincroniza `dependsOnFiles[]`.
 * - Enruta `addedTestCases` siempre al fichero `test` (`pairedTestPath` / `sutPath`) y nunca infla
 *   ficheros `source` con casos de prueba.
 */
export function applyFixSpecPatchesToComponentSpec(
  baseSpec: ComponentTechnicalSpec,
  fixSpec?: ComponentFixSpec | null,
): ComponentTechnicalSpec {
  if (!fixSpec || !Array.isArray(fixSpec.filePatches) || fixSpec.filePatches.length === 0) {
    return baseSpec
  }
  const patched: ComponentTechnicalSpec = structuredClone(baseSpec)
  const fileByKey = new Map<string, SpecFileContract>()
  for (const f of patched.files) {
    fileByKey.set(normKey(f.path), f)
  }

  const findPairedTestFile = (targetFile: SpecFileContract): SpecFileContract | undefined => {
    if (targetFile.kind === 'test') return targetFile
    if (targetFile.pairedTestPath) {
      const direct = fileByKey.get(normKey(targetFile.pairedTestPath))
      if (direct && direct.kind === 'test') return direct
    }
    const targetKey = normKey(targetFile.path)
    return patched.files.find(
      (sf) => sf.kind === 'test' && sf.sutPath && normKey(sf.sutPath) === targetKey,
    )
  }

  const mergeTestCasesIntoFile = (destTestFile: SpecFileContract, cases: SpecTestCase[]): void => {
    const existingTests = [...(destTestFile.testCases || [])]
    const seenIds = new Set(existingTests.map((tc) => tc.id.trim().toLowerCase()))
    for (const tc of cases) {
      const idKey = tc.id.trim().toLowerCase()
      const idx = existingTests.findIndex((e) => e.id.trim().toLowerCase() === idKey)
      if (idx >= 0) {
        existingTests[idx] = structuredClone(tc)
      } else if (!seenIds.has(idKey)) {
        seenIds.add(idKey)
        existingTests.push(structuredClone(tc))
      }
    }
    destTestFile.testCases = existingTests
  }

  // Saneamiento idempotente: si algún fichero no-`test` arrastraba `testCases` de proyecciones
  // previas, retirarlos de `source`/`types`/`barrel` para no inflar su tamaño artificialmente.
  for (const f of patched.files) {
    if (f.kind !== 'test' && Array.isArray(f.testCases) && f.testCases.length > 0) {
      delete f.testCases
    }
  }

  for (const patch of fixSpec.filePatches) {
    const targetFile = fileByKey.get(normKey(patch.filePath))
    if (!targetFile) continue

    if (Array.isArray(patch.updatedExports) && patch.updatedExports.length > 0) {
      const nextExports = [...targetFile.exports]
      for (const upd of patch.updatedExports) {
        const idx = nextExports.findIndex((e) => e.name === upd.name)
        if (idx >= 0) {
          nextExports[idx] = mergeSpecExportConservatively(nextExports[idx], upd)
        } else {
          nextExports.push(structuredClone(upd))
        }
      }
      targetFile.exports = nextExports
    }

    if (Array.isArray(patch.updatedImports) && patch.updatedImports.length > 0) {
      const nextImports = [...targetFile.imports]
      const depKeys = new Set((targetFile.dependsOnFiles || []).map((d) => normKey(d)))
      for (const updImp of patch.updatedImports) {
        const impKey = `${updImp.sourceType}::${normKey(updImp.from)}`
        const idx = nextImports.findIndex((i) => `${i.sourceType}::${normKey(i.from)}` === impKey)
        if (idx >= 0) {
          const prevImp = nextImports[idx]
          const mergedSymbols = structuredClone(prevImp.symbols || [])
          for (const sym of updImp.symbols || []) {
            const sIdx = mergedSymbols.findIndex((es) => es.name === sym.name)
            if (sIdx >= 0) {
              mergedSymbols[sIdx] = { ...mergedSymbols[sIdx], ...structuredClone(sym) }
            } else {
              mergedSymbols.push(structuredClone(sym))
            }
          }
          nextImports[idx] = {
            ...prevImp,
            ...structuredClone(updImp),
            ownerComponentId: updImp.ownerComponentId || prevImp.ownerComponentId,
            symbols: mergedSymbols,
          }
        } else {
          nextImports.push(structuredClone(updImp))
        }

        if (updImp.sourceType === 'internal_file' && updImp.from.trim()) {
          const fromKey = normKey(updImp.from)
          if (fromKey && fromKey !== normKey(targetFile.path) && !depKeys.has(fromKey)) {
            depKeys.add(fromKey)
            targetFile.dependsOnFiles = [...(targetFile.dependsOnFiles || []), updImp.from]
          }
        }
      }
      targetFile.imports = nextImports
    }

    if (Array.isArray(patch.addedTestCases) && patch.addedTestCases.length > 0) {
      const destTestFile = findPairedTestFile(targetFile)
      if (destTestFile) {
        mergeTestCasesIntoFile(destTestFile, patch.addedTestCases)
      }
    }
  }

  return patched
}

export function compilePartialFileSpecJson(params: {
  spec: ComponentTechnicalSpec
  file: SpecFileContract
  mode: 'create' | 'fix'
  allSpecsByComponent?: Record<string, ComponentTechnicalSpec>
  verifiedDigestsByComponent?: Record<string, ComponentInterfaceDigest>
  fixSpec?: ComponentFixSpec
  extraErrorsToFix?: string
  extraRepairInstructions?: string
}): {
  partialJson: PartialFileSpecJson
  subagentTask: SubagentFileTaskInput
} {
  const {
    spec: rawSpec,
    file: rawFile,
    mode,
    allSpecsByComponent = {},
    verifiedDigestsByComponent = {},
    fixSpec,
    extraErrorsToFix,
    extraRepairInstructions,
  } = params

  // Si existe `fixSpec`, proyectar sus `updatedExports`, `updatedImports` y `addedTestCases` sobre
  // el spec y el fichero objetivo ANTES de construir `fileExportsMap` y `consumedContracts`,
  // garantizando coherencia total entre `exportsToDefine`, contratos hermanos y `fixContext`.
  const spec = fixSpec ? applyFixSpecPatchesToComponentSpec(rawSpec, fixSpec) : rawSpec
  const file =
    (fixSpec ? spec.files.find((sf) => normKey(sf.path) === normKey(rawFile.path)) : undefined) ||
    rawFile

  // Construir mapa rápido de exports por fichero para enriquecer imports con firmas, fields y methods exactos
  // (incluyendo resolución transitiva a través de ficheros `barrel` si el barrel solo declara la cabecera)
  const fileExportsMap = new Map<
    string,
    {
      componentId: string
      path: string
      kind: SpecFileKind
      projectRootDir: string
      imports: SpecFileContract['imports']
      exports: Map<string, SpecExport>
    }
  >()
  for (const [cid, sp] of Object.entries({ ...allSpecsByComponent, [spec.componentId]: spec })) {
    for (const sf of sp.files) {
      const em = new Map<string, SpecExport>()
      for (const e of sf.exports) em.set(e.name, e)
      fileExportsMap.set(normKey(sf.path), {
        componentId: cid,
        path: normalizePosixDir(sf.path),
        kind: sf.kind,
        projectRootDir: sp.projectRootDir,
        imports: sf.imports,
        exports: em,
      })
    }
  }
  const resolveExportWithMembers = (
    targetEntry: {
      path: string
      kind: SpecFileKind
      projectRootDir: string
      imports: SpecFileContract['imports']
      exports: Map<string, SpecExport>
    },
    symbolName: string,
    visited = new Set<string>(),
  ): SpecExport | undefined => {
    const direct = targetEntry.exports.get(symbolName)
    if (
      direct &&
      ((direct.fields && direct.fields.length > 0) ||
        (direct.methods && direct.methods.length > 0) ||
        targetEntry.kind !== 'barrel')
    ) {
      return direct
    }
    if (targetEntry.kind === 'barrel') {
      const visitKey = normKey(targetEntry.path)
      if (visited.has(visitKey)) return direct
      visited.add(visitKey)
      for (const bImp of targetEntry.imports) {
        if (bImp.sourceType !== 'internal_file') continue
        const matchesSym = bImp.symbols.some(
          (s) => s.name === '*' || s.name === symbolName || s.alias === symbolName,
        )
        if (!matchesSym) continue
        const origSym =
          bImp.symbols.find((s) => s.alias === symbolName || s.name === symbolName)?.name || symbolName
        const nextMatch = resolveInternalSpecPath({
          rawTarget: bImp.from,
          fromFilePath: targetEntry.path,
          fromFileKind: targetEntry.kind,
          projectRootDir: targetEntry.projectRootDir,
          lookup: fileExportsMap,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        if (nextMatch) {
          const deeper = resolveExportWithMembers(
            nextMatch.entry,
            origSym === '*' ? symbolName : origSym,
            visited,
          )
          if (deeper) return deeper
        }
      }
    }
    return direct
  }
  const digestExportsMap = new Map<string, { componentId: string; path: string; exports: Set<string> }>()
  for (const [cid, digest] of Object.entries(verifiedDigestsByComponent)) {
    if (!digest) continue
    for (const df of digest.files || []) {
      digestExportsMap.set(normKey(df.path), {
        componentId: cid,
        path: normalizePosixDir(df.path),
        exports: new Set(df.exports || []),
      })
    }
  }

  const consumedContracts: ResolvedConsumedContract[] = []
  // Separar estrictamente `sourceType: "builtin"` (APIs/globales nativos del runtime, ej. globals
  // del navegador/VM/lenguaje que NO son paquetes importables) de `externalImports` (`external_package`
  // y `stdlib`), evitando que el sub-agente emita `import ... from '<builtin>'` inexistentes.
  const externalImports = file.imports.filter(
    (i) => i.sourceType === 'external_package' || i.sourceType === 'stdlib',
  )
  const builtinRuntimeRefs = file.imports.filter((i) => i.sourceType === 'builtin')

  const typeExportsByName = new Map<string, SpecExport>()
  for (const entry of fileExportsMap.values()) {
    if (entry.kind === 'barrel' || entry.kind === 'test') continue
    for (const exp of entry.exports.values()) {
      if (
        (exp.kind === 'interface' ||
          exp.kind === 'type' ||
          exp.kind === 'struct' ||
          exp.kind === 'record') &&
        ((exp.fields && exp.fields.length > 0) ||
          (exp.allowedValues && exp.allowedValues.length > 0))
      ) {
        if (!typeExportsByName.has(exp.name)) {
          typeExportsByName.set(exp.name, exp)
        }
      }
    }
  }

  const resolveConstReferencedTypeFields = (
    resolvedExp: SpecExport,
  ): Array<{ name: string; type: string; required: boolean }> | undefined => {
    if (resolvedExp.fields && resolvedExp.fields.length > 0) {
      return resolvedExp.fields.map((f) => ({
        name: f.name,
        type: f.type,
        required: f.required,
      }))
    }
    if (resolvedExp.kind !== 'const' || !resolvedExp.signature) return undefined
    const colonIdx = resolvedExp.signature.indexOf(':')
    if (colonIdx < 0) return undefined
    const typePart = resolvedExp.signature.slice(colonIdx + 1)
    const typeTokens = typePart.match(/\b[A-Z][A-Za-z0-9_]*\b/g) || []
    for (const tok of typeTokens) {
      if (tok === 'Readonly' || tok === 'Record' || tok === 'Partial' || tok === 'Required') continue
      const typeExp = typeExportsByName.get(tok)
      if (typeExp?.fields && typeExp.fields.length > 0) {
        return typeExp.fields.map((f) => ({
          name: f.name,
          type: f.type,
          required: f.required,
        }))
      }
    }
    return undefined
  }

  const projectConsumedSymbolForFileKind = (params: {
    name: string
    alias?: string
    typeOnly: boolean
    resolvedExp?: SpecExport
  }): ResolvedConsumedContract['symbols'][number] => {
    const { name, alias, typeOnly, resolvedExp } = params
    const base: ResolvedConsumedContract['symbols'][number] = {
      name,
      ...(alias ? { alias } : {}),
      typeOnly,
    }
    if (!resolvedExp) return base

    // 1) `barrel`: solo re-exporta símbolos; nunca necesita firmas detalladas, miembros ni lógica interna.
    if (file.kind === 'barrel') {
      return {
        ...base,
        kind: resolvedExp.kind,
      }
    }

    // 2) `test`: proyectar firma + catálogo `allowedValues` + `fields` compactos (incluyendo resolución
    //    de campos de constantes tipadas como `CV_COLOR_BASE: CvColorBaseTokens` re-exportadas por barrels),
    //    para que los tests nunca inventen claves literales ausentes del código real.
    if (file.kind === 'test') {
      const testFields = resolveConstReferencedTypeFields(resolvedExp)
      return {
        ...base,
        kind: resolvedExp.kind,
        signature: resolvedExp.signature,
        ...(resolvedExp.allowedValues && resolvedExp.allowedValues.length > 0
          ? { allowedValues: resolvedExp.allowedValues }
          : {}),
        ...(testFields ? { fields: testFields } : {}),
      }
    }

    // 3) `source` / `entrypoint` / `types` / `asset`: proyectar únicamente la superficie pública
    //    consumible (firma + campos/métodos sin prosa ni behaviorSteps internos del colaborador).
    const slimFields = resolveConstReferencedTypeFields(resolvedExp)
    const slimMethods =
      resolvedExp.methods && resolvedExp.methods.length > 0
        ? resolvedExp.methods.map((m) => ({
            name: m.name,
            params: (m.params || []).map((p) => ({
              name: p.name,
              type: p.type,
              optional: p.optional,
            })),
            returnType: m.returnType,
            async: m.async,
          }))
        : undefined

    return {
      ...base,
      kind: resolvedExp.kind,
      signature: resolvedExp.signature,
      ...(resolvedExp.isMarker !== undefined ? { isMarker: resolvedExp.isMarker } : {}),
      ...(resolvedExp.allowedValues && resolvedExp.allowedValues.length > 0
        ? { allowedValues: resolvedExp.allowedValues }
        : {}),
      ...(slimFields ? { fields: slimFields } : {}),
      ...(slimMethods ? { methods: slimMethods } : {}),
    }
  }

  for (const imp of file.imports) {
    if (imp.sourceType !== 'internal_file') continue
    const resolvedTarget = resolveInternalSpecPath({
      rawTarget: imp.from,
      fromFilePath: file.path,
      fromFileKind: file.kind,
      sutPath: file.sutPath,
      projectRootDir: spec.projectRootDir,
      lookup: fileExportsMap,
      isBarrel: (e) => e.kind === 'barrel',
      isTestEntry: (e) => e.kind === 'test',
    })
    const resolvedDigest = !resolvedTarget
      ? resolveInternalSpecPath({
          rawTarget: imp.from,
          fromFilePath: file.path,
          fromFileKind: file.kind,
          sutPath: file.sutPath,
          projectRootDir: spec.projectRootDir,
          lookup: digestExportsMap,
        })
      : null
    const targetInfo = resolvedTarget?.entry
    const digestInfo = resolvedDigest?.entry
    const canonicalFromPath =
      targetInfo?.path ||
      digestInfo?.path ||
      (isExplicitRelativeImport(imp.from) ? resolvePosixRelativePath(file.path, imp.from) : null) ||
      normalizePosixDir(imp.from)
    const relPath = computeRelativeImportFromTo(file.path, canonicalFromPath)
    const expandedSymbols: ResolvedConsumedContract['symbols'] = []
    for (const s of imp.symbols) {
      if (s.name === '*' && targetInfo && targetInfo.exports.size > 0) {
        for (const expKey of targetInfo.exports.keys()) {
          const resolvedExp = resolveExportWithMembers(targetInfo, expKey) || targetInfo.exports.get(expKey)!
          expandedSymbols.push(
            projectConsumedSymbolForFileKind({
              name: resolvedExp.name,
              typeOnly: s.typeOnly || isPureTypeKind(resolvedExp.kind),
              resolvedExp,
            }),
          )
        }
        continue
      }
      const resolvedExp = targetInfo ? resolveExportWithMembers(targetInfo, s.name) : undefined
      expandedSymbols.push(
        projectConsumedSymbolForFileKind({
          name: s.name,
          alias: s.alias,
          typeOnly: s.typeOnly,
          resolvedExp,
        }),
      )
    }
    consumedContracts.push({
      fromPath: canonicalFromPath,
      relativeImportPath: relPath,
      ownerComponentId: imp.ownerComponentId || targetInfo?.componentId || digestInfo?.componentId,
      symbols: expandedSymbols,
    })
  }

  const resolvedDependsOnFiles = file.dependsOnFiles.map((dep) => {
    const resolvedTarget = resolveInternalSpecPath({
      rawTarget: dep,
      fromFilePath: file.path,
      fromFileKind: file.kind,
      sutPath: file.sutPath,
      projectRootDir: spec.projectRootDir,
      lookup: fileExportsMap,
      isBarrel: (e) => e.kind === 'barrel',
      isTestEntry: (e) => e.kind === 'test',
    })
    if (resolvedTarget) return resolvedTarget.entry.path
    const resolvedDigest = resolveInternalSpecPath({
      rawTarget: dep,
      fromFilePath: file.path,
      fromFileKind: file.kind,
      sutPath: file.sutPath,
      projectRootDir: spec.projectRootDir,
      lookup: digestExportsMap,
    })
    if (resolvedDigest) return resolvedDigest.entry.path
    return (isExplicitRelativeImport(dep) ? resolvePosixRelativePath(file.path, dep) : null) || normalizePosixDir(dep)
  })

  const matchingPatch = fixSpec?.filePatches.find((p) => normKey(p.filePath) === normKey(file.path))
  const preservedForFile = (fixSpec?.preservedContracts || [])
    .filter((pc) => normKey(pc.filePath) === normKey(file.path))
    .map((pc) => pc.symbolName)

  const fileUiSpecs = (spec.uiComponents || []).filter(
    (ui) => normKey(ui.filePath) === normKey(file.path),
  )

  // Punto 7: para ficheros `source` con `pairedTestPath`, inyectar los escenarios de su test emparejado
  // para que el sub-agente de código conozca desde el origen todos los casos límite y de error esperados.
  const pairedTestFile =
    file.kind === 'source' && file.pairedTestPath
      ? spec.files.find(
          (sf) => sf.kind === 'test' && normKey(sf.path) === normKey(file.pairedTestPath!),
        )
      : undefined
  const expectedTestScenarios = pairedTestFile?.testCases || []

  const projectedExportsToDefine: SpecExport[] =
    file.kind === 'barrel'
      ? file.exports.map((e) => ({
          name: e.name,
          kind: e.kind,
          signature: e.signature,
          ...(e.isMarker !== undefined ? { isMarker: e.isMarker } : {}),
        }))
      : file.exports

  const partialConstraints =
    file.kind === 'barrel'
      ? [...(file.constraints || [])]
      : [...(file.constraints || []), ...(spec.summary.invariants || [])]

  for (const bImp of builtinRuntimeRefs) {
    const syms = bImp.symbols
      .map((s) => (s.alias ? `${s.name} as ${s.alias}` : s.name))
      .join(', ')
    partialConstraints.push(
      `API/símbolos nativos del entorno de ejecución (${bImp.from}: ${syms}): úsalos como globales/APIs nativos del runtime sin emitir una sentencia import de paquete externo inexistente desde "${bImp.from}".`,
    )
  }

  // Propagar determinísticamente las convenciones compartidas del componente y de sus proveedores directos
  // (prefijos de IDs/variables, unidades canónicas, catálogos cerrados) a todos los ficheros no-barrel.
  const propagatedSharedConventions: SpecSharedConvention[] = []
  if (file.kind !== 'barrel') {
    const seenConvNames = new Set<string>()
    const pushConv = (conv: SpecSharedConvention) => {
      const k = conv.name.trim().toLowerCase()
      if (!k || seenConvNames.has(k)) return
      seenConvNames.add(k)
      propagatedSharedConventions.push(conv)
    }
    for (const conv of spec.summary.sharedConventions || []) {
      pushConv(conv)
    }
    for (const depCompId of spec.dependsOnComponents || []) {
      const depSpec = allSpecsByComponent[depCompId]
      for (const conv of depSpec?.summary.sharedConventions || []) {
        pushConv(conv)
      }
    }
  }

  const testTargetSymbols =
    file.kind === 'test' && file.testCases && file.testCases.length > 0
      ? Array.from(new Set(file.testCases.map((tc) => tc.targetSymbol.trim()).filter(Boolean)))
      : []

  const partialJson: PartialFileSpecJson = {
    schemaVersion: SPEC_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    componentId: spec.componentId,
    projectId: spec.projectId,
    filePath: file.path,
    kind: file.kind,
    layer: file.layer,
    mode,
    responsibility: file.responsibility,
    dependsOnFiles: Array.from(
      new Set([
        ...resolvedDependsOnFiles,
        ...consumedContracts.map((c) => c.fromPath),
        ...(file.sutPath ? [file.sutPath] : []),
      ]),
    ),
    exportsToDefine: projectedExportsToDefine,
    businessConstants: file.businessConstants || [],
    ...(propagatedSharedConventions.length > 0
      ? { sharedConventions: propagatedSharedConventions }
      : {}),
    uiSpecs: fileUiSpecs,
    consumedContracts,
    externalImports,
    ...(file.sutPath ? { sutPath: file.sutPath } : {}),
    ...(file.pairedTestPath ? { pairedTestPath: file.pairedTestPath } : {}),
    testCases: file.testCases || [],
    expectedTestScenarios,
    constraints: partialConstraints,
    ...(mode === 'fix' && (matchingPatch || extraErrorsToFix || extraRepairInstructions)
      ? {
          fixContext: {
            defects: matchingPatch?.defects || (extraErrorsToFix ? [extraErrorsToFix] : []),
            changesRequired:
              matchingPatch?.changesRequired || (extraRepairInstructions ? [extraRepairInstructions] : []),
            preservedSymbols: preservedForFile,
          },
        }
      : {}),
  }

  const exportedInterfaces = projectedExportsToDefine
    .filter(
      (e) =>
        e.kind === 'interface' ||
        e.kind === 'type' ||
        e.kind === 'enum' ||
        e.kind === 'const' ||
        e.kind === 'struct' ||
        e.kind === 'trait' ||
        e.kind === 'protocol' ||
        e.kind === 'record',
    )
    .map((e) =>
      file.kind === 'barrel'
        ? `${e.kind} ${e.name}`
        : `${e.kind} ${e.name}: ${formatExportSignatureWithMembers(e)}`,
    )
  const exportedMethods = projectedExportsToDefine
    .filter((e) => e.kind === 'class' || e.kind === 'function')
    .map((e) =>
      file.kind === 'barrel'
        ? `${e.kind} ${e.name}`
        : `${e.kind} ${e.name}: ${formatExportSignatureWithMembers(e)}`,
    )

  const consumedSummaries = consumedContracts.map((c) => {
    const syms = c.symbols
      .map((s) => {
        if (file.kind === 'barrel') {
          return `${s.typeOnly ? 'type ' : ''}${s.alias ? `${s.name} as ${s.alias}` : s.name}`
        }
        const detail = formatExportSignatureWithMembers(s)
        return `${s.typeOnly ? 'type ' : ''}${s.name}${detail ? ` (${detail})` : ''}`
      })
      .join(', ')
    return `from "${c.relativeImportPath}" [${c.fromPath}]: ${syms}`
  })

  const subagentTask: SubagentFileTaskInput = {
    id_componente: spec.componentId,
    mode,
    file_kind: file.kind,
    ...(file.kind === 'test' ? { ruta_test: file.path } : { ruta_codigo: file.path }),
    depends_on_files: partialJson.dependsOnFiles,
    exports_to_define: projectedExportsToDefine,
    consumed_contracts: consumedContracts,
    ...(file.businessConstants && file.businessConstants.length > 0
      ? { business_constants: file.businessConstants }
      : {}),
    ...(propagatedSharedConventions.length > 0
      ? { shared_conventions: propagatedSharedConventions }
      : {}),
    ...(testTargetSymbols.length > 0
      ? { test_target_symbols: testTargetSymbols }
      : {}),
    ...(fileUiSpecs.length > 0 ? { ui_specs: fileUiSpecs } : {}),
    ...(expectedTestScenarios.length > 0
      ? {
          expected_test_scenarios: expectedTestScenarios.map(
            (tc) => `[${tc.id}][${tc.category}] (${tc.targetSymbol}) ${tc.scenario} -> ${tc.expectedOutcome}`,
          ),
        }
      : {}),
    importaciones: [
      ...consumedContracts.map((c) => ({
        from: c.relativeImportPath,
        symbols: c.symbols.map((s) => (s.alias ? `${s.name} as ${s.alias}` : s.name)),
        type_only: c.symbols.every((s) => s.typeOnly),
      })),
      ...externalImports.map((e) => ({
        from: e.from,
        symbols: e.symbols.map((s) => (s.alias ? `${s.name} as ${s.alias}` : s.name)),
        type_only: e.symbols.every((s) => s.typeOnly),
      })),
    ],
    interfaces_exportadas: exportedInterfaces.length > 0 ? exportedInterfaces : undefined,
    metodos_publicos: exportedMethods.length > 0 ? exportedMethods : undefined,
    interfaces_consumidas: consumedSummaries.length > 0 ? consumedSummaries : undefined,
    responsabilidad_e_invariantes:
      file.kind === 'barrel'
        ? file.responsibility
        : [
            file.responsibility,
            ...(spec.summary.invariants || []).map((inv) => `Invariante: ${inv}`),
          ].join('\n'),
    casos_prueba_clave:
      (file.testCases || []).length > 0
        ? (file.testCases || []).map(
            (tc) => `[${tc.id}][${tc.category}] (${tc.targetSymbol}) ${tc.scenario} -> ${tc.expectedOutcome}`,
          )
        : undefined,
    restricciones_especificas:
      (file.constraints || []).length > 0 ? (file.constraints || []).join('; ') : undefined,
    ...(partialJson.fixContext
      ? {
          errores_a_corregir: partialJson.fixContext.defects.join('\n'),
          instrucciones_reparacion: [
            ...partialJson.fixContext.changesRequired,
            ...(partialJson.fixContext.preservedSymbols.length > 0
              ? [`Preservar símbolos públicos: ${partialJson.fixContext.preservedSymbols.join(', ')}`]
              : []),
          ].join('\n'),
        }
      : {}),
  }

  return { partialJson, subagentTask }
}

export interface TestToCodePathCorrection {
  componentId: string
  filePath: string
  field: 'imports' | 'dependsOnFiles' | 'sutPath'
  from: string
  to: string
}

/**
 * Autocorrección determinista (0 LLM, 100% agnóstica de lenguaje) para Fase 2.2:
 * En todos los ficheros marcados como `kind === 'test'`, canonicaliza y corrige automáticamente
 * rutas internas hacia código fuente (`imports[].from`, `dependsOnFiles[]`, `sutPath`) que
 * presenten errores de profundidad relativa (`../` en lugar de `../../`) o formatos relativos,
 * utilizando únicamente el contrato (`kind`, `sutPath`) y las rutas raíz del proyecto
 * (`projectRootDir`, `sourceDir`).
 *
 * Devuelve los specs actualizados (solo clonando los componentes modificados) y el listado
 * trazable de correcciones aplicadas para persistir en disco.
 */
export function autoCorrectTestToCodeSpecPaths(params: {
  specsByComponent: Record<string, ComponentTechnicalSpec>
  verifiedDigestsByComponent?: Record<string, ComponentInterfaceDigest>
  componentsGraph: Record<string, ComponentNode>
  projects?: ProjectWorkspaceSpec[]
}): {
  updatedSpecsByComponent: Record<string, ComponentTechnicalSpec>
  correctedComponentIds: string[]
  corrections: TestToCodePathCorrection[]
} {
  const {
    specsByComponent,
    verifiedDigestsByComponent = {},
    componentsGraph,
    projects = [],
  } = params

  const globalLookup = new Map<string, { path: string; kind?: SpecFileKind }>()
  for (const [compId, digest] of Object.entries(verifiedDigestsByComponent)) {
    if (specsByComponent[compId]) continue
    for (const df of digest.files || []) {
      const k = normKey(df.path)
      if (k) globalLookup.set(k, { path: normalizePosixDir(df.path) })
    }
  }
  for (const spec of Object.values(specsByComponent)) {
    for (const f of spec.files) {
      const k = normKey(f.path)
      if (k) globalLookup.set(k, { path: normalizePosixDir(f.path), kind: f.kind })
    }
  }

  const updatedSpecsByComponent: Record<string, ComponentTechnicalSpec> = { ...specsByComponent }
  const correctedComponentIds = new Set<string>()
  const corrections: TestToCodePathCorrection[] = []

  for (const [compId, spec] of Object.entries(specsByComponent)) {
    const comp = componentsGraph[compId]
    const ownerProject =
      projects.find((p) => p.projectId === (comp?.projectId || spec.projectId)) ||
      projects.find((p) => p.componentIds?.includes(compId))
    const specRootDir = comp?.projectRootDir || ownerProject?.rootDir || spec.projectRootDir
    const specSourceDir = ownerProject?.sourceDirectory

    let compChanged = false
    const nextFiles = spec.files.map((file) => {
      if (file.kind !== 'test') return file

      let fileChanged = false
      let nextSutPath = file.sutPath
      if (file.sutPath) {
        const sutRes = resolveInternalSpecPath({
          rawTarget: file.sutPath,
          fromFilePath: file.path,
          fromFileKind: 'test',
          projectRootDir: specRootDir,
          sourceDir: specSourceDir,
          lookup: globalLookup,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        if (sutRes && sutRes.entry.path !== file.sutPath) {
          corrections.push({
            componentId: compId,
            filePath: file.path,
            field: 'sutPath',
            from: file.sutPath,
            to: sutRes.entry.path,
          })
          nextSutPath = sutRes.entry.path
          fileChanged = true
        }
      }

      const nextDependsOn = file.dependsOnFiles.map((dep) => {
        const depRes = resolveInternalSpecPath({
          rawTarget: dep,
          fromFilePath: file.path,
          fromFileKind: 'test',
          sutPath: nextSutPath,
          projectRootDir: specRootDir,
          sourceDir: specSourceDir,
          lookup: globalLookup,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        if (depRes && depRes.entry.path !== dep) {
          corrections.push({
            componentId: compId,
            filePath: file.path,
            field: 'dependsOnFiles',
            from: dep,
            to: depRes.entry.path,
          })
          fileChanged = true
          return depRes.entry.path
        }
        return dep
      })

      const nextImports = file.imports.map((imp) => {
        if (imp.sourceType !== 'internal_file') return imp
        const impRes = resolveInternalSpecPath({
          rawTarget: imp.from,
          fromFilePath: file.path,
          fromFileKind: 'test',
          sutPath: nextSutPath,
          projectRootDir: specRootDir,
          sourceDir: specSourceDir,
          lookup: globalLookup,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        if (impRes && impRes.entry.path !== imp.from) {
          corrections.push({
            componentId: compId,
            filePath: file.path,
            field: 'imports',
            from: imp.from,
            to: impRes.entry.path,
          })
          fileChanged = true
          return { ...imp, from: impRes.entry.path }
        }
        return imp
      })

      if (!fileChanged) return file
      compChanged = true
      return {
        ...file,
        ...(nextSutPath ? { sutPath: nextSutPath } : {}),
        dependsOnFiles: nextDependsOn,
        imports: nextImports,
      }
    })

    if (compChanged) {
      correctedComponentIds.add(compId)
      updatedSpecsByComponent[compId] = {
        ...spec,
        files: nextFiles,
      }
    }
  }

  return {
    updatedSpecsByComponent,
    correctedComponentIds: Array.from(correctedComponentIds),
    corrections,
  }
}

export interface MovedExportImportRelocation {
  componentId: string
  filePath: string
  symbolName: string
  providerComponentId: string
  fromFile: string
  toFile: string
}

/**
 * Paso A0.5 (Capa 1 — 0 LLM) en Fase 2.2:
 * Reubicación determinista de imports cuyo símbolo exacto no existe en el fichero destino
 * declarado (`MISSING_EXPORTED_SYMBOL`), pero SÍ existe con nombre exacto e inequívoco en otro
 * fichero del mismo componente proveedor (o del propio componente en imports intra-componente),
 * verificando ausencia de ciclos intra-componente y alineación estricta con el DAG.
 */
export function autoRelocateMovedExportImports(params: {
  specsByComponent: Record<string, ComponentTechnicalSpec>
  verifiedDigestsByComponent?: Record<string, ComponentInterfaceDigest>
  componentsGraph: Record<string, ComponentNode>
  projects?: ProjectWorkspaceSpec[]
  projectCodingRules?: Record<string, ProjectCodingRulesProfile>
}): {
  updatedSpecsByComponent: Record<string, ComponentTechnicalSpec>
  correctedComponentIds: string[]
  relocations: MovedExportImportRelocation[]
} {
  const {
    specsByComponent,
    verifiedDigestsByComponent = {},
    componentsGraph,
    projects = [],
    projectCodingRules = {},
  } = params

  interface LookupEntry {
    componentId: string
    path: string
    kind?: SpecFileKind
    exportsByName: Map<string, { name: string; kind?: SpecExportKind }>
  }
  interface SymbolLocation {
    path: string
    key: string
    kind?: SpecFileKind
    exportKind?: SpecExportKind
  }

  const globalLookup = new Map<string, LookupEntry>()
  const symbolsByComponent = new Map<string, Map<string, SymbolLocation[]>>()

  const registerSymbol = (compId: string, loc: SymbolLocation, symName: string) => {
    let compMap = symbolsByComponent.get(compId)
    if (!compMap) {
      compMap = new Map()
      symbolsByComponent.set(compId, compMap)
    }
    let locs = compMap.get(symName)
    if (!locs) {
      locs = []
      compMap.set(symName, locs)
    }
    if (!locs.some((l) => l.key === loc.key)) {
      locs.push(loc)
    }
  }

  for (const [compId, digest] of Object.entries(verifiedDigestsByComponent)) {
    if (specsByComponent[compId]) continue
    for (const df of digest.files || []) {
      const k = normKey(df.path)
      if (!k) continue
      const normPath = normalizePosixDir(df.path)
      const exportsByName = new Map<string, { name: string; kind?: SpecExportKind }>()
      for (const sym of df.exports || []) {
        exportsByName.set(sym, { name: sym })
        registerSymbol(compId, { path: normPath, key: k }, sym)
      }
      globalLookup.set(k, { componentId: compId, path: normPath, exportsByName })
    }
  }

  for (const [compId, spec] of Object.entries(specsByComponent)) {
    for (const f of spec.files) {
      const k = normKey(f.path)
      if (!k) continue
      const normPath = normalizePosixDir(f.path)
      const exportsByName = new Map<string, { name: string; kind?: SpecExportKind }>()
      for (const exp of f.exports) {
        exportsByName.set(exp.name, { name: exp.name, kind: exp.kind })
        if (f.kind !== 'test') {
          registerSymbol(compId, { path: normPath, key: k, kind: f.kind, exportKind: exp.kind }, exp.name)
        }
      }
      globalLookup.set(k, { componentId: compId, path: normPath, kind: f.kind, exportsByName })
    }
  }

  const dagAncestors = buildTransitiveDagAncestors(componentsGraph)
  const updatedSpecsByComponent: Record<string, ComponentTechnicalSpec> = { ...specsByComponent }
  const correctedComponentIds = new Set<string>()
  const relocations: MovedExportImportRelocation[] = []

  const wouldCreateIntraCycle = (
    adj: Map<string, Set<string>>,
    fromKey: string,
    candidateTargetKey: string,
  ): boolean => {
    if (fromKey === candidateTargetKey) return true
    const visited = new Set<string>()
    const stack = [candidateTargetKey]
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (cur === fromKey) return true
      if (visited.has(cur)) continue
      visited.add(cur)
      const nexts = adj.get(cur)
      if (nexts) {
        for (const n of nexts) stack.push(n)
      }
    }
    return false
  }

  for (const [compId, spec] of Object.entries(specsByComponent)) {
    const comp = componentsGraph[compId]
    const ownerProject =
      projects.find((p) => p.projectId === (comp?.projectId || spec.projectId)) ||
      projects.find((p) => p.componentIds?.includes(compId))
    const specRootDir = comp?.projectRootDir || ownerProject?.rootDir || spec.projectRootDir
    const specSourceDir = ownerProject?.sourceDirectory
    const codingRules =
      (ownerProject?.projectId ? projectCodingRules[ownerProject.projectId] : undefined) ||
      (comp?.projectId ? projectCodingRules[comp.projectId] : undefined) ||
      ownerProject?.codingRules
    const enforceTypeOnly = codingRules?.requiresExplicitTypeOnlyImports !== false
    const allowedAncestors = dagAncestors.get(compId) || new Set<string>()

    // Construir grafo local para evitar introducir ciclos intra-componente al reubicar imports
    const localFileKeys = new Set(spec.files.map((f) => normKey(f.path)))
    const localAdj = new Map<string, Set<string>>()
    for (const f of spec.files) {
      const fk = normKey(f.path)
      const deps = new Set<string>()
      for (const d of f.dependsOnFiles) {
        const res = resolveInternalSpecPath({
          rawTarget: d,
          fromFilePath: f.path,
          fromFileKind: f.kind,
          sutPath: f.sutPath,
          projectRootDir: specRootDir,
          sourceDir: specSourceDir,
          lookup: globalLookup,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        if (res && localFileKeys.has(res.key)) deps.add(res.key)
      }
      for (const imp of f.imports) {
        if (imp.sourceType !== 'internal_file') continue
        const res = resolveInternalSpecPath({
          rawTarget: imp.from,
          fromFilePath: f.path,
          fromFileKind: f.kind,
          sutPath: f.sutPath,
          projectRootDir: specRootDir,
          sourceDir: specSourceDir,
          lookup: globalLookup,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })
        if (res && localFileKeys.has(res.key)) deps.add(res.key)
      }
      localAdj.set(fk, deps)
    }

    let compChanged = false
    const addedExternalComps = new Set<string>()

    const nextFiles = spec.files.map((file) => {
      const fileKey = normKey(file.path)
      let fileChanged = false
      const rebuiltImports: SpecFileContract['imports'] = []
      const relocatedTargets: Array<{
        toPath: string
        providerCompId: string
        symbol: SpecFileContract['imports'][number]['symbols'][number]
      }> = []
      const emptiedOldFromKeys = new Set<string>()

      for (const imp of file.imports) {
        if (imp.sourceType !== 'internal_file') {
          rebuiltImports.push(imp)
          continue
        }

        const resolvedTarget = resolveInternalSpecPath({
          rawTarget: imp.from,
          fromFilePath: file.path,
          fromFileKind: file.kind,
          sutPath: file.sutPath,
          projectRootDir: specRootDir,
          sourceDir: specSourceDir,
          lookup: globalLookup,
          isBarrel: (e) => e.kind === 'barrel',
          isTestEntry: (e) => e.kind === 'test',
        })

        const providerCompId = resolvedTarget
          ? resolvedTarget.entry.componentId
          : imp.ownerComponentId &&
              (imp.ownerComponentId === compId || allowedAncestors.has(imp.ownerComponentId))
            ? imp.ownerComponentId
            : undefined

        if (!providerCompId) {
          rebuiltImports.push(imp)
          continue
        }
        if (providerCompId !== compId && !allowedAncestors.has(providerCompId)) {
          rebuiltImports.push(imp)
          continue
        }

        const compSymbols = symbolsByComponent.get(providerCompId)
        if (!compSymbols) {
          rebuiltImports.push(imp)
          continue
        }

        const keptSymbols: typeof imp.symbols = []
        let movedAnyFromThisImp = false

        for (const sym of imp.symbols) {
          if (sym.name === '*') {
            keptSymbols.push(sym)
            continue
          }
          if (resolvedTarget && resolvedTarget.entry.exportsByName.has(sym.name)) {
            keptSymbols.push(sym)
            continue
          }

          const rawCandidates = (compSymbols.get(sym.name) || []).filter(
            (loc) =>
              loc.key !== fileKey &&
              (providerCompId !== compId || !wouldCreateIntraCycle(localAdj, fileKey, loc.key)),
          )
          const nonBarrelCandidates = rawCandidates.filter((loc) => loc.kind !== 'barrel')
          const chosen =
            nonBarrelCandidates.length === 1
              ? nonBarrelCandidates[0]
              : nonBarrelCandidates.length === 0 && rawCandidates.length === 1
                ? rawCandidates[0]
                : null

          if (!chosen) {
            keptSymbols.push(sym)
            continue
          }

          movedAnyFromThisImp = true
          fileChanged = true
          if (providerCompId === compId) {
            let deps = localAdj.get(fileKey)
            if (!deps) {
              deps = new Set()
              localAdj.set(fileKey, deps)
            }
            deps.add(chosen.key)
          } else {
            addedExternalComps.add(providerCompId)
          }

          relocatedTargets.push({
            toPath: chosen.path,
            providerCompId,
            symbol: {
              ...sym,
              typeOnly: enforceTypeOnly
                ? sym.typeOnly || isPureTypeKind(chosen.exportKind)
                : sym.typeOnly,
            },
          })
          relocations.push({
            componentId: compId,
            filePath: file.path,
            symbolName: sym.name,
            providerComponentId: providerCompId,
            fromFile: imp.from,
            toFile: chosen.path,
          })
        }

        if (keptSymbols.length > 0) {
          rebuiltImports.push(movedAnyFromThisImp ? { ...imp, symbols: keptSymbols } : imp)
        } else if (movedAnyFromThisImp) {
          emptiedOldFromKeys.add(normKey(resolvedTarget?.entry.path || imp.from))
        }
      }

      if (!fileChanged) return file
      compChanged = true

      // Fusionar símbolos reubicados en imports existentes o crear nuevas entradas
      const mergedImports: SpecFileContract['imports'] = rebuiltImports.map((i) => ({
        ...i,
        symbols: [...i.symbols],
      }))
      const addedDepPaths = new Set<string>()

      for (const rel of relocatedTargets) {
        addedDepPaths.add(rel.toPath)
        const targetKey = normKey(rel.toPath)
        const existingImp = mergedImports.find(
          (i) => i.sourceType === 'internal_file' && normKey(i.from) === targetKey,
        )
        if (existingImp) {
          const already = existingImp.symbols.some(
            (s) => s.name === rel.symbol.name && (s.alias || '') === (rel.symbol.alias || ''),
          )
          if (!already) existingImp.symbols.push(rel.symbol)
        } else {
          mergedImports.push({
            from: rel.toPath,
            sourceType: 'internal_file',
            ownerComponentId: rel.providerCompId,
            symbols: [rel.symbol],
          })
        }
      }

      // Sincronizar dependsOnFiles: retirar orígenes vaciados si ya no se importan y añadir destinos
      const activeImportKeys = new Set(
        mergedImports
          .filter((i) => i.sourceType === 'internal_file')
          .map((i) => normKey(i.from)),
      )
      const sutKey = file.sutPath ? normKey(file.sutPath) : ''
      const nextDeps = file.dependsOnFiles.filter((d) => {
        const dk = normKey(d)
        if (emptiedOldFromKeys.has(dk) && !activeImportKeys.has(dk) && dk !== sutKey) {
          return false
        }
        return true
      })
      const existingDepKeys = new Set(nextDeps.map((d) => normKey(d)))
      for (const depPath of addedDepPaths) {
        const dk = normKey(depPath)
        if (!existingDepKeys.has(dk)) {
          nextDeps.push(depPath)
          existingDepKeys.add(dk)
        }
      }

      return {
        ...file,
        dependsOnFiles: nextDeps,
        imports: mergedImports,
      }
    })

    if (compChanged) {
      correctedComponentIds.add(compId)
      const nextDependsOnComps = Array.from(
        new Set([...(spec.dependsOnComponents || []), ...Array.from(addedExternalComps)]),
      )
      updatedSpecsByComponent[compId] = {
        ...spec,
        dependsOnComponents: nextDependsOnComps,
        files: nextFiles,
      }
    }
  }

  return {
    updatedSpecsByComponent,
    correctedComponentIds: Array.from(correctedComponentIds),
    relocations,
  }
}

/**
 * Guardia anti-regresión determinista (B.7 — 0 LLM) para reintentos en Fase 2.2 / 2.1:
 * Compara la especificación candidata contra la especificación previa en disco y rechaza
 * cualquier regeneración que vacíe a `0` contratos estructurales que previamente existían
 * (`exports`, `imports`, `dependsOnFiles`, `invariants` o ficheros completos).
 */
export function validateSpecAntiRegression(
  previousSpec: ComponentTechnicalSpec,
  candidateSpec: ComponentTechnicalSpec,
): DesignValidationIssue[] {
  const issues: DesignValidationIssue[] = []
  let seq = 1
  const pushIssue = (partial: Omit<DesignValidationIssue, 'id'>): void => {
    issues.push({
      id: `REG-${candidateSpec.componentId}-${seq++}`,
      ...partial,
    })
  }

  const summarize = (sp: ComponentTechnicalSpec) => {
    let totalExports = 0
    let totalImports = 0
    let totalDependsOn = 0
    let totalBehaviorSteps = 0
    let totalValidations = 0
    let totalFailureModes = 0
    for (const f of sp.files) {
      totalExports += f.exports.length
      totalImports += f.imports.length
      totalDependsOn += f.dependsOnFiles.length
      for (const exp of f.exports) {
        for (const m of exp.methods || []) {
          totalBehaviorSteps += m.behaviorSteps?.length || 0
          totalValidations += m.validations?.length || 0
          totalFailureModes += m.failureModes?.length || 0
        }
        if (exp.functionBehavior) {
          totalBehaviorSteps += exp.functionBehavior.behaviorSteps?.length || 0
          totalValidations += exp.functionBehavior.validations?.length || 0
          totalFailureModes += exp.functionBehavior.failureModes?.length || 0
        }
      }
    }
    return {
      filesCount: sp.files.length,
      totalExports,
      totalImports,
      totalDependsOn,
      totalBehaviorSteps,
      totalValidations,
      totalFailureModes,
      invariantsCount: sp.summary.invariants?.length || 0,
    }
  }

  const prev = summarize(previousSpec)
  const next = summarize(candidateSpec)

  if (prev.totalBehaviorSteps > 0 && next.totalBehaviorSteps === 0) {
    pushIssue({
      code: 'SPEC_REGRESSION_DETECTED',
      severity: 'ERROR',
      componentId: candidateSpec.componentId,
      message: `Regresión destructiva en "${candidateSpec.componentId}": el reintento vació behaviorSteps[] (antes: ${prev.totalBehaviorSteps}).`,
      expected: 'Conservar los pasos comportamentales de los métodos y funciones',
      actual: '0 behaviorSteps',
      expectedImpact: 'El sub-agente perdería el flujo de negocio determinista.',
    })
  }
  if (prev.totalValidations > 0 && next.totalValidations === 0) {
    pushIssue({
      code: 'SPEC_REGRESSION_DETECTED',
      severity: 'ERROR',
      componentId: candidateSpec.componentId,
      message: `Regresión destructiva en "${candidateSpec.componentId}": el reintento vació validations[] (antes: ${prev.totalValidations}).`,
      expected: 'Conservar las validaciones de negocio del contrato',
      actual: '0 validations',
      expectedImpact: 'Se perderían reglas de validación críticas en codificación y pruebas.',
    })
  }
  if (prev.totalFailureModes > 0 && next.totalFailureModes === 0) {
    pushIssue({
      code: 'SPEC_REGRESSION_DETECTED',
      severity: 'ERROR',
      componentId: candidateSpec.componentId,
      message: `Regresión destructiva en "${candidateSpec.componentId}": el reintento vació failureModes[] (antes: ${prev.totalFailureModes}).`,
      expected: 'Conservar la semántica de errores de los métodos',
      actual: '0 failureModes',
      expectedImpact: 'Se perdería el contrato de errores esperado por consumidores y tests.',
    })
  }

  if (prev.filesCount > 0 && next.filesCount === 0) {
    pushIssue({
      code: 'SPEC_REGRESSION_DETECTED',
      severity: 'ERROR',
      componentId: candidateSpec.componentId,
      message: `Regresión destructiva en "${candidateSpec.componentId}": el reintento vació files[] (${prev.filesCount} -> 0).`,
      expected: `Conservar los ficheros válidos del contrato previo (${prev.filesCount})`,
      actual: '0',
      expectedImpact: 'Degradaría el contrato dejando el componente vacío.',
    })
  }

  if (prev.totalExports > 0 && next.totalExports === 0) {
    pushIssue({
      code: 'SPEC_REGRESSION_DETECTED',
      severity: 'ERROR',
      componentId: candidateSpec.componentId,
      message: `Regresión destructiva en "${candidateSpec.componentId}": el reintento redujo todos los exports[] del componente a 0 (antes: ${prev.totalExports}).`,
      expected: 'Mantener los símbolos exportados existentes corrigiendo solo los errores reportados',
      actual: '0 exports',
      expectedImpact: 'Rompería a todos los consumidores del componente y produciría parciales vacíos.',
    })
  }

  if (prev.totalImports > 0 && next.totalImports === 0) {
    pushIssue({
      code: 'SPEC_REGRESSION_DETECTED',
      severity: 'ERROR',
      componentId: candidateSpec.componentId,
      message: `Regresión destructiva en "${candidateSpec.componentId}": el reintento redujo todos los imports[] del componente a 0 (antes: ${prev.totalImports}).`,
      expected: 'Corregir los imports erróneos sin vaciar todas las dependencias',
      actual: '0 imports',
      expectedImpact: 'Desconecta el componente de sus proveedores y hace que los sub-agentes inventen contratos.',
    })
  }

  if (prev.totalDependsOn > 0 && next.totalDependsOn === 0) {
    pushIssue({
      code: 'SPEC_REGRESSION_DETECTED',
      severity: 'ERROR',
      componentId: candidateSpec.componentId,
      message: `Regresión destructiva en "${candidateSpec.componentId}": el reintento redujo todos los dependsOnFiles[] del componente a 0 (antes: ${prev.totalDependsOn}).`,
      expected: 'Conservar las dependencias de ficheros válidas',
      actual: '0 dependsOnFiles',
      expectedImpact: 'Ejecutaría los sub-agentes en paralelo sin orden topológico.',
    })
  }

  if (prev.invariantsCount > 0 && next.invariantsCount === 0) {
    pushIssue({
      code: 'SPEC_REGRESSION_DETECTED',
      severity: 'ERROR',
      componentId: candidateSpec.componentId,
      message: `Regresión destructiva en "${candidateSpec.componentId}": el reintento vació summary.invariants[] (antes: ${prev.invariantsCount}).`,
      expected: 'Preservar los invariantes del componente',
      actual: '0 invariants',
      expectedImpact: 'Pérdida de restricciones de dominio en la regeneración del contrato.',
    })
  }

  const prevConventionsCount = previousSpec.summary.sharedConventions?.length || 0
  const nextConventionsCount = candidateSpec.summary.sharedConventions?.length || 0
  if (prevConventionsCount > 0 && nextConventionsCount === 0) {
    pushIssue({
      code: 'SPEC_REGRESSION_DETECTED',
      severity: 'ERROR',
      componentId: candidateSpec.componentId,
      message: `Regresión destructiva en "${candidateSpec.componentId}": el reintento vació summary.sharedConventions[] (antes: ${prevConventionsCount}).`,
      expected: 'Conservar las convenciones canónicas compartidas del componente',
      actual: '0 sharedConventions',
      expectedImpact: 'Los ficheros hermanos y consumidores perderían las convenciones compartidas acordadas.',
    })
  }

  const prevFilesByKey = new Map<string, SpecFileContract>()
  for (const pf of previousSpec.files) {
    prevFilesByKey.set(normKey(pf.path), pf)
  }
  const nextFilesByKey = new Map<string, SpecFileContract>()
  for (const nf of candidateSpec.files) {
    nextFilesByKey.set(normKey(nf.path), nf)
  }

  // Protección contra borrado silencioso de ficheros no-test previamente aprobados en Fase 2.1
  if (previousSpec.files.length >= 2) {
    const droppedNonTestFiles: string[] = []
    for (const pf of previousSpec.files) {
      if (pf.kind === 'test') continue
      if (!nextFilesByKey.has(normKey(pf.path))) {
        droppedNonTestFiles.push(pf.path)
      }
    }
    if (droppedNonTestFiles.length > 0) {
      pushIssue({
        code: 'SPEC_REGRESSION_DETECTED',
        severity: 'ERROR',
        componentId: candidateSpec.componentId,
        filePath: droppedNonTestFiles[0],
        message: `Regresión destructiva en "${candidateSpec.componentId}": el reintento eliminó ${droppedNonTestFiles.length} fichero(s) previamente aprobados: [${droppedNonTestFiles.join(', ')}].`,
        expected: 'Conservar todos los ficheros válidos del contrato previo corrigiendo solo los errores reportados',
        actual: `Faltan: ${droppedNonTestFiles.join(', ')}`,
        expectedImpact: 'Rompe imports internos y de consumidores dependientes de esos módulos.',
      })
    }
  }

  // Mapa de símbolos aún importados por ficheros hermanos en el candidato (para detectar pérdida parcial crítica)
  const siblingImportedSymbolsByTarget = new Map<string, Set<string>>()
  for (const nf of candidateSpec.files) {
    for (const imp of nf.imports) {
      if (imp.sourceType !== 'internal_file') continue
      const targetKey = normKey(imp.from)
      let set = siblingImportedSymbolsByTarget.get(targetKey)
      if (!set) {
        set = new Set<string>()
        siblingImportedSymbolsByTarget.set(targetKey, set)
      }
      for (const s of imp.symbols) set.add(s.name)
    }
  }

  for (const nf of candidateSpec.files) {
    if (nf.kind !== 'source' && nf.kind !== 'types' && nf.kind !== 'barrel') continue
    const prevFile = prevFilesByKey.get(normKey(nf.path))
    if (!prevFile) continue
    if (prevFile.exports.length > 0 && nf.exports.length === 0) {
      pushIssue({
        code: 'SPEC_REGRESSION_DETECTED',
        severity: 'ERROR',
        componentId: candidateSpec.componentId,
        filePath: nf.path,
        message: `Regresión destructiva en "${nf.path}": el reintento eliminó todos los exports[] del fichero (antes: ${prevFile.exports.length}).`,
        expected: 'Conservar los exports públicos del fichero',
        actual: '0 exports',
        expectedImpact: 'Rompe contratos consumidos por otros ficheros y pruebas.',
      })
      continue
    }

    const nextExportByName = new Map<string, SpecExport>()
    for (const exp of nf.exports) nextExportByName.set(exp.name, exp)
    const droppedExports = prevFile.exports
      .map((e) => e.name)
      .filter((name) => !nextExportByName.has(name))
    const siblingRefs = siblingImportedSymbolsByTarget.get(normKey(nf.path))
    const droppedReferencedExports = droppedExports.filter((name) => siblingRefs?.has(name))

    // Bloquear si elimina exports que siguen siendo importados por ficheros hermanos o si borra >50 % de los exports previos (>=3)
    if (
      droppedReferencedExports.length > 0 ||
      (prevFile.exports.length >= 3 && droppedExports.length > prevFile.exports.length / 2)
    ) {
      const highlighted =
        droppedReferencedExports.length > 0 ? droppedReferencedExports : droppedExports
      pushIssue({
        code: 'SPEC_REGRESSION_DETECTED',
        severity: 'ERROR',
        componentId: candidateSpec.componentId,
        filePath: nf.path,
        message: `Regresión parcial destructiva en "${nf.path}": se perdieron ${droppedExports.length}/${prevFile.exports.length} exports previos ([${highlighted.join(', ')}]).`,
        expected: 'Conservar los exports públicos existentes al parchear el fichero',
        actual: `${nf.exports.length} exports (antes: ${prevFile.exports.length})`,
        expectedImpact: 'Elimina símbolos validados en Fase 2.1 que otros módulos o pruebas consumen.',
      })
    }

    // Protección contra borrado de allowedValues[] en exports existentes
    for (const prevExp of prevFile.exports) {
      const prevVals = prevExp.allowedValues?.length || 0
      if (prevVals < 2) continue
      const nextExp = nextExportByName.get(prevExp.name)
      if (nextExp && (nextExp.allowedValues?.length || 0) === 0) {
        pushIssue({
          code: 'SPEC_REGRESSION_DETECTED',
          severity: 'ERROR',
          componentId: candidateSpec.componentId,
          filePath: nf.path,
          symbolName: prevExp.name,
          message: `Regresión destructiva en "${nf.path}": el export "${prevExp.name}" perdió su catálogo allowedValues[] (antes: ${prevVals} valores).`,
          expected: `Conservar allowedValues[] de "${prevExp.name}"`,
          actual: '0 allowedValues',
          expectedImpact: 'Se pierde la validación determinista de valores/códigos permitidos.',
        })
      }
    }
  }

  return issues
}
