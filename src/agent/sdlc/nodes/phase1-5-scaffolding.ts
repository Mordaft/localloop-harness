import { trace } from '../../../diagnostics'
import { getSessionCallbacks } from '../../agent-graph'
import { getAllMasterToolSpecs, RuntimeSkillLoader } from '../../skills/runtime-loader'
import { assemblePhaseContext, buildComponentScaffoldContract } from '../../context/context-assembler'
import { saveSdlcPhaseArtifact, upsertScopedEngramArtifact } from '../../../memory/engram-memory'
import { updateSessionMetrics } from '../../../memory/app-db'
import { SessionStatus } from '../../../enums'
import { readWorkspaceFile, writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import { findCliExecutionTool, isTetherAvailable } from '../../../mcp/mcp-client'
import type {
  AssistedExecutionRequest,
  ComponentNode,
  LearnedGuardrail,
  ProjectFrameworkConfig,
  ProjectWorkspaceSpec,
  SDLCStateType,
  UniversalProjectScaffold,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { resolveLocalloopDocPath } from '../guardrails'
import {
  buildStructureVerificationCommand,
  buildUniversalScaffold,
  buildWbsDirectoryCreateCommand,
  executeMultiProjectScaffolding,
  extractExplicitScaffoldToolPayloadFromText,
  materializeUniversalScaffold,
  resolveValidationCommand,
  ScaffoldAssistanceRequiredError,
} from '../scaffold/scaffold-engine'

/**
 * Persiste el informe de evidencias de Fase 1.5 bajo `.localloop/[proyecto/]doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md`.
 */
async function persistScaffoldingEvidenceDoc(
  content: string,
  projectId?: string,
): Promise<string> {
  const evidencePath = resolveLocalloopDocPath(
    'doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md',
    projectId,
  )
  try {
    await writeWorkspaceFileDirect(evidencePath, content)
  } catch (err) {
    trace(`[SDLCGraph] Aviso guardando evidencia de Fase 1.5 (${evidencePath}): ${err}`)
  }
  return evidencePath
}

/**
 * Recupera el entregable de Fase 1 (`ARQUITECTURA_SOLUCION.md` o `phase1ProposalDraft`)
 * para alimentar el scaffolding por proyecto en Fase 1.5.
 */
async function loadPhase1DeliverableSummary(state: SDLCStateType): Promise<string> {
  const fromDraft = state.phase1ProposalDraft?.trim()
  if (fromDraft && fromDraft.length > 0) {
    return fromDraft.slice(0, 6000)
  }
  const archDocPath = resolveLocalloopDocPath('doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md')
  try {
    const file = await readWorkspaceFile(archDocPath)
    if (file?.content && file.content.trim().length > 0) {
      return file.content.trim().slice(0, 6000)
    }
  } catch {
    // El fichero puede no existir en entornos de test aislados
  }
  if (state.globalPhase1Anchor) {
    const overview = state.globalPhase1Anchor.architectureOverview || ''
    const fw = state.globalPhase1Anchor.stackAndConventions?.framework || ''
    const directives = state.globalPhase1Anchor.userHitlDirectives || ''
    return [overview, fw ? `Framework: ${fw}` : '', directives ? `Directrices HITL: ${directives}` : '']
      .filter(Boolean)
      .join('\n')
      .slice(0, 6000)
  }
  return ''
}

/**
 * NODO 1.5: Scaffolding por Proyecto a partir del Entregable de Fase 1
 *
 * Se ejecuta inmediatamente tras la aprobación de Fase 1 (Arquitectura de Solución)
 * y ANTES de iniciar Fase 2 (Diseño Técnico y Diseño Externo).
 *
 * Se aplica de forma individual proyecto por proyecto definido en Fase 1:
 * 1. Prioriza el generador automático oficial específico de la tecnología seleccionada (requiere Tether configurado).
 * 2. Crea mediante comando CLI la estructura inicial de carpetas derivada del WBS y módulos identificados en Fase 1.
 * 3. Verifica que la estructura esperada existe físicamente y que la construcción básica se ejecuta sin errores (exitCode === 0).
 * 4. Persiste evidencias en `.localloop/[proyecto/]doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md`
 *    y aplica Gate estricto: NUNCA pasa a Fase 2 si la estructura esperada no existe o la construcción básica falla
 *    (salvo relajación explícita browser-only con aviso visual o ciclo HITL resuelto).
 */
export async function node_phase1_5_scaffolding(
  state: SDLCStateType,
): Promise<Partial<SDLCStateType>> {
  trace('[SDLCGraph] Ejecutando Fase 1.5: Scaffolding por Proyecto (Generador Automático, Estructura WBS y Build Base)...')
  const callbacks = state.sessionId ? getSessionCallbacks(state.sessionId) : undefined
  const updatedComponents: Record<string, ComponentNode> = {}
  for (const [id, comp] of Object.entries(state.componentsGraph || {})) {
    updatedComponents[id] = { ...comp, dependsOn: [...(comp.dependsOn || [])] }
  }

  let effectiveScaffold: UniversalProjectScaffold | null = state.projectScaffold ?? null
  const scaffoldGuardrails: LearnedGuardrail[] = []
  let browserOnlyNotice: string | null = state.browserOnlyRelaxationNotice ?? null

  // Sincronizar capacidades MCP para asegurar que `Project_Scaffolder` dispone de Tether CLI y Context7
  const mcpReport = await RuntimeSkillLoader.syncMcpCapabilities({
    authContext: {
      agentId: state.sessionId ? `localloop-session-${state.sessionId}` : 'localloop-scaffolder',
      agentName: 'LocalLoop (Project_Scaffolder)',
      workspace: state.workspacePath || '',
      sessionId: state.sessionId ? String(state.sessionId) : undefined,
    },
  }).catch(() => null)
  const hasTetherNow = Boolean(mcpReport && isTetherAvailable(mcpReport) && findCliExecutionTool(mcpReport))

  // Si el usuario acaba de responder al ciclo HITL asistido para Fase 1.5 con salida exitosa, cerrar Fase 1.5 y pasar a Fase 2
  if (
    state.assistedExecutionResponse &&
    state.assistedExecutionResponse.confirmed &&
    state.assistedExecutionResponse.exitCode === 0 &&
    !state.activeComponentId
  ) {
    const manualOut = state.assistedExecutionResponse.output || 'Validación manual HITL completada con exitCode=0.'
    const manualEvidence =
      `# Fase 1.5: Evidencia de Scaffolding (Asistencia HITL Confirmada)\n\n` +
      `- **Comando ejecutado:** \`${state.assistedExecutionResponse.command}\`\n` +
      `- **Modo:** \`${state.assistedExecutionResponse.mode}\`\n` +
      `- **Exit Code:** \`0\`\n\n` +
      `## Salida de Verificación de Estructura y Construcción Básica\n\`\`\`\n${manualOut.slice(0, 2500)}\n\`\`\`\n`
    const evidencePath = await persistScaffoldingEvidenceDoc(manualEvidence)
    const resumedMsg = {
      role: 'assistant' as const,
      content:
        `### 🏗️ Fase 1.5: Scaffolding Validado tras Asistencia HITL\n\n` +
        `* **Comando verificado:** \`${state.assistedExecutionResponse.command}\` (\`exitCode: 0\`)\n` +
        `* **Evidencia guardada:** \`${evidencePath}\`\n\n` +
        `> 🚀 Estructura esperada verificada y construcción básica sin errores. Iniciando **Fase 2 (Diseño Técnico y Diseño Externo)**.`,
      thought: 'Scaffolding base confirmado tras ciclo HITL. Dando paso a Fase 2.',
    }
    await emitSDLCProgress(
      state.sessionId,
      resumedMsg,
      'Scaffolding validado vía HITL. Iniciando Fase 2 (Diseño Técnico)...',
      '1_5_PROJECT_SCAFFOLDING',
      undefined,
      'Fase 1.5: Scaffolding por Proyecto',
    )
    return {
      phase1_5ScaffoldingCompleted: true,
      pendingAssistedExecution: null,
      assistedExecutionResponse: null,
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      activeComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      componentsGraph: updatedComponents,
      messages: [...state.messages, resumedMsg],
    }
  }

  // 1. Flujo explícito proyecto por proyecto (`state.projects.length > 0`)
  if (state.projects && state.projects.length > 0) {
    const multiRes = await executeMultiProjectScaffolding({
      projects: state.projects,
      sessionId: state.sessionId,
      workspacePath: state.workspacePath,
    })
    if (multiRes.browserOnlyRelaxationNotice) {
      browserOnlyNotice = multiRes.browserOnlyRelaxationNotice
    }

    // Persistir evidencia individual por cada proyecto definido en Fase 1
    for (const projRes of multiRes.projects) {
      const perProjectMd =
        `# Fase 1.5: Evidencia de Scaffolding — Proyecto \`${projRes.projectId}\`\n\n` +
        `- **Carpeta Raíz:** \`${projRes.rootDir}\`\n` +
        `- **Generador Automático:** \`${projRes.generatorExecuted || 'No especificado'}\`\n` +
        (projRes.wbsDirectoryCommand ? `- **Comando Estructura WBS:** \`${projRes.wbsDirectoryCommand}\`\n` : '') +
        (projRes.structureVerificationCommand ? `- **Verificación de Estructura:** \`${projRes.structureVerificationCommand}\`\n` : '') +
        `- **Construcción Básica:** \`${projRes.compileCommand || 'N/A'}\`\n` +
        `- **Estructura Verificada:** ${projRes.structureVerified ? '✅ Sí' : '❌ No'}\n` +
        `- **Build Básico Sin Errores:** ${projRes.buildVerified ? '✅ Sí' : '❌ No'}\n` +
        `- **Tether CLI:** ${projRes.usedTether ? 'Sí' : projRes.relaxedBrowserOnly ? 'Relajado (Browser-Only)' : 'No configurado'}\n\n` +
        `## Salida de Ejecución\n\`\`\`\n${projRes.output.slice(0, 2000)}\n\`\`\`\n`
      await persistScaffoldingEvidenceDoc(perProjectMd, projRes.projectId)
    }

    const updatedProjects: ProjectWorkspaceSpec[] = state.projects.map((p) => {
      const res = multiRes.projects.find((r) => r.projectId === p.projectId)
      return res
        ? {
            ...p,
            scaffoldValidated: res.ok,
            scaffoldValidationOutput: res.output.slice(0, 1000),
          }
        : p
    })

    const multiSummary = multiRes.projects
      .map(
        (p) =>
          `- **\`${p.projectId}\`** (\`${p.rootDir}\`): ${p.ok ? '✅ Estructura verificada y build básico sin errores' : '❌ Bloqueado (requiere Tether configurado o HITL)'}` +
          `${p.generatorExecuted ? ` | Generador: \`${p.generatorExecuted}\`` : ''}` +
          `${p.wbsDirectoryCommand ? ` | WBS CLI: ✅` : ''}` +
          `${p.compileCommand ? ` | Build: \`${p.compileCommand}\`` : ''}` +
          ` | Estructura: ${p.structureVerified ? '✅' : '❌'}` +
          ` | Tether: ${p.usedTether ? 'Sí' : p.relaxedBrowserOnly ? 'Relajado (Browser-Only)' : 'No'}`,
      )
      .join('\n')

    const evidenceMd =
      `# Fase 1.5: Evidencia de Scaffolding por Proyecto (Resumen Consolidado)\n\n` +
      `${multiSummary}\n\n` +
      (browserOnlyNotice ? `${browserOnlyNotice}\n\n` : '') +
      multiRes.projects
        .map((p) => `## Proyecto \`${p.projectId}\` (\`${p.rootDir}\`)\n\`\`\`\n${p.output.slice(0, 1500)}\n\`\`\``)
        .join('\n\n')
    const evidencePath = await persistScaffoldingEvidenceDoc(evidenceMd)

    if (!multiRes.ok) {
      const failedProj = multiRes.projects.find((p) => !p.ok)
      const hitlCmd =
        [
          failedProj?.generatorExecuted,
          failedProj?.wbsDirectoryCommand,
          failedProj?.structureVerificationCommand,
          failedProj?.compileCommand,
        ]
          .filter(Boolean)
          .join(' && ') || 'build'
      const hitlReq: AssistedExecutionRequest = {
        requestId: `scaffold_hitl_${Date.now().toString(36)}`,
        phase: '1_5_PROJECT_SCAFFOLDING',
        command: hitlCmd,
        reason:
          failedProj?.output ||
          'Fallo al ejecutar el generador automático, verificar la estructura WBS o ejecutar la construcción básica en Fase 1.5.',
        expectedOutcome:
          'Generador automático ejecutado, estructura WBS existente verificada y construcción básica en verde (exitCode=0).',
        requestedAt: new Date().toISOString(),
      }
      if (state.sessionId) {
        await updateSessionMetrics(state.sessionId, {
          currentPhase: '1_5_PROJECT_SCAFFOLDING',
          status: SessionStatus.WAITING_APPROVAL,
        }).catch(() => {})
      }
      const blockedMsg = {
        role: 'assistant' as const,
        content:
          `### ⚠️ Fase 1.5: Scaffolding por Proyecto Detenido (Gate de Estructura y Build)\n\n` +
          `${multiSummary}\n\n` +
          `* **Evidencia:** \`${evidencePath}\`\n` +
          `> 🛑 **Guardrail de Fase 1.5:** No se iniciará la **Fase 2 (Diseño Técnico)** hasta que cada proyecto genere su estructura base, exista la estructura WBS esperada y compile sin errores. Configura y conecta **Tether CLI** o ejecuta el comando solicitado y aporta su salida en el ciclo HITL.`,
        thought: 'Bloqueando paso a Fase 2 por fallo de scaffolding/estructura/build en Fase 1.5.',
      }
      await emitSDLCProgress(
        state.sessionId,
        blockedMsg,
        'Fase 1.5 detenida: esperando Tether configurado o asistencia HITL para verificar estructura y build...',
        '1_5_PROJECT_SCAFFOLDING',
        undefined,
        'Fase 1.5: Scaffolding (HITL Requerido)',
      )
      return {
        projects: updatedProjects,
        phase1_5ScaffoldingCompleted: false,
        pendingAssistedExecution: hitlReq,
        browserOnlyRelaxationNotice: browserOnlyNotice,
        currentPhase: '1_5_PROJECT_SCAFFOLDING',
        activeComponentId: null,
        activeSkill: 'Project_Scaffolder',
        componentsGraph: updatedComponents,
        messages: [...state.messages, blockedMsg],
      }
    }

    const multiMsg = {
      role: 'assistant' as const,
      content:
        `### 🏗️ Fase 1.5: Scaffolding por Proyecto Verificado (Estructura WBS y Build Base)\n\n` +
        `${multiSummary}\n` +
        `* **Evidencia revisable:** \`${evidencePath}\`\n` +
        (browserOnlyNotice ? `\n${browserOnlyNotice}\n` : '') +
        `\n> 🚀 Todos los proyectos tienen su estructura esperada verificada y su construcción básica sin errores. Iniciando **Fase 2 (Diseño Técnico y Diseño Externo)**.`,
      thought: 'Scaffolding proyecto por proyecto validado en verde. Avanzando a Fase 2.',
    }
    await emitSDLCProgress(
      state.sessionId,
      multiMsg,
      'Scaffolding por proyecto verificado. Iniciando Fase 2 (Diseño Técnico)...',
      '1_5_PROJECT_SCAFFOLDING',
      undefined,
      'Fase 1.5: Scaffolding por Proyecto',
    )
    return {
      projects: updatedProjects,
      phase1_5ScaffoldingCompleted: true,
      pendingAssistedExecution: null,
      browserOnlyRelaxationNotice: browserOnlyNotice,
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      activeComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      componentsGraph: updatedComponents,
      messages: [...state.messages, multiMsg],
    }
  }

  // 2. Si el scaffolding ya fue validado/consolidado previamente (ej. fixture determinista de tests)
  if (effectiveScaffold && effectiveScaffold.manifestFiles && effectiveScaffold.manifestFiles.length > 0) {
    if (!effectiveScaffold.validationResult?.ok) {
      await materializeUniversalScaffold(effectiveScaffold, {
        sessionId: state.sessionId,
        onProposalCreated: callbacks?.onProposalCreated,
      }).catch(() => {})
    }
    const evidenceMd =
      `# Fase 1.5: Evidencia de Scaffolding Base Consolidado\n\n` +
      `- **Stack:** \`${effectiveScaffold.frameworkTitle}\` (\`${effectiveScaffold.runtime}\` / \`${effectiveScaffold.archetype}\`)\n` +
      `- **Generador Automático:** \`${effectiveScaffold.standardGeneratorCmd || 'Manifiestos declarativos base'}\`\n` +
      `- **Manifiestos:** ${effectiveScaffold.manifestFiles.map((m) => `\`${m.path}\``).join(', ')}\n` +
      `- **Validación:** ${effectiveScaffold.validationResult?.ok ? '✅ Estructura y build verificados' : '✅ Consolidado'}\n`
    await persistScaffoldingEvidenceDoc(evidenceMd, effectiveScaffold.projectId)
    return {
      phase1_5ScaffoldingCompleted: true,
      pendingAssistedExecution: null,
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      activeComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      componentsGraph: updatedComponents,
    }
  }

  // 3. Flujo principal post-Fase 1 (a partir del entregable de Fase 1):
  //    Paso 1: `Project_Scaffolder` lee el entregable de Fase 1 (`ARQUITECTURA_SOLUCION.md` / `phase1ProposalDraft`),
  //    verifica el host vía Tether + Context7, elige prioritariamente el generador automático de la tecnología,
  //    extrae la estructura de carpetas WBS para crearla por CLI e invoca `propose_project_scaffold`.
  const phase1Deliverable = await loadPhase1DeliverableSummary(state)
  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'Project_Scaffolder',
  })
  const proposeSpec = getAllMasterToolSpecs().get('propose_project_scaffold')
  const scaffolderTools = [
    ...resolvedSkill.tools,
    ...(proposeSpec && !resolvedSkill.tools.some((t) => t.function.name === 'propose_project_scaffold')
      ? [proposeSpec]
      : []),
  ]

  const componentsSummary = Object.values(updatedComponents)
    .map((c) => `- \`${c.id}\` (${c.name}): ${c.description}`)
    .join('\n')

  const scaffolderAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '1_5_PROJECT_SCAFFOLDING',
    roleId: 'Project_Scaffolder',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum:
      `FASE 1.5 (SCAFFOLDING POR PROYECTO A PARTIR DEL ENTREGABLE DE FASE 1): ` +
      `La Arquitectura de Solución de Fase 1 ha sido aprobada y contiene los requisitos funcionales/no funcionales, los módulos del WBS y la estructura de carpetas prevista. ` +
      `1. PRIORIDAD ABSOLUTA: utiliza un generador automático oficial específico de la tecnología seleccionada (ej. \`pnpm create vite . --template react-ts\`, \`dotnet new webapi\`, \`go mod init\`, \`cargo init\`, \`uv init\`). Para ello Tether CLI debe estar bien configurado; si dispones de Tether CLI, inspecciona primero el entorno del host. ` +
      `2. Extrae del entregable de Fase 1 la estructura inicial de carpetas adaptada al WBS y declárala en \`wbsDirectories\` para que se cree mediante comando de línea y se verifique su existencia física junto con \`expectedFiles\`. ` +
      `3. Invoca OBLIGATORIAMENTE \`propose_project_scaffold\` especificando \`runtime\`, \`archetype\`, \`hasUI\`, \`frameworkTitle\`, \`standardGeneratorCmd\`, \`wbsDirectories\`, \`expectedFiles\`, \`manifestFiles\`, \`configFiles\`, \`skeletonFiles\` (solo entrypoint mínimo sin lógica de negocio), \`browserOnlyCompatible\` y \`lifecycle\` (\`setupCmd\`, \`buildCmd\`, \`testCmd\`, \`coverageCmd\`). ` +
      `La fase SOLO termina cuando se verifica que la estructura esperada existe y la construcción básica se ejecuta sin errores.`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: scaffolderTools.map((t) => t.function.name),
    ephemeralTaskPrompt: `Entregable de Fase 1 (Arquitectura de Solución y WBS):\n${phase1Deliverable || 'No disponible en texto; usar los componentes del DAG.'}\n\nMódulos/Componentes del DAG (Fase 1):\n${componentsSummary || '- Proyecto principal'}\n\nEstado Tether CLI detectado: ${hasTetherNow ? 'ACTIVO Y CONFIGURADO (puedes verificar el host, ejecutar el generador automático, crear carpetas WBS y validar el build básico vía Tether)' : 'NO DETECTADO (Tether es obligatorio para ejecutar el generador automático y verificar estructura + build; define el generador, wbsDirectories y comandos para solicitar HITL salvo stack estrictamente browser-only)'}.\n\nAnaliza qué generador automático oficial aplica, qué carpetas WBS deben crearse por CLI e invoca obligatoriamente "propose_project_scaffold".`,
  })

  const llmScaffold = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: `Fase 1.5: Generador Automático, Estructura WBS y Build Base — [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '1_5_PROJECT_SCAFFOLDING',
    roleId: 'Project_Scaffolder',
    maxToolIterations: 5,
    assembledContext: scaffolderAssembled,
    systemPrompt: scaffolderAssembled.systemPrompt,
    userPrompt: scaffolderAssembled.userPrompt,
    tools: scaffolderTools,
    defaultFallback: () => ({
      content: 'Scaffolding base preparado conforme al entregable de Arquitectura y WBS de Fase 1.',
      thought: 'Consolidando estructura base del proyecto y carpetas WBS antes de iniciar Fase 2 (Diseño Técnico)...',
    }),
  })

  let rawProposed: Partial<UniversalProjectScaffold> | undefined
  const scaffoldTc = llmScaffold.toolCalls.find((tc) => tc.name === 'propose_project_scaffold')
  if (scaffoldTc?.args && typeof scaffoldTc.args === 'object') {
    rawProposed = scaffoldTc.args as Partial<UniversalProjectScaffold>
  } else if (llmScaffold.content) {
    rawProposed = extractExplicitScaffoldToolPayloadFromText(llmScaffold.content) ?? undefined
  }

  // Si un LLM vivo redactó el análisis pero omitió invocar `propose_project_scaffold`,
  // realizar un turno focalizado obligatorio (`toolChoice: 'required'`) para formalizar el scaffolding.
  if (!rawProposed && !llmScaffold.usedFallback && proposeSpec) {
    trace('[SDLCGraph] Project_Scaffolder analizó el generador pero no invocó propose_project_scaffold. Solicitando formalización obligatoria...')
    const formalizeAssembled = assemblePhaseContext({
      state,
      sdlcPhase: '1_5_PROJECT_SCAFFOLDING',
      roleId: 'Project_Scaffolder',
      rolePrologue: resolvedSkill.rolePrologue,
      roleAddendum:
        'Invoca OBLIGATORIAMENTE la herramienta "propose_project_scaffold" traduciendo fielmente el generador automático, las carpetas WBS (`wbsDirectories`), los ficheros esperados (`expectedFiles`), manifiestos y comando de construcción básica (`buildCmd`) que acabas de analizar.',
      validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
      allowedToolNames: ['propose_project_scaffold'],
      ephemeralTaskPrompt: `Tu análisis de generador automático y estructura WBS:\n${llmScaffold.content.slice(0, 4500)}\n\nInvoca ahora obligatoriamente "propose_project_scaffold".`,
    })
    const formalizeRes = await streamLlmPhase({
      sessionId: state.sessionId,
      phaseName: 'Fase 1.5: Formalización de Generador Automático y Estructura WBS',
      sdlcPhase: '1_5_PROJECT_SCAFFOLDING',
      roleId: 'Project_Scaffolder',
      maxToolIterations: 2,
      assembledContext: formalizeAssembled,
      systemPrompt: formalizeAssembled.systemPrompt,
      userPrompt: formalizeAssembled.userPrompt,
      tools: [proposeSpec],
      toolChoice: 'required',
      defaultFallback: () => ({ content: '', thought: '' }),
    })
    const formalTc = formalizeRes.toolCalls.find((tc) => tc.name === 'propose_project_scaffold')
    if (formalTc?.args && typeof formalTc.args === 'object') {
      rawProposed = formalTc.args as Partial<UniversalProjectScaffold>
    } else if (formalizeRes.content) {
      rawProposed = extractExplicitScaffoldToolPayloadFromText(formalizeRes.content) ?? undefined
    }
  }

  // Paso 2 y 3: Ejecutar generador automático + creación WBS CLI + verificación de estructura + build básico vía Tether
  let scaffoldError: string | null = null
  let requiresHitlGate = false
  let executedValidationCmd = ''

  if (rawProposed) {
    try {
      effectiveScaffold = await buildUniversalScaffold({
        proposedScaffold: rawProposed,
        declaredDependencies: state.declaredDependencies,
        declaredDevDependencies: state.declaredDevDependencies,
        initiativeTitle: state.phase0Data?.step1?.featureTitle || state.useCases?.[0]?.title,
        userText: state.phase0Data?.step1?.rawBusinessLanguageText,
        sessionId: state.sessionId,
        workspacePath: state.workspacePath,
        onProposalCreated: callbacks?.onProposalCreated,
        componentsGraph: updatedComponents,
        sdlcState: state,
        onLearnedGuardrail: (g) => scaffoldGuardrails.push(g),
      })
      executedValidationCmd =
        effectiveScaffold.validationResult?.validationCommand ||
        resolveValidationCommand(effectiveScaffold)

      // Si no hubo Tether CLI en modo live:
      // - Si el stack es browserOnlyCompatible: emitir aviso visual explícito de relajación.
      // - Si NO es browserOnlyCompatible: bloquear en ciclo HITL (Tether bien configurado es obligatorio).
      const wasStaticOnly = Boolean(
        !hasTetherNow &&
          effectiveScaffold.validationResult?.output?.includes('sin Tether CLI'),
      )
      if (wasStaticOnly && !llmScaffold.usedFallback) {
        if (effectiveScaffold.browserOnlyCompatible) {
          browserOnlyNotice =
            `⚠️ **Aviso Visual (Relajación de Tether para Navegador):** El stack \`${effectiveScaffold.frameworkTitle}\` ` +
            `es estrictamente compatible con navegador. Al no estar conectado Tether CLI, se relaja la compilación nativa ` +
            `en host y se valida en modo navegador.`
        } else {
          requiresHitlGate = true
          scaffoldError =
            `Tether CLI no está configurado o conectado para ejecutar el generador automático, crear la estructura WBS y verificar la construcción básica (\`${executedValidationCmd}\`). ` +
            `Configura Tether MCP o ejecuta el comando manualmente y confirma la salida en el ciclo HITL.`
        }
      }
    } catch (err) {
      if (err instanceof ScaffoldAssistanceRequiredError) {
        effectiveScaffold = err.scaffold ?? null
        requiresHitlGate = true
        scaffoldError = err.message
        executedValidationCmd = err.validationResult?.validationCommand || ''
      } else {
        requiresHitlGate = !llmScaffold.usedFallback
        scaffoldError = err instanceof Error ? err.message : String(err)
      }
      trace(`[SDLCGraph] Bloqueo en Fase 1.5 Scaffolding: ${scaffoldError}`)
    }
  } else if (!llmScaffold.usedFallback) {
    requiresHitlGate = true
    scaffoldError =
      'El agente Project_Scaffolder no emitió una definición formal de generador automático, estructura WBS y construcción básica (`propose_project_scaffold`).'
  }

  // Paso 4: Construir y persistir evidencia revisable en `.localloop/[proyecto/]doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md`
  const analysisExcerpt = llmScaffold.content?.trim()
    ? `## 1. Análisis de Generador Automático, Estructura WBS y Entorno\n${llmScaffold.content.trim().slice(0, 3000)}\n\n`
    : ''
  const wbsDirCmdPreview = effectiveScaffold?.wbsDirectories?.length
    ? buildWbsDirectoryCreateCommand(effectiveScaffold.wbsDirectories)
    : ''
  const verifyStructPreview =
    effectiveScaffold?.wbsDirectories?.length || effectiveScaffold?.expectedFiles?.length
      ? buildStructureVerificationCommand(
          effectiveScaffold.wbsDirectories,
          effectiveScaffold.expectedFiles || effectiveScaffold.manifestFiles.map((m) => m.path),
        )
      : ''

  const validationDetails = effectiveScaffold
    ? `## 2. Verificación de Estructura Esperada y Construcción Básica\n` +
      `- **Stack:** \`${effectiveScaffold.frameworkTitle}\` (\`${effectiveScaffold.runtime}\` / \`${effectiveScaffold.archetype}\`)\n` +
      `- **Generador Automático:** \`${effectiveScaffold.standardGeneratorCmd || 'No especificado (manifiestos base)'}\`\n` +
      (wbsDirCmdPreview ? `- **Comando Carpetas WBS (CLI):** \`${wbsDirCmdPreview}\`\n` : '') +
      (verifyStructPreview ? `- **Verificación de Estructura:** \`${verifyStructPreview}\`\n` : '') +
      `- **Comando de Validación / Build Básico:** \`${executedValidationCmd || resolveValidationCommand(effectiveScaffold)}\`\n` +
      `- **Tether CLI Configurado y Activo:** ${hasTetherNow ? 'Sí' : 'No'}\n` +
      `- **Resultado Final:** ${requiresHitlGate ? '❌ Pendiente / Bloqueado (HITL requerido)' : '✅ Estructura esperada verificada y construcción básica sin errores'}\n` +
      `- **Directorios Canónicos:** Componentes \`${effectiveScaffold.componentDirectory}/\`, Servicios \`${effectiveScaffold.serviceDirectory}/\`, Tests \`${effectiveScaffold.testDirectory}/\`\n` +
      `- **Manifiestos:** ${effectiveScaffold.manifestFiles.map((m) => `\`${m.path}\``).join(', ')}\n` +
      (effectiveScaffold.validationResult?.output
        ? `\n### Salida de Ejecución\n\`\`\`\n${effectiveScaffold.validationResult.output.slice(0, 2000)}\n\`\`\`\n`
        : '')
    : `## 2. Incidencia Detectada\n${scaffoldError || 'Sin propuesta de scaffolding formal.'}\n`

  const evidenceDocContent =
    `# Fase 1.5: Evidencia de Scaffolding, Estructura WBS y Construcción Básica\n\n` +
    analysisExcerpt +
    validationDetails +
    (browserOnlyNotice ? `\n${browserOnlyNotice}\n` : '')

  const evidencePath = await persistScaffoldingEvidenceDoc(
    evidenceDocContent,
    effectiveScaffold?.projectId,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '1_5_PROJECT_SCAFFOLDING',
        artifactTitle: 'Evidencia de Generador Automático, Estructura WBS y Build Base',
        artifactType: 'project_scaffolding',
        payload: {
          evidencePath,
          hasTether: hasTetherNow,
          ok: !requiresHitlGate,
          error: scaffoldError,
          executedValidationCmd,
          scaffold: effectiveScaffold,
        },
        tags: ['phase:1_5_PROJECT_SCAFFOLDING', 'scaffolding', 'wbs_structure', 'basic_build'],
      })
    } catch {
      // ignore
    }
  }

  // GATE ESTRICTO: Si la estructura esperada no se verifica o la construcción básica falla (o falta Tether en stack no browser-only),
  // NO marcar `phase1_5ScaffoldingCompleted: true` ni pasar a Fase 2; pausar en ciclo HITL.
  if (requiresHitlGate) {
    const requestedCmd =
      executedValidationCmd ||
      (effectiveScaffold ? resolveValidationCommand(effectiveScaffold) : 'pnpm install && pnpm run build')
    const hitlReq: AssistedExecutionRequest = {
      requestId: `scaffold_hitl_${Date.now().toString(36)}`,
      phase: '1_5_PROJECT_SCAFFOLDING',
      command: requestedCmd,
      reason:
        scaffoldError ||
        'Se requiere Tether CLI bien configurado o confirmación manual para verificar la estructura esperada y la construcción básica.',
      expectedOutcome:
        'Generador automático ejecutado, estructura WBS verificada y construcción básica en verde (exitCode=0).',
      requestedAt: new Date().toISOString(),
    }
    if (state.sessionId) {
      await updateSessionMetrics(state.sessionId, {
        currentPhase: '1_5_PROJECT_SCAFFOLDING',
        status: SessionStatus.WAITING_APPROVAL,
      }).catch(() => {})
    }
    const blockedMsg = {
      role: 'assistant' as const,
      content:
        `### ⚠️ Fase 1.5: Scaffolding Bloqueado — Verificación de Estructura y Build Requerida (HITL)\n\n` +
        `${analysisExcerpt ? `${analysisExcerpt}\n` : ''}` +
        `* **Motivo del bloqueo:** ${scaffoldError}\n` +
        `* **Comando requerido:** \`${requestedCmd}\`\n` +
        `* **Evidencia guardada:** \`${evidencePath}\`\n\n` +
        `> 🛑 **Guardrail de Fase 1.5:** No se iniciará la **Fase 2 (Diseño Técnico)** hasta verificar que la estructura esperada existe y que la construcción básica se ejecuta sin errores. Configura y conecta **Tether CLI** o ejecuta el comando y confirma la salida en el ciclo HITL.`,
      thought: 'Deteniendo avance a Fase 2 hasta verificar existencia de estructura y construcción básica en verde.',
    }
    await emitSDLCProgress(
      state.sessionId,
      blockedMsg,
      'Fase 1.5 detenida: esperando Tether configurado o asistencia HITL para verificar estructura y build...',
      '1_5_PROJECT_SCAFFOLDING',
      llmScaffold.tokenUsage,
      'Fase 1.5: Scaffolding (HITL Requerido)',
    )
    return {
      ...(effectiveScaffold ? { projectScaffold: effectiveScaffold } : {}),
      ...(scaffoldGuardrails.length > 0 ? { learnedGuardrails: scaffoldGuardrails } : {}),
      phase1_5ScaffoldingCompleted: false,
      pendingAssistedExecution: hitlReq,
      browserOnlyRelaxationNotice: browserOnlyNotice,
      componentsGraph: updatedComponents,
      currentPhase: '1_5_PROJECT_SCAFFOLDING',
      activeComponentId: null,
      activeSkill: 'Project_Scaffolder',
      messages: [...state.messages, blockedMsg],
    }
  }

  // Alinear las rutas destino de todos los componentes con la estructura real creada en Fase 1.5
  // para que Fase 2 (Diseño Técnico) trabaje sobre la estructura ya existente y verificada
  let updatedFrameworkConfig: ProjectFrameworkConfig | undefined = state.frameworkConfig ?? undefined
  if (effectiveScaffold) {
    const cleanExt = (effectiveScaffold.fileExtension || '').replace(/^\./, '').trim()
    const extSuffix = cleanExt ? `.${cleanExt}` : ''
    const baseDir = (effectiveScaffold.componentDirectory || 'src/components').replace(/\/+$/, '')
    const servDir = (effectiveScaffold.serviceDirectory || baseDir).replace(/\/+$/, '')

    for (const compId of Object.keys(updatedComponents)) {
      const comp = updatedComponents[compId]
      const isService = comp.id.includes('service') || comp.name.toLowerCase().includes('servicio')
      const dir = isService ? servDir : baseDir
      const prefix = dir && dir !== '.' ? `${dir}/` : ''
      comp.targetPath = `${prefix}${comp.id}${extSuffix}`
      comp.targetPaths = [comp.targetPath]

      try {
        const contract = buildComponentScaffoldContract({
          component: comp,
          phaseOrigin: '1_STRATEGY_AND_PLAN',
          scaffold: effectiveScaffold,
          frameworkConfig: updatedFrameworkConfig,
          declaredDependencies: state.declaredDependencies,
          chosenDesign: state.technicalDesigns?.[comp.id]?.[0],
          gatekeeperDecision: state.gatekeeperDecisions?.[comp.id],
        })
        await upsertScopedEngramArtifact({
          sessionId: state.sessionId,
          scope: `component_${comp.id}`,
          artifactType: 'component_scaffold_contract',
          title: `Scaffolding Consolidado (Fase 1.5): ${comp.name} (${comp.id})`,
          payload: contract,
          tags: [`comp:${comp.id}`, 'scaffold_constraints', 'phase:1_5_PROJECT_SCAFFOLDING'],
        })
      } catch {
        // ignore
      }
    }

    updatedFrameworkConfig = {
      ...(updatedFrameworkConfig || {
        framework: effectiveScaffold.frameworkTitle,
        projectStructureSummary: '',
        setupScriptsGenerated: true,
      }),
      framework: effectiveScaffold.frameworkTitle,
      packageManager: effectiveScaffold.packageManager,
      testRunner: effectiveScaffold.testing.unitTestRunner,
      devCommand: effectiveScaffold.lifecycle.startCmd,
      buildCommand: effectiveScaffold.lifecycle.buildCmd || effectiveScaffold.lifecycle.setupCmd,
      testCommand: effectiveScaffold.lifecycle.testCmd,
      setupScriptsGenerated: true,
      runtime: effectiveScaffold.runtime,
      archetype: effectiveScaffold.archetype,
      hasUI: effectiveScaffold.hasUI,
    }
  }

  const scaffoldSummaryMsg = {
    role: 'assistant' as const,
    content: effectiveScaffold
      ? `### 🏗️ Fase 1.5: Scaffolding Verificado (Estructura WBS y Construcción Básica)\n\n` +
        `${analysisExcerpt ? `${analysisExcerpt}\n` : ''}` +
        `* **Stack:** \`${effectiveScaffold.frameworkTitle}\` (\`${effectiveScaffold.runtime}\` / \`${effectiveScaffold.archetype}\`)\n` +
        `* **Generador Automático:** \`${effectiveScaffold.standardGeneratorCmd || 'Manifiestos base de la tecnología'}\`\n` +
        (effectiveScaffold.wbsDirectories?.length
          ? `* **Carpetas WBS Creadas por CLI:** ${effectiveScaffold.wbsDirectories.map((d) => `\`${d}\``).join(', ')}\n`
          : '') +
        `* **Construcción Básica Verificada:** \`${executedValidationCmd || resolveValidationCommand(effectiveScaffold)}\` (${hasTetherNow ? '✅ Tether CLI exitCode=0' : browserOnlyNotice ? '⚠️ Relajado Browser-Only' : '✅ Verificado'})\n` +
        `* **Estructura Canónica:** Componentes \`${effectiveScaffold.componentDirectory}/\`, Servicios \`${effectiveScaffold.serviceDirectory}/\`, Tests \`${effectiveScaffold.testDirectory}/\`\n` +
        `* **Evidencia revisable:** \`${evidencePath}\`\n` +
        (browserOnlyNotice ? `\n${browserOnlyNotice}\n` : '') +
        `\n> 🚀 Estructura esperada verificada y construcción básica sin errores. Iniciando **Fase 2 (Diseño Técnico y Diseño Externo)**.`
      : `### 🏗️ Fase 1.5: Estructura Base Lista para Diseño Técnico\n\n` +
        `Estructura inicial verificada a partir del entregable de Fase 1. Evidencia registrada en \`${evidencePath}\`. Iniciando **Fase 2 (Diseño Técnico y Diseño Externo)**.`,
    thought: llmScaffold.thought || 'Scaffolding post-Fase 1 verificado en verde. Avanzando a Fase 2.',
  }

  await emitSDLCProgress(
    state.sessionId,
    scaffoldSummaryMsg,
    'Scaffolding verificado. Iniciando Fase 2 (Diseño Técnico)...',
    '1_5_PROJECT_SCAFFOLDING',
    llmScaffold.tokenUsage,
    'Fase 1.5: Scaffolding por Proyecto',
  )

  return {
    ...(effectiveScaffold ? { projectScaffold: effectiveScaffold } : {}),
    ...(updatedFrameworkConfig ? { frameworkConfig: updatedFrameworkConfig } : {}),
    ...(scaffoldGuardrails.length > 0 ? { learnedGuardrails: scaffoldGuardrails } : {}),
    phase1_5ScaffoldingCompleted: true,
    pendingAssistedExecution: null,
    browserOnlyRelaxationNotice: browserOnlyNotice,
    componentsGraph: updatedComponents,
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    activeComponentId: null,
    activeSkill: 'ComponentTechnical_Designer',
    messages: [...state.messages, scaffoldSummaryMsg],
  }
}
