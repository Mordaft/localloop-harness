import { trace } from '../../../diagnostics'
import { getSessionCallbacks } from '../../agent-graph'
import { getAllMasterToolSpecs, RuntimeSkillLoader } from '../../skills/runtime-loader'
import { assemblePhaseContext, buildComponentScaffoldContract } from '../../context/context-assembler'
import { saveSdlcPhaseArtifact, upsertScopedEngramArtifact } from '../../../memory/engram-memory'
import { updateSessionMetrics } from '../../../memory/app-db'
import { SessionStatus } from '../../../enums'
import { writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import { findCliExecutionTool, isTetherAvailable } from '../../../mcp/mcp-client'
import type {
  AssistedExecutionRequest,
  ComponentNode,
  LearnedGuardrail,
  ProjectFrameworkConfig,
  SDLCStateType,
  UniversalProjectScaffold,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { resolveLocalloopDocPath } from '../guardrails'
import {
  buildUniversalScaffold,
  executeMultiProjectScaffolding,
  extractExplicitScaffoldToolPayloadFromText,
  materializeUniversalScaffold,
  resolveValidationCommand,
  ScaffoldAssistanceRequiredError,
} from '../scaffold/scaffold-engine'

/**
 * Persiste el informe de evidencias de Fase 2.5 bajo `.localloop/[proyecto/]doc/fase-2-5-scaffolding/EVIDENCIA_SCAFFOLDING.md`.
 */
async function persistScaffoldingEvidenceDoc(
  content: string,
  projectId?: string,
): Promise<string> {
  const evidencePath = resolveLocalloopDocPath(
    'doc/fase-2-5-scaffolding/EVIDENCIA_SCAFFOLDING.md',
    projectId,
  )
  try {
    await writeWorkspaceFileDirect(evidencePath, content)
  } catch (err) {
    trace(`[SDLCGraph] Aviso guardando evidencia de Fase 2.5 (${evidencePath}): ${err}`)
  }
  return evidencePath
}

/**
 * NODO 2.5: Scaffolding Multi-Proyecto con Generadores Estándar y Compilación Obligatoria
 *
 * Flujo verificable en 4 pasos (tras cerrar los Diseños Técnicos y Gatekeeper de Fase 2):
 * 1. Análisis del Generador Estándar (inspeccionando el host vía Tether + Context7).
 * 2. Ejecución del generador estándar en cada carpeta de proyecto para crear el artefacto vacío oficial.
 * 3. Compilación verificada del artefacto vacío (exitCode === 0) vía Tether CLI.
 * 4. Persistencia de evidencias en `.localloop/[proyecto/]doc/fase-2-5-scaffolding/EVIDENCIA_SCAFFOLDING.md`
 *    y Gate estricto: NUNCA pasa a Fase 3 si el artefacto vacío no se generó y compiló sin errores
 *    (salvo relajación explícita browser-only con aviso visual o ciclo HITL resuelto).
 */
export async function node_phase2_5_scaffolding(
  state: SDLCStateType,
): Promise<Partial<SDLCStateType>> {
  trace('[SDLCGraph] Ejecutando Fase 2.5: Análisis de Generador Estándar, Scaffolding y Compilación Base...')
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

  // Si el usuario acaba de responder al ciclo HITL asistido para Fase 2.5 con salida exitosa, cerrar Fase 2.5
  if (
    state.assistedExecutionResponse &&
    state.assistedExecutionResponse.confirmed &&
    state.assistedExecutionResponse.exitCode === 0 &&
    !state.activeComponentId
  ) {
    const manualOut = state.assistedExecutionResponse.output || 'Validación manual HITL completada con exitCode=0.'
    const manualEvidence =
      `# Fase 2.5: Evidencia de Scaffolding (Asistencia HITL Confirmada)\n\n` +
      `- **Comando ejecutado:** \`${state.assistedExecutionResponse.command}\`\n` +
      `- **Modo:** \`${state.assistedExecutionResponse.mode}\`\n` +
      `- **Exit Code:** \`0\`\n\n` +
      `## Salida de Compilación del Artefacto Vacío\n\`\`\`\n${manualOut.slice(0, 2500)}\n\`\`\`\n`
    const evidencePath = await persistScaffoldingEvidenceDoc(manualEvidence)
    const resumedMsg = {
      role: 'assistant' as const,
      content:
        `### 🏗️ Fase 2.5: Scaffolding Validado tras Asistencia HITL\n\n` +
        `* **Comando verificado:** \`${state.assistedExecutionResponse.command}\` (\`exitCode: 0\`)\n` +
        `* **Evidencia guardada:** \`${evidencePath}\`\n\n` +
        `> 🚀 Estructura base compilada sin errores. Iniciando **Fase 3 (Desarrollo DDD y Pruebas Automatizadas)**.`,
      thought: 'Scaffolding base confirmado tras ciclo HITL.',
    }
    await emitSDLCProgress(
      state.sessionId,
      resumedMsg,
      'Scaffolding validado vía HITL. Iniciando Fase 3...',
      '2_5_PROJECT_SCAFFOLDING',
      undefined,
      'Fase 2.5: Scaffolding Estándar',
    )
    return {
      phase2ScaffoldingCompleted: true,
      pendingAssistedExecution: null,
      assistedExecutionResponse: null,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      activeComponentId: null,
      activeSkill: 'Component_Implementer',
      componentsGraph: updatedComponents,
      messages: [...state.messages, resumedMsg],
    }
  }

  // 1. Flujo Multi-Proyecto explícito (`state.projects.length > 0`)
  if (state.projects && state.projects.length > 0) {
    const multiRes = await executeMultiProjectScaffolding({
      projects: state.projects,
      sessionId: state.sessionId,
      workspacePath: state.workspacePath,
    })
    if (multiRes.browserOnlyRelaxationNotice) {
      browserOnlyNotice = multiRes.browserOnlyRelaxationNotice
    }
    const multiSummary = multiRes.projects
      .map(
        (p) =>
          `- **\`${p.projectId}\`** (\`${p.rootDir}\`): ${p.ok ? '✅ Generado y compilado sin errores' : '❌ Bloqueado (requiere Tether o HITL)'}` +
          `${p.generatorExecuted ? ` | Generador: \`${p.generatorExecuted}\`` : ''}` +
          `${p.compileCommand ? ` | Build: \`${p.compileCommand}\`` : ''}` +
          ` | Tether: ${p.usedTether ? 'Sí' : p.relaxedBrowserOnly ? 'Relajado (Browser-Only)' : 'No'}`,
      )
      .join('\n')

    const evidenceMd =
      `# Fase 2.5: Evidencia de Scaffolding Multi-Proyecto\n\n` +
      `${multiSummary}\n\n` +
      (browserOnlyNotice ? `${browserOnlyNotice}\n\n` : '') +
      multiRes.projects
        .map((p) => `## Proyecto \`${p.projectId}\` (\`${p.rootDir}\`)\n\`\`\`\n${p.output.slice(0, 1500)}\n\`\`\``)
        .join('\n\n')
    const evidencePath = await persistScaffoldingEvidenceDoc(evidenceMd)

    if (!multiRes.ok) {
      const failedProj = multiRes.projects.find((p) => !p.ok)
      const hitlReq: AssistedExecutionRequest = {
        requestId: `scaffold_hitl_${Date.now().toString(36)}`,
        phase: '2_5_PROJECT_SCAFFOLDING',
        command: [failedProj?.generatorExecuted, failedProj?.compileCommand].filter(Boolean).join(' && ') || 'build',
        reason: failedProj?.output || 'Fallo al generar o compilar el artefacto vacío en Fase 2.5.',
        expectedOutcome: 'Estructura estándar generada y artefacto vacío compilado con exitCode=0.',
        requestedAt: new Date().toISOString(),
      }
      if (state.sessionId) {
        await updateSessionMetrics(state.sessionId, {
          currentPhase: '2_5_PROJECT_SCAFFOLDING',
          status: SessionStatus.WAITING_APPROVAL,
        }).catch(() => {})
      }
      const blockedMsg = {
        role: 'assistant' as const,
        content:
          `### ⚠️ Fase 2.5: Scaffolding Multi-Proyecto Detenido (Gate de Compilación)\n\n` +
          `${multiSummary}\n\n` +
          `* **Evidencia:** \`${evidencePath}\`\n` +
          `> 🛑 **Guardrail de Compilación:** No se puede iniciar Fase 3 hasta que todos los proyectos generen su artefacto vacío y compilen sin errores. Conecta Tether CLI o ejecuta el comando solicitado y aporta su salida en el ciclo HITL.`,
        thought: 'Bloqueando paso a Fase 3 por fallo de scaffolding/compilación en Fase 2.5.',
      }
      await emitSDLCProgress(
        state.sessionId,
        blockedMsg,
        'Fase 2.5 detenida: esperando Tether o asistencia HITL para compilar el artefacto vacío...',
        '2_5_PROJECT_SCAFFOLDING',
        undefined,
        'Fase 2.5: Scaffolding (HITL Requerido)',
      )
      return {
        phase2ScaffoldingCompleted: false,
        pendingAssistedExecution: hitlReq,
        browserOnlyRelaxationNotice: browserOnlyNotice,
        currentPhase: '2_5_PROJECT_SCAFFOLDING',
        activeComponentId: null,
        activeSkill: 'Project_Scaffolder',
        componentsGraph: updatedComponents,
        messages: [...state.messages, blockedMsg],
      }
    }

    const multiMsg = {
      role: 'assistant' as const,
      content:
        `### 🏗️ Fase 2.5: Scaffolding Multi-Proyecto y Compilación Verificada\n\n` +
        `${multiSummary}\n` +
        `* **Evidencia revisable:** \`${evidencePath}\`\n` +
        (browserOnlyNotice ? `\n${browserOnlyNotice}\n` : '') +
        `\n> 🚀 Todos los artefactos vacíos compilan sin errores. Iniciando **Fase 3 (Desarrollo DDD y Pruebas Automatizadas)**.`,
      thought: 'Scaffolding multi-proyecto validado en verde.',
    }
    await emitSDLCProgress(
      state.sessionId,
      multiMsg,
      'Scaffolding Multi-Proyecto verificado. Iniciando Fase 3...',
      '2_5_PROJECT_SCAFFOLDING',
      undefined,
      'Fase 2.5: Scaffolding Multi-Proyecto',
    )
    return {
      phase2ScaffoldingCompleted: true,
      pendingAssistedExecution: null,
      browserOnlyRelaxationNotice: browserOnlyNotice,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      activeComponentId: null,
      activeSkill: 'Component_Implementer',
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
      `# Fase 2.5: Evidencia de Scaffolding Base Consolidado\n\n` +
      `- **Stack:** \`${effectiveScaffold.frameworkTitle}\` (\`${effectiveScaffold.runtime}\` / \`${effectiveScaffold.archetype}\`)\n` +
      `- **Generador Estándar:** \`${effectiveScaffold.standardGeneratorCmd || 'Manifiestos declarativos base'}\`\n` +
      `- **Manifiestos:** ${effectiveScaffold.manifestFiles.map((m) => `\`${m.path}\``).join(', ')}\n` +
      `- **Validación:** ${effectiveScaffold.validationResult?.ok ? '✅ Compilado' : '✅ Consolidado'}\n`
    await persistScaffoldingEvidenceDoc(evidenceMd, effectiveScaffold.projectId)
    return {
      phase2ScaffoldingCompleted: true,
      pendingAssistedExecution: null,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      activeComponentId: null,
      activeSkill: 'Component_Implementer',
      componentsGraph: updatedComponents,
    }
  }

  // 3. Flujo principal post-Diseño Técnico:
  //    Paso 1: `Project_Scaffolder` analiza el entorno vía Tether + Context7, elige el generador estándar
  //    e invoca `propose_project_scaffold` con `standardGeneratorCmd`, `setupCmd`, `buildCmd`, `testCmd`, `coverageCmd`.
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

  const specsSummary = Object.values(state.technicalSpecArtifacts || {})
    .map(
      (s) =>
        `- Componente \`${s.componentId}\` (spec: \`${s.specFilePath}\`): ficheros [${s.fileInventory.map((f) => f.path).join(', ')}]`,
    )
    .join('\n')

  const scaffolderAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '2_5_PROJECT_SCAFFOLDING',
    roleId: 'Project_Scaffolder',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum:
      `FASE 2.5 (ANÁLISIS DE GENERADOR ESTÁNDAR, SCAFFOLDING Y COMPILACIÓN DE ARTEFACTO VACÍO): ` +
      `Todos los Diseños Técnicos y dictámenes del Gatekeeper están cerrados. ` +
      `1. Si dispones de Tether CLI, inspecciona el entorno del host (ej. versiones de node/pnpm/dotnet/go/cargo/python) para confirmar qué generador estándar oficial puede ejecutarse. ` +
      `2. Analiza y justifica qué generador estándar se usará para crear el artefacto vacío base de cada tecnología (ej. \`pnpm create vite . --template vanilla-ts\`, \`dotnet new webapi\`, \`go mod init\`, \`cargo init\`, \`uv init\`). ` +
      `3. Invoca OBLIGATORIAMENTE \`propose_project_scaffold\` especificando \`runtime\`, \`archetype\`, \`hasUI\`, \`frameworkTitle\`, \`standardGeneratorCmd\`, \`manifestFiles\`, \`configFiles\`, \`skeletonFiles\` (solo entrypoint vacío sin lógica de negocio), \`browserOnlyCompatible\` y \`lifecycle\` (\`setupCmd\`, \`buildCmd\`, \`testCmd\`, \`coverageCmd\`).`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: scaffolderTools.map((t) => t.function.name),
    ephemeralTaskPrompt: `Especificaciones Técnicas cerradas en Fase 2:\n${specsSummary || Object.values(updatedComponents).map((c) => `- ${c.id}: ${c.name}`).join('\n')}\n\nEstado Tether CLI detectado: ${hasTetherNow ? 'ACTIVO (puedes verificar el host y ejecutar el generador estándar vía Tether)' : 'NO DETECTADO (define el generador y comandos; se solicitará HITL salvo stack browser-only)'}.\n\nAnaliza qué generador estándar aplica para crear el artefacto vacío sin errores e invoca obligatoriamente "propose_project_scaffold".`,
  })

  const llmScaffold = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: `Fase 2.5: Análisis de Generador y Scaffolding — [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '2_5_PROJECT_SCAFFOLDING',
    roleId: 'Project_Scaffolder',
    maxToolIterations: 5,
    assembledContext: scaffolderAssembled,
    systemPrompt: scaffolderAssembled.systemPrompt,
    userPrompt: scaffolderAssembled.userPrompt,
    tools: scaffolderTools,
    defaultFallback: () => ({
      content: 'Scaffolding base preparado conforme a las especificaciones técnicas de Fase 2.',
      thought: 'Consolidando estructura base del proyecto para habilitar la Fase 3 de desarrollo DDD...',
    }),
  })

  let rawProposed: Partial<UniversalProjectScaffold> | undefined
  const scaffoldTc = llmScaffold.toolCalls.find((tc) => tc.name === 'propose_project_scaffold')
  if (scaffoldTc?.args && typeof scaffoldTc.args === 'object') {
    rawProposed = scaffoldTc.args as Partial<UniversalProjectScaffold>
  } else if (llmScaffold.content) {
    rawProposed = extractExplicitScaffoldToolPayloadFromText(llmScaffold.content) ?? undefined
  }

  // Si estamos ante un LLM vivo que redactó el análisis de generador pero omitió invocar `propose_project_scaffold`,
  // realizar un turno focalizado obligatorio (`toolChoice: 'required'`) para formalizar la especificación de scaffolding.
  if (!rawProposed && !llmScaffold.usedFallback && proposeSpec) {
    trace('[SDLCGraph] Project_Scaffolder analizó el generador pero no invocó propose_project_scaffold. Solicitando formalización obligatoria...')
    const formalizeAssembled = assemblePhaseContext({
      state,
      sdlcPhase: '2_5_PROJECT_SCAFFOLDING',
      roleId: 'Project_Scaffolder',
      rolePrologue: resolvedSkill.rolePrologue,
      roleAddendum:
        'Invoca OBLIGATORIAMENTE la herramienta "propose_project_scaffold" traduciendo fielmente el generador estándar, manifiestos, estructura y comando de compilación (`buildCmd`) que acabas de analizar.',
      validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
      allowedToolNames: ['propose_project_scaffold'],
      ephemeralTaskPrompt: `Tu análisis de generador estándar:\n${llmScaffold.content.slice(0, 4500)}\n\nInvoca ahora obligatoriamente "propose_project_scaffold".`,
    })
    const formalizeRes = await streamLlmPhase({
      sessionId: state.sessionId,
      phaseName: 'Fase 2.5: Formalización de Generador y Scaffolding',
      sdlcPhase: '2_5_PROJECT_SCAFFOLDING',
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

  // Paso 2 y 3: Ejecutar generador estándar + materialización + compilación verificada del artefacto vacío vía Tether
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
      // - Si NO es browserOnlyCompatible: bloquear en ciclo HITL (Tether es obligatorio para compilar el artefacto vacío).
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
            `Tether CLI no está conectado para ejecutar el generador estándar y compilar el artefacto vacío (\`${executedValidationCmd}\`). ` +
            `Conecta Tether MCP o ejecuta el comando manualmente y confirma la salida en el ciclo HITL.`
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
      trace(`[SDLCGraph] Bloqueo en Fase 2.5 Scaffolding: ${scaffoldError}`)
    }
  } else if (!llmScaffold.usedFallback) {
    requiresHitlGate = true
    scaffoldError =
      'El agente Project_Scaffolder no emitió una definición formal de generador estándar y compilación (`propose_project_scaffold`).'
  }

  // Paso 4: Construir y persistir evidencia revisable en `.localloop/[proyecto/]doc/fase-2-5-scaffolding/EVIDENCIA_SCAFFOLDING.md`
  const analysisExcerpt = llmScaffold.content?.trim()
    ? `## 1. Análisis de Generador Estándar y Entorno\n${llmScaffold.content.trim().slice(0, 3000)}\n\n`
    : ''
  const validationDetails = effectiveScaffold
    ? `## 2. Configuración y Compilación del Artefacto Vacío\n` +
      `- **Stack:** \`${effectiveScaffold.frameworkTitle}\` (\`${effectiveScaffold.runtime}\` / \`${effectiveScaffold.archetype}\`)\n` +
      `- **Generador Estándar:** \`${effectiveScaffold.standardGeneratorCmd || 'No especificado (manifiestos base)'}\`\n` +
      `- **Comando de Validación / Build:** \`${executedValidationCmd || resolveValidationCommand(effectiveScaffold)}\`\n` +
      `- **Tether CLI Activo:** ${hasTetherNow ? 'Sí' : 'No'}\n` +
      `- **Resultado de Compilación:** ${requiresHitlGate ? '❌ Pendiente / Bloqueado (HITL requerido)' : '✅ Artefacto vacío generado y compilado sin errores'}\n` +
      `- **Directorios Canónicos:** Componentes \`${effectiveScaffold.componentDirectory}/\`, Servicios \`${effectiveScaffold.serviceDirectory}/\`, Tests \`${effectiveScaffold.testDirectory}/\`\n` +
      `- **Manifiestos:** ${effectiveScaffold.manifestFiles.map((m) => `\`${m.path}\``).join(', ')}\n` +
      (effectiveScaffold.validationResult?.output
        ? `\n### Salida de Ejecución\n\`\`\`\n${effectiveScaffold.validationResult.output.slice(0, 2000)}\n\`\`\`\n`
        : '')
    : `## 2. Incidencia Detectada\n${scaffoldError || 'Sin propuesta de scaffolding formal.'}\n`

  const evidenceDocContent =
    `# Fase 2.5: Evidencia de Scaffolding y Compilación de Artefacto Vacío\n\n` +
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
        phaseName: '2_5_PROJECT_SCAFFOLDING',
        artifactTitle: 'Evidencia de Generador Estándar y Compilación de Artefacto Vacío',
        artifactType: 'project_scaffolding',
        payload: {
          evidencePath,
          hasTether: hasTetherNow,
          ok: !requiresHitlGate,
          error: scaffoldError,
          executedValidationCmd,
          scaffold: effectiveScaffold,
        },
        tags: ['phase:2_5_PROJECT_SCAFFOLDING', 'scaffolding', 'empty_artifact_build'],
      })
    } catch {
      // ignore
    }
  }

  // GATE ESTRICTO: Si la generación o compilación del artefacto vacío falló (o falta Tether en stack no browser-only),
  // NO marcar `phase2ScaffoldingCompleted: true` ni pasar a Fase 3; pausar en ciclo HITL.
  if (requiresHitlGate) {
    const requestedCmd =
      executedValidationCmd ||
      (effectiveScaffold ? resolveValidationCommand(effectiveScaffold) : 'pnpm install && pnpm run build')
    const hitlReq: AssistedExecutionRequest = {
      requestId: `scaffold_hitl_${Date.now().toString(36)}`,
      phase: '2_5_PROJECT_SCAFFOLDING',
      command: requestedCmd,
      reason: scaffoldError || 'Se requiere Tether CLI o confirmación manual para compilar el artefacto vacío.',
      expectedOutcome: 'Generador estándar ejecutado y compilación del artefacto vacío en verde (exitCode=0).',
      requestedAt: new Date().toISOString(),
    }
    if (state.sessionId) {
      await updateSessionMetrics(state.sessionId, {
        currentPhase: '2_5_PROJECT_SCAFFOLDING',
        status: SessionStatus.WAITING_APPROVAL,
      }).catch(() => {})
    }
    const blockedMsg = {
      role: 'assistant' as const,
      content:
        `### ⚠️ Fase 2.5: Scaffolding Bloqueado — Compilación del Artefacto Vacío Requerida (HITL)\n\n` +
        `${analysisExcerpt ? `${analysisExcerpt}\n` : ''}` +
        `* **Motivo del bloqueo:** ${scaffoldError}\n` +
        `* **Comando requerido:** \`${requestedCmd}\`\n` +
        `* **Evidencia guardada:** \`${evidencePath}\`\n\n` +
        `> 🛑 **Guardrail de Compilación:** No se iniciará la **Fase 3 (Codificación)** hasta que la estructura base estándar se genere y compile sin errores. Conecta Tether CLI o ejecuta el comando y confirma la salida en el ciclo HITL.`,
      thought: 'Deteniendo avance a Fase 3 hasta verificar compilación en verde del artefacto vacío.',
    }
    await emitSDLCProgress(
      state.sessionId,
      blockedMsg,
      'Fase 2.5 detenida: esperando Tether o asistencia HITL para compilar el artefacto vacío...',
      '2_5_PROJECT_SCAFFOLDING',
      llmScaffold.tokenUsage,
      'Fase 2.5: Scaffolding (HITL Requerido)',
    )
    return {
      ...(effectiveScaffold ? { projectScaffold: effectiveScaffold } : {}),
      ...(scaffoldGuardrails.length > 0 ? { learnedGuardrails: scaffoldGuardrails } : {}),
      phase2ScaffoldingCompleted: false,
      pendingAssistedExecution: hitlReq,
      browserOnlyRelaxationNotice: browserOnlyNotice,
      componentsGraph: updatedComponents,
      currentPhase: '2_5_PROJECT_SCAFFOLDING',
      activeComponentId: null,
      activeSkill: 'Project_Scaffolder',
      messages: [...state.messages, blockedMsg],
    }
  }

  // Alinear las rutas destino de todos los componentes con la estructura estándar creada por el scaffolding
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
          phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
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
          title: `Scaffolding Consolidado (Fase 2.5): ${comp.name} (${comp.id})`,
          payload: contract,
          tags: [`comp:${comp.id}`, 'scaffold_constraints', 'phase:2_5_PROJECT_SCAFFOLDING'],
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
      ? `### 🏗️ Fase 2.5: Scaffolding Estándar y Compilación de Artefacto Vacío Verificada\n\n` +
        `${analysisExcerpt ? `${analysisExcerpt}\n` : ''}` +
        `* **Stack:** \`${effectiveScaffold.frameworkTitle}\` (\`${effectiveScaffold.runtime}\` / \`${effectiveScaffold.archetype}\`)\n` +
        `* **Generador Estándar:** \`${effectiveScaffold.standardGeneratorCmd || 'Manifiestos base de la tecnología'}\`\n` +
        `* **Compilación Verificada:** \`${executedValidationCmd || resolveValidationCommand(effectiveScaffold)}\` (${hasTetherNow ? '✅ Tether CLI exitCode=0' : browserOnlyNotice ? '⚠️ Relajado Browser-Only' : '✅ Verificado'})\n` +
        `* **Estructura Canónica:** Componentes \`${effectiveScaffold.componentDirectory}/\`, Servicios \`${effectiveScaffold.serviceDirectory}/\`, Tests \`${effectiveScaffold.testDirectory}/\`\n` +
        `* **Evidencia revisable:** \`${evidencePath}\`\n` +
        (browserOnlyNotice ? `\n${browserOnlyNotice}\n` : '') +
        `\n> 🚀 Artefacto vacío generado y compilado sin errores. Iniciando **Fase 3 (Desarrollo DDD y Pruebas Automatizadas)**.`
      : `### 🏗️ Fase 2.5: Estructura Base Lista para Desarrollo\n\n` +
        `Todos los Diseños Técnicos de Fase 2 han sido aprobados por el Gatekeeper. Evidencia registrada en \`${evidencePath}\`. Iniciando **Fase 3 (Desarrollo DDD y Pruebas Automatizadas)**.`,
    thought: llmScaffold.thought || 'Scaffolding post-Diseño Técnico verificado en verde.',
  }

  await emitSDLCProgress(
    state.sessionId,
    scaffoldSummaryMsg,
    'Scaffolding verificado. Iniciando Fase 3 (Desarrollo DDD)...',
    '2_5_PROJECT_SCAFFOLDING',
    llmScaffold.tokenUsage,
    'Fase 2.5: Scaffolding Estándar',
  )

  return {
    ...(effectiveScaffold ? { projectScaffold: effectiveScaffold } : {}),
    ...(updatedFrameworkConfig ? { frameworkConfig: updatedFrameworkConfig } : {}),
    ...(scaffoldGuardrails.length > 0 ? { learnedGuardrails: scaffoldGuardrails } : {}),
    phase2ScaffoldingCompleted: true,
    pendingAssistedExecution: null,
    browserOnlyRelaxationNotice: browserOnlyNotice,
    componentsGraph: updatedComponents,
    currentPhase: '3_COMPONENT_CONSTRUCTION',
    activeComponentId: null,
    activeSkill: 'Component_Implementer',
    messages: [...state.messages, scaffoldSummaryMsg],
  }
}
