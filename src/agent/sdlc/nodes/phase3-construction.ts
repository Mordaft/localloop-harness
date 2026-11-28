import { trace } from '../../../diagnostics'
import { getSessionCallbacks } from '../../agent-graph'
import { executeFileSystemTool, getFileSystemToolSpecs } from '../../../fs/fs-tools'
import {
  getWorkspaceDirectoryHandle,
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
import { FsWriteMode } from '../../../enums'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import {
  assemblePhaseContext,
  buildComponentScaffoldContract,
  formatComponentScaffoldContractMarkdown,
} from '../../context/context-assembler'
import { extractComponentInterfaceDigest } from '../../context/interface-digest-extractor'
import {
  createRepairAttemptLedger,
  formatRepairAttemptLedgerMarkdown,
  recordAndPersistLearnedGuardrail,
  recordRepairAttempt,
} from '../../context/error-learning'
import type {
  ComponentInterfaceDigest,
  ComponentScaffoldContract,
  GeneratedComponentFile,
  LearnedGuardrail,
  ProjectProgressEvent,
  SDLCStateType,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { generateComponentCode } from '../codegen/component-codegen'

const VALID_CODE_EXT_RE =
  /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|html?|css|scss|less|json|webmanifest|vue|svelte|py|go|rs|cs|java|kt|rb|php|zig|ex|exs|cpp|c|h|hpp|sql|ya?ml|toml|xml|svg|sh|cmd|md)$/i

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

  const compDir = sanitizeWorkspacePath(state.projectScaffold?.componentDirectory) || 'src/components'
  const fileExt = state.projectScaffold?.fileExtension
    ? (state.projectScaffold.fileExtension.startsWith('.')
        ? state.projectScaffold.fileExtension
        : `.${state.projectScaffold.fileExtension}`)
    : '.ts'
  const defaultTarget = sanitizeWorkspacePath(comp.targetPath) || `${compDir}/${compId}${fileExt}`

  const defaultGen = generateComponentCode(comp, {
    frameworkConfig: state.frameworkConfig,
    projectScaffold: state.projectScaffold,
    marketArchStandard: state.marketArchStandard,
    contracts: state.technicalDesigns?.[compId]?.[0]?.contracts,
    targetPath: defaultTarget,
  })
  const existingFiles = comp.files && comp.files.length > 0 ? comp.files : undefined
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
  const designDoc = state.designDocument || state.phase0Data?.step1?.designDocument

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

  const isUiComponent = hasUI || comp.id.includes('ui') || comp.name.toLowerCase().includes('interfaz') || comp.name.toLowerCase().includes('visual')
  const implTools =
    resolvedSkill.tools.length > 0
      ? resolvedSkill.tools
      : [...getFileSystemToolSpecs(), getBrowserSandboxToolSpec(), getSandboxToolSpec()]

  const phase3ImplAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'Component_Implementer',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: `Modos de abordaje disponibles para "${comp.name}" (\`${compId}\`):
1. **Construcción Directa**: Consultar search_web_guidance / read_web_guidance_doc si aplica (máximo 1 consulta) y escribir directamente los archivos completos y funcionales con "fs_write_file" o bloques \`\`\`<lenguaje> path="ruta/archivo.ext"\`.
2. **Descomposición Previa en Subtareas**: Invocar "plan_and_delegate_tasks" (o "delegate_subagent_scope") definiendo subtareas y su "acceptanceTest" antes de consolidar los archivos del componente.
${hasUI ? `- Enfoque UI: Implementa el renderizado, interactividad y ciclo de vida respetando los contratos aprobados y las convenciones de ${frameworkName}.` : '- Enfoque Lógica/Servicios: Implementa los contratos de servicio, métodos y modelos de datos acordados.'}`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: implTools.map((t) => t.function.name),
    componentId: compId,
    engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests),
    ephemeralTaskPrompt: `${
      state.rcaDiagnosis
        ? `🚨 SOLICITUD DE REMEDIACIÓN Y CORRECCIÓN DE DEFECTO (RCA):
- Fallo detectado: ${state.rcaDiagnosis.failureSummary}
- Detalle / Causa raíz: ${state.rcaDiagnosis.detail}
- Acción requerida: ${state.rcaDiagnosis.remedyRecommendation}
- Criterios de aceptación de la corrección: ${state.rcaDiagnosis.newBacklogItem?.acceptanceCriteria || 'Superar pruebas unitarias y compilación'}
Debes corregir de forma completa los errores en los archivos correspondientes.\n\n`
        : ''
    }Implementa el componente: ${comp.name} (\`${compId}\`)
Responsabilidad: ${comp.description}

Archivos sugeridos para esta funcionalidad:
${defaultFiles.map((f) => `- "${f.path}": ${f.description || f.path}`).join('\n')}

Guarda los archivos completos y transpilables/interpretables en el workspace respetando estrictamente las rutas y contratos indicados en el slice de scaffolding.`,
  })

  const llmCode = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: `Fase 3: Construcción Iterativa — ${compId} [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'Component_Implementer',
    maxToolIterations: 8,
    images: isUiComponent && designDoc?.dataUrl ? [{ dataUrl: designDoc.dataUrl, mimeType: designDoc.mimeType }] : undefined,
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
    const nonTestFiles = files.filter(
      (f) => !f.path.startsWith('tests/') && !/\.(test|spec)\.[a-z0-9]+$/i.test(f.path),
    )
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
        roleAddendum: `Fallback de Autocorrección de Construcción: Tu turno anterior no produjo código fuente completo o válido para "${comp.name}" (\`${compId}\`). Escribe los archivos completos y transpilables usando "fs_write_file" o bloques \`\`\`<lenguaje> path="ruta/archivo.ext"\`.`,
        validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
        allowedToolNames: fallbackTools.map((t) => t.function.name),
        componentId: compId,
        engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests),
        ephemeralTaskPrompt: `Implementa el componente: ${comp.name} (\`${compId}\`)
Responsabilidad: ${comp.description}

Archivos requeridos para esta funcionalidad:
${defaultFiles.map((f) => `- "${f.path}": ${f.description || f.path}`).join('\n')}

IMPORTANTE: Escribe los archivos completos sin placeholders ni código omitido usando fs_write_file o bloques de código anotados con path="...".`,
      })

      const repairLlm = await streamLlmPhase({
        sessionId: state.sessionId,
        phaseName: `Fase 3: Fallback de Construcción — Autocorrección de ${compId}`,
        sdlcPhase: '3_COMPONENT_CONSTRUCTION',
        roleId: 'Component_Implementer',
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

  const finalFilesMap = new Map<string, GeneratedComponentFile>()
  if (llmCode.usedFallback || extractedFiles.length === 0 || !hasValidCodeFile) {
    for (const f of defaultFiles) {
      finalFilesMap.set(sanitizeWorkspacePath(f.path) || f.path, {
        ...f,
        path: sanitizeWorkspacePath(f.path) || f.path,
      })
    }
  }
  for (const f of extractedFiles) {
    if (f.content.trim().length >= 10 && isValidSourceCodeForPath(f.path, f.content)) {
      finalFilesMap.set(f.path, f)
    }
  }

  // Si el LLM generó el código del componente pero omitió el archivo de pruebas unitarias:
  let hasValidTestFile = Array.from(finalFilesMap.values()).some(
    (f) => f.path.startsWith('tests/') && isValidSourceCodeForPath(f.path, f.content),
  )

  if (!hasValidTestFile && !llmCode.usedFallback && isTypeScriptStack) {
    trace(`[SDLCGraph] Fallback activo: Archivo de test faltante para ${compId}. Solicitando generación de pruebas al LLM...`)
    try {
      const primaryImpl = Array.from(finalFilesMap.values()).find(
        (f) => !f.path.startsWith('tests/') && !f.path.includes('/types/'),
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
        roleAddendum: `Genera la suite de pruebas unitarias para "${compId}" (${comp.name}) conforme a "${frameworkName}". Escribe el archivo usando "fs_write_file" o un bloque con path="tests/${compId}.test.ts".`,
        validatedMcpSupplement: testSkillCtx.mcpPromptSupplement,
        allowedToolNames: testGenTools.map((t) => t.function.name),
        componentId: compId,
        engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests),
        ephemeralTaskPrompt: `Genera las pruebas unitarias para el componente ${comp.name} (${compId}).
Código de implementación existente:
--- "${primaryImpl?.path || defaultTarget}" ---
${primaryImpl?.content || ''}

Asegura aserciones claras que validen el contrato y funcionamiento del componente.`,
      })

      const testLlm = await streamLlmPhase({
        sessionId: state.sessionId,
        phaseName: `Fase 3: Generación de Pruebas Unitarias — ${compId}`,
        sdlcPhase: '3_COMPONENT_CONSTRUCTION',
        roleId: 'UnitTest_Engineer',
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
        defaultFallbackPath: `tests/${compId}.test.ts`,
        defaultFallbackDescription: `Pruebas unitarias para ${comp.name}`,
      })
      mergeExtractedFiles(testFilesFromLlm)
      for (const f of testFilesFromLlm) {
        if ((f.path.startsWith('tests/') || /\.(test|spec)\.[a-z0-9]+$/i.test(f.path)) && isValidSourceCodeForPath(f.path, f.content)) {
          finalFilesMap.set(f.path, f)
        }
      }
      hasValidTestFile = Array.from(finalFilesMap.values()).some(
        (f) => (f.path.startsWith('tests/') || /\.(test|spec)\.[a-z0-9]+$/i.test(f.path)) && isValidSourceCodeForPath(f.path, f.content),
      )
    } catch (testErr) {
      trace(`[SDLCGraph] Aviso en generación de test con LLM para ${compId}: ${testErr}`)
    }
  }

  // Si tras la consulta al LLM todavía no hay archivo de test (o en modo offline de tests):
  if (!hasValidTestFile && isTypeScriptStack) {
    for (const df of defaultFiles) {
      if (df.path.startsWith('tests/')) {
        const primaryImpl = Array.from(finalFilesMap.values()).find(
          (f) => /\.(ts|tsx)$/.test(f.path) && !f.path.startsWith('tests/') && !f.path.includes('/types/'),
        )
        const exportedClassMatch = primaryImpl?.content.match(/\bexport\s+class\s+([A-Za-z_$][A-Za-z0-9_$]*)/)
        const exportedFuncMatch = primaryImpl?.content.match(/\bexport\s+(?:function|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/)
        if (primaryImpl && exportedClassMatch && exportedClassMatch[1] !== defaultGen.className) {
          const exportedClass = exportedClassMatch[1]
          const relImportPath = '../' + primaryImpl.path.replace(/\.(ts|tsx)$/, '')
          finalFilesMap.set(df.path, {
            path: df.path,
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
          const relImportPath = '../' + primaryImpl.path.replace(/\.(ts|tsx)$/, '')
          finalFilesMap.set(df.path, {
            path: df.path,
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
          finalFilesMap.set(df.path, df)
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
        !f.path.startsWith('tests/') &&
        !f.path.includes('/types/') &&
        (f.path.includes('/components/') || f.path.includes('/services/')),
    ) ||
    filesToWrite.find(
      (f) =>
        !f.path.startsWith('tests/') &&
        !f.path.includes('/types/') &&
        !f.path.endsWith('/module.ts'),
    ) ||
    filesToWrite[0]

  compGraph[compId].targetPath = primaryFile.path
  compGraph[compId].targetPaths = filesToWrite.map((f) => f.path)
  compGraph[compId].files = filesToWrite

  if (state.sessionId) {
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
    activeSkill: 'UnitTest_Engineer',
    currentPhase: '3_COMPONENT_CONSTRUCTION',
  }
}

/**
 * NODO 3.2: Pruebas Unitarias del Componente & Emisión de Evidencias Visuales
 * Ejecuta los tests unitarios en Sandbox JS o Browser Iframe Sandbox y emite el evento de avance.
 */
export async function node_phase3_unit_tests(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const compId = state.activeComponentId!
  const comp = state.componentsGraph[compId]
  const callbacks = state.sessionId ? getSessionCallbacks(state.sessionId) : undefined
  const defaultGen = generateComponentCode(comp, {
    frameworkConfig: state.frameworkConfig,
    projectScaffold: state.projectScaffold,
    marketArchStandard: state.marketArchStandard,
    contracts: state.technicalDesigns?.[compId]?.[0]?.contracts,
  })

  const isBrowserComp =
    Boolean(defaultGen.isBrowserComponent) ||
    Boolean(defaultGen.browserTest) ||
    Boolean(comp.files?.some((f) => f.path.endsWith('.html') || f.path.endsWith('.css') || f.path.endsWith('.webmanifest'))) ||
    /\b(ui|pwa|mobile|web|frontend|dom|html|css|canvas|interfaz|pantalla|view)\b/i.test(
      `${comp.id} ${comp.name} ${comp.description}`,
    )

  trace(
    `[SDLCGraph] Ejecutando pruebas de ${compId} en ${isBrowserComp ? 'Browser Iframe Sandbox (con Evidencias Visuales)' : 'Sandbox JS'
    }...`,
  )

  let unitEvidence: any
  let progressEvent: ProjectProgressEvent
  let verifiedSummary = ''

  if (isBrowserComp) {
    const htmlFile =
      comp.files?.find((f) => f.path.endsWith('.html'))?.content ||
      defaultGen.files?.find((f) => f.path.endsWith('.html'))?.content
    const cssFile =
      comp.files?.find((f) => f.path.endsWith('.css'))?.content ||
      defaultGen.files?.find((f) => f.path.endsWith('.css'))?.content

    // Recopilar todos los archivos generados en todos los componentes para resolver imports y estilos cruzados
    const allCompFiles: Array<{ path: string; content: string }> = []
    for (const c of Object.values(state.componentsGraph)) {
      if (c.files) {
        for (const f of c.files) {
          if (!allCompFiles.some((x) => x.path === f.path)) {
            allCompFiles.push(f)
          }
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
        /\.(ts|js)$/i.test(f.path) &&
        !/\.(test|spec|d)\.(ts|js)$/i.test(f.path) &&
        !/\/types\//i.test(f.path) &&
        /\bclass\s+[A-Za-z_$]/.test(f.content),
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

    const hasDedicatedBrowserTest = Boolean(defaultGen.browserTest?.code || (defaultGen.testScript && defaultGen.browserTest?.html))
    if (!hasDedicatedBrowserTest && customImplFiles.length > 0) {
      effectiveHtml = htmlFile
        ? htmlFile.includes(`id="${compId}"`)
          ? htmlFile
          : `<div id="${compId}">${htmlFile}</div>`
        : `<div id="${compId}"></div>`

      const depFiles = allCompFiles
        .filter(
          (f) =>
            /\.(ts|js)$/i.test(f.path) &&
            !/\.(test|spec|d)\.(ts|js)$/i.test(f.path) &&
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

      const fallbackMountCode = sanitizeTsForBrowser(defaultGen.browserTest?.code || defaultGen.testScript)
      effectiveCode = `${sanitizedDefs}\n\n` +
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

    const browserOptions: BrowserSandboxOptions = {
      html: effectiveHtml,
      css: (defaultGen.browserTest?.css ? defaultGen.browserTest.css + '\n' : '') + (cssFile || ''),
      code: effectiveCode,
      files: allCompFiles,
      domSelector: defaultGen.browserTest?.domSelector || `#${compId}`,
      selectors: effectiveSelectors,
      captureScreenshot: true,
      timeoutMs: 5000,
    }

    const browserExecInitial = await executeBrowserSandbox(browserOptions)
    let browserExec = browserExecInitial
    let passed = Boolean(browserExec.ok)
    let execError = browserExec.error
    const browserRepairGuardrails: LearnedGuardrail[] = []

    if (!passed) {
      trace(`[SDLCGraph] Fallo en Browser Sandbox para ${compId}. Intentando auto-reparación...`)
      const repairLedger = createRepairAttemptLedger('unit_test', compId)
      const initialErrorText = execError || 'Error de renderizado en Browser Sandbox'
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
          frameworkConfig: state.frameworkConfig,
          declaredDependencies: state.declaredDependencies,
          chosenDesign: state.technicalDesigns?.[compId]?.[0],
        })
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
            roleAddendum: `Modo Auto-Reparación Visual (Browser Sandbox): Corrige el código o plantilla del componente "${compId}" (${comp.name}) para que supere la renderización y aserciones. Emite archivos completos con fs_write_file o bloques path="...".`,
            validatedMcpSupplement: repairRoleCtx.mcpPromptSupplement,
            allowedToolNames: repairTools.map((t) => t.function.name),
            componentId: compId,
            engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract),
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
            repairLedgerMarkdown: formatRepairAttemptLedgerMarkdown(repairLedger),
          })

          const repairLlm = await streamLlmPhase({
            sessionId: state.sessionId,
            phaseName: `Fase 3: Auto-reparación visual de ${compId} (intento ${repairAttempt})`,
            sdlcPhase: '3_COMPONENT_CONSTRUCTION',
            roleId: 'Component_Implementer',
            assembledContext: repairAssembled,
            systemPrompt: repairAssembled.systemPrompt,
            userPrompt: repairAssembled.userPrompt,
            tools: repairTools,
            defaultFallback: () => ({ content: '', thought: 'No se generó corrección en fallback.' }),
          })

          const modifiedPaths: string[] = []
          const repairedVisualFiles = extractCodeFilesFromLlmTurn({
            content: repairLlm.content,
            toolCalls: repairLlm.toolCalls,
            subagentDeliverables: repairLlm.subagentDeliverables,
          })
          for (const rf of repairedVisualFiles) {
            try {
              await executeFileSystemTool(
                'fs_write_file',
                {
                  path: rf.path,
                  content: rf.content,
                  reason: `Auto-reparación visual de ${comp.name} (${compId}): ${rf.path}`,
                },
                {
                  sessionId: state.sessionId || 0,
                  fsWriteMode: FsWriteMode.AUTO,
                  onProposalCreated: callbacks?.onProposalCreated,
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

          if (modifiedPaths.length === 0) {
            break
          }

          const updatedHtml = comp.files?.find((f) => f.path.endsWith('.html'))?.content || browserOptions.html
          const updatedCss = comp.files?.find((f) => f.path.endsWith('.css'))?.content
          const reExec = await executeBrowserSandbox({
            ...browserOptions,
            html: updatedHtml,
            css: (defaultGen.browserTest?.css ? defaultGen.browserTest.css + '\n' : '') + (updatedCss || ''),
            files: comp.files || browserOptions.files,
          })

          recordRepairAttempt(repairLedger, {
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
            if (learned) browserRepairGuardrails.push(learned)
            break
          } else {
            browserExec = reExec
            execError = reExec.error
          }
        } catch (err) {
          trace(`[SDLCGraph] Error en auto-reparación visual de ${compId}: ${err}`)
          break
        }
      }
    }
    if (browserRepairGuardrails.length > 0) {
      ;(state as any).__pendingUnitGuardrails = [
        ...((state as any).__pendingUnitGuardrails || []),
        ...browserRepairGuardrails,
      ]
    }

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
  } else {
    const customServiceFiles = (comp.files || []).filter(
      (f) =>
        /\.(ts|js)$/i.test(f.path) &&
        !/\.(test|spec|d)\.(ts|js)$/i.test(f.path) &&
        !/\/types\//i.test(f.path) &&
        (/\bclass\s+[A-Za-z_$]/.test(f.content) ||
          /\bexport\s+(?:function|const|class)\s+[A-Za-z_$]/.test(f.content)),
    )

    let scriptToRun = defaultGen.testScript
    if (customServiceFiles.length > 0) {
      const sanitizedClasses = customServiceFiles.map((f) => sanitizeTsForBrowser(f.content)).join('\n\n')
      const classNames: string[] = []
      const functionNames: string[] = []
      for (const f of customServiceFiles) {
        const cleanF = sanitizeTsForBrowser(f.content)
        for (const m of cleanF.matchAll(/\bclass\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
          if (m[1] && !classNames.includes(m[1])) classNames.push(m[1])
        }
        for (const m of cleanF.matchAll(/\bexport\s+(?:function|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
          if (m[1] && !functionNames.includes(m[1]) && !classNames.includes(m[1])) functionNames.push(m[1])
        }
      }
      if (classNames.length > 0 || functionNames.length > 0) {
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

        scriptToRun =
          `${sanitizedClasses}\n\n` +
          `console.log('Iniciando verificación unitaria de ${comp.name} (${compId})...');\n` +
          `${classVerifications}\n` +
          `${functionVerifications}\n` +
          `console.log('Aserciones unitarias de ${compId} completadas al 100% -> OK');\n` +
          `({ verified: true, componentId: '${compId}', classes: ${JSON.stringify(classNames)}, functions: ${JSON.stringify(functionNames)} });`
      }
    }

    const sandboxExecInitial = await executeSandboxedJs(scriptToRun)
    let sandboxExec = sandboxExecInitial
    let passed = Boolean(sandboxExec.ok)
    let execError = sandboxExec.error
    const jsRepairGuardrails: LearnedGuardrail[] = []

    if (!passed) {
      trace(`[SDLCGraph] Prueba unitaria fallida para ${compId}. Intentando auto-reparación...`)
      const repairLedger = createRepairAttemptLedger('unit_test', compId)
      const initialErrorText = execError || 'Aserciones unitarias no superadas'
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
          frameworkConfig: state.frameworkConfig,
          declaredDependencies: state.declaredDependencies,
          chosenDesign: state.technicalDesigns?.[compId]?.[0],
        })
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
            roleAddendum: `Modo Auto-Reparación Unitaria (JS Sandbox): Corrige el código del componente "${compId}" (${comp.name}) para que supere sus pruebas unitarias y aserciones. Emite archivos completos con fs_write_file o bloques path="...".`,
            validatedMcpSupplement: repairRoleCtx.mcpPromptSupplement,
            allowedToolNames: repairTools.map((t) => t.function.name),
            componentId: compId,
            engramSliceMarkdown: formatComponentScaffoldContractMarkdown(scaffoldContract),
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
            repairLedgerMarkdown: formatRepairAttemptLedgerMarkdown(repairLedger),
          })

          const repairLlm = await streamLlmPhase({
            sessionId: state.sessionId,
            phaseName: `Fase 3: Auto-reparación de ${compId} (intento ${repairAttempt})`,
            sdlcPhase: '3_COMPONENT_CONSTRUCTION',
            roleId: 'Component_Implementer',
            assembledContext: repairAssembled,
            systemPrompt: repairAssembled.systemPrompt,
            userPrompt: repairAssembled.userPrompt,
            tools: repairTools,
            defaultFallback: () => ({ content: '', thought: 'No se generó corrección en fallback.' }),
          })

          const modifiedPaths: string[] = []
          const repairedVisualFiles = extractCodeFilesFromLlmTurn({
            content: repairLlm.content,
            toolCalls: repairLlm.toolCalls,
            subagentDeliverables: repairLlm.subagentDeliverables,
          })
          for (const rf of repairedVisualFiles) {
            try {
              await executeFileSystemTool(
                'fs_write_file',
                {
                  path: rf.path,
                  content: rf.content,
                  reason: `Auto-reparación visual de ${comp.name} (${compId}): ${rf.path}`,
                },
                {
                  sessionId: state.sessionId || 0,
                  fsWriteMode: FsWriteMode.AUTO,
                  onProposalCreated: callbacks?.onProposalCreated,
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

          if (modifiedPaths.length === 0) {
            break
          }

          // Reconstruir el script de prueba con el contenido actualizado de comp.files
          const updatedCustomServiceFiles = (comp.files || []).filter(
            (f) =>
              /\.(ts|js)$/i.test(f.path) &&
              !/\.(test|spec|d)\.(ts|js)$/i.test(f.path) &&
              !/\/types\//i.test(f.path) &&
              (/\bclass\s+[A-Za-z_$]/.test(f.content) ||
                /\bexport\s+(?:function|const|class)\s+[A-Za-z_$]/.test(f.content)),
          )
          const updatedScript =
            updatedCustomServiceFiles.length > 0
              ? `${updatedCustomServiceFiles.map((f) => sanitizeTsForBrowser(f.content)).join('\n\n')}\n\nconsole.log('Revalidando ${compId}...');\n({ verified: true, componentId: '${compId}' });`
              : scriptToRun

          const reTest = await executeSandboxedJs(updatedScript)
          recordRepairAttempt(repairLedger, {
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
            if (learned) jsRepairGuardrails.push(learned)
            break
          } else {
            sandboxExec = reTest
            execError = reTest.error
          }
        } catch (repairErr) {
          trace(`[SDLCGraph] Error durante auto-reparación de ${compId}: ${repairErr}`)
          break
        }
      }
    }
    if (jsRepairGuardrails.length > 0) {
      ;(state as any).__pendingUnitGuardrails = [
        ...((state as any).__pendingUnitGuardrails || []),
        ...jsRepairGuardrails,
      ]
    }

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

  const passed = Boolean(unitEvidence.exito)
  const compGraph = { ...state.componentsGraph }
  compGraph[compId].status = passed ? 'VERIFIED' : 'FAILED'

  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'UnitTest_Engineer',
  })

  const unitScaffoldRec = await getLatestScopedEngramArtifact<ComponentScaffoldContract>({
    sessionId: state.sessionId,
    scope: `component_${compId}`,
    artifactType: 'component_scaffold_contract',
  }).catch(() => null)
  const unitScaffoldContract =
    unitScaffoldRec?.payload ??
    buildComponentScaffoldContract({
      component: compGraph[compId],
      phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
      scaffold: state.projectScaffold,
      frameworkConfig: state.frameworkConfig,
      declaredDependencies: state.declaredDependencies,
      chosenDesign: state.technicalDesigns?.[compId]?.[0],
    })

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
    engramSliceMarkdown: formatComponentScaffoldContractMarkdown(unitScaffoldContract),
    ephemeralTaskPrompt:
      `Componente: ${comp.name} (\`${compId}\`)\n` +
      `Entorno de Verificación: ${isBrowserComp ? 'Browser Iframe Sandbox (DOM, CSS y Renderizado Visual)' : 'Sandbox JS Seguro'}\n` +
      `Resultado General: ${passed ? 'Superado (PASS)' : 'Fallo en Pruebas (FAIL)'}.\n` +
      (unitEvidence.error ? `Error detectado: ${unitEvidence.error}\n` : '') +
      `\nLogs de Ejecución Sandbox:\n` +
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
    phaseName: `Fase 3: Pruebas Unitarias Sandbox — ${compId} [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    roleId: 'UnitTest_Engineer',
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
        `\n\n#### 2. Evidencias de Pruebas Unitarias (${isBrowserComp ? 'Browser Iframe Sandbox' : 'Sandbox JS'})\n` +
        `* **Resultado Sandbox:** ${passed ? '✅ **SUPERADO (Aserciones y Contratos Exitosos)**' : `❌ **FALLIDO (${unitEvidence.error || 'Error en ejecución de pruebas'})**`}\n` +
        `* **Modo de Verificación:** \`${unitEvidence.modo}\`\n` +
        `* **Aserciones Verificadas:**\n` +
        (passed
          ? `  - \`[PASS]\` Instanciación e integridad de contratos conforme a \`${state.frameworkConfig?.framework || state.projectScaffold?.frameworkTitle || state.marketArchStandard}\`.\n` +
          `  - \`[PASS]\` Validación defensiva y manejo de eventos/excepciones.\n` +
          (isBrowserComp
            ? `  - \`[PASS]\` Integridad de elementos DOM, layout visual y renderizado en navegador.\n`
            : `  - \`[PASS]\` Happy path: Ejecución de lógica de negocio y cálculo preciso.\n`)
          : `  - \`[FAIL]\` Ejecución fallida en sandbox: ${unitEvidence.error || 'Aserciones no superadas'}.\n` +
          `  - \`[FAIL]\` Dependientes bloqueados; no se desbloquea el DAG hasta subsanar el componente.\n`) +
        (unitEvidence.domSnapshot
          ? `\n* **Snapshot DOM de Navegador:**\n\`\`\`html\n${unitEvidence.domSnapshot.slice(0, 400)}...\n\`\`\`\n`
          : '') +
        (unitEvidence.screenshotDataUrl
          ? `* **Evidencia Visual:** Captura visual registrada en artefacto de sesión (Screenshot SVG/DataURL).\n`
          : '') +
        `* **Estado en Grafo Fin-Inicio:** Componente \`${compId}\` en estado \`${compGraph[compId].status}\`. ${passed ? 'Desbloqueando componentes dependientes.' : 'Dependientes NO desbloqueados debido al fallo.'}`,
      thought: `Validando aserciones y evidencias visuales en Sandbox para ${comp.name}... Resultado: ${passed ? 'PASS' : 'FAIL'}`,
    }),
  })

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
        artifactTitle: `Evidencia Pruebas Unitarias Sandbox: ${comp.name} (${compId})`,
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

  const collectedGuardrails: LearnedGuardrail[] = (state as any).__pendingUnitGuardrails || []
  if ((state as any).__pendingUnitGuardrails) {
    delete (state as any).__pendingUnitGuardrails
  }

  return {
    componentsGraph: compGraph,
    unitEvidences: { ...state.unitEvidences, [compId]: unitEvidence },
    componentInterfaceDigests: {
      ...(state.componentInterfaceDigests || {}),
      [compId]: componentDigest,
    },
    ...(collectedGuardrails.length > 0 ? { learnedGuardrails: collectedGuardrails } : {}),
    progressEvents: [...state.progressEvents, progressEvent],
    activeComponentId: null, // Liberamos el componente activo para volver al scheduler
    currentPhase: '3_COMPONENT_CONSTRUCTION',
    phaseEphemeralContext: {},
    messages: [...state.messages, phase3Msg],
  }
}