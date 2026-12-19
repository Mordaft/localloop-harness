import type {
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
  type SpecExport,
  type SpecExportKind,
  type SpecFileContract,
  type SpecFileKind,
} from './technical-spec-schema'

export interface ComponentSpecValidationContext {
  projectRootDir?: string
  sourceDir?: string
  testDir?: string
  codingRules?: ProjectCodingRulesProfile
}

export interface GlobalValidationResult {
  ok: boolean
  errorCount: number
  warningCount: number
  issues: DesignValidationIssue[]
  contractMatrix: ContractMatrixRow[]
}

const SOURCE_CODE_SNIPPET_RE =
  /(?:```(?:ts|typescript|tsx|js|javascript|jsx|py|python|go|rs|cs|java|html|css)\b|^\s*(?:export\s+(?:default\s+)?(?:class|function|const)\s+\w+\s*[{(]|import\s+\{[^}]+\}\s+from\s+['"]))/m

function normKey(filePath: string): string {
  return normalizePosixDir(filePath || '').toLowerCase()
}

function isPureTypeKind(kind?: SpecExportKind): boolean {
  return kind === 'interface' || kind === 'type'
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

  // 0. Verificar que no haya bloques de código fuente en campos descriptivos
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
    }
  }

  // 2. Completitud código <-> tests
  for (const file of spec.files) {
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
            const sutExportNames = new Set(sut.exports.map((e) => e.name))
            for (const tc of testCases) {
              if (sutExportNames.size > 0 && !sutExportNames.has(tc.targetSymbol)) {
                pushIssue({
                  code: 'TEST_TARGET_SYMBOL_NOT_EXPORTED',
                  severity: 'ERROR',
                  componentId: spec.componentId,
                  filePath: file.path,
                  symbolName: tc.targetSymbol,
                  message: `El caso de prueba "${tc.id}" en "${file.path}" apunta al símbolo "${tc.targetSymbol}", pero "${sut.path}" solo exporta [${Array.from(sutExportNames).join(', ')}].`,
                  expected: Array.from(sutExportNames).join(', '),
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

  // 3. Validar uiComponents[].filePath
  for (const ui of spec.uiComponents || []) {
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
    declaredDependencies = {},
    declaredDevDependencies = {},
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
    })
    issues.push(...l1Issues)
  }

  // 2. Índice global de ficheros y símbolos exportados
  interface GlobalFileEntry {
    componentId: string
    path: string
    kind?: SpecFileKind
    exportsByName: Map<string, { name: string; kind?: SpecExportKind; signature?: string }>
    fromVerifiedDigest: boolean
  }
  const globalIndex = new Map<string, GlobalFileEntry>()

  // 2a. Indexar componentes VERIFIED desde ComponentInterfaceDigest (solo si no están en specsByComponent)
  for (const [compId, digest] of Object.entries(verifiedDigestsByComponent)) {
    if (specsByComponent[compId]) continue
    for (const df of digest.files || []) {
      const k = normKey(df.path)
      if (!k) continue
      const exportsByName = new Map<string, { name: string; kind?: SpecExportKind; signature?: string }>()
      for (const sym of df.exports || []) {
        exportsByName.set(sym, { name: sym })
      }
      globalIndex.set(k, {
        componentId: compId,
        path: normalizePosixDir(df.path),
        exportsByName,
        fromVerifiedDigest: true,
      })
    }
  }

  // 2b. Indexar todos los specs activos y detectar colisiones entre componentes
  for (const [compId, spec] of Object.entries(specsByComponent)) {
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
      const exportsByName = new Map<string, { name: string; kind?: SpecExportKind; signature?: string }>()
      for (const exp of file.exports) {
        exportsByName.set(exp.name, { name: exp.name, kind: exp.kind, signature: exp.signature })
      }
      globalIndex.set(k, {
        componentId: compId,
        path: normalizePosixDir(file.path),
        kind: file.kind,
        exportsByName,
        fromVerifiedDigest: false,
      })
    }
  }

  const dagAncestors = buildTransitiveDagAncestors(componentsGraph)
  const knownDeclaredPkgs = new Set<string>([
    ...Object.keys(declaredDependencies).map((k) => k.toLowerCase()),
    ...Object.keys(declaredDevDependencies).map((k) => k.toLowerCase()),
  ])

  const globalAdj = new Map<string, string[]>()

  // 3. Validar cada import interno, externo, dependsOnFiles y alineación DAG
  for (const [compId, spec] of Object.entries(specsByComponent)) {
    const comp = componentsGraph[compId]
    const ownerProject =
      projects.find((p) => p.projectId === (comp?.projectId || spec.projectId)) ||
      projects.find((p) => p.componentIds?.includes(compId))
    const specRootDir = comp?.projectRootDir || ownerProject?.rootDir || spec.projectRootDir
    const specSourceDir = ownerProject?.sourceDirectory
    const allowedAncestors = dagAncestors.get(compId) || new Set<string>()
    const specExternalPkgs = new Set(spec.externalDependencies.map((d) => d.packageName.toLowerCase()))

    for (const file of spec.files) {
      const fileKey = normKey(file.path)
      const adjTargets = new Set<string>()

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
      for (const imp of file.imports) {
        if (imp.sourceType === 'external_package') {
          const basePkg = imp.from.startsWith('@')
            ? imp.from.split('/').slice(0, 2).join('/').toLowerCase()
            : imp.from.split('/')[0].toLowerCase()
          if (!specExternalPkgs.has(basePkg) && !knownDeclaredPkgs.has(basePkg)) {
            pushIssue({
              code: 'UNDECLARED_EXTERNAL_DEPENDENCY',
              severity: 'WARNING',
              componentId: compId,
              filePath: file.path,
              message: `"${file.path}" importa el paquete externo "${imp.from}" sin declararlo en externalDependencies ni en las dependencias del proyecto.`,
              expectedImpact: 'Fase 3 tendrá que inferir e instalar el paquete manualmente.',
            })
          }
          continue
        }

        if (imp.sourceType === 'builtin') continue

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

        let rowBroken = false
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

        for (const sym of imp.symbols) {
          // Soporte para imports/re-exports wildcard o namespace (`export * from '...'` / `import * as ns`)
          if (sym.name === '*') {
            if (target.exportsByName.size === 0 && !target.fromVerifiedDigest) {
              rowBroken = true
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
            continue
          }

          const exported = target.exportsByName.get(sym.name)
          if (!exported) {
            rowBroken = true
            const available = Array.from(target.exportsByName.keys())
            pushIssue({
              code: 'MISSING_EXPORTED_SYMBOL',
              severity: 'ERROR',
              componentId: compId,
              targetComponentId: target.componentId,
              filePath: file.path,
              symbolName: sym.name,
              message: `"${file.path}" (${compId}) importa el símbolo "${sym.name}" desde "${target.path}" (${target.componentId}), pero no existe en sus exports [${available.join(', ') || 'ninguno'}].`,
              expected: `Uno de: [${available.join(', ')}]`,
              actual: sym.name,
              expectedImpact: 'Error garantizado de símbolo no exportado (TS2305 / ImportError) en compilación.',
            })
          } else if (!sym.typeOnly && isPureTypeKind(exported.kind)) {
            rowBroken = true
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

      globalAdj.set(fileKey, Array.from(adjTargets))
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
  for (const [compId, fixSpec] of Object.entries(fixSpecsByComponent)) {
    const activeSpec = specsByComponent[compId]
    if (!activeSpec) continue
    for (const preserved of fixSpec.preservedContracts || []) {
      const resolvedPreserved = resolveInternalSpecPath({
        rawTarget: preserved.filePath,
        projectRootDir: activeSpec.projectRootDir,
        lookup: globalIndex,
        isBarrel: (e) => e.kind === 'barrel',
      })
      const target = resolvedPreserved?.entry
      const exp = target?.exportsByName.get(preserved.symbolName)
      if (!exp || (preserved.kind && exp.kind && exp.kind !== preserved.kind)) {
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
    spec,
    file,
    mode,
    allSpecsByComponent = {},
    verifiedDigestsByComponent = {},
    fixSpec,
    extraErrorsToFix,
    extraRepairInstructions,
  } = params

  // Construir mapa rápido de exports por fichero para enriquecer imports con firmas exactas
  const fileExportsMap = new Map<
    string,
    { componentId: string; path: string; kind: SpecFileKind; exports: Map<string, SpecExport> }
  >()
  for (const [cid, sp] of Object.entries({ [spec.componentId]: spec, ...allSpecsByComponent })) {
    for (const sf of sp.files) {
      const em = new Map<string, SpecExport>()
      for (const e of sf.exports) em.set(e.name, e)
      fileExportsMap.set(normKey(sf.path), {
        componentId: cid,
        path: normalizePosixDir(sf.path),
        kind: sf.kind,
        exports: em,
      })
    }
  }
  const digestExportsMap = new Map<string, { componentId: string; path: string; exports: Set<string> }>()
  for (const [cid, digest] of Object.entries(verifiedDigestsByComponent)) {
    for (const df of digest.files || []) {
      digestExportsMap.set(normKey(df.path), {
        componentId: cid,
        path: normalizePosixDir(df.path),
        exports: new Set(df.exports || []),
      })
    }
  }

  const consumedContracts: ResolvedConsumedContract[] = []
  const externalImports = file.imports.filter((i) => i.sourceType !== 'internal_file')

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
    consumedContracts.push({
      fromPath: canonicalFromPath,
      relativeImportPath: relPath,
      ownerComponentId: imp.ownerComponentId || targetInfo?.componentId || digestInfo?.componentId,
      symbols: imp.symbols.map((s) => {
        const resolvedExp = targetInfo?.exports.get(s.name)
        return {
          name: s.name,
          ...(s.alias ? { alias: s.alias } : {}),
          typeOnly: s.typeOnly,
          ...(resolvedExp ? { kind: resolvedExp.kind, signature: resolvedExp.signature } : {}),
        }
      }),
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
    exportsToDefine: file.exports,
    consumedContracts,
    externalImports,
    ...(file.sutPath ? { sutPath: file.sutPath } : {}),
    ...(file.pairedTestPath ? { pairedTestPath: file.pairedTestPath } : {}),
    testCases: file.testCases || [],
    constraints: [...(file.constraints || []), ...(spec.summary.invariants || [])],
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

  const exportedInterfaces = file.exports
    .filter((e) => e.kind === 'interface' || e.kind === 'type' || e.kind === 'enum' || e.kind === 'const')
    .map((e) => `${e.kind} ${e.name}: ${e.signature}`)
  const exportedMethods = file.exports
    .filter((e) => e.kind === 'class' || e.kind === 'function')
    .map((e) => `${e.kind} ${e.name}: ${e.signature}`)

  const consumedSummaries = consumedContracts.map((c) => {
    const syms = c.symbols
      .map((s) => `${s.typeOnly ? 'type ' : ''}${s.name}${s.signature ? ` (${s.signature})` : ''}`)
      .join(', ')
    return `from "${c.relativeImportPath}" [${c.fromPath}]: ${syms}`
  })

  const subagentTask: SubagentFileTaskInput = {
    id_componente: spec.componentId,
    mode,
    ...(file.kind === 'test' ? { ruta_test: file.path } : { ruta_codigo: file.path }),
    depends_on_files: partialJson.dependsOnFiles,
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
    responsabilidad_e_invariantes: [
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
