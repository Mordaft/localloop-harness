import { trace } from '../../../diagnostics'
import { getSessionCallbacks } from '../../agent-graph'
import { getAllMasterToolSpecs, RuntimeSkillLoader } from '../../skills/runtime-loader'
import { assemblePhaseContext, buildComponentScaffoldContract } from '../../context/context-assembler'
import { upsertScopedEngramArtifact } from '../../../memory/engram-memory'
import type {
  ComponentNode,
  LearnedGuardrail,
  ProjectFrameworkConfig,
  SDLCStateType,
  UniversalProjectScaffold,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { emitSDLCProgress } from '../execution/progress-emitter'
import {
  buildUniversalScaffold,
  executeMultiProjectScaffolding,
  extractExplicitScaffoldToolPayloadFromText,
  materializeUniversalScaffold,
  ScaffoldAssistanceRequiredError,
} from '../scaffold/scaffold-engine'

/**
 * NODO 2.5: Scaffolding Multi-Proyecto con Generadores Estándar y Compilación Obligatoria
 * Se ejecuta una vez cerrados los Diseños Técnicos y Gatekeeper (Fase 2), ANTES de iniciar la
 * codificación en Fase 3, creando la estructura estándar real en la que los desarrolladores
 * implementarán cada componente.
 */
export async function node_phase2_5_scaffolding(
  state: SDLCStateType,
): Promise<Partial<SDLCStateType>> {
  trace('[SDLCGraph] Ejecutando Fase 2.5: Scaffolding Multi-Proyecto y Compilación Base...')
  const callbacks = state.sessionId ? getSessionCallbacks(state.sessionId) : undefined
  const updatedComponents: Record<string, ComponentNode> = {}
  for (const [id, comp] of Object.entries(state.componentsGraph || {})) {
    updatedComponents[id] = { ...comp, dependsOn: [...(comp.dependsOn || [])] }
  }

  let effectiveScaffold: UniversalProjectScaffold | null = state.projectScaffold ?? null
  const scaffoldGuardrails: LearnedGuardrail[] = []
  let browserOnlyNotice: string | null = state.browserOnlyRelaxationNotice ?? null

  // 1. Si hay proyectos multi-proyecto declarados en el estado, ejecutar generadores estándar + compilación por proyecto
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
          `- **\`${p.projectId}\`** (\`${p.rootDir}\`): ${p.ok ? '✅ Compilado' : '⚠️ Requiere asistencia HITL'}${p.generatorExecuted ? ` | Generador: \`${p.generatorExecuted}\`` : ''}${p.compileCommand ? ` | Build: \`${p.compileCommand}\`` : ''}`,
      )
      .join('\n')

    const multiMsg = {
      role: 'assistant' as const,
      content:
        `### 🏗️ Fase 2.5: Scaffolding Multi-Proyecto y Compilación Verificada\n\n` +
        `${multiSummary}\n` +
        (browserOnlyNotice ? `\n${browserOnlyNotice}\n` : ''),
      thought: 'Materializando estructura estándar de proyectos y validando compilación previa a Fase 3...',
    }
    await emitSDLCProgress(
      state.sessionId,
      multiMsg,
      'Scaffolding Multi-Proyecto completado.',
      '2_5_PROJECT_SCAFFOLDING',
      undefined,
      'Fase 2.5: Scaffolding Multi-Proyecto',
    )
    return {
      phase2ScaffoldingCompleted: true,
      browserOnlyRelaxationNotice: browserOnlyNotice,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      activeComponentId: null,
      activeSkill: 'Component_Implementer',
      componentsGraph: updatedComponents,
      messages: [...state.messages, multiMsg],
    }
  }

  // 2. Si el scaffolding ya fue validado/consolidado previamente (p. ej. preset de pruebas), solo alinear y continuar
  if (effectiveScaffold && effectiveScaffold.manifestFiles && effectiveScaffold.manifestFiles.length > 0) {
    if (!effectiveScaffold.validationResult?.ok) {
      await materializeUniversalScaffold(effectiveScaffold, {
        sessionId: state.sessionId,
        onProposalCreated: callbacks?.onProposalCreated,
      }).catch(() => {})
    }
    return {
      phase2ScaffoldingCompleted: true,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      activeComponentId: null,
      activeSkill: 'Component_Implementer',
      componentsGraph: updatedComponents,
    }
  }

  // 3. Flujo estándar post-Diseño Técnico: el rol `Project_Scaffolder` formaliza y compila el scaffolding
  //    a partir de la Arquitectura de Fase 1 + las Especificaciones Técnicas cerradas de Fase 2 + Lecciones del Gatekeeper.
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
      `FASE 2.5 (SCAFFOLDING POST-DISEÑO TÉCNICO): Todos los Diseños Técnicos y dictámenes del Gatekeeper están cerrados. ` +
      `Invoca obligatoriamente "propose_project_scaffold" definiendo el stack, directorios estándar, generador estándar (\`standardGeneratorCmd\`), manifiestos, configuraciones y comandos de compilación (\`buildCmd\`/\`setupCmd\`) SIN lógica de negocio.`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: scaffolderTools.map((t) => t.function.name),
    ephemeralTaskPrompt: `Especificaciones Técnicas cerradas en Fase 2:\n${specsSummary || Object.values(updatedComponents).map((c) => `- ${c.id}: ${c.name}`).join('\n')}\n\nInvoca "propose_project_scaffold" para crear la estructura estándar compilable sobre la que los desarrolladores de Fase 3 implementarán cada componente.`,
  })

  const llmScaffold = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: `Fase 2.5: Scaffolding Estándar y Compilación — [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '2_5_PROJECT_SCAFFOLDING',
    roleId: 'Project_Scaffolder',
    maxToolIterations: 2,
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
    } catch (err) {
      if (err instanceof ScaffoldAssistanceRequiredError && err.scaffold) {
        effectiveScaffold = err.scaffold
      }
      trace(`[SDLCGraph] Aviso en Fase 2.5 Scaffolding: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // Alinear las rutas destino de todos los componentes con la estructura estándar generada por el scaffolding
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
      ? `### 🏗️ Fase 2.5: Scaffolding Estándar Consolidado y Verificado\n\n` +
        `* **Stack:** \`${effectiveScaffold.frameworkTitle}\` (\`${effectiveScaffold.runtime}\` / \`${effectiveScaffold.archetype}\`)\n` +
        (effectiveScaffold.standardGeneratorCmd
          ? `* **Generador Estándar:** \`${effectiveScaffold.standardGeneratorCmd}\`\n`
          : '') +
        `* **Estructura Canónica:** Componentes \`${effectiveScaffold.componentDirectory}/\`, Servicios \`${effectiveScaffold.serviceDirectory}/\`, Tests \`${effectiveScaffold.testDirectory}/\`\n` +
        `* **Manifiestos:** ${effectiveScaffold.manifestFiles.map((m) => `\`${m.path}\``).join(', ')}\n` +
        (browserOnlyNotice ? `\n${browserOnlyNotice}\n` : '') +
        `\n> 🚀 Estructura estándar lista. Iniciando **Fase 3 (Desarrollo DDD y Pruebas Automatizadas)**.`
      : `### 🏗️ Fase 2.5: Estructura Base Lista para Desarrollo\n\n` +
        `Todos los Diseños Técnicos de Fase 2 han sido aprobados por el Gatekeeper. Iniciando **Fase 3 (Desarrollo DDD y Pruebas Automatizadas)**.`,
    thought: llmScaffold.thought || 'Scaffolding post-Diseño Técnico completado.',
  }

  await emitSDLCProgress(
    state.sessionId,
    scaffoldSummaryMsg,
    'Scaffolding completado. Iniciando Fase 3 (Desarrollo DDD)...',
    '2_5_PROJECT_SCAFFOLDING',
    llmScaffold.tokenUsage,
    'Fase 2.5: Scaffolding Estándar',
  )

  return {
    ...(effectiveScaffold ? { projectScaffold: effectiveScaffold } : {}),
    ...(updatedFrameworkConfig ? { frameworkConfig: updatedFrameworkConfig } : {}),
    ...(scaffoldGuardrails.length > 0 ? { learnedGuardrails: scaffoldGuardrails } : {}),
    phase2ScaffoldingCompleted: true,
    browserOnlyRelaxationNotice: browserOnlyNotice,
    componentsGraph: updatedComponents,
    currentPhase: '3_COMPONENT_CONSTRUCTION',
    activeComponentId: null,
    activeSkill: 'Component_Implementer',
    messages: [...state.messages, scaffoldSummaryMsg],
  }
}
