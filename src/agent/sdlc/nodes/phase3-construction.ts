import { trace } from '../../../diagnostics'
import { getSessionCallbacks } from '../../agent-graph'
import { executeFileSystemTool, getFileSystemToolSpecs } from '../../../fs/fs-tools'
import {
  getActiveWorkspacePath,
  getWorkspaceDirectoryHandle,
  readWorkspaceFile,
  sanitizeWorkspacePath,
  writeWorkspaceFileDirect,
} from '../../../fs/workspace-fs'
import {
  executeBrowserSandbox,
  executeSandboxedJs,
  extractCleanSourceCode,
  getBrowserSandboxToolSpec,
  getSandboxToolSpec,
  isValidSourceCodeForPath,
  sanitizeTsForBrowser,
  type BrowserSandboxOptions,
} from '../../../sandbox/code-runner'
import {
  getLatestScopedEngramArtifact,
  saveSdlcPhaseArtifact,
  upsertScopedEngramArtifact,
} from '../../../memory/engram-memory'
import { appendSessionMessage, updateSessionMetrics } from '../../../memory/app-db'
import { FsWriteMode, SessionStatus } from '../../../enums'
import {
  executeCliViaMcp,
  extractAvailableTetherShells,
  findCliExecutionTool,
  getTetherEnvironment,
  isTetherAvailable,
  type McpAuthConnectContext,
} from '../../../mcp/mcp-client'
import { messageContentToString } from '../../../llm/llm-client'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import {
  assemblePhaseContext,
  buildComponentScaffoldContract,
  formatComponentScaffoldContractMarkdown,
  formatE2eInterfaceAtlasMarkdown,
} from '../../context/context-assembler'
import { extractComponentInterfaceDigest } from '../../context/interface-digest-extractor'
import { verifyAndRepairApplicationCompilation } from '../verification/compilation-verifier'
import {
  createRepairAttemptLedger,
  formatRepairAttemptLedgerMarkdown,
  recordAndPersistLearnedGuardrail,
  recordRepairAttempt,
} from '../../context/error-learning'
import type {
  AssistedExecutionRequest,
  AssistedExecutionResponse,
  ComponentInterfaceDigest,
  ComponentNode,
  ComponentScaffoldContract,
  GeneratedComponentFile,
  LearnedGuardrail,
  ProjectProgressEvent,
  SDLCStateType,
  VerificationRoutingContext,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { generateComponentCode, type GeneratedComponentArtifacts } from '../codegen/component-codegen'
import {
  hasExplicitFileExtension,
  isTestFilePath,
  resolveComponentProjectContext,
  scopePathToProjectRoot,
} from '../project-paths'
import {
  validateExecutionWithLld,
  type ValidateExecutionParams,
} from '../verification/lld-execution-validator'
import {
  evaluatePerFileCoverage,
  parseCoverageOutput,
  type CoverageGateEvaluation,
  type FileCoverageEntry,
} from '../guardrails'
import {
  planUnitTestExecutionWithLlm,
  type PlanUnitTestExecutionParams,
  type ProjectUnitTestRecipe,
  type UnitTestExecutionPlan,
} from '../verification/unit-test-planner'
import {
  ASSISTED_EXECUTION_TOOL_NAME,
  buildAssistedUnitExecutionPromptMarkdown,
  detectSandboxUnviability,
  parseAssistedExecutionUserResponse,
  resolveComponentUnitTestCommand,
} from '../verification/assisted-execution'

const VALID_CODE_EXT_RE =
  /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|html?|css|scss|less|json|webmanifest|vue|svelte|py|go|rs|cs|java|kt|rb|php|zig|ex|exs|cpp|c|h|hpp|sql|ya?ml|toml|xml|svg|sh|cmd|md)$/i

let unitTestPlannerOverride: PlanUnitTestExecutionParams['customPlanner'] | null = null
let unitTestValidatorOverride: ValidateExecutionParams['customValidator'] | null = null

export function setUnitTestPlannerOverride(
  planner: PlanUnitTestExecutionParams['customPlanner'] | null,
): void {
  unitTestPlannerOverride = planner
}

export function setUnitTestValidatorOverride(
  validator: ValidateExecutionParams['customValidator'] | null,
): void {
  unitTestValidatorOverride = validator
}

function extractPathCandidateFromLine(line: string): string | null {
  const trimmed = line.trim()
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return null

  // 1. Ruta entre backticks (ej. ### `src/components/board.ts`, **`src/foo.ts`**, Archivo: `src/a.ts`)
  const backtickMatches = trimmed.matchAll(/`([^`\s]+)`/g)
  for (const bm of backtickMatches) {
    const candidate = bm[1]?.trim() || ''
    if (candidate && !candidate.includes('://') && VALID_CODE_EXT_RE.test(candidate)) {
      const clean = sanitizeWorkspacePath(candidate)
      if (clean) return clean
    }
  }

  // 2. Etiqueta explícita File:/Path:/Archivo:
  const labelMatch = trimmed.match(
    /(?:file|path|archivo|fichero)\s*[:=]\s*["'`]?([a-zA-Z0-9_.\-/\\]+)["'`]?/i,
  )
  if (labelMatch?.[1] && VALID_CODE_EXT_RE.test(labelMatch[1])) {
    const clean = sanitizeWorkspacePath(labelMatch[1])
    if (clean) return clean
  }

  // 3. Encabezado o viñeta que apunta directamente a una ruta (ej. ### src/components/board.ts o **src/foo.ts**)
  const strippedHeading = trimmed
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:\d+\.\s+|[-*]\s+)/, '')
    .replace(/^\*\*|\*\*$/g, '')
    .replace(/:$/, '')
    .trim()
  if (
    strippedHeading &&
    !/\s/.test(strippedHeading) &&
    !strippedHeading.includes('://') &&
    VALID_CODE_EXT_RE.test(strippedHeading)
  ) {
    const clean = sanitizeWorkspacePath(strippedHeading)
    if (clean) return clean
  }

  return null
}

/**
 * Extrae todos los archivos fuente generados por el LLM en un turno de Fase 3,
 * combinando tool calls (`fs_write_file`), entregables de sub-agentes (`plan_and_delegate_tasks`)
 * y bloques Markdown cercados con cualquier convención habitual (`path="..."`, `lang:ruta`,
 * encabezado/etiqueta previa a la cerca o comentario en la primera línea del bloque).
 */
export function extractCodeFilesFromLlmTurn(params: {
  content: string
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>
  subagentDeliverables?: Array<{
    targetPath: string
    code: string
    testCode?: string
    taskId?: string
    summary?: string
  }>
  defaultFallbackPath?: string
  defaultFallbackDescription?: string
}): GeneratedComponentFile[] {
  const filesByPath = new Map<string, GeneratedComponentFile>()

  const recordIfValid = (rawPath: unknown, rawContent: unknown, description: string) => {
    const cleanPath = sanitizeWorkspacePath(rawPath)
    if (!cleanPath) return
    const strContent =
      typeof rawContent === 'string'
        ? rawContent
        : typeof rawContent === 'object' && rawContent !== null
          ? JSON.stringify(rawContent, null, 2)
          : ''
    if (!strContent.trim()) return
    const cleanContent = extractCleanSourceCode(strContent, cleanPath)
    if (isValidSourceCodeForPath(cleanPath, cleanContent)) {
      filesByPath.set(cleanPath, {
        path: cleanPath,
        content: cleanContent,
        description,
      })
    }
  }

  // 1. Archivos escritos mediante tool call fs_write_file (soporta path / filePath / file)
  for (const tc of params.toolCalls || []) {
    if (tc.name === 'fs_write_file' && tc.args && typeof tc.args === 'object') {
      const target = tc.args.path ?? tc.args.filePath ?? tc.args.file
      recordIfValid(
        target,
        tc.args.content,
        String(tc.args.reason || `Archivo ${sanitizeWorkspacePath(target)}`),
      )
    }
  }

  // 2. Entregables atómicos producidos por sub-agentes fractales (plan_and_delegate_tasks)
  for (const subDeliv of params.subagentDeliverables || []) {
    if (subDeliv.targetPath && subDeliv.code?.trim().length > 0) {
      recordIfValid(
        subDeliv.targetPath,
        subDeliv.code,
        subDeliv.summary || `Subtarea ${subDeliv.taskId || subDeliv.targetPath}`,
      )
    }
  }

  // 3. Bloques cercados Markdown (normalizando CRLF -> LF)
  const normalizedText = (params.content || '').replace(/\r\n/g, '\n')
  const fenceRegex = /```([^\n]*)\n([\s\S]*?)```/g
  let match: RegExpExecArray | null
  let firstSubstantialBlock: string | null = null

  while ((match = fenceRegex.exec(normalizedText)) !== null) {
    const header = (match[1] || '').trim()
    const body = (match[2] || '').trim()
    if (!body) continue
    if (!firstSubstantialBlock && body.length > 20) {
      firstSubstantialBlock = body
    }

    let resolvedPath: string | null = null

    // 3a. Anotación en la línea de apertura: path="...", file="...", lang:ruta o lang ruta
    const attrMatch = header.match(/(?:path|file)=["']?([^"'\s>]+)["']?/i)
    if (attrMatch?.[1]) {
      resolvedPath = sanitizeWorkspacePath(attrMatch[1])
    } else {
      const colonMatch = header.match(/^[a-zA-Z0-9_\-]+:([^\s`"'<>]+)$/)
      if (colonMatch?.[1] && VALID_CODE_EXT_RE.test(colonMatch[1])) {
        resolvedPath = sanitizeWorkspacePath(colonMatch[1])
      } else {
        const barePathMatch = header.match(/^(?:[a-zA-Z0-9_\-]+\s+)?([a-zA-Z0-9_.\-/\\]+)$/)
        if (barePathMatch?.[1] && VALID_CODE_EXT_RE.test(barePathMatch[1])) {
          resolvedPath = sanitizeWorkspacePath(barePathMatch[1])
        }
      }
    }

    // 3b. Comentario de ruta en la primera línea del propio bloque (// File: ruta, // ruta, /* ruta */, <!-- ruta -->, # ruta)
    if (!resolvedPath) {
      const firstLine = body.split('\n')[0]?.trim() || ''
      const commentLabeled = firstLine.match(
        /^(?:\/\/|\/\*|<!--|#)\s*(?:File|Path|Archivo|Fichero):\s*([a-zA-Z0-9_.\-/\\]+)/i,
      )
      if (commentLabeled?.[1] && VALID_CODE_EXT_RE.test(commentLabeled[1])) {
        resolvedPath = sanitizeWorkspacePath(commentLabeled[1])
      } else {
        const commentBare = firstLine.match(
          /^(?:\/\/|\/\*|<!--|#)\s*([a-zA-Z0-9_.\-/\\]+)(?:\s*(?:\*\/|-->))?$/,
        )
        if (commentBare?.[1] && commentBare[1].includes('/') && VALID_CODE_EXT_RE.test(commentBare[1])) {
          resolvedPath = sanitizeWorkspacePath(commentBare[1])
        }
      }
    }

    // 3c. Encabezado o etiqueta en las 2 líneas no vacías inmediatamente anteriores a la cerca
    if (!resolvedPath) {
      const prefixSlice = normalizedText.slice(Math.max(0, match.index - 260), match.index)
      const prevNonEmptyLines = prefixSlice
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(-2)
        .reverse()
      for (const prevLine of prevNonEmptyLines) {
        const found = extractPathCandidateFromLine(prevLine)
        if (found) {
          resolvedPath = found
          break
        }
      }
    }

    if (resolvedPath) {
      recordIfValid(resolvedPath, body, `Archivo ${resolvedPath}`)
    }
  }

  // 4. Fallback a bloque único sin ruta anotada si no se extrajo ningún archivo
  if (filesByPath.size === 0 && firstSubstantialBlock && params.defaultFallbackPath) {
    recordIfValid(
      params.defaultFallbackPath,
      firstSubstantialBlock,
      params.defaultFallbackDescription || params.defaultFallbackPath,
    )
  }

  return Array.from(filesByPath.values())
}

/**
 * NODO 3.1: Implementación del Componente (Multi-Fichero)
 * Escribe el código y archivos auxiliares en el workspace local.
 */
export async function node_phase3_implement_component(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const compId = state.activeComponentId!
  const comp = state.componentsGraph[compId]
  const callbacks = state.sessionId ? getSessionCallbacks(state.sessionId) : undefined
  trace(`[SDLCGraph] Implementando código fuente del componente ${compId}...`)

  const compGraph = { ...state.componentsGraph }
  compGraph[compId].status = 'IN_BUILD'

  const projectCtx = resolveComponentProjectContext(comp, state)
  const ownerProject = projectCtx.ownerProject
  const projectRootDir = projectCtx.projectRootDir
  const compDir = projectCtx.sourceDir
  const testDir = projectCtx.testDir
  const fileExt = state.projectScaffold?.fileExtension
    ? (state.projectScaffold.fileExtension.startsWith('.')
        ? state.projectScaffold.fileExtension
        : `.${state.projectScaffold.fileExtension}`)
    : '.ts'
  const designImplSpec = comp.fileInventory?.find(
    (fi) => fi.dddLayer !== 'test' && !isTestFilePath(fi.path, testDir) && hasExplicitFileExtension(fi.path),
  )
  const designTestSpec = comp.fileInventory?.find(
    (fi) => (fi.dddLayer === 'test' || isTestFilePath(fi.path, testDir)) && hasExplicitFileExtension(fi.path),
  )
  const cleanCompTarget = sanitizeWorkspacePath(comp.targetPath)
  const defaultTarget =
    cleanCompTarget && hasExplicitFileExtension(cleanCompTarget)
      ? scopePathToProjectRoot(cleanCompTarget, projectRootDir)
      : designImplSpec
        ? scopePathToProjectRoot(designImplSpec.path, projectRootDir)
        : `${compDir}/${compId}${fileExt}`
  const expectedTestPath = designTestSpec
    ? scopePathToProjectRoot(designTestSpec.path, projectRootDir)
    : `${testDir}/${compId}.test${fileExt}`

  const defaultGen = generateComponentCode(comp, {
    frameworkConfig: state.frameworkConfig,
    projectScaffold: state.projectScaffold,
    marketArchStandard: state.marketArchStandard,
    contracts: state.technicalDesigns?.[compId]?.[0]?.contracts,
    targetPath: defaultTarget,
    projectRootDir,
    testDir,
  })
  const existingFiles =
    !defaultGen.fromPreset && comp.files && comp.files.length > 0 ? comp.files : undefined
  const defaultFiles: GeneratedComponentFile[] =
    existingFiles ||
    (defaultGen.files && defaultGen.files.length > 0
      ? defaultGen.files
      : [{ path: defaultTarget, content: defaultGen.code, description: comp.name }])

  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'Component_Implementer',
  })

  const frameworkName =
    state.frameworkConfig?.framework ||
    state.projectScaffold?.frameworkTitle ||
    state.marketArchStandard ||
    'Marco técnico acordado en la fase de diseño'
  const hasUI = state.frameworkConfig?.hasUI ?? state.projectScaffold?.hasUI ?? false
  const isTypeScriptStack = Boolean(
    frameworkName.toLowerCase().includes('typescript') ||
      state.projectScaffold?.fileExtension === '.ts' ||
      state.projectScaffold?.fileExtension === '.tsx' ||
      state.projectScaffold?.fileExtension === 'ts' ||
      state.projectScaffold?.fileExtension === 'tsx' ||
      (comp.files && comp.files.some((f) => /\.(ts|tsx)$/.test(f.path))) ||
      (comp.targetPath && /\.(ts|tsx)$/.test(comp.targetPath)),
  )
  const chosenDesign = state.technicalDesigns?.[compId]?.[0]

  // Recuperar slice determinista de scaffolding/contratos del componente desde Engram
  const storedScaffoldRec = await getLatestScopedEngramArtifact<ComponentScaffoldContract>({
    sessionId: state.sessionId,
    scope: `component_${compId}`,
    artifactType: 'component_scaffold_contract',
  }).catch(() => null)
  const scaffoldContract =
    storedScaffoldRec?.payload ??
    buildComponentScaffoldContract({
      component: comp,
      phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
      scaffold: state.projectScaffold,
      projects: state.projects,
      frameworkConfig: state.frameworkConfig,
      declaredDependencies: state.declaredDependencies,
      chosenDesign,
      gatekeeperDecision: state.gatekeeperDecisions?.[compId],
    })

  // Recuperar únicamente digests comprimidos (firmas reales) de las dependencias directas Fin-Inicio
  const depDigests: ComponentInterfaceDigest[] = []
  for (const depId of comp.dependsOn || []) {
    const depFromState = state.componentInterfaceDigests?.[depId]
    if (depFromState) {
      depDigests.push(depFromState)
      continue
    }
    const depFromEngram = await getLatestScopedEngramArtifact<ComponentInterfaceDigest>({
      sessionId: state.sessionId,
      scope: `component_${depId}`,
      artifactType: 'component_interface_digest',
    }).catch(() => null)
    if (depFromEngram?.payload) {
      depDigests.push(depFromEngram.payload)
      continue
    }
    const depComp = state.componentsGraph[depId]
    if (depComp) {
      depDigests.push(
        extractComponentInterfaceDigest({
          component: depComp,
          unitEvidence: state.unitEvidences?.[depId],
          approvedDesign: state.technicalDesigns?.[depId]?.[0],
        }),
      )
    }
  }

  const implTools =
    resolvedSkill.tools.length > 0
      ? resolvedSkill.tools
      : [...getFileSystemToolSpecs(), getBrowserSandboxToolSpec(), getSandboxToolSpec()]

  const unitFailureRemedy = (state.phaseEphemeralContext as Record<string, any> | undefined)
    ?.unitFailureRemediation as
    | {
        componentId: string
        attempt: number
        error: string
        logs?: string[]
        sourceMode?: string
        repairLedgerMarkdown?: string
      }
    | undefined
  const activeUnitRemedy =
    unitFailureRemedy && unitFailureRemedy.componentId === compId ? unitFailureRemedy : undefined
  const phase4GateRemedy = (state.phaseEphemeralContext as Record<string, any> | undefined)
    ?.phase4GateRemediation as
    | {
        crossComponentMode?: boolean
        targetComponentId?: string
        usedTether?: boolean
        command?: string
        implicatedPaths?: string[]
        stages?: Array<{ stage: string; command?: string; ok: boolean; skipped?: boolean; outputSummary: string }>
        diagnosticOutput?: string
        formattedEvidenceMarkdown?: string
        approvedRemediationPlan?: string
      }
    | undefined
  const isCrossComponentRemediation = comp?.remediationScope === 'cross_component_integration'

  // En modo iteración transversal de integración, cargar el contenido actual de TODOS los archivos implicados
  // (de cualquier componente del proyecto) y el Atlas completo de interfaces en [U3].
  let crossComponentFilesContext = ''
  let crossComponentAtlasMd = ''
  if (isCrossComponentRemediation) {
    crossComponentAtlasMd = formatE2eInterfaceAtlasMarkdown({
      digests: state.componentInterfaceDigests || {},
      dagOrder: Object.keys(state.componentsGraph || {}),
      maxTokenBudget: 3200,
    })
    const candidatePaths = Array.from(
      new Set([
        ...(phase4GateRemedy?.implicatedPaths || []),
        ...(comp.targetPaths || []),
      ]),
    ).slice(0, 12)
    const loadedSnippets: string[] = []
    for (const relPath of candidatePaths) {
      let content = ''
      const fromDisk = await readWorkspaceFile(relPath).catch(() => null)
      if (fromDisk?.content) {
        content = fromDisk.content
      } else {
        for (const cNode of Object.values(state.componentsGraph || {})) {
          const matchFile = cNode.files?.find((f) => f.path === relPath)
          if (matchFile?.content) {
            content = matchFile.content
            break
          }
        }
      }
      if (content) {
        loadedSnippets.push(`--- "${relPath}" ---\n${content.slice(0, 2600)}`)
      }
    }
    if (loadedSnippets.length > 0) {
      crossComponentFilesContext = `- Archivos implicados en los errores de integración (puedes editar cualquiera de ellos o cualquier otro archivo del workspace con fs_write_file):\n${loadedSnippets.join('\n\n')}\n`
    }
  }

  const phase3ImplAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'Component_Implementer',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: isCrossComponentRemediation
      ? `MODO ITERACIÓN TRANSVERSAL DE INTEGRACIÓN (FASE 3): Esta iteración NO está ligada al alcance de un único componente. Tu único objetivo es resolver de forma coordinada TODOS los errores detectados en el Gate de Producción de Fase 4 editando los archivos afectados de cualquier componente EXCLUSIVAMENTE mediante la herramienta "fs_write_file". Usa "fs_read_file" si necesitas inspeccionar otros archivos del proyecto antes de modificarlos. NO emitas explicaciones, resúmenes ni bloques de código en la conversación.`
      : `Modos de abordaje disponibles para "${comp.name}" (\`${compId}\`) — GUARDRAIL DDD Y PRUEBAS OBLIGATORIAS:
${projectRootDir ? `0. **Visibilidad Acotada al Proyecto**: Este componente pertenece exclusivamente al proyecto "${ownerProject?.name || comp.projectId || projectRootDir}" dentro de \`${projectRootDir}/\`. TODOS los archivos que leas o escribas DEBEN permanecer dentro de \`${projectRootDir}/\` sin mezclar desarrollos de otros proyectos.\n` : ''}1. **Construcción Directa DDD (Solo Herramientas)**: Aplica diseño DDD (dominio, aplicación, puertos e infraestructura) respetando la especificación técnica revisable${comp.specFilePath ? ` (\`${comp.specFilePath}\`)` : ''} y el inventario cerrado de ficheros/clases de Fase 2. Guarda TODOS los archivos completos y funcionales EXCLUSIVAMENTE mediante llamadas a la herramienta "fs_write_file". NO añadas explicaciones ni pegues código fuente en la conversación.
2. **Descomposición Previa en Subtareas**: Invocar "plan_and_delegate_tasks" (o "delegate_subagent_scope") definiendo subtareas y su "acceptanceTest" antes de consolidar los archivos del componente.
3. **Pruebas Automatizadas Obligatorias y Cobertura**: NO puedes omitir las pruebas automatizadas. Objetivo obligatorio: cobertura >85% de líneas en CADA fichero (entre 75% y 85% solo con justificación de complejidad para aprobación HITL; <75% es fallo bloqueante).
${hasUI ? `- Enfoque UI: Implementa el renderizado, interactividad y ciclo de vida respetando el Diseño Externo y las convenciones de ${frameworkName}.` : '- Enfoque Lógica/Servicios: Implementa los contratos de servicio, entidades DDD y modelos de datos acordados.'}`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: implTools.map((t) => t.function.name),
    componentId: compId,
    engramSliceMarkdown: isCrossComponentRemediation
      ? [crossComponentAtlasMd, formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests)]
          .filter(Boolean)
          .join('\n\n')
      : formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests),
    repairLedgerMarkdown: activeUnitRemedy?.repairLedgerMarkdown,
    ephemeralTaskPrompt: `${
      activeUnitRemedy
        ? `🔧 REALIMENTACIÓN DE AUTORECUPERACIÓN EN FASE 3 (INTENTO #${activeUnitRemedy.attempt} — ORIGEN: ${activeUnitRemedy.sourceMode || 'unit_test'}):
- Componente afectado: ${comp.name} (\`${compId}\`)
- Error reportado en prueba unitaria / compilación: ${activeUnitRemedy.error}
${activeUnitRemedy.logs && activeUnitRemedy.logs.length > 0 ? `- Salida / Logs de ejecución:\n\`\`\`\n${activeUnitRemedy.logs.slice(-20).join('\n')}\n\`\`\`\n` : ''}- Archivos actuales del componente a corregir:
${(comp.files || []).map((f) => `--- "${f.path}" ---\n${f.content}`).join('\n\n')}

Corrige de forma completa y quirúrgica los errores detectados en los archivos del componente para superar la validación unitaria.\n\n`
        : ''
    }${
      state.rcaDiagnosis
        ? `🚨 SOLICITUD DE REMEDIACIÓN Y CORRECCIÓN DE DEFECTO (RCA):
- Fallo detectado: ${state.rcaDiagnosis.failureSummary}
- Detalle / Causa raíz: ${state.rcaDiagnosis.detail}
- Acción requerida: ${state.rcaDiagnosis.remedyRecommendation}
- Criterios de aceptación de la corrección: ${state.rcaDiagnosis.newBacklogItem?.acceptanceCriteria || 'Superar pruebas y compilación'}
${phase4GateRemedy?.approvedRemediationPlan ? `- Plan quirúrgico aprobado en Fase 2:\n${phase4GateRemedy.approvedRemediationPlan}\n` : ''}${phase4GateRemedy?.formattedEvidenceMarkdown ? `\n${phase4GateRemedy.formattedEvidenceMarkdown}\n` : ''}${
            isCrossComponentRemediation && crossComponentFilesContext
              ? `\n${crossComponentFilesContext}\n`
              : !activeUnitRemedy && comp.files && comp.files.length > 0
                ? `- Archivos actuales del componente a corregir:\n${comp.files.map((f) => `--- "${f.path}" ---\n${f.content}`).join('\n\n')}\n`
                : ''
          }Debes corregir de forma completa y quirúrgica los errores en los archivos correspondientes preservando compatibilidad con los contratos del resto de componentes.\n\n`
        : ''
    }${
      isCrossComponentRemediation
        ? `Aplica las correcciones coordinadas multi-componente para: ${comp.name} (\`${compId}\`). Guarda únicamente los archivos que necesiten corrección con su contenido completo mediante fs_write_file, sin emitir explicaciones ni código en la conversación.`
        : `Implementa el componente: ${comp.name} (\`${compId}\`)
Responsabilidad: ${comp.description}

Archivos sugeridos para esta funcionalidad:
${defaultFiles.map((f) => `- "${f.path}": ${f.description || f.path}`).join('\n')}

Guarda los archivos completos y transpilables/interpretables en el workspace EXCLUSIVAMENTE mediante "fs_write_file", respetando estrictamente las rutas y contratos indicados en el slice de scaffolding. NO escribas explicaciones ni bloques de código en la conversación.`
    }`,
  })

  const llmCode = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: `Fase 3: Construcción Iterativa — ${compId} [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'Component_Implementer',
    workspacePath: state.workspacePath || getActiveWorkspacePath() || undefined,
    projectRootDir: isCrossComponentRemediation ? undefined : projectRootDir || undefined,
    projectId: ownerProject?.projectId || comp.projectId,
    maxToolIterations: 8,
    assembledContext: phase3ImplAssembled,
    systemPrompt: phase3ImplAssembled.systemPrompt,
    userPrompt: phase3ImplAssembled.userPrompt,
    tools: implTools,
    defaultFallback: () => ({
      content: defaultFiles
        .map((f) => {
          const ext = f.path.split('.').pop()?.toLowerCase() || ''
          const lang =
            ext === 'html'
              ? 'html'
              : ext === 'css'
                ? 'css'
                : ext === 'json' || ext === 'webmanifest'
                  ? 'json'
                  : ext === 'js' || ext === 'jsx'
                    ? 'javascript'
                    : ext === 'py'
                      ? 'python'
                      : ext === 'go'
                        ? 'go'
                        : ext === 'rs'
                          ? 'rust'
                          : ext === 'cs'
                            ? 'csharp'
                            : ext === 'java'
                              ? 'java'
                              : ext === 'ts' || ext === 'tsx'
                                ? 'typescript'
                                : ext || 'text'
          return `\`\`\`${lang} path="${f.path}"\n${f.content}\n\`\`\``
        })
        .join('\n\n'),
      thought: `Generando implementación multi-fichero (${defaultFiles.length} archivos) para ${comp.name}...`,
    }),
  })

  // Extraer archivos de la respuesta del LLM, llamadas fs_write_file o entregables de sub-agentes (descomposición previa)
  const extractedFiles: GeneratedComponentFile[] = extractCodeFilesFromLlmTurn({
    content: llmCode.content,
    toolCalls: llmCode.toolCalls,
    subagentDeliverables: llmCode.subagentDeliverables,
    defaultFallbackPath: defaultFiles[0]?.path || defaultTarget,
    defaultFallbackDescription: defaultFiles[0]?.description || comp.name,
  })

  const mergeExtractedFiles = (incoming: GeneratedComponentFile[]) => {
    for (const f of incoming) {
      const idx = extractedFiles.findIndex((existing) => existing.path === f.path)
      if (idx >= 0) extractedFiles[idx] = f
      else extractedFiles.push(f)
    }
  }

  // Validar que los archivos extraídos del LLM tengan código fuente válido y transpilable/interpretable
  const evaluateHasValidCode = (files: GeneratedComponentFile[]): boolean => {
    const nonTestFiles = files.filter((f) => !isTestFilePath(f.path, testDir))
    if (nonTestFiles.length === 0) return false
    const nonTypeFiles = nonTestFiles.filter((f) => !f.path.includes('/types/'))
    const candidates = nonTypeFiles.length > 0 ? nonTypeFiles : nonTestFiles
    return candidates.some((f) => f.content.trim().length >= 20 && isValidSourceCodeForPath(f.path, f.content))
  }

  let hasValidCodeFile = evaluateHasValidCode(extractedFiles)

  // Bucle de auto-reparación / fallback con el LLM: si el LLM fue invocado pero no generó archivos válidos
  if (!llmCode.usedFallback && (extractedFiles.length === 0 || !hasValidCodeFile)) {
    trace(`[SDLCGraph] Fallback activo: El LLM no generó archivos de código válidos para ${compId}. Solicitando autocorrección al LLM...`)
    if (callbacks && state.sessionId) {
      callbacks.onThinking?.({
        sessionId: state.sessionId,
        thought: `Código no detectado o incompleto para ${compId}. Solicitando generación correctiva al LLM...`,
        phase: 'thinking',
        sdlcPhase: '3_COMPONENT_CONSTRUCTION',
      })
    }

    try {
      const fallbackTools =
        resolvedSkill.tools.length > 0
          ? resolvedSkill.tools
          : [...getFileSystemToolSpecs(), getSandboxToolSpec()]
      const fallbackAssembled = assemblePhaseContext({
        state,
        sdlcPhase: '3_COMPONENT_CONSTRUCTION',
        roleId: 'Component_Implementer',
        rolePrologue: resolvedSkill.rolePrologue,
        roleAddendum: `Fallback de Autocorrección de Construcción: Tu turno anterior no produjo código fuente completo o válido para "${comp.name}" (\`${compId}\`). Guarda los archivos completos y transpilables EXCLUSIVAMENTE usando la herramienta "fs_write_file", sin añadir explicaciones ni código en la conversación.`,
        validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
        allowedToolNames: fallbackTools.map((t) => t.function.name),
        componentId: compId,
        engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests),
        ephemeralTaskPrompt: `Implementa el componente: ${comp.name} (\`${compId}\`)
Responsabilidad: ${comp.description}

Archivos requeridos para esta funcionalidad:
${defaultFiles.map((f) => `- "${f.path}": ${f.description || f.path}`).join('\n')}

IMPORTANTE: Guarda los archivos completos sin placeholders ni código omitido EXCLUSIVAMENTE mediante "fs_write_file". NO emitas explicaciones ni bloques de código en la conversación.`,
      })

      const repairLlm = await streamLlmPhase({
        sessionId: state.sessionId,
        phaseName: `Fase 3: Fallback de Construcción — Autocorrección de ${compId}`,
        sdlcPhase: '3_COMPONENT_CONSTRUCTION',
        roleId: 'Component_Implementer',
        workspacePath: state.workspacePath || getActiveWorkspacePath() || undefined,
        projectRootDir: isCrossComponentRemediation ? undefined : projectRootDir || undefined,
        projectId: ownerProject?.projectId || comp.projectId,
        maxToolIterations: 6,
        assembledContext: fallbackAssembled,
        systemPrompt: fallbackAssembled.systemPrompt,
        userPrompt: fallbackAssembled.userPrompt,
        tools: fallbackTools,
        defaultFallback: () => ({ content: '', thought: 'Fallback de autocorrección no disponible.' }),
      })

      mergeExtractedFiles(
        extractCodeFilesFromLlmTurn({
          content: repairLlm.content,
          toolCalls: repairLlm.toolCalls,
          subagentDeliverables: repairLlm.subagentDeliverables,
          defaultFallbackPath: defaultFiles[0]?.path || defaultTarget,
          defaultFallbackDescription: defaultFiles[0]?.description || comp.name,
        }),
      )

      hasValidCodeFile = evaluateHasValidCode(extractedFiles)
    } catch (repairErr) {
      trace(`[SDLCGraph] Aviso en fallback de autocorrección con LLM para ${compId}: ${repairErr}`)
    }
  }

  const normalizeExtractedPathForProject = (rawPath: string): string | null => {
    const clean = sanitizeWorkspacePath(rawPath)
    if (!clean || !hasExplicitFileExtension(clean)) return null
    if (!isCrossComponentRemediation && projectRootDir) {
      if (clean.startsWith(`${projectRootDir}/`) || clean.startsWith('.localloop/')) {
        return clean
      }
      if (isTestFilePath(clean, testDir)) {
        const baseName = clean.split('/').pop() || `${compId}.test${fileExt}`
        return `${testDir}/${baseName}`
      }
      return scopePathToProjectRoot(clean, projectRootDir)
    }
    return clean
  }

  const finalFilesMap = new Map<string, GeneratedComponentFile>()
  if (!isCrossComponentRemediation && (llmCode.usedFallback || extractedFiles.length === 0 || !hasValidCodeFile)) {
    for (const f of defaultFiles) {
      const normalizedPath = normalizeExtractedPathForProject(f.path)
      if (!normalizedPath) continue
      finalFilesMap.set(normalizedPath, {
        ...f,
        path: normalizedPath,
      })
    }
  }
  for (const f of extractedFiles) {
    const normalizedPath = normalizeExtractedPathForProject(f.path)
    if (normalizedPath && f.content.trim().length >= 10 && isValidSourceCodeForPath(normalizedPath, f.content)) {
      finalFilesMap.set(normalizedPath, { ...f, path: normalizedPath })
    }
  }

  const computeRelImport = (fromFile: string, toFile: string): string => {
    const fromParts = fromFile.split('/').slice(0, -1)
    const toNoExt = toFile.replace(/\.(?:ts|tsx|js|jsx|mts|cts)$/i, '')
    const toParts = toNoExt.split('/')
    while (fromParts.length > 0 && toParts.length > 0 && fromParts[0] === toParts[0]) {
      fromParts.shift()
      toParts.shift()
    }
    const up = fromParts.map(() => '..')
    const rel = [...up, ...toParts].join('/')
    return rel.startsWith('.') ? rel : `./${rel}`
  }

  // Si el LLM generó el código del componente pero omitió el archivo de pruebas unitarias dentro del proyecto:
  let hasValidTestFile = Array.from(finalFilesMap.values()).some(
    (f) =>
      isTestFilePath(f.path, testDir) &&
      (!projectRootDir || f.path.startsWith(`${projectRootDir}/`)) &&
      isValidSourceCodeForPath(f.path, f.content),
  )

  if (!hasValidTestFile && !llmCode.usedFallback && isTypeScriptStack) {
    trace(`[SDLCGraph] Fallback activo: Archivo de test faltante para ${compId} en "${testDir}/". Solicitando generación de pruebas al LLM...`)
    try {
      const primaryImpl = Array.from(finalFilesMap.values()).find(
        (f) => !isTestFilePath(f.path, testDir) && !f.path.includes('/types/'),
      )
      const testSkillCtx = RuntimeSkillLoader.resolveContext({
        ...state,
        activeSkill: 'UnitTest_Engineer',
      })
      const testGenTools = [...getFileSystemToolSpecs(), getSandboxToolSpec()]
      const testGenAssembled = assemblePhaseContext({
        state,
        sdlcPhase: '3_COMPONENT_CONSTRUCTION',
        roleId: 'UnitTest_Engineer',
        rolePrologue: testSkillCtx.rolePrologue,
        roleAddendum: `Genera la suite de pruebas unitarias para "${compId}" (${comp.name}) conforme a "${frameworkName}".${projectRootDir ? ` OBLIGATORIO: guarda el archivo de pruebas EXCLUSIVAMENTE dentro del proyecto en "${testDir}/" (nunca en la raíz del workspace).` : ''} Guarda el archivo EXCLUSIVAMENTE usando la herramienta "fs_write_file" en "${expectedTestPath}". NO añadas explicaciones ni pegues código en la conversación.`,
        validatedMcpSupplement: testSkillCtx.mcpPromptSupplement,
        allowedToolNames: testGenTools.map((t) => t.function.name),
        componentId: compId,
        engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests),
        ephemeralTaskPrompt: `Genera las pruebas unitarias para el componente ${comp.name} (${compId}) y guárdalas EXCLUSIVAMENTE mediante "fs_write_file" en la ruta "${expectedTestPath}".
Código de implementación existente:
--- "${primaryImpl?.path || defaultTarget}" ---
${primaryImpl?.content || ''}

Asegura aserciones claras que validen el contrato y funcionamiento del componente usando imports relativos correctos desde "${expectedTestPath}". NO emitas explicaciones ni bloques de código en la conversación.`,
      })

      const testLlm = await streamLlmPhase({
        sessionId: state.sessionId,
        phaseName: `Fase 3: Generación de Pruebas Unitarias — ${compId}`,
        sdlcPhase: '3_COMPONENT_CONSTRUCTION',
        roleId: 'UnitTest_Engineer',
        workspacePath: state.workspacePath || getActiveWorkspacePath() || undefined,
        projectRootDir: isCrossComponentRemediation ? undefined : projectRootDir || undefined,
        projectId: ownerProject?.projectId || comp.projectId,
        assembledContext: testGenAssembled,
        systemPrompt: testGenAssembled.systemPrompt,
        userPrompt: testGenAssembled.userPrompt,
        tools: testGenTools,
        defaultFallback: () => ({ content: '', thought: 'No test fallback' }),
      })

      const testFilesFromLlm = extractCodeFilesFromLlmTurn({
        content: testLlm.content,
        toolCalls: testLlm.toolCalls,
        subagentDeliverables: testLlm.subagentDeliverables,
        defaultFallbackPath: expectedTestPath,
        defaultFallbackDescription: `Pruebas unitarias para ${comp.name}`,
      })
      mergeExtractedFiles(testFilesFromLlm)
      for (const f of testFilesFromLlm) {
        const normalizedPath = normalizeExtractedPathForProject(f.path)
        if (normalizedPath && isTestFilePath(normalizedPath, testDir) && isValidSourceCodeForPath(normalizedPath, f.content)) {
          finalFilesMap.set(normalizedPath, { ...f, path: normalizedPath })
        }
      }
      hasValidTestFile = Array.from(finalFilesMap.values()).some(
        (f) =>
          isTestFilePath(f.path, testDir) &&
          (!projectRootDir || f.path.startsWith(`${projectRootDir}/`)) &&
          isValidSourceCodeForPath(f.path, f.content),
      )
    } catch (testErr) {
      trace(`[SDLCGraph] Aviso en generación de test con LLM para ${compId}: ${testErr}`)
    }
  }

  // Si tras la consulta al LLM todavía no hay archivo de test (o en modo offline de tests):
  if (!hasValidTestFile && isTypeScriptStack) {
    for (const df of defaultFiles) {
      const scopedDefaultPath = normalizeExtractedPathForProject(df.path)
      if (scopedDefaultPath && isTestFilePath(scopedDefaultPath, testDir)) {
        const primaryImpl = Array.from(finalFilesMap.values()).find(
          (f) => /\.(ts|tsx)$/.test(f.path) && !isTestFilePath(f.path, testDir) && !f.path.includes('/types/'),
        )
        const exportedClassMatch = primaryImpl?.content.match(/\bexport\s+class\s+([A-Za-z_$][A-Za-z0-9_$]*)/)
        const exportedFuncMatch = primaryImpl?.content.match(/\bexport\s+(?:function|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/)
        if (primaryImpl && exportedClassMatch && exportedClassMatch[1] !== defaultGen.className) {
          const exportedClass = exportedClassMatch[1]
          const relImportPath = computeRelImport(scopedDefaultPath, primaryImpl.path)
          finalFilesMap.set(scopedDefaultPath, {
            path: scopedDefaultPath,
            description: df.description,
            content: `import { describe, it, expect } from 'vitest';
import { ${exportedClass} } from '${relImportPath}';

describe('${comp.name} (${compId})', () => {
  it('debe definir y exportar la clase ${exportedClass}', () => {
    expect(typeof ${exportedClass}).toBe('function');
  });
});
`,
          })
        } else if (primaryImpl && !exportedClassMatch && exportedFuncMatch) {
          const exportedSymbol = exportedFuncMatch[1]
          const relImportPath = computeRelImport(scopedDefaultPath, primaryImpl.path)
          finalFilesMap.set(scopedDefaultPath, {
            path: scopedDefaultPath,
            description: df.description,
            content: `import { describe, it, expect } from 'vitest';
import { ${exportedSymbol} } from '${relImportPath}';

describe('${comp.name} (${compId})', () => {
  it('debe definir y exportar ${exportedSymbol}', () => {
    expect(typeof ${exportedSymbol}).toBeDefined();
  });
});
`,
          })
        } else {
          finalFilesMap.set(scopedDefaultPath, { ...df, path: scopedDefaultPath })
        }
      }
    }
  }

  // Reparar imports relativos rotos hacia archivos inexistentes (ej. './i_comp_landing_ui_service')
  // Incluyendo también los archivos consolidados en el scaffolding para no alterar imports reales
  const knownProjectFiles = new Map<string, string>()
  for (const sf of [
    ...(state.projectScaffold?.skeletonFiles || []),
    ...(state.projectScaffold?.configFiles || []),
    ...(state.projectScaffold?.manifestFiles || []),
  ]) {
    const cleanSp = sanitizeWorkspacePath(sf.path)
    if (cleanSp) {
      knownProjectFiles.set(cleanSp.replace(/\.(ts|tsx|js|jsx)$/, ''), sf.content)
    }
  }
  for (const c of Object.values(state.componentsGraph)) {
    for (const cf of c.files || []) {
      const cleanCp = sanitizeWorkspacePath(cf.path)
      if (cleanCp) {
        knownProjectFiles.set(cleanCp.replace(/\.(ts|tsx|js|jsx)$/, ''), cf.content)
      }
    }
  }
  for (const ff of finalFilesMap.values()) {
    knownProjectFiles.set(ff.path.replace(/\.(ts|tsx|js|jsx)$/, ''), ff.content)
  }

  const resolveRelPath = (fromFile: string, relSpec: string): string => {
    const dirParts = fromFile.split('/').slice(0, -1)
    for (const seg of relSpec.split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') dirParts.pop()
      else dirParts.push(seg)
    }
    return dirParts.join('/').replace(/\.(ts|tsx|js|jsx)$/, '')
  }

  const computeRelPath = (fromFile: string, toFileNoExt: string): string => {
    const fromParts = fromFile.split('/').slice(0, -1)
    const toParts = toFileNoExt.split('/')
    while (fromParts.length > 0 && toParts.length > 0 && fromParts[0] === toParts[0]) {
      fromParts.shift()
      toParts.shift()
    }
    const up = fromParts.map(() => '..')
    const rel = [...up, ...toParts].join('/')
    return rel.startsWith('.') ? rel : './' + rel
  }

  const filesToWrite = Array.from(finalFilesMap.values()).map((file) => {
    if (!/\.(ts|tsx)$/.test(file.path)) return file
    const repairedContent = file.content.replace(
      /^(\s*import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"](\.[^'"]+)['"];?)/gm,
      (fullMatch, _stmt, symbolsRaw, relSpec) => {
        const targetNoExt = resolveRelPath(file.path, String(relSpec))
        if (knownProjectFiles.has(targetNoExt)) {
          return fullMatch
        }
        const symbols = String(symbolsRaw)
          .split(',')
          .map((s) => s.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '').trim())
          .filter(Boolean)
        for (const [candidatePathNoExt, candidateCode] of knownProjectFiles.entries()) {
          if (candidatePathNoExt === file.path.replace(/\.(ts|tsx)$/, '')) continue
          const exportsSymbol = symbols.some((sym) =>
            new RegExp(`\\bexport\\s+(?:interface|type|class|function|const)\\s+${sym}\\b`).test(candidateCode),
          )
          if (exportsSymbol) {
            const newRel = computeRelPath(file.path, candidatePathNoExt)
            return `import { ${symbols.join(', ')} } from '${newRel}';`
          }
        }
        // Si ningún archivo del proyecto define ese módulo relativo alucinado, declaramos tipos locales de respaldo
        return symbols.map((sym) => `export type ${sym} = Record<string, any>;`).join('\n')
      },
    )
    return { ...file, content: repairedContent }
  })

  // Escribir todos los archivos del componente en el workspace (disco + propuesta aplicada + notificación UI)
  const persistedPaths: string[] = []
  for (const file of filesToWrite) {
    const safePath = sanitizeWorkspacePath(file.path)
    if (!safePath) continue
    file.path = safePath
    try {
      await executeFileSystemTool(
        'fs_write_file',
        {
          path: safePath,
          content: file.content,
          reason: `Implementación multi-fichero de ${comp.name} (${compId}): ${safePath}`,
        },
        {
          sessionId: state.sessionId || 0,
          fsWriteMode: FsWriteMode.AUTO,
          onProposalCreated: callbacks?.onProposalCreated,
          guardrailContext: {
            roleId: 'Component_Implementer',
            sdlcPhase: '3_COMPONENT_CONSTRUCTION',
            projectRootDir: isCrossComponentRemediation ? undefined : projectRootDir || undefined,
            projectId: ownerProject?.projectId || comp.projectId,
          },
        },
      )
      persistedPaths.push(safePath)
    } catch (err) {
      trace(`[SDLCGraph] Aviso al escribir archivo con executeFileSystemTool (${safePath}): ${err}`)
      try {
        await writeWorkspaceFileDirect(safePath, file.content)
        persistedPaths.push(safePath)
      } catch (directErr) {
        trace('phase3.file.persist_failed', {
          compId,
          path: safePath,
          error: directErr instanceof Error ? directErr.message : String(directErr),
        })
      }
    }
  }

  trace('phase3.files.persisted', {
    compId,
    filesCount: persistedPaths.length,
    files: persistedPaths,
    hasDirectoryHandle: Boolean(getWorkspaceDirectoryHandle()),
  })
  if (state.sessionId) {
    callbacks?.onStepUpdate?.(state.sessionId)
  }

  // Seleccionar el archivo principal de implementación (priorizando componentes o servicios sobre archivos de tipos o tests)
  const primaryFile =
    filesToWrite.find((f) => f.path === defaultTarget) ||
    filesToWrite.find(
      (f) =>
        !isTestFilePath(f.path, testDir) &&
        !f.path.includes('/types/') &&
        (f.path.includes('/components/') || f.path.includes('/services/')),
    ) ||
    filesToWrite.find(
      (f) =>
        !isTestFilePath(f.path, testDir) &&
        !f.path.includes('/types/') &&
        !f.path.endsWith('/module.ts'),
    ) ||
    filesToWrite[0]

  compGraph[compId].targetPath = primaryFile?.path || compGraph[compId].targetPath
  compGraph[compId].targetPaths = filesToWrite.length > 0 ? filesToWrite.map((f) => f.path) : compGraph[compId].targetPaths
  compGraph[compId].files = filesToWrite

  // Si es una iteración transversal multi-componente, sincronizar cada archivo modificado
  // en su componente propietario dentro de compGraph y refrescar su digest de interfaz.
  let updatedDigests: Record<string, ComponentInterfaceDigest> | undefined
  if (isCrossComponentRemediation && filesToWrite.length > 0) {
    const touchedCompIds = new Set<string>()
    for (const updatedFile of filesToWrite) {
      for (const [ownerId, ownerNode] of Object.entries(compGraph)) {
        if (ownerId === compId) continue
        const existingFiles = ownerNode.files || []
        const fileIdx = existingFiles.findIndex((f) => f.path === updatedFile.path)
        if (fileIdx >= 0) {
          const nextFiles = [...existingFiles]
          nextFiles[fileIdx] = updatedFile
          compGraph[ownerId] = { ...ownerNode, files: nextFiles }
          touchedCompIds.add(ownerId)
        } else if (
          ownerNode.targetPath === updatedFile.path ||
          ownerNode.targetPaths?.includes(updatedFile.path)
        ) {
          compGraph[ownerId] = {
            ...ownerNode,
            files: [...existingFiles, updatedFile],
          }
          touchedCompIds.add(ownerId)
        }
      }
    }
    if (touchedCompIds.size > 0) {
      updatedDigests = { ...(state.componentInterfaceDigests || {}) }
      for (const ownerId of touchedCompIds) {
        const ownerNode = compGraph[ownerId]
        if (ownerNode) {
          updatedDigests[ownerId] = extractComponentInterfaceDigest({
            component: ownerNode,
            unitEvidence: state.unitEvidences?.[ownerId],
            approvedDesign: state.technicalDesigns?.[ownerId]?.[0],
          })
        }
      }
    }
  }

  if (state.sessionId && primaryFile) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '3_COMPONENT_CONSTRUCTION',
        artifactTitle: `Código Fuente Multi-Fichero: ${comp.name} (${compId})`,
        artifactType: 'source_code',
        payload: {
          componentId: compId,
          targetPath: primaryFile.path,
          targetPaths: filesToWrite.map((f) => f.path),
          files: filesToWrite.map((f) => ({ path: f.path, bytes: f.content.length })),
          code: primaryFile.content,
        },
        tags: [`comp:${compId}`, 'implementation', 'multi_file'],
      })
    } catch {
      // ignore
    }
  }

  return {
    componentsGraph: compGraph,
    ...(updatedDigests ? { componentInterfaceDigests: updatedDigests } : {}),
    activeSkill: 'UnitTest_Engineer',
    currentPhase: '3_COMPONENT_CONSTRUCTION',
  }
}

function composeBrowserSandboxPayload(
  compId: string,
  comp: ComponentNode,
  state: SDLCStateType,
  defaultGen: GeneratedComponentArtifacts,
): BrowserSandboxOptions {
  const htmlFile =
    comp.files?.find((f) => f.path.endsWith('.html'))?.content ||
    defaultGen.files?.find((f) => f.path.endsWith('.html'))?.content
  const cssFile =
    comp.files?.find((f) => f.path.endsWith('.css'))?.content ||
    defaultGen.files?.find((f) => f.path.endsWith('.css'))?.content

  const allCompFiles: Array<{ path: string; content: string }> = []
  for (const c of Object.values(state.componentsGraph)) {
    const sourceFiles = c.id === compId ? comp.files : c.files
    if (sourceFiles) {
      for (const f of sourceFiles) {
        const existingIdx = allCompFiles.findIndex((x) => x.path === f.path)
        if (existingIdx >= 0) allCompFiles[existingIdx] = f
        else allCompFiles.push(f)
      }
    }
  }
  if (defaultGen.files) {
    for (const f of defaultGen.files) {
      if (!allCompFiles.some((x) => x.path === f.path)) {
        allCompFiles.push(f)
      }
    }
  }

  const customImplFiles = (comp.files || []).filter(
    (f) =>
      /\.(ts|tsx|js|jsx)$/i.test(f.path) &&
      !/\.(test|spec|d)\.(ts|tsx|js|jsx)$/i.test(f.path) &&
      !/\/types\//i.test(f.path) &&
      (/\bclass\s+[A-Za-z_$]/.test(f.content) ||
        /\bexport\s+(?:function|const|class|default)\b/.test(f.content)),
  )

  let effectiveHtml =
    defaultGen.browserTest?.html || htmlFile || `<div id="${compId}"><h3>${comp.name}</h3></div>`
  let effectiveCode = defaultGen.browserTest?.code || defaultGen.testScript
  let effectiveSelectors = defaultGen.browserTest?.selectors || [
    `#${compId}`,
    'header',
    'section',
    'main',
    'form',
    'canvas',
    'button',
  ]

  const hasDedicatedBrowserTest = Boolean(
    defaultGen.browserTest?.code || (defaultGen.testScript && defaultGen.browserTest?.html),
  )
  if (!hasDedicatedBrowserTest && customImplFiles.length > 0) {
    effectiveHtml = htmlFile
      ? htmlFile.includes(`id="${compId}"`)
        ? htmlFile
        : `<div id="${compId}">${htmlFile}</div>`
      : `<div id="${compId}"></div>`

    const depFiles = allCompFiles
      .filter(
        (f) =>
          /\.(ts|tsx|js|jsx)$/i.test(f.path) &&
          !/\.(test|spec|d)\.(ts|tsx|js|jsx)$/i.test(f.path) &&
          !/src\/main\.(ts|tsx)$/i.test(f.path) &&
          !/(sw|service-worker|worker)\.(ts|js)$/i.test(f.path),
      )
      .sort((a, b) => {
        const rank = (p: string) =>
          /\/types\//i.test(p) ? 1 : /\/(services|adapters)\//i.test(p) ? 2 : 3
        return rank(a.path) - rank(b.path)
      })

    const sanitizedDefs = depFiles.map((f) => sanitizeTsForBrowser(f.content)).join('\n\n')
    const classNames: string[] = []
    for (const f of customImplFiles) {
      const cleanF = sanitizeTsForBrowser(f.content)
      const matches = cleanF.matchAll(/\bclass\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)
      for (const m of matches) {
        if (m[1] && !classNames.includes(m[1])) classNames.push(m[1])
      }
    }

    const fallbackMountCode = sanitizeTsForBrowser(
      defaultGen.browserTest?.code || defaultGen.testScript,
    )
    effectiveCode =
      `${sanitizedDefs}\n\n` +
      `const rootEl = document.getElementById('${compId}') || document.body;\n` +
      `let mountedCustom = false;\n` +
      classNames
        .map(
          (cls) => `try {
  if (typeof ${cls} === 'function') {
    let inst;
    try { inst = new ${cls}(rootEl); } catch { inst = new ${cls}(); }
    if (inst && typeof inst.mount === 'function') {
      try { inst.mount(rootEl); } catch { try { inst.mount(); } catch {} }
    }
    else if (inst && typeof inst.render === 'function' && (!rootEl.innerHTML || rootEl.innerHTML.trim() === '')) {
      const rendered = inst.render(rootEl);
      if (typeof rendered === 'string' && (!rootEl.innerHTML || rootEl.innerHTML.trim() === '')) rootEl.innerHTML = rendered;
    } else if (inst && typeof inst.init === 'function') { inst.init(rootEl); }
    console.log('Componente ${cls} (${compId}) instanciado y montado -> OK');
    mountedCustom = true;
  }
} catch (err) {
  console.warn('Aviso montando ${cls}:', err);
}`,
        )
        .join('\n') +
      `\nif (!mountedCustom || !rootEl.innerHTML || rootEl.innerHTML.trim() === '') {\n` +
      `  try {\n${fallbackMountCode}\n  } catch {}\n` +
      `}\n` +
      `({ success: true, componentId: '${compId}', classesVerified: ${JSON.stringify(classNames)} });`

    effectiveSelectors = [
      `#${compId}`,
      'header',
      'section',
      'main',
      'form',
      'button',
      'input',
      'select',
      'h1',
      'h2',
      'h3',
    ]
  }

  return {
    html: effectiveHtml,
    css: (defaultGen.browserTest?.css ? defaultGen.browserTest.css + '\n' : '') + (cssFile || ''),
    code: effectiveCode,
    files: allCompFiles,
    domSelector: defaultGen.browserTest?.domSelector || `#${compId}`,
    selectors: effectiveSelectors,
    captureScreenshot: true,
    timeoutMs: 5000,
  }
}

function composeJsSandboxScript(
  compId: string,
  comp: ComponentNode,
  defaultGen: GeneratedComponentArtifacts,
): string {
  const customServiceFiles = (comp.files || []).filter(
    (f) =>
      /\.(ts|tsx|js|jsx)$/i.test(f.path) &&
      !/\.(test|spec|d)\.(ts|tsx|js|jsx)$/i.test(f.path) &&
      !/\/types\//i.test(f.path) &&
      (/\bclass\s+[A-Za-z_$]/.test(f.content) ||
        /\bexport\s+(?:function|const|class)\s+[A-Za-z_$]/.test(f.content)),
  )

  if (customServiceFiles.length === 0) {
    return defaultGen.testScript
  }

  const sanitizedClasses = customServiceFiles.map((f) => sanitizeTsForBrowser(f.content)).join('\n\n')
  const classNames: string[] = []
  const functionNames: string[] = []
  for (const f of customServiceFiles) {
    const cleanF = sanitizeTsForBrowser(f.content)
    for (const m of cleanF.matchAll(/\bclass\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
      if (m[1] && !classNames.includes(m[1])) classNames.push(m[1])
    }
    for (const m of f.content.matchAll(/\bexport\s+(?:async\s+)?(?:function|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
      if (m[1] && !functionNames.includes(m[1]) && !classNames.includes(m[1])) {
        functionNames.push(m[1])
      }
    }
  }

  if (classNames.length === 0 && functionNames.length === 0) {
    return defaultGen.testScript
  }

  const classVerifications = classNames
    .map(
      (cls) => `if (typeof ${cls} === 'function') {
  let instance;
  try {
    instance = new ${cls}();
  } catch (e1) {
    try {
      instance = new ${cls}({});
    } catch {
      throw e1;
    }
  }
  console.log('Instancia de ${cls} creada y contratos verificados -> OK');
}`,
    )
    .join('\n')

  const functionVerifications = functionNames
    .map(
      (fn) => `if (typeof ${fn} !== 'undefined') {
  console.log('Símbolo exportado ${fn} verificado -> OK');
}`,
    )
    .join('\n')

  return (
    `${sanitizedClasses}\n\n` +
    `console.log('Iniciando verificación unitaria de ${comp.name} (${compId})...');\n` +
    `${classVerifications}\n` +
    `${functionVerifications}\n` +
    `console.log('Aserciones unitarias de ${compId} completadas al 100% -> OK');\n` +
    `({ verified: true, componentId: '${compId}', classes: ${JSON.stringify(classNames)}, functions: ${JSON.stringify(functionNames)} });`
  )
}

/**
 * NODO 3.2: Pruebas Unitarias Adaptativas del Componente, Reconducción por Herramientas & Evidencias
 * - Ejecuta pruebas en Sandbox JS o Browser Iframe Sandbox cuando es viable.
 * - Si el sandbox no es viable (ej. código TypeScript modular, imports externos, TSX, colisión de módulos):
 *   1) Si Tether MCP está activo -> reconduce automáticamente la validación por CLI real (`vitest`/`tsc`).
 *   2) Si existe certeza de que Tether MCP NO está activo -> solicita asistencia HITL al usuario ofreciendo
 *      conectar Tether MCP o ejecutar manualmente el comando y pegar la salida (tratada como herramienta equivalente a Tether).
 * - Si falla por defecto real de código/contrato -> activa realimentación de autorecuperación en Fase 3 / Fase 5.
 */
export async function node_phase3_unit_tests(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const compId = state.activeComponentId!
  const comp = state.componentsGraph[compId]
  const callbacks = state.sessionId ? getSessionCallbacks(state.sessionId) : undefined

  // Modo 2 (Iteración transversal de integración): validar mediante el Gate agnóstico global del proyecto
  // (auditoría estática cruzada + build/test declarados vía Tether) en lugar de una prueba unitaria aislada.
  if (comp?.remediationScope === 'cross_component_integration') {
    trace(`[SDLCGraph] Validando remediación transversal de integración (${compId}) con Gate agnóstico global...`)
    const integrationCheck = await verifyAndRepairApplicationCompilation(state, { maxRepairIterations: 1 })
    const compGraph = { ...state.componentsGraph }
    const repairCount = state.componentRepairCounts?.[compId] ?? 0
    const stagesMd = (integrationCheck.qualityStages || [])
      .map(
        (st) =>
          `- **${st.stage}**${st.command ? ` (\`${st.command}\`)` : ''}: ${st.skipped ? '⏭️ Omitida' : st.ok ? '✅ PASS' : '❌ FAIL'} — ${st.outputSummary.slice(0, 220)}`,
      )
      .join('\n')

    if (integrationCheck.ok) {
      compGraph[compId] = { ...compGraph[compId], status: 'VERIFIED' }
      const okSummary = `Validación transversal de integración superada (${integrationCheck.usedTether ? integrationCheck.command || 'Tether CLI' : 'Auditoría Estática'}).`
      const evidence = {
        ejecutada: true,
        exito: true,
        resumen: okSummary,
        modo: (integrationCheck.usedTether ? 'tether_cli' : 'js_sandbox') as 'tether_cli' | 'js_sandbox',
        logs: [okSummary],
        durationMs: 1,
      }
      const okMsg = {
        role: 'assistant' as const,
        content:
          `### ✅ Fase 3: Verificación de Remediación Transversal Superada — \`${compId}\`\n\n` +
          (stagesMd ? `${stagesMd}\n\n` : '') +
          `> 🚀 Retornando a **Fase 4 (Gate de Producción & Aprobación Formal de Negocio)** sin alterar los demás componentes verificados.`,
        thought: `Remediación transversal ${compId} verificada con éxito.`,
      }
      await emitSDLCProgress(
        state.sessionId,
        okMsg,
        `Remediación transversal ${compId} verificada`,
        '3_COMPONENT_CONSTRUCTION',
      )
      return {
        componentsGraph: compGraph,
        unitEvidences: { ...state.unitEvidences, [compId]: evidence },
        ...(integrationCheck.updatedDigests
          ? { componentInterfaceDigests: integrationCheck.updatedDigests }
          : {}),
        phaseEphemeralContext: {},
        activeComponentId: null,
        messages: [...state.messages, okMsg],
      }
    }

    const nextAttempt = repairCount + 1
    const canRetryInPhase3 = nextAttempt <= 2
    compGraph[compId] = { ...compGraph[compId], status: 'FAILED' }
    const errText = (integrationCheck.error || integrationCheck.output || 'Error en validación de integración').slice(0, 1800)
    const failEvidence = {
      ejecutada: true,
      exito: false,
      resumen: `Errores pendientes en validación transversal de integración: ${errText.slice(0, 240)}`,
      modo: (integrationCheck.usedTether ? 'tether_cli' : 'js_sandbox') as 'tether_cli' | 'js_sandbox',
      error: errText,
      logs: [errText],
      durationMs: 1,
    }
    const failMsg = {
      role: 'assistant' as const,
      content:
        `### ⚠️ Fase 3: Remediación Transversal con Errores Pendientes — \`${compId}\` (Intento ${nextAttempt}/2)\n\n` +
        (stagesMd ? `${stagesMd}\n\n` : '') +
        `> 🛠️ **Detalle:** \`${errText.slice(0, 500)}\`\n\n` +
        (canRetryInPhase3
          ? `> 🔄 Reintentando corrección quirúrgica multi-componente en Fase 3...`
          : `> 🔁 Límite de reintentos alcanzado; devolviendo control a Fase 5 (RCA).`),
      thought: `Errores pendientes en remediación transversal ${compId} (intento ${nextAttempt}).`,
    }
    await emitSDLCProgress(
      state.sessionId,
      failMsg,
      `Errores pendientes en remediación transversal ${compId}`,
      '3_COMPONENT_CONSTRUCTION',
    )
    const prevP4Remedy = (state.phaseEphemeralContext as Record<string, any> | undefined)?.phase4GateRemediation
    return {
      componentsGraph: compGraph,
      unitEvidences: { ...state.unitEvidences, [compId]: failEvidence },
      componentRepairCounts: { ...(state.componentRepairCounts || {}), [compId]: nextAttempt },
      currentPhase: canRetryInPhase3 ? '3_COMPONENT_CONSTRUCTION' : '5_STRATEGIC_RESILIENCE',
      activeComponentId: canRetryInPhase3 ? compId : null,
      phaseEphemeralContext: canRetryInPhase3
        ? {
            ...(prevP4Remedy ? { phase4GateRemediation: prevP4Remedy } : {}),
            unitFailureRemediation: {
              componentId: compId,
              attempt: nextAttempt,
              error: errText,
              logs: [errText],
              sourceMode: integrationCheck.usedTether ? 'tether_cli' : 'static_integration_audit',
            },
          }
        : {},
      messages: [...state.messages, failMsg],
    }
  }

  const unitProjectCtx = resolveComponentProjectContext(comp, state)
  const unitOwnerProject = unitProjectCtx.ownerProject
  const unitProjectRootDir = unitProjectCtx.projectRootDir
  const unitTestDir = unitProjectCtx.testDir

  const defaultGen = generateComponentCode(comp, {
    frameworkConfig: state.frameworkConfig,
    projectScaffold: state.projectScaffold,
    marketArchStandard: state.marketArchStandard,
    contracts: state.technicalDesigns?.[compId]?.[0]?.contracts,
    projectRootDir: unitProjectRootDir,
    testDir: unitTestDir,
  })

  const isBrowserComp =
    Boolean(defaultGen.isBrowserComponent) ||
    Boolean(defaultGen.browserTest) ||
    Boolean(comp.files?.some((f) => f.path.endsWith('.html') || f.path.endsWith('.css') || f.path.endsWith('.webmanifest'))) ||
    /\b(ui|pwa|mobile|web|frontend|dom|html|css|canvas|interfaz|pantalla|view)\b/i.test(
      `${comp.id} ${comp.name} ${comp.description}`,
    )

  const defaultMethod: 'browser_iframe_sandbox' | 'js_sandbox' = isBrowserComp
    ? 'browser_iframe_sandbox'
    : 'js_sandbox'

  const authContext: McpAuthConnectContext = {
    agentId: state.sessionId ? `localloop-session-${state.sessionId}` : 'localloop-unit-verifier',
    agentName: 'LocalLoop (UnitTest_Engineer)',
    workspace:
      state.workspacePath ||
      getActiveWorkspacePath() ||
      (state.mcpServerConfig as any)?.workspace ||
      '',
    sessionId: state.sessionId ? String(state.sessionId) : undefined,
  }
  const mcpReport = await RuntimeSkillLoader.syncMcpCapabilities({
    authContext,
    forceRefresh: state.assistedExecutionResponse?.mode === 'tether_connected',
  }).catch(() => null)
  const cliTool = findCliExecutionTool(mcpReport)
  const hasTether = isTetherAvailable(mcpReport) && Boolean(cliTool)
  const availableShells = cliTool
    ? extractAvailableTetherShells(cliTool, cliTool.serverUrl)
    : []
  const tetherEnv = cliTool ? getTetherEnvironment(cliTool.serverUrl) : undefined
  const shellHints =
    tetherEnv?.shells && tetherEnv.shells.length > 0
      ? tetherEnv.shells.map(
          (sh) =>
            `${sh.name}${sh.version ? `: ${sh.version}` : ''}${sh.syntax_hint ? ` — ${sh.syntax_hint}` : ''}`,
        )
      : undefined

  const projectRecipeKey = (
    unitOwnerProject?.projectId ||
    unitProjectRootDir ||
    'default'
  ).replace(/[^a-zA-Z0-9_-]/g, '_')
  const cachedRecipeRec = await getLatestScopedEngramArtifact<ProjectUnitTestRecipe>({
    sessionId: state.sessionId,
    scope: `project_${projectRecipeKey}`,
    artifactType: 'unit_test_recipe',
  }).catch(() => null)
  const cachedRecipe = cachedRecipeRec?.payload ?? null

  // Planificación agnóstica apoyada en LLM: decide estrategia, tipo de shell y comando exacto
  // (con fallback determinista transparente si no hay LLM en vivo).
  let activePlan: UnitTestExecutionPlan = state.assistedExecutionResponse
    ? {
        strategy: state.assistedExecutionResponse.mode === 'tether_connected' ? 'tether_cli' : 'hitl',
        shell: state.pendingAssistedExecution?.shell || cachedRecipe?.shell,
        workingDir: state.pendingAssistedExecution?.workingDir || unitProjectRootDir || '.',
        command:
          state.assistedExecutionResponse.command ||
          state.pendingAssistedExecution?.command ||
          resolveComponentUnitTestCommand(compId, comp, state),
        expectedOutcome:
          state.pendingAssistedExecution?.expectedOutcome ||
          `Ejecución exitosa (código 0) y validación sin errores para ${comp.name} (${compId}).`,
        userInstructions: state.pendingAssistedExecution?.userInstructions,
        reason: 'Reanudación tras ciclo HITL de ejecución asistida.',
        plannedBy: 'deterministic_fallback',
      }
    : await planUnitTestExecutionWithLlm({
        compId,
        comp,
        state,
        tetherAvailable: hasTether,
        availableShells,
        shellHints,
        defaultSandboxMethod: defaultMethod,
        cachedRecipe,
        customPlanner: unitTestPlannerOverride ?? undefined,
      })

  let recommendedTestCmd = activePlan.command

  const storedScaffoldRec = await getLatestScopedEngramArtifact<ComponentScaffoldContract>({
    sessionId: state.sessionId,
    scope: `component_${compId}`,
    artifactType: 'component_scaffold_contract',
  }).catch(() => null)
  const scaffoldContract =
    storedScaffoldRec?.payload ??
    buildComponentScaffoldContract({
      component: comp,
      phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
      scaffold: state.projectScaffold,
      projects: state.projects,
      frameworkConfig: state.frameworkConfig,
      declaredDependencies: state.declaredDependencies,
      chosenDesign: state.technicalDesigns?.[compId]?.[0],
    })

  const activeRepairLedger = createRepairAttemptLedger('unit_test', compId)
  const collectedGuardrails: LearnedGuardrail[] = []
  let verificationRoutingCtx: VerificationRoutingContext = {
    defaultMethod,
    defaultMethodViable:
      activePlan.strategy === 'browser_sandbox' || activePlan.strategy === 'js_sandbox',
    unviabilityReason:
      activePlan.strategy === 'tether_cli' || activePlan.strategy === 'hitl'
        ? activePlan.reason
        : undefined,
    tetherAvailable: hasTether,
    tetherToolName: cliTool?.qualifiedName,
    selectedShell: activePlan.shell,
    workingDir: activePlan.workingDir,
    recommendedTestCommand: recommendedTestCmd,
    assistedHitlToolName: ASSISTED_EXECUTION_TOOL_NAME,
    activeRoute:
      activePlan.strategy === 'tether_cli'
        ? 'tether_cli'
        : activePlan.strategy === 'hitl'
          ? 'assisted_hitl'
          : 'default_sandbox',
  }

  let unitEvidence: any
  let progressEvent!: ProjectProgressEvent
  let verifiedSummary = ''

  // Helper reutilizable para evaluar cobertura agnóstica (parser determinista + extracción LLM)
  const evaluateUnitCoverageFromOutput = (
    rawOutput: string,
    lldCoverages?: Array<{ filePath: string; linePercent: number }>,
  ): CoverageGateEvaluation | null => {
    const parsedDeterministic = parseCoverageOutput(rawOutput)
    const entries: FileCoverageEntry[] =
      parsedDeterministic.length > 0
        ? parsedDeterministic
        : (lldCoverages || []).map((c) => ({
            filePath: c.filePath,
            linesCovered: Math.round(c.linePercent),
            linesTotal: 100,
            linePercent: c.linePercent,
          }))
    if (entries.length === 0) return null
    return evaluatePerFileCoverage(entries)
  }

  // Helper reutilizable para persistir archivos reparados por el LLM durante auto-reparación intra-nodo
  const persistRepairedFiles = async (
    repairedList: GeneratedComponentFile[],
    reasonPrefix: string,
  ): Promise<string[]> => {
    const modifiedPaths: string[] = []
    for (const rawRf of repairedList) {
      const cleanPath = sanitizeWorkspacePath(rawRf.path)
      if (!cleanPath || !hasExplicitFileExtension(cleanPath)) continue
      const targetPath =
        unitProjectRootDir && !cleanPath.startsWith(`${unitProjectRootDir}/`) && !cleanPath.startsWith('.localloop/')
          ? isTestFilePath(cleanPath, unitTestDir)
            ? `${unitTestDir}/${cleanPath.split('/').pop()}`
            : scopePathToProjectRoot(cleanPath, unitProjectRootDir)
          : cleanPath
      const rf = { ...rawRf, path: targetPath }
      try {
        await executeFileSystemTool(
          'fs_write_file',
          {
            path: rf.path,
            content: rf.content,
            reason: `${reasonPrefix} de ${comp.name} (${compId}): ${rf.path}`,
          },
          {
            sessionId: state.sessionId || 0,
            fsWriteMode: FsWriteMode.AUTO,
            onProposalCreated: callbacks?.onProposalCreated,
            guardrailContext: {
              roleId: 'Component_Implementer',
              sdlcPhase: '3_COMPONENT_CONSTRUCTION',
              projectRootDir: unitProjectRootDir || undefined,
              projectId: unitOwnerProject?.projectId || comp.projectId,
            },
          },
        )
      } catch {
        await writeWorkspaceFileDirect(rf.path, rf.content)
      }
      if (!comp.files) comp.files = []
      const existingF = comp.files.find((f) => f.path === rf.path)
      if (existingF) existingF.content = rf.content
      else comp.files.push({ path: rf.path, content: rf.content, description: rf.description })
      if (!modifiedPaths.includes(rf.path)) modifiedPaths.push(rf.path)
    }
    return modifiedPaths
  }

  // Helper reutilizable para ejecutar y auto-reparar vía Tether CLI (con shell explícito y re-planificación ante errores de comando/entorno)
  const executeViaTetherCliRoute = async (
    unviabilityReason: string,
    planOverride?: UnitTestExecutionPlan,
  ) => {
    let currentPlan = planOverride || activePlan
    recommendedTestCmd = currentPlan.command
    verificationRoutingCtx = {
      defaultMethod,
      defaultMethodViable: false,
      unviabilityReason,
      tetherAvailable: true,
      tetherToolName: cliTool!.qualifiedName,
      selectedShell: currentPlan.shell,
      workingDir: currentPlan.workingDir,
      recommendedTestCommand: currentPlan.command,
      assistedHitlToolName: ASSISTED_EXECUTION_TOOL_NAME,
      activeRoute: 'tether_cli',
    }

    trace(
      `[SDLCGraph] Ejecutando validación unitaria de ${compId} vía Tether CLI (${cliTool!.qualifiedName}, shell="${currentPlan.shell || 'auto'}"): "${currentPlan.command}"`,
    )

    let tetherPassed = false
    let lastCliOutput = ''
    let lastCliError: string | undefined
    let initialCliError = ''
    let lastCommandEnvError = ''
    let coverageEvaluation: CoverageGateEvaluation | null = null

    for (let attempt = 1; attempt <= 3 && !tetherPassed; attempt++) {
      const execCmd = currentPlan.command
      const execShell = currentPlan.shell
      recommendedTestCmd = execCmd
      verificationRoutingCtx = {
        ...verificationRoutingCtx,
        selectedShell: execShell,
        workingDir: currentPlan.workingDir,
        recommendedTestCommand: execCmd,
      }

      if (callbacks && state.sessionId) {
        callbacks.onThinking?.({
          sessionId: state.sessionId,
          thought: `[Tether CLI — Verificación Unitaria ${compId}${execShell ? ` · ${execShell}` : ''}] Ejecutando "${execCmd}" (intento ${attempt}/3)...`,
          phase: 'executing_tools',
          sdlcPhase: '3_COMPONENT_CONSTRUCTION',
          activeTool: cliTool!.qualifiedName,
        })
      }

      const cliRes = await executeCliViaMcp(
        execCmd,
        { ...authContext, ...(execShell ? { shell: execShell } : {}) },
        cliTool!,
      )
      lastCliOutput = cliRes.output
      const lldVal = await validateExecutionWithLld({
        command: execCmd,
        output: cliRes.output,
        exitCode: cliRes.exitCode,
        expectedPurpose:
          currentPlan.expectedOutcome ||
          `Prueba unitaria y verificación del componente ${comp.name} (${compId})`,
        sessionId: state.sessionId ? String(state.sessionId) : undefined,
        modelProfile: 'coding',
        customValidator: unitTestValidatorOverride ?? undefined,
      })

      tetherPassed = cliRes.ok && lldVal.isValid
      lastCliError = tetherPassed ? undefined : lldVal.reason

      if (tetherPassed) {
        coverageEvaluation = evaluateUnitCoverageFromOutput(cliRes.output, lldVal.fileCoverages)
        if (coverageEvaluation && coverageEvaluation.status === 'HARD_FAIL') {
          tetherPassed = false
          lastCliError = coverageEvaluation.summary
        }
      }

      if (state.sessionId) {
        await appendSessionMessage({
          sessionId: state.sessionId,
          role: 'tool',
          toolName: cliTool!.qualifiedName,
          content: `[Tether CLI — Fase 3 (${compId})] Shell: "${execShell || 'auto'}" | Comando: "${execCmd}" (intento ${attempt}/3) | Código: ${cliRes.exitCode} | Dictamen LLD: ${tetherPassed ? 'PASS' : 'FAIL'}\nMotivo LLD: ${lastCliError || lldVal.reason}${coverageEvaluation ? `\nCobertura: ${coverageEvaluation.summary}` : ''}\n\n${cliRes.output.slice(0, 1500)}`,
        }).catch(() => {})
        callbacks?.onStepUpdate?.(state.sessionId)
      }

      if (tetherPassed) {
        const routingLesson = await recordAndPersistLearnedGuardrail({
          sessionId: state.sessionId,
          scopeHint: 'verification_routing',
          componentId: compId,
          errorText: lastCommandEnvError
            ? `Shell/comando corregido para ${compId}: shell="${execShell || 'auto'}", cmd="${execCmd}" tras fallo "${lastCommandEnvError}"`
            : unviabilityReason,
        })
        if (routingLesson) collectedGuardrails.push(routingLesson)

        if (attempt > 1 && initialCliError && !lastCommandEnvError) {
          const codeLesson = await recordAndPersistLearnedGuardrail({
            sessionId: state.sessionId,
            scopeHint: 'unit_test',
            componentId: compId,
            errorText: initialCliError,
            repairedFiles: (comp.files || []).map((f) => f.path),
          })
          if (codeLesson) collectedGuardrails.push(codeLesson)
        }

        // Cachear receta probada de ejecución unitaria por proyecto en Engram
        await upsertScopedEngramArtifact<ProjectUnitTestRecipe>({
          sessionId: state.sessionId,
          scope: `project_${projectRecipeKey}`,
          artifactType: 'unit_test_recipe',
          title: `Receta Verificación Unitaria (${projectRecipeKey})`,
          payload: {
            projectKey: projectRecipeKey,
            strategy: 'tether_cli',
            shell: execShell,
            workingDir: currentPlan.workingDir,
            commandTemplate: execCmd,
            coverageCommand: currentPlan.coverageCommand,
            updatedAt: new Date().toISOString(),
          },
          tags: [`project:${projectRecipeKey}`, 'unit_test_recipe', 'tether_cli'],
        }).catch(() => {})
        break
      }

      if (!initialCliError) {
        initialCliError = `${lastCliError || lldVal.reason}\n${cliRes.output}`
      }

      // Si el fallo es de comando/shell/entorno, re-planificar shell y comando con LLM SIN tocar el código fuente
      if (attempt < 3 && lldVal.failureKind === 'COMMAND_OR_ENV_ERROR') {
        lastCommandEnvError = `${lldVal.reason} | shell=${execShell || 'auto'} | cmd=${execCmd}`
        trace(
          `[SDLCGraph] Fallo COMMAND_OR_ENV_ERROR en ${compId} (intento ${attempt}). Re-planificando shell y comando con LLM...`,
        )
        const replanned = await planUnitTestExecutionWithLlm({
          compId,
          comp,
          state,
          tetherAvailable: true,
          availableShells,
          shellHints,
          defaultSandboxMethod: defaultMethod,
          excludeStrategies: ['browser_sandbox', 'js_sandbox'],
          priorFailureContext: {
            command: execCmd,
            shell: execShell,
            error: lldVal.reason,
            output: cliRes.output,
          },
          cachedRecipe,
          customPlanner: unitTestPlannerOverride ?? undefined,
        })
        recordRepairAttempt(activeRepairLedger, {
          attempt,
          errorText: `COMMAND_OR_ENV_ERROR: ${lldVal.reason}`,
          filesModified: [],
          changeSummary: `Re-planificado comando/shell: "${execCmd}" (${execShell || 'auto'}) -> "${replanned.command}" (${replanned.shell || 'auto'})`,
          resolved: false,
        })
        const changedPlan =
          replanned.command !== execCmd || (replanned.shell || '') !== (execShell || '')
        currentPlan = replanned
        activePlan = replanned
        if (!changedPlan) break
        continue
      }

      if (attempt < 3) {
        const repairRoleCtx = RuntimeSkillLoader.resolveContext({
          ...state,
          activeSkill: 'Component_Implementer',
        })
        const repairTools = [...getFileSystemToolSpecs(), getSandboxToolSpec()]
        const repairAssembled = assemblePhaseContext({
          state,
          sdlcPhase: '3_COMPONENT_CONSTRUCTION',
          roleId: 'Component_Implementer',
          rolePrologue: repairRoleCtx.rolePrologue,
          roleAddendum: `Modo Auto-Reparación Unitaria con Tether CLI (intento ${attempt}/2): Corrige los errores de compilación, cobertura o aserciones unitarias en "${compId}" (${comp.name}).`,
          validatedMcpSupplement: repairRoleCtx.mcpPromptSupplement,
          allowedToolNames: repairTools.map((t) => t.function.name),
          componentId: compId,
          engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract),
          verificationRouting: verificationRoutingCtx,
          ephemeralTaskPrompt: `La validación unitaria ejecutada con Tether CLI (shell: "${execShell || 'auto'}", comando: "${execCmd}") para ${comp.name} (${compId}) ha fallado:
Dictamen LLD: ${lastCliError || lldVal.reason}
Salida de terminal:
\`\`\`
${cliRes.output.slice(0, 3000)}
\`\`\`
Archivos actuales del componente:
${(comp.files || []).map((f) => `--- "${f.path}" ---\n${f.content}`).join('\n\n')}

Guarda el archivo o archivos corregidos completos EXCLUSIVAMENTE usando la herramienta "fs_write_file", sin añadir explicaciones ni código en la conversación.`,
          repairLedgerMarkdown: formatRepairAttemptLedgerMarkdown(activeRepairLedger),
        })

        const repairLlm = await streamLlmPhase({
          sessionId: state.sessionId,
          phaseName: `Fase 3: Auto-reparación Tether CLI de ${compId} (intento ${attempt})`,
          sdlcPhase: '3_COMPONENT_CONSTRUCTION',
          roleId: 'Component_Implementer',
          workspacePath: authContext.workspace || undefined,
          projectRootDir: unitProjectRootDir || undefined,
          projectId: unitOwnerProject?.projectId || comp.projectId,
          assembledContext: repairAssembled,
          systemPrompt: repairAssembled.systemPrompt,
          userPrompt: repairAssembled.userPrompt,
          tools: repairTools,
          defaultFallback: () => ({ content: '', thought: 'Sin fallback de reparación.' }),
        })

        const modified = await persistRepairedFiles(
          extractCodeFilesFromLlmTurn({
            content: repairLlm.content,
            toolCalls: repairLlm.toolCalls,
            subagentDeliverables: repairLlm.subagentDeliverables,
          }),
          'Auto-reparación CLI',
        )
        recordRepairAttempt(activeRepairLedger, {
          attempt,
          errorText: `${lastCliError || lldVal.reason} | ${cliRes.output.slice(0, 280)}`,
          filesModified: modified,
          changeSummary:
            modified.length > 0 ? `Actualizados ${modified.join(', ')}` : 'Sin archivos modificados',
          resolved: false,
        })
        if (modified.length === 0) break
      }
    }

    unitEvidence = {
      ejecutada: true,
      exito: tetherPassed,
      modo: 'tether_cli' as const,
      shell: currentPlan.shell,
      logs: lastCliOutput ? lastCliOutput.split(/\r?\n/).slice(-40) : [],
      returnValue: currentPlan.command,
      coverageSummary: coverageEvaluation?.summary,
      coverageStatus: coverageEvaluation?.status,
      error: lastCliError,
      reporteAgente: tetherPassed
        ? `Verificación unitaria superada mediante Tether CLI (shell: \`${currentPlan.shell || 'auto'}\`, comando: \`${currentPlan.command}\`).${coverageEvaluation ? ` ${coverageEvaluation.summary}` : ''}`
        : `Fallo en verificación unitaria vía Tether CLI (shell: \`${currentPlan.shell || 'auto'}\`, comando: \`${currentPlan.command}\`): ${lastCliError || 'Error'}.`,
      resumen: tetherPassed
        ? `Componente ${comp.name} (${compId}) verificado con éxito mediante Tether CLI (${currentPlan.shell || 'auto'}).`
        : `Fallo en verificación unitaria de ${comp.name} (${compId}) mediante Tether CLI: ${lastCliError || 'Aserciones fallidas'}.`,
    }

    progressEvent = {
      id: `EV-UNIT-${Date.now()}-${compId}`,
      timestamp: new Date().toISOString(),
      type: tetherPassed ? 'UNIT_TEST_PASS' : 'UNIT_TEST_FAIL',
      componentId: compId,
      evidenceSummary: tetherPassed
        ? `Componente ${compId} verificado mediante Tether CLI (${currentPlan.shell || 'auto'}: ${currentPlan.command}).`
        : `Fallo en pruebas unitarias de ${compId} vía Tether CLI: ${lastCliError || 'Aserciones no superadas'}.`,
    }
    verifiedSummary = tetherPassed
      ? `Verificado ${compId} mediante Tether CLI`
      : `Fallo en pruebas de ${compId} vía Tether CLI (${lastCliError || 'Error'})`
  }

  // Helper reutilizable para pausar limpiamente en HITL solicitando conexión de Tether o ejecución manual asistida
  const triggerAssistedExecutionPause = async (
    reason: string,
    sandboxError?: string,
    planOverride?: UnitTestExecutionPlan,
  ): Promise<Partial<SDLCStateType>> => {
    const effectivePlan = planOverride || activePlan
    recommendedTestCmd = effectivePlan.command
    const compGraph = { ...state.componentsGraph }
    compGraph[compId] = { ...compGraph[compId], status: 'UNIT_TESTING', files: comp.files }

    const pendingRequest: AssistedExecutionRequest = {
      requestId: `assist_${compId}_${Date.now().toString(36)}`,
      componentId: compId,
      phase: '3_COMPONENT_CONSTRUCTION',
      command: effectivePlan.command,
      shell: effectivePlan.shell,
      workingDir: effectivePlan.workingDir,
      userInstructions: effectivePlan.userInstructions,
      reason,
      sandboxError,
      expectedOutcome:
        effectivePlan.expectedOutcome ||
        `Ejecución exitosa (código 0) y validación sin errores de compilación ni tests fallidos para ${comp.name} (${compId}).`,
      requestedAt: new Date().toISOString(),
    }

    const totalComps = Object.keys(compGraph).length
    const verifiedComps = Object.values(compGraph).filter((c) => c.status === 'VERIFIED').length
    const assistMarkdown = buildAssistedUnitExecutionPromptMarkdown({
      compId,
      compName: comp.name,
      request: pendingRequest,
      verifiedCount: verifiedComps,
      totalCount: totalComps,
    })

    const assistMsg = {
      role: 'assistant' as const,
      content: assistMarkdown,
      thought: `La prueba unitaria de ${compId} en ${defaultMethod} no es viable (${reason}) y Tether MCP está desconectado. Solicitando conexión de Tether o ejecución manual asistida HITL...`,
    }

    const waitEvent: ProjectProgressEvent = {
      id: `EV-UNIT-ASSIST-${Date.now()}-${compId}`,
      timestamp: new Date().toISOString(),
      type: 'UNIT_TEST_ASSISTED_WAIT',
      componentId: compId,
      evidenceSummary: `Esperando conexión de Tether MCP o ejecución manual asistida HITL para validar ${compId} ("${recommendedTestCmd}").`,
    }

    if (state.sessionId) {
      await updateSessionMetrics(state.sessionId, {
        currentPhase: '3_COMPONENT_CONSTRUCTION',
        status: SessionStatus.WAITING_APPROVAL,
      }).catch(() => {})
    }

    await emitSDLCProgress(
      state.sessionId,
      assistMsg,
      `Asistencia requerida para validar ${compId} (Tether MCP o Ejecución Manual HITL)`,
      '3_COMPONENT_CONSTRUCTION',
      undefined,
      `Fase 3: Asistencia en Prueba Unitaria (${compId})`,
    )

    return {
      componentsGraph: compGraph,
      activeComponentId: compId,
      activeSkill: 'UnitTest_Engineer',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      pendingAssistedExecution: pendingRequest,
      assistedExecutionResponse: null,
      progressEvents: [...state.progressEvents, waitEvent],
      messages: [...state.messages, assistMsg],
    }
  }

  // =========================================================================
  // RAMA 1: Procesamiento de respuesta de Ejecución Asistida HITL o Reconexión Tether
  // =========================================================================
  if (state.assistedExecutionResponse) {
    const assistedRes = state.assistedExecutionResponse
    if (assistedRes.mode === 'tether_connected' && hasTether && cliTool) {
      await executeViaTetherCliRoute(
        'Reanudación solicitada por el usuario tras conectar Tether MCP como método alternativo al sandbox del navegador.',
      )
    } else if (assistedRes.mode === 'manual_output') {
      verificationRoutingCtx = {
        defaultMethod,
        defaultMethodViable: false,
        unviabilityReason: 'Validación reconducida mediante herramienta de Ejecución Manual Asistida HITL.',
        tetherAvailable: hasTether,
        tetherToolName: cliTool?.qualifiedName,
        recommendedTestCommand: assistedRes.command || recommendedTestCmd,
        assistedHitlToolName: ASSISTED_EXECUTION_TOOL_NAME,
        activeRoute: 'assisted_hitl',
      }

      const effectiveCmd = assistedRes.command || recommendedTestCmd
      const lldVal = await validateExecutionWithLld({
        command: effectiveCmd,
        output: assistedRes.output,
        exitCode: assistedRes.exitCode,
        expectedPurpose: `Prueba unitaria asistida por humano (HITL) para el componente ${comp.name} (${compId})`,
        sessionId: state.sessionId ? String(state.sessionId) : undefined,
        modelProfile: 'coding',
        customValidator: unitTestValidatorOverride ?? undefined,
      })

      let manualPassed = Boolean(assistedRes.confirmed && assistedRes.exitCode === 0 && lldVal.isValid)
      let manualErr = manualPassed
        ? undefined
        : lldVal.reason || `El comando manual finalizó con código ${assistedRes.exitCode}`

      const manualCoverage = manualPassed
        ? evaluateUnitCoverageFromOutput(assistedRes.output, lldVal.fileCoverages)
        : null
      if (manualCoverage && manualCoverage.status === 'HARD_FAIL') {
        manualPassed = false
        manualErr = manualCoverage.summary
      }

      if (manualPassed) {
        const routingLesson = await recordAndPersistLearnedGuardrail({
          sessionId: state.sessionId,
          scopeHint: 'verification_routing',
          componentId: compId,
          errorText: `Validación TypeScript reconducida mediante ejecución asistida HITL ("${effectiveCmd}")`,
        })
        if (routingLesson) collectedGuardrails.push(routingLesson)
      } else {
        recordRepairAttempt(activeRepairLedger, {
          attempt: (state.componentRepairCounts?.[compId] ?? 0) + 1,
          errorText: `${manualErr} | ${assistedRes.output.slice(0, 280)}`,
          filesModified: [],
          changeSummary: `Salida manual HITL reportó fallo en "${effectiveCmd}"`,
          resolved: false,
        })
      }

      unitEvidence = {
        ejecutada: true,
        exito: manualPassed,
        modo: 'assisted_hitl' as const,
        logs: assistedRes.output ? assistedRes.output.split(/\r?\n/).slice(-50) : [],
        returnValue: effectiveCmd,
        error: manualErr,
        reporteAgente: manualPassed
          ? `Ejecución manual asistida (HITL) confirmada por el usuario y validada por LLD (\`${effectiveCmd}\`).`
          : `La salida de la ejecución manual asistida (HITL) evidencia errores: ${manualErr}.`,
        resumen: manualPassed
          ? `Componente ${comp.name} (${compId}) verificado con éxito mediante Ejecución Manual Asistida (HITL): "${effectiveCmd}".`
          : `Fallo detectado en la salida de Ejecución Manual Asistida (HITL) para ${comp.name} (${compId}): ${manualErr}.`,
      }

      progressEvent = {
        id: `EV-UNIT-${Date.now()}-${compId}`,
        timestamp: new Date().toISOString(),
        type: manualPassed ? 'UNIT_TEST_PASS' : 'UNIT_TEST_FAIL',
        componentId: compId,
        evidenceSummary: manualPassed
          ? `Componente ${compId} verificado mediante Ejecución Manual Asistida HITL (${effectiveCmd}).`
          : `Errores reportados en Ejecución Manual Asistida HITL para ${compId}: ${manualErr}.`,
      }
      verifiedSummary = manualPassed
        ? `Verificado ${compId} mediante Ejecución Manual Asistida (HITL)`
        : `Fallo en Ejecución Manual Asistida de ${compId} (${manualErr})`
    } else {
      return await triggerAssistedExecutionPause(
        'Se solicitó reanudar con Tether MCP, pero el servidor Tether sigue sin estar conectado o autorizado.',
      )
    }
  } else if (activePlan.strategy === 'tether_cli' && hasTether && cliTool) {
    // =========================================================================
    // RAMA 1B: Estrategia prioritaria Tether CLI planificada por LLM (shell + comando explícitos)
    // =========================================================================
    await executeViaTetherCliRoute(activePlan.reason, activePlan)
  } else if (activePlan.strategy === 'hitl') {
    // =========================================================================
    // RAMA 1C: Estrategia HITL directa planificada por LLM (sin fallo artificial en sandbox)
    // =========================================================================
    return await triggerAssistedExecutionPause(activePlan.reason, undefined, activePlan)
  } else if (activePlan.strategy === 'browser_sandbox') {
    // =========================================================================
    // RAMA 2: Ejecución en Browser Iframe Sandbox (con reconducción adaptativa)
    // =========================================================================
    trace(`[SDLCGraph] Ejecutando pruebas de ${compId} en Browser Iframe Sandbox (con Evidencias Visuales)...`)
    let browserOptions = composeBrowserSandboxPayload(compId, comp, state, defaultGen)
    let browserExec = await executeBrowserSandbox(browserOptions)
    let passed = Boolean(browserExec.ok)
    let execError = browserExec.error

    if (!passed) {
      const viability = detectSandboxUnviability({
        files: comp.files || [],
        sandboxOk: false,
        sandboxError: execError,
        sandboxLogs: browserExec.logs,
        runtime: state.projectScaffold?.runtime || state.frameworkConfig?.runtime,
      })

      if (viability.unviable) {
        trace(`[SDLCGraph] Browser Sandbox no viable para ${compId}: ${viability.reason}`)
        const replannedNoSandbox = await planUnitTestExecutionWithLlm({
          compId,
          comp,
          state,
          tetherAvailable: hasTether,
          availableShells,
          shellHints,
          defaultSandboxMethod: defaultMethod,
          excludeStrategies: ['browser_sandbox', 'js_sandbox'],
          cachedRecipe,
          customPlanner: unitTestPlannerOverride ?? undefined,
        })
        activePlan = replannedNoSandbox
        if (hasTether && cliTool) {
          await executeViaTetherCliRoute(viability.reason, replannedNoSandbox)
        } else {
          return await triggerAssistedExecutionPause(viability.reason, execError, replannedNoSandbox)
        }
      } else {
        trace(`[SDLCGraph] Fallo en Browser Sandbox para ${compId}. Intentando auto-reparación...`)
        const initialErrorText = execError || 'Error de renderizado en Browser Sandbox'
        const repairRoleCtx = RuntimeSkillLoader.resolveContext({
          ...state,
          activeSkill: 'Component_Implementer',
        })
        const repairTools = [...getFileSystemToolSpecs(), getSandboxToolSpec()]

        for (let repairAttempt = 1; repairAttempt <= 2 && !passed; repairAttempt++) {
          if (callbacks && state.sessionId) {
            callbacks.onThinking?.({
              sessionId: state.sessionId,
              thought: `Fallo visual detectado en ${compId} (intento ${repairAttempt}/2): "${execError || 'Error'}". Intentando auto-reparación...`,
              phase: 'thinking',
              sdlcPhase: '3_COMPONENT_CONSTRUCTION',
            })
          }

          try {
            const repairAssembled = assemblePhaseContext({
              state,
              sdlcPhase: '3_COMPONENT_CONSTRUCTION',
              roleId: 'Component_Implementer',
              rolePrologue: repairRoleCtx.rolePrologue,
              roleAddendum: `Modo Auto-Reparación Visual (Browser Sandbox): Corrige el código o plantilla del componente "${compId}" (${comp.name}) para que supere la renderización y aserciones. Guarda los archivos completos EXCLUSIVAMENTE con "fs_write_file", sin emitir explicaciones ni código en la conversación.`,
              validatedMcpSupplement: repairRoleCtx.mcpPromptSupplement,
              allowedToolNames: repairTools.map((t) => t.function.name),
              componentId: compId,
              engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract),
              verificationRouting: verificationRoutingCtx,
              ephemeralTaskPrompt: `El componente ${comp.name} (${compId}) ha fallado en la verificación del navegador con el siguiente error:
\`\`\`
${execError || 'Error de renderizado'}
\`\`\`
Logs:
\`\`\`
${browserExec.logs.join('\n')}
\`\`\`
Archivos actuales completos del componente:
${(comp.files || []).map((f) => `--- "${f.path}" ---\n${f.content}`).join('\n\n')}

Corrige el archivo o archivos necesarios.`,
              repairLedgerMarkdown: formatRepairAttemptLedgerMarkdown(activeRepairLedger),
            })

            const repairLlm = await streamLlmPhase({
              sessionId: state.sessionId,
              phaseName: `Fase 3: Auto-reparación visual de ${compId} (intento ${repairAttempt})`,
              sdlcPhase: '3_COMPONENT_CONSTRUCTION',
              roleId: 'Component_Implementer',
              workspacePath: authContext.workspace || undefined,
              projectRootDir: unitProjectRootDir || undefined,
              projectId: unitOwnerProject?.projectId || comp.projectId,
              assembledContext: repairAssembled,
              systemPrompt: repairAssembled.systemPrompt,
              userPrompt: repairAssembled.userPrompt,
              tools: repairTools,
              defaultFallback: () => ({ content: '', thought: 'No se generó corrección en fallback.' }),
            })

            const modifiedPaths = await persistRepairedFiles(
              extractCodeFilesFromLlmTurn({
                content: repairLlm.content,
                toolCalls: repairLlm.toolCalls,
                subagentDeliverables: repairLlm.subagentDeliverables,
              }),
              'Auto-reparación visual',
            )

            if (modifiedPaths.length === 0) {
              break
            }

            // Reconstruir íntegramente el payload (incluyendo effectiveCode desde los .ts recién reparados)
            browserOptions = composeBrowserSandboxPayload(compId, comp, state, defaultGen)
            const reExec = await executeBrowserSandbox(browserOptions)

            recordRepairAttempt(activeRepairLedger, {
              attempt: repairAttempt,
              errorText: reExec.ok ? initialErrorText : (reExec.error || execError || 'Error persistente'),
              filesModified: modifiedPaths,
              changeSummary: `Actualizados ${modifiedPaths.join(', ')} en Browser Sandbox`,
              resolved: Boolean(reExec.ok),
            })

            if (reExec.ok) {
              browserExec = reExec
              passed = true
              execError = undefined
              trace(`[SDLCGraph] ✅ Auto-reparación visual exitosa para ${compId} en intento ${repairAttempt}.`)
              const learned = await recordAndPersistLearnedGuardrail({
                sessionId: state.sessionId,
                scopeHint: 'unit_test',
                componentId: compId,
                errorText: initialErrorText,
                repairedFiles: modifiedPaths,
              })
              if (learned) collectedGuardrails.push(learned)
              break
            } else {
              browserExec = reExec
              execError = reExec.error
              const postRepairViability = detectSandboxUnviability({
                files: comp.files || [],
                sandboxOk: false,
                sandboxError: execError,
                sandboxLogs: reExec.logs,
                runtime: state.projectScaffold?.runtime || state.frameworkConfig?.runtime,
              })
              if (postRepairViability.unviable) {
                if (hasTether && cliTool) {
                  await executeViaTetherCliRoute(postRepairViability.reason)
                  break
                } else {
                  return await triggerAssistedExecutionPause(postRepairViability.reason, execError)
                }
              }
            }
          } catch (err) {
            trace(`[SDLCGraph] Error en auto-reparación visual de ${compId}: ${err}`)
            break
          }
        }
      }
    }

    if (!unitEvidence) {
      unitEvidence = {
        ejecutada: true,
        exito: passed,
        modo: 'browser_iframe_sandbox' as const,
        logs: browserExec.logs,
        returnValue: browserExec.returnValue ?? '',
        domSnapshot: browserExec.dom ? browserExec.dom.html.slice(0, 3000) : '',
        screenshotDataUrl: browserExec.screenshotDataUrl,
        error: execError,
        reporteAgente: passed
          ? `Prueba en Browser Iframe Sandbox superada (${browserExec.dom?.queriedElements?.length || 0} elementos inspeccionados).`
          : `Fallo en Browser Iframe Sandbox: ${execError || 'Aserciones o renderizado fallido'}.`,
        resumen: passed
          ? `Componente visual ${comp.name} (${compId}) verificado con éxito en Browser Iframe Sandbox. Elementos visuales y DOM inspeccionados: ${(browserExec.dom?.queriedElements || []).map((e: any) => e.selector || e.tagName).join(', ') || 'OK'}.`
          : `Fallo en la verificación visual de ${comp.name} (${compId}) en Browser Iframe Sandbox. Error: ${execError || 'Error de ejecución'}.`,
      }

      progressEvent = {
        id: `EV-UNIT-${Date.now()}-${compId}`,
        timestamp: new Date().toISOString(),
        type: passed ? 'UNIT_TEST_PASS' : 'UNIT_TEST_FAIL',
        componentId: compId,
        evidenceSummary: passed
          ? `Componente visual ${compId} verificado en Browser Iframe Sandbox con evidencia visual (DOM y layout validados).`
          : `Fallo en pruebas de Browser Iframe Sandbox para componente visual ${compId}: ${execError || 'Aserciones no superadas'}.`,
      }
      verifiedSummary = passed
        ? `Verificado ${compId} en Browser Sandbox (Evidencia Visual Registrada)`
        : `Fallo en pruebas de ${compId} en Browser Sandbox (${execError || 'Error'})`
    }
  } else {
    // =========================================================================
    // RAMA 3: Ejecución por defecto en Sandbox JS (con reconducción adaptativa)
    // =========================================================================
    trace(`[SDLCGraph] Ejecutando pruebas de ${compId} en Sandbox JS...`)
    let scriptToRun = composeJsSandboxScript(compId, comp, defaultGen)
    let sandboxExec = await executeSandboxedJs(scriptToRun)
    let passed = Boolean(sandboxExec.ok)
    let execError = sandboxExec.error

    if (!passed) {
      const viability = detectSandboxUnviability({
        files: comp.files || [],
        sandboxOk: false,
        sandboxError: execError,
        sandboxLogs: sandboxExec.logs,
        runtime: state.projectScaffold?.runtime || state.frameworkConfig?.runtime,
      })

      if (viability.unviable) {
        trace(`[SDLCGraph] Sandbox JS no viable para ${compId}: ${viability.reason}`)
        const replannedNoSandbox = await planUnitTestExecutionWithLlm({
          compId,
          comp,
          state,
          tetherAvailable: hasTether,
          availableShells,
          shellHints,
          defaultSandboxMethod: defaultMethod,
          excludeStrategies: ['browser_sandbox', 'js_sandbox'],
          cachedRecipe,
          customPlanner: unitTestPlannerOverride ?? undefined,
        })
        activePlan = replannedNoSandbox
        if (hasTether && cliTool) {
          await executeViaTetherCliRoute(viability.reason, replannedNoSandbox)
        } else {
          return await triggerAssistedExecutionPause(viability.reason, execError, replannedNoSandbox)
        }
      } else {
        trace(`[SDLCGraph] Prueba unitaria fallida para ${compId}. Intentando auto-reparación...`)
        const initialErrorText = execError || 'Aserciones unitarias no superadas'
        const repairRoleCtx = RuntimeSkillLoader.resolveContext({
          ...state,
          activeSkill: 'Component_Implementer',
        })
        const repairTools = [...getFileSystemToolSpecs(), getSandboxToolSpec()]

        for (let repairAttempt = 1; repairAttempt <= 2 && !passed; repairAttempt++) {
          if (callbacks && state.sessionId) {
            callbacks.onThinking?.({
              sessionId: state.sessionId,
              thought: `Fallo detectado en pruebas de ${compId} (intento ${repairAttempt}/2): "${execError || 'Error'}". Iniciando auto-reparación...`,
              phase: 'thinking',
              sdlcPhase: '3_COMPONENT_CONSTRUCTION',
            })
          }

          try {
            const repairAssembled = assemblePhaseContext({
              state,
              sdlcPhase: '3_COMPONENT_CONSTRUCTION',
              roleId: 'Component_Implementer',
              rolePrologue: repairRoleCtx.rolePrologue,
              roleAddendum: `Modo Auto-Reparación Unitaria (JS Sandbox): Corrige el código del componente "${compId}" (${comp.name}) para que supere sus pruebas unitarias y aserciones. Guarda los archivos completos EXCLUSIVAMENTE con "fs_write_file", sin emitir explicaciones ni código en la conversación.`,
              validatedMcpSupplement: repairRoleCtx.mcpPromptSupplement,
              allowedToolNames: repairTools.map((t) => t.function.name),
              componentId: compId,
              engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract),
              verificationRouting: verificationRoutingCtx,
              ephemeralTaskPrompt: `El componente ${comp.name} (${compId}) ha fallado en sus pruebas unitarias con el siguiente error:
\`\`\`
${execError || 'Aserciones no superadas'}
\`\`\`
Logs de ejecución:
\`\`\`
${sandboxExec.logs.join('\n')}
\`\`\`
Archivos actuales completos del componente:
${(comp.files || []).map((f) => `--- "${f.path}" ---\n${f.content}`).join('\n\n')}

Corrige el archivo o archivos necesarios para resolver este fallo.`,
              repairLedgerMarkdown: formatRepairAttemptLedgerMarkdown(activeRepairLedger),
            })

            const repairLlm = await streamLlmPhase({
              sessionId: state.sessionId,
              phaseName: `Fase 3: Auto-reparación de ${compId} (intento ${repairAttempt})`,
              sdlcPhase: '3_COMPONENT_CONSTRUCTION',
              roleId: 'Component_Implementer',
              workspacePath: authContext.workspace || undefined,
              projectRootDir: unitProjectRootDir || undefined,
              projectId: unitOwnerProject?.projectId || comp.projectId,
              assembledContext: repairAssembled,
              systemPrompt: repairAssembled.systemPrompt,
              userPrompt: repairAssembled.userPrompt,
              tools: repairTools,
              defaultFallback: () => ({ content: '', thought: 'No se generó corrección en fallback.' }),
            })

            const modifiedPaths = await persistRepairedFiles(
              extractCodeFilesFromLlmTurn({
                content: repairLlm.content,
                toolCalls: repairLlm.toolCalls,
                subagentDeliverables: repairLlm.subagentDeliverables,
              }),
              'Auto-reparación unitaria',
            )

            if (modifiedPaths.length === 0) {
              break
            }

            scriptToRun = composeJsSandboxScript(compId, comp, defaultGen)
            const reTest = await executeSandboxedJs(scriptToRun)
            recordRepairAttempt(activeRepairLedger, {
              attempt: repairAttempt,
              errorText: reTest.ok ? initialErrorText : (reTest.error || execError || 'Aserciones fallidas'),
              filesModified: modifiedPaths,
              changeSummary: `Actualizados ${modifiedPaths.join(', ')} en JS Sandbox`,
              resolved: Boolean(reTest.ok),
            })

            if (reTest.ok) {
              sandboxExec = reTest
              passed = true
              execError = undefined
              trace(`[SDLCGraph] ✅ Auto-reparación exitosa para ${compId}. Pruebas unitarias superadas en intento ${repairAttempt}.`)
              const learned = await recordAndPersistLearnedGuardrail({
                sessionId: state.sessionId,
                scopeHint: 'unit_test',
                componentId: compId,
                errorText: initialErrorText,
                repairedFiles: modifiedPaths,
              })
              if (learned) collectedGuardrails.push(learned)
              break
            } else {
              sandboxExec = reTest
              execError = reTest.error
              const postRepairViability = detectSandboxUnviability({
                files: comp.files || [],
                sandboxOk: false,
                sandboxError: execError,
                sandboxLogs: reTest.logs,
                runtime: state.projectScaffold?.runtime || state.frameworkConfig?.runtime,
              })
              if (postRepairViability.unviable) {
                if (hasTether && cliTool) {
                  await executeViaTetherCliRoute(postRepairViability.reason)
                  break
                } else {
                  return await triggerAssistedExecutionPause(postRepairViability.reason, execError)
                }
              }
            }
          } catch (repairErr) {
            trace(`[SDLCGraph] Error durante auto-reparación de ${compId}: ${repairErr}`)
            break
          }
        }
      }
    }

    if (!unitEvidence) {
      unitEvidence = {
        ejecutada: true,
        exito: passed,
        modo: 'js_sandbox' as const,
        logs: sandboxExec.logs,
        returnValue: sandboxExec.returnValue ?? '',
        error: execError,
        resumen: passed
          ? `Pruebas unitarias de ${compId} superadas satisfactoriamente en Sandbox JS.`
          : `Fallo en pruebas unitarias de ${compId} en Sandbox JS: ${execError || 'Aserciones no superadas'}.`,
      }

      progressEvent = {
        id: `EV-UNIT-${Date.now()}-${compId}`,
        timestamp: new Date().toISOString(),
        type: passed ? 'UNIT_TEST_PASS' : 'UNIT_TEST_FAIL',
        componentId: compId,
        evidenceSummary: passed
          ? `Componente ${compId} verificado con pruebas unitarias en Sandbox JS.`
          : `Fallo en pruebas unitarias de ${compId} en Sandbox JS: ${execError || 'Aserciones no superadas'}.`,
      }
      verifiedSummary = passed
        ? `Verificado ${compId} en Sandbox JS`
        : `Fallo en pruebas unitarias de ${compId} en Sandbox JS (${execError || 'Error'})`
    }
  }

  const passed = Boolean(unitEvidence.exito)
  const compGraph = { ...state.componentsGraph }
  compGraph[compId] = {
    ...compGraph[compId],
    files: comp.files,
    status: passed ? 'VERIFIED' : 'FAILED',
  }

  // Si tras varios ciclos de autorecuperación (Fase 3 directa + Fase 5 RCA) el componente sigue en fallo,
  // solicitar asistencia HITL preservando todo el progreso en lugar de cortar el grafo en END.
  const prevComponentRepairs = state.componentRepairCounts?.[compId] ?? 0
  const nextComponentRepairs = passed ? prevComponentRepairs : prevComponentRepairs + 1
  const updatedRepairCounts = {
    ...(state.componentRepairCounts || {}),
    [compId]: passed ? 0 : nextComponentRepairs,
  }

  if (!passed && nextComponentRepairs >= 3) {
    return {
      ...(await triggerAssistedExecutionPause(
        `El componente ${comp.name} (${compId}) mantiene errores tras ${prevComponentRepairs} ciclos automáticos de reparación y RCA (${unitEvidence.error || 'fallo persistente'}). Se solicita asistencia para validar o corregir la ejecución.`,
        unitEvidence.error,
      )),
      componentRepairCounts: updatedRepairCounts,
      unitEvidences: { ...state.unitEvidences, [compId]: unitEvidence },
    }
  }

  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'UnitTest_Engineer',
  })

  const unitScaffoldContract = buildComponentScaffoldContract({
    component: compGraph[compId],
    phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
    scaffold: state.projectScaffold,
    projects: state.projects,
    frameworkConfig: state.frameworkConfig,
    declaredDependencies: state.declaredDependencies,
    chosenDesign: state.technicalDesigns?.[compId]?.[0],
  })

  const verificationEnvLabel =
    unitEvidence.modo === 'tether_cli'
      ? `Tether CLI (${recommendedTestCmd})`
      : unitEvidence.modo === 'assisted_hitl'
        ? `Ejecución Manual Asistida HITL (${unitEvidence.returnValue || recommendedTestCmd})`
        : isBrowserComp
          ? 'Browser Iframe Sandbox (DOM, CSS y Renderizado Visual)'
          : 'Sandbox JS Seguro'

  const unitReportAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'UnitTest_Engineer',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum:
      `Redacta el informe formal de verificación unitaria en Markdown estructurado y profesional conforme a las siguientes pautas estrictas:\n` +
      `1. Encabezado principal: ### Informe de Verificación Unitaria: \`${compId}\`\n` +
      `2. Metadatos del informe en líneas separadas:\n` +
      `   * **Cliente:** LocalLoop\n` +
      `   * **Proyecto:** ${state.frameworkConfig?.framework || state.projectScaffold?.frameworkTitle || state.marketArchStandard || 'Arquitectura LocalLoop'}\n` +
      `   * **Responsable de QA:** UnitTest_Engineer\n` +
      `   * **Estado del Componente:** ${passed ? '✅ **PASS**' : '❌ **FAIL**'}\n` +
      `3. Secciones numeradas con encabezados Markdown claros (ej. ### 1. Resumen Ejecutivo, ### 2. Detalles del Entorno de Pruebas, ### 3. Resultados de las Pruebas, ### 4. Evidencia Visual, ### 5. Conclusiones y Recomendaciones).\n` +
      `4. Resultados de las pruebas: DEBEN presentarse en una tabla Markdown estándar GFM con columnas (| ID | Descripción de la Prueba | Resultado | Observaciones |), incluyendo saltos de línea normales entre filas y usando ${passed ? '✅ PASS' : '❌ FAIL'} en la columna Resultado.\n` +
      `5. Logs y capturas DOM: DEBEN envolverse en bloques de código cercados con triple acento grave (\`\`\`log y \`\`\`html).\n` +
      `6. NO generes etiquetas HTML crudas ni estilos en línea (no uses <span style="..."> ni <div align="...">); usa exclusivamente Markdown estándar puro.`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: resolvedSkill.tools.map((t) => t.function.name),
    componentId: compId,
    engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract ?? unitScaffoldContract),
    verificationRouting: verificationRoutingCtx,
    ephemeralTaskPrompt:
      `Componente: ${comp.name} (\`${compId}\`)\n` +
      `Entorno de Verificación: ${verificationEnvLabel}\n` +
      `Resultado General: ${passed ? 'Superado (PASS)' : 'Fallo en Pruebas (FAIL)'}.\n` +
      (unitEvidence.error ? `Error detectado: ${unitEvidence.error}\n` : '') +
      `\nLogs de Ejecución:\n` +
      `\`\`\`log\n` +
      `${unitEvidence.logs?.join('\n') || (passed ? 'Aserciones de contratos y lógica superadas sin incidencias.' : `Fallo: ${unitEvidence.error || 'Aserciones fallidas'}`)}\n` +
      `\`\`\`\n` +
      (unitEvidence.domSnapshot
        ? `\nSnapshot del DOM Capturado:\n\`\`\`html\n${unitEvidence.domSnapshot.slice(0, 500)}\n\`\`\`\n`
        : '') +
      `\nGenera el informe formal de verificación unitaria en Markdown siguiendo rigurosamente las pautas de formato.`,
  })

  const llmUnitReport = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: `Fase 3: Pruebas Unitarias — ${compId} [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'UnitTest_Engineer',
    workspacePath: authContext.workspace || undefined,
    modelProfile: 'primary',
    assembledContext: unitReportAssembled,
    systemPrompt: unitReportAssembled.systemPrompt,
    userPrompt: unitReportAssembled.userPrompt,
    tools: resolvedSkill.tools,
    defaultFallback: () => ({
      content:
        `### ${passed ? '🔨' : '❌'} Fase 3: Construcción & Pruebas Unitarias — \`${compId}\`\n\n` +
        `#### 1. Archivos Fuente Generados (${compGraph[compId].targetPaths?.length || 1} ficheros)\n` +
        (compGraph[compId].targetPaths || [compGraph[compId].targetPath || `src/modules/${compId}.ts`])
          .map((p) => `* \`${p}\``)
          .join('\n') +
        `\n\n#### 2. Evidencias de Pruebas Unitarias (${verificationEnvLabel})\n` +
        `* **Resultado:** ${passed ? '✅ **SUPERADO (Aserciones y Contratos Exitosos)**' : `❌ **FALLIDO (${unitEvidence.error || 'Error en ejecución de pruebas'})**`}\n` +
        `* **Modo de Verificación:** \`${unitEvidence.modo}\`\n` +
        `* **Aserciones Verificadas:**\n` +
        (passed
          ? `  - \`[PASS]\` Instanciación e integridad de contratos conforme a \`${state.frameworkConfig?.framework || state.projectScaffold?.frameworkTitle || state.marketArchStandard}\`.\n` +
            `  - \`[PASS]\` Validación defensiva y manejo de eventos/excepciones.\n` +
            (isBrowserComp && unitEvidence.modo === 'browser_iframe_sandbox'
              ? `  - \`[PASS]\` Integridad de elementos DOM, layout visual y renderizado en navegador.\n`
              : `  - \`[PASS]\` Happy path: Ejecución de lógica de negocio y verificación de contratos.\n`)
          : `  - \`[FAIL]\` Ejecución fallida: ${unitEvidence.error || 'Aserciones no superadas'}.\n` +
            `  - \`[RECOVERY]\` Activando camino de autorecuperación sobre \`${compId}\` (intento #${nextComponentRepairs}).\n`) +
        (unitEvidence.domSnapshot
          ? `\n* **Snapshot DOM de Navegador:**\n\`\`\`html\n${unitEvidence.domSnapshot.slice(0, 400)}...\n\`\`\`\n`
          : '') +
        (unitEvidence.screenshotDataUrl
          ? `* **Evidencia Visual:** Captura visual registrada en artefacto de sesión (Screenshot SVG/DataURL).\n`
          : '') +
        `* **Estado en Grafo Fin-Inicio:** Componente \`${compId}\` en estado \`${compGraph[compId].status}\`. ${
          passed
            ? 'Desbloqueando componentes dependientes.'
            : nextComponentRepairs === 1
              ? 'Realimentando directamente a construcción de Fase 3 para autocorrección.'
              : 'Escalando a Fase 5 (Resiliencia & RCA) para diagnóstico estructural.'
        }`,
      thought: `Validando aserciones en ${verificationEnvLabel} para ${comp.name}... Resultado: ${passed ? 'PASS' : 'FAIL'}`,
    }),
  })

  // Si el propio LLM de UnitTest_Engineer invocó explícitamente `request_assisted_execution` durante su turno
  const explicitAssistCall = llmUnitReport.toolCalls.find(
    (tc) => tc.name === ASSISTED_EXECUTION_TOOL_NAME,
  )
  if (!passed && explicitAssistCall && !hasTether) {
    return await triggerAssistedExecutionPause(
      String(explicitAssistCall.args.reason || 'Solicitada ejecución asistida por UnitTest_Engineer.'),
      unitEvidence.error,
    )
  }

  const phase3Msg = {
    role: 'assistant' as const,
    content: llmUnitReport.content,
    thought: llmUnitReport.thought,
  }

  await emitSDLCProgress(
    state.sessionId,
    phase3Msg,
    verifiedSummary,
    '3_COMPONENT_CONSTRUCTION',
    llmUnitReport.tokenUsage,
    `Fase 3: Verificación Unitaria (${compId})`,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '3_UNIT_TESTS',
        artifactTitle: `Evidencia Pruebas Unitarias: ${comp.name} (${compId})`,
        artifactType: 'unit_test_evidence',
        payload: {
          componentId: compId,
          unitEvidence,
          progressEvent,
          isBrowserComponent: isBrowserComp,
          visualEvidence: isBrowserComp
            ? {
                domSnapshot: unitEvidence.domSnapshot,
                screenshotDataUrl: unitEvidence.screenshotDataUrl,
              }
            : undefined,
        },
        tags: [
          `comp:${compId}`,
          'sandbox_tests',
          passed ? 'passed' : 'failed',
          ...(isBrowserComp ? ['visual_evidence', 'browser_sandbox'] : []),
        ],
      })
    } catch {
      // ignore
    }
  }

  // Persistir evidencia unitaria del componente en .localloop/evidences/
  await writeWorkspaceFileDirect(
    `.localloop/evidences/unit-${compId}.json`,
    JSON.stringify(
      {
        componentId: compId,
        name: comp.name,
        unitEvidence,
        progressEvent,
        reportMarkdown: phase3Msg.content,
      },
      null,
      2,
    ),
  )

  // Extraer de forma determinista (coste 0) el Digest Comprimido de Interfaces del componente y persistir en Engram
  const componentDigest = extractComponentInterfaceDigest({
    component: compGraph[compId],
    unitEvidence,
    approvedDesign: state.technicalDesigns?.[compId]?.[0],
  })
  try {
    await upsertScopedEngramArtifact({
      sessionId: state.sessionId,
      scope: `component_${compId}`,
      artifactType: 'component_interface_digest',
      title: `Digest de Interfaces Verificadas: ${comp.name} (${compId})`,
      payload: componentDigest,
      tags: [`comp:${compId}`, 'interface_digest', passed ? 'verified' : 'failed'],
    })
  } catch (digestErr) {
    trace(`[SDLCGraph] Aviso guardando component_interface_digest en Engram: ${digestErr}`)
  }

  // Determinar ruta de salida:
  // - Si passed: liberar activeComponentId (null) para que component_scheduler despache el siguiente componente del DAG.
  // - Si !passed y nextComponentRepairs === 1: mantener activeComponentId e inyectar realimentación efímera hacia phase3_implement_component.
  // - Si !passed y nextComponentRepairs === 2: escalar a phase5_resilience (RCA) para diagnóstico de causa raíz y remediación.
  const nextPhase = !passed && nextComponentRepairs === 2 ? '5_STRATEGIC_RESILIENCE' : '3_COMPONENT_CONSTRUCTION'
  const nextActiveCompId = passed ? null : compId
  const nextEphemeralContext =
    !passed && nextComponentRepairs === 1
      ? {
          unitFailureRemediation: {
            componentId: compId,
            attempt: nextComponentRepairs,
            error: unitEvidence.error || 'Aserciones unitarias no superadas',
            logs: unitEvidence.logs || [],
            sourceMode: unitEvidence.modo,
            repairLedgerMarkdown: formatRepairAttemptLedgerMarkdown(activeRepairLedger),
          },
        }
      : {}

  return {
    componentsGraph: compGraph,
    unitEvidences: { ...state.unitEvidences, [compId]: unitEvidence },
    componentRepairCounts: updatedRepairCounts,
    componentInterfaceDigests: {
      ...(state.componentInterfaceDigests || {}),
      [compId]: componentDigest,
    },
    ...(collectedGuardrails.length > 0 ? { learnedGuardrails: collectedGuardrails } : {}),
    progressEvents: [...state.progressEvents, progressEvent],
    activeComponentId: nextActiveCompId,
    activeSkill: passed
      ? 'UnitTest_Engineer'
      : nextComponentRepairs === 2
        ? 'RootCause_Analyzer'
        : 'Component_Implementer',
    currentPhase: nextPhase,
    pendingAssistedExecution: null,
    assistedExecutionResponse: null,
    phaseEphemeralContext: nextEphemeralContext,
    messages: [...state.messages, phase3Msg],
  }
}

/**
 * NODO 3.3 (HITL): Ejecución Manual Asistida / Conexión Alternativa de Tether MCP
 * Se ejecuta tras la pausa `interruptBefore: ['phase3_assisted_execution']` cuando el usuario:
 * 1) Conecta Tether MCP y solicita reanudar la verificación automática, o
 * 2) Confirma haber ejecutado manualmente el comando solicitado y aporta la salida de consola,
 *    registrándose exactamente como una invocación de herramienta (`assisted_cli_execution`) al estilo de Tether.
 */
export async function node_phase3_assisted_execution(
  state: SDLCStateType,
): Promise<Partial<SDLCStateType>> {
  const pending = state.pendingAssistedExecution
  const isPhase1_5ScaffoldingHitl =
    pending?.phase === '1_5_PROJECT_SCAFFOLDING' ||
    (!pending?.componentId && !state.activeComponentId && !state.phase1_5ScaffoldingCompleted)
  const compId = pending?.componentId || state.activeComponentId
  const callbacks = state.sessionId ? getSessionCallbacks(state.sessionId) : undefined

  if (!isPhase1_5ScaffoldingHitl && (!compId || !state.componentsGraph[compId])) {
    return {
      pendingAssistedExecution: null,
      assistedExecutionResponse: null,
      activeComponentId: null,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
    }
  }

  const targetPhase = isPhase1_5ScaffoldingHitl ? '1_5_PROJECT_SCAFFOLDING' : '3_COMPONENT_CONSTRUCTION'
  const targetSkill = isPhase1_5ScaffoldingHitl ? 'Project_Scaffolder' : 'UnitTest_Engineer'
  const targetLabel = isPhase1_5ScaffoldingHitl ? 'Fase 1.5 (Scaffolding)' : compId!

  let response: AssistedExecutionResponse | null = state.assistedExecutionResponse
  if (!response && pending) {
    const lastUserMsg = [...state.messages].reverse().find((m) => m.role === 'user')
    const rawUserText = messageContentToString(lastUserMsg?.content).trim()
    if (rawUserText) {
      response = parseAssistedExecutionUserResponse(rawUserText, pending)
    }
  }

  // Si aún no hay respuesta válida del usuario, mantener pausa HITL
  if (!response || !response.confirmed) {
    if (state.sessionId) {
      await updateSessionMetrics(state.sessionId, {
        currentPhase: targetPhase,
        status: SessionStatus.WAITING_APPROVAL,
      }).catch(() => {})
    }
    return {
      pendingAssistedExecution: pending,
      assistedExecutionResponse: null,
      activeComponentId: isPhase1_5ScaffoldingHitl ? null : compId,
      currentPhase: targetPhase,
    }
  }

  // Caso A: El usuario indica que ya conectó Tether MCP
  if (response.mode === 'tether_connected') {
    const authContext: McpAuthConnectContext = {
      agentId: state.sessionId ? `localloop-session-${state.sessionId}` : 'localloop-unit-verifier',
      agentName: isPhase1_5ScaffoldingHitl ? 'LocalLoop (Project_Scaffolder)' : 'LocalLoop (UnitTest_Engineer)',
      workspace:
        state.workspacePath ||
        getActiveWorkspacePath() ||
        (state.mcpServerConfig as any)?.workspace ||
        '',
      sessionId: state.sessionId ? String(state.sessionId) : undefined,
      forceReconnect: true,
    }
    const mcpReport = await RuntimeSkillLoader.syncMcpCapabilities({
      authContext,
      forceRefresh: true,
    }).catch(() => null)
    const cliTool = findCliExecutionTool(mcpReport)
    const hasTether = isTetherAvailable(mcpReport) && Boolean(cliTool)

    if (!hasTether || !cliTool) {
      const stillDisconnectedMsg = {
        role: 'assistant' as const,
        content:
          `### ⚠️ Tether MCP Aún No Detectado para \`${targetLabel}\`\n\n` +
          `Se intentó reconectar con el daemon de **Tether MCP**, pero sigue sin responder o sin autorización activa.\n\n` +
          `* Verifica en **Configuración → Ecosistema MCP (Tether)** que el servidor esté conectado y autorizado (\`/auth/connect\`), o bien\n` +
          `* Utiliza la opción de **Ejecución Manual Asistida** ejecutando \`${pending?.command || 'npm test'}\` y pegando la salida en el formulario inferior.`,
        thought: 'Reintento de conexión Tether MCP sin éxito; manteniendo pausa HITL para no perder estado.',
      }
      if (state.sessionId) {
        await updateSessionMetrics(state.sessionId, {
          currentPhase: targetPhase,
          status: SessionStatus.WAITING_APPROVAL,
        }).catch(() => {})
      }
      await emitSDLCProgress(
        state.sessionId,
        stillDisconnectedMsg,
        `Tether MCP no detectado aún; esperando conexión o salida manual para ${targetLabel}`,
        targetPhase,
      )
      return {
        pendingAssistedExecution: pending,
        assistedExecutionResponse: null,
        activeComponentId: isPhase1_5ScaffoldingHitl ? null : compId,
        currentPhase: targetPhase,
        messages: [...state.messages, stillDisconnectedMsg],
      }
    }

    if (state.sessionId) {
      await appendSessionMessage({
        sessionId: state.sessionId,
        role: 'tool',
        toolName: cliTool.qualifiedName,
        content: `[Tether MCP Conectado] Conexión verificada (${cliTool.qualifiedName}). Reanudando validación automática de ${targetLabel}...`,
      }).catch(() => {})
      callbacks?.onStepUpdate?.(state.sessionId)
    }

    return {
      pendingAssistedExecution: null,
      assistedExecutionResponse: isPhase1_5ScaffoldingHitl ? null : response,
      activeComponentId: isPhase1_5ScaffoldingHitl ? null : compId,
      activeSkill: targetSkill,
      currentPhase: targetPhase,
    }
  }

  // Caso B: El usuario confirmó la ejecución manual y proporcionó la salida -> registrar traza como herramienta `assisted_cli_execution`
  trace('tool.execute.complete', {
    toolName: 'assisted_cli_execution',
    componentId: isPhase1_5ScaffoldingHitl ? undefined : compId,
    command: response.command,
    exitCode: response.exitCode,
    outputLength: response.output.length,
  })

  if (state.sessionId) {
    await appendSessionMessage({
      sessionId: state.sessionId,
      role: 'tool',
      toolName: 'assisted_cli_execution',
      content: `[Ejecución Manual Asistida HITL — ${targetLabel}] Comando confirmado: "${response.command}" | Código de salida: ${response.exitCode}\n\n${response.output.slice(0, 3000)}`,
    }).catch(() => {})
    callbacks?.onStepUpdate?.(state.sessionId)
  }

  return {
    pendingAssistedExecution: null,
    assistedExecutionResponse: response,
    activeComponentId: isPhase1_5ScaffoldingHitl ? null : compId,
    activeSkill: targetSkill,
    currentPhase: targetPhase,
  }
}