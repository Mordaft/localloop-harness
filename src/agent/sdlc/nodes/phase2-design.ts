import { trace } from '../../../diagnostics'
import {
  getLatestScopedEngramArtifact,
  saveSdlcPhaseArtifact,
  upsertScopedEngramArtifact,
} from '../../../memory/engram-memory'
import { hasLoadedWebGuidanceDocs } from '../../../memory/web-guidance-manager'
import { RuntimeSkillLoader } from '../../skills/runtime-loader'
import {
  assemblePhaseContext,
  buildComponentScaffoldContract,
  formatComponentScaffoldContractMarkdown,
  formatE2eInterfaceAtlasMarkdown,
} from '../../context/context-assembler'
import type {
  ComponentInterfaceDigest,
  ComponentScaffoldContract,
  ExternalUiComponentSpec,
  FileImplementationSpec,
  GatekeeperDecision,
  SDLCStateType,
  TechnicalDebtRecord,
  TechnicalDesignProposal,
  TechnicalSpecArtifactRef,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { generateComponentDesign } from '../codegen/component-design'
import { resolveLocalloopDocPath } from '../guardrails'
import { writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import { extractAndPersistGatekeeperGuardrails } from '../../context/error-learning'

/**
 * NODO 2.1: Diseño Técnico por Componente
 * Propone alternativas técnicas y contratos de interfaces.
 */
export async function node_phase2_technical_design(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const compId = state.activeComponentId!
  const comp = state.componentsGraph[compId]
  trace(`[SDLCGraph] Elaborando opciones de diseño técnico para ${compId}...`)

  const isCrossComponentRemediation = comp?.remediationScope === 'cross_component_integration'
  const phase4GateRemedy = (state.phaseEphemeralContext as Record<string, any> | undefined)
    ?.phase4GateRemediation as
    | {
        crossComponentMode?: boolean
        implicatedPaths?: string[]
        formattedEvidenceMarkdown?: string
        diagnosticOutput?: string
      }
    | undefined

  const design = generateComponentDesign(comp, state.marketArchStandard)
  let proposals: TechnicalDesignProposal[] = [
    {
      componentId: compId,
      approachName: isCrossComponentRemediation
        ? 'Plan Quirúrgico de Remediación Transversal (Multi-Componente)'
        : design.approachName,
      isChosen: true,
      description: isCrossComponentRemediation
        ? `Alineación coordinada de contratos, imports/exports e interfaces entre componentes para resolver los errores detectados en el Gate de Producción de Fase 4 (${(phase4GateRemedy?.implicatedPaths || comp.targetPaths || []).join(', ') || 'múltiples módulos'}).`
        : design.description,
      contracts: design.contracts,
      dependencies: comp.dependsOn || [],
      tradeOffAnalysis: isCrossComponentRemediation
        ? 'Minimiza el riesgo de regresiones manteniendo el estado VERIFIED de componentes sanos y aplicando cambios quirúrgicos coordinados entre los archivos implicados.'
        : design.tradeOffAnalysis,
    },
  ]

  if (isCrossComponentRemediation || hasLoadedWebGuidanceDocs()) {
    const designDoc = state.designDocument || state.phase0Data?.step1?.designDocument
    const isUiComp = comp.id.includes('ui') || comp.name.toLowerCase().includes('interfaz') || comp.name.toLowerCase().includes('visual')
    const resolvedSkill = RuntimeSkillLoader.resolveContext({
      ...state,
      activeSkill: 'ComponentTechnical_Designer',
    })

    const storedScaffoldRec = await getLatestScopedEngramArtifact<ComponentScaffoldContract>({
      sessionId: state.sessionId,
      scope: `component_${compId}`,
      artifactType: 'component_scaffold_contract',
    }).catch(() => null)
    const scaffoldContract =
      storedScaffoldRec?.payload ??
      buildComponentScaffoldContract({
        component: comp,
        phaseOrigin: '1_STRATEGY_AND_PLAN',
        scaffold: state.projectScaffold,
        frameworkConfig: state.frameworkConfig,
        declaredDependencies: state.declaredDependencies,
        chosenDesign: proposals[0],
      })

    const depDigests: ComponentInterfaceDigest[] = []
    for (const depId of comp.dependsOn || []) {
      const fromState = state.componentInterfaceDigests?.[depId]
      if (fromState) {
        depDigests.push(fromState)
      } else {
        const fromEngram = await getLatestScopedEngramArtifact<ComponentInterfaceDigest>({
          sessionId: state.sessionId,
          scope: `component_${depId}`,
          artifactType: 'component_interface_digest',
        }).catch(() => null)
        if (fromEngram?.payload) depDigests.push(fromEngram.payload)
      }
    }

    const fullSystemAtlasMd = isCrossComponentRemediation
      ? formatE2eInterfaceAtlasMarkdown({
          digests: state.componentInterfaceDigests || {},
          dagOrder: Object.keys(state.componentsGraph || {}),
          maxTokenBudget: 3200,
        })
      : ''

    const ownerProject =
      state.projects?.find((p) => p.projectId === comp.projectId) ||
      state.projects?.find((p) => p.componentIds?.includes(compId))
    const scopedProjectRoot = (comp.projectRootDir || ownerProject?.rootDir || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const projectScopeInstruction = scopedProjectRoot
      ? ` VISIBILIDAD ACOTADA AL PROYECTO: este componente pertenece exclusivamente al proyecto "${ownerProject?.name || comp.projectId || scopedProjectRoot}" ubicado en \`${scopedProjectRoot}/\`. Todas las rutas de ficheros, módulos y pruebas que diseñes DEBEN quedar acotadas dentro de \`${scopedProjectRoot}/\` sin mezclar desarrollos de otros proyectos.`
      : ''

    const phase2DesignAssembled = assemblePhaseContext({
      state,
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      roleId: 'ComponentTechnical_Designer',
      rolePrologue: resolvedSkill.rolePrologue,
      roleAddendum: isCrossComponentRemediation
        ? `MODO ITERACIÓN TRANSVERSAL DE INTEGRACIÓN (FASE 2): Esta iteración NO está limitada a un único componente. Tu único objetivo es analizar todos los errores detectados en el Gate de Producción de Fase 4, identificar qué contratos/archivos de distintos componentes han divergido y definir un plan quirúrgico coordinado de cambios por archivo sin preguntar al usuario.`
        : `IMPORTANTE: El usuario YA aprobó el alcance y el grafo en la Fase 1. Esta fase es 100% autónoma: selecciona directamente el diseño óptimo y sus contratos SIN hacer preguntas al usuario ni pedir confirmación.${projectScopeInstruction}`,
      validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
      allowedToolNames: resolvedSkill.tools.map((t) => t.function.name),
      componentId: compId,
      engramSliceMarkdown: isCrossComponentRemediation
        ? fullSystemAtlasMd || formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests)
        : formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests),
      ephemeralTaskPrompt: isCrossComponentRemediation
        ? `Iteración transversal de remediación: ${comp.name} (\`${compId}\`)
Objetivo: ${comp.description}
${phase4GateRemedy?.formattedEvidenceMarkdown ? `\n${phase4GateRemedy.formattedEvidenceMarkdown}\n` : ''}
Define un plan técnico quirúrgico concreto indicando, archivo por archivo (sin restringirte a un solo componente), qué interfaces, imports, tipos o firmas deben corregirse para que la solución completa compile y supere todas las pruebas de integración/regresión.`
        : `Componente objetivo: ${comp.name} (\`${compId}\`)\nDescripción: ${comp.description}\nDefine el diseño técnico definitivo y sus contratos consultando search_web_guidance y read_web_guidance_doc si aplica.`,
    })

    const llmDesign = await streamLlmPhase({
      sessionId: state.sessionId,
      phaseName: isCrossComponentRemediation
        ? `Fase 2.1: Diseño de Remediación Transversal — ${compId} [Skill: ${resolvedSkill.skill.name}]`
        : `Fase 2.1: Diseño Técnico — ${compId} [Skill: ${resolvedSkill.skill.name}]`,
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      roleId: 'ComponentTechnical_Designer',
      images: isUiComp && designDoc?.dataUrl ? [{ dataUrl: designDoc.dataUrl, mimeType: designDoc.mimeType }] : undefined,
      assembledContext: phase2DesignAssembled,
      systemPrompt: phase2DesignAssembled.systemPrompt,
      userPrompt: phase2DesignAssembled.userPrompt,
      tools: resolvedSkill.tools,
      maxToolIterations: 3,
      defaultFallback: () => ({
        content: proposals[0].description,
        thought: `Diseñando plan técnico para ${comp.name}...`,
      }),
    })
    const proposeCall = llmDesign.toolCalls.find((tc) => tc.name === 'propose_design_options')
    if (proposeCall && Array.isArray(proposeCall.args.approaches) && proposeCall.args.approaches.length > 0) {
      const firstApproach = proposeCall.args.approaches[0] as Record<string, unknown>
      proposals = [
        {
          componentId: compId,
          approachName: String(firstApproach.approachName || proposals[0].approachName),
          isChosen: true,
          description: String(firstApproach.description || proposals[0].description),
          contracts: design.contracts,
          dependencies: comp.dependsOn || [],
          tradeOffAnalysis: String(firstApproach.tradeOffs || proposals[0].tradeOffAnalysis),
        },
      ]
    } else if (isCrossComponentRemediation && llmDesign.content.trim().length > 20) {
      proposals = [
        {
          ...proposals[0],
          description: llmDesign.content.trim().slice(0, 2600),
        },
      ]
    }
  }

  const updatedDesigns = { ...state.technicalDesigns, [compId]: proposals }

  // Generar e indexar fichero revisable de Especificación Técnica (y Diseño Externo si aplica UI)
  // bajo .localloop/[proyecto(opcional)]/doc/fase-2-diseno-tecnico/<componentId>.spec.md
  const isUiComp =
    comp.id.includes('ui') ||
    comp.name.toLowerCase().includes('interfaz') ||
    comp.name.toLowerCase().includes('visual') ||
    Boolean(state.projectScaffold?.hasUI && comp.id.includes('shell'))
  const pascalClass =
    compId
      .split(/[^a-zA-Z0-9]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join('') || 'Component'
  const ownerProjectForPaths =
    state.projects?.find((p) => p.projectId === comp.projectId) ||
    state.projects?.find((p) => p.componentIds?.includes(compId))
  const projectRootForPaths = (comp.projectRootDir || ownerProjectForPaths?.rootDir || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const rawBaseDir = state.projectScaffold?.componentDirectory || 'src/components'
  const rawTestDir = state.projectScaffold?.testDirectory || 'tests'
  const baseDir =
    projectRootForPaths && !rawBaseDir.startsWith(`${projectRootForPaths}/`)
      ? `${projectRootForPaths}/${rawBaseDir}`
      : rawBaseDir
  const testDir =
    projectRootForPaths && !rawTestDir.startsWith(`${projectRootForPaths}/`)
      ? `${projectRootForPaths}/${rawTestDir}`
      : rawTestDir
  const rawExt = state.projectScaffold?.fileExtension || 'ts'
  const ext = rawExt.startsWith('.') ? rawExt : `.${rawExt}`
  const primaryPath = comp.targetPath || `${baseDir}/${compId}${ext}`
  const testPath = `${testDir}/${compId}.test${ext}`

  const fileInventory: FileImplementationSpec[] = [
    {
      path: primaryPath,
      projectId: comp.projectId,
      moduleOrPackage: baseDir,
      classesOrSymbols: [`${pascalClass}Service`, `${pascalClass}Entity`],
      responsibility: comp.description,
      dddLayer: isUiComp ? 'presentation' : 'domain',
      internalDependencies: comp.dependsOn || [],
      externalApiDependencies: [],
    },
    {
      path: testPath,
      projectId: comp.projectId,
      moduleOrPackage: testDir,
      classesOrSymbols: [`${pascalClass}UnitTests`],
      responsibility: `Suite de pruebas unitarias DDD obligatorias para ${comp.name} (objetivo cobertura >85% por fichero, suelo duro 75%).`,
      dddLayer: 'test',
      internalDependencies: [primaryPath],
    },
  ]

  const externalUiComponents: ExternalUiComponentSpec[] | undefined = isUiComp
    ? [
        {
          componentName: `${pascalClass}View`,
          purpose: `Componente visual principal de ${comp.name}`,
          visualHierarchy: 'Contenedor Principal -> Cabecera -> Área Interactiva -> Panel de Estado',
          propsOrInputs: ['initialState', 'onAction'],
          states: ['idle', 'loading', 'ready', 'error'],
          eventsAndInteractions: ['onSubmit', 'onChange', 'onRetry'],
        },
      ]
    : undefined

  const specFilePath = resolveLocalloopDocPath(
    `doc/fase-2-diseno-tecnico/${compId}.spec.md`,
    comp.projectId,
  )
  const depsSequenceLines =
    (comp.dependsOn || []).length > 0
      ? comp.dependsOn.map((d) => `  ${compId}->>${d}: Invocar interfaz interna/externa\n  ${d}-->>${compId}: Resultado tipado`).join('\n')
      : `  Actor->>${compId}: Solicitud de caso de uso\n  ${compId}-->>Actor: Respuesta validada`

  const specDocMarkdown =
    `# Especificación de Diseño Técnico${isUiComp ? ' y Diseño Externo (UI)' : ''}: ${comp.name} (\`${compId}\`)\n\n` +
    `- **Proyecto:** \`${comp.projectId || 'default'}\`\n` +
    `- **Estándar Arquitectónico:** \`${state.marketArchStandard}\`\n` +
    `- **Enfoque DDD:** ${proposals[0]?.approachName || 'Modular DDD'}\n` +
    `- **Dependencias Fin-Inicio:** ${comp.dependsOn.length > 0 ? comp.dependsOn.map((d) => `\`${d}\``).join(', ') : 'Ninguna (Raíz)'}\n\n` +
    `## 1. Descripción y Alcance Funcional\n${proposals[0]?.description || comp.description}\n\n` +
    `## 2. Inventario Cerrado de Carpetas, Ficheros y Clases a Implementar\n` +
    `| Fichero | Carpeta / Módulo | Capa DDD | Clases / Símbolos | Funcionalidad a Codificar |\n` +
    `| :--- | :--- | :--- | :--- | :--- |\n` +
    fileInventory
      .map(
        (fi) =>
          `| \`${fi.path}\` | \`${fi.moduleOrPackage || '-'}\` | \`${fi.dddLayer || 'domain'}\` | ${fi.classesOrSymbols.map((s) => `\`${s}\``).join(', ')} | ${fi.responsibility} |`,
      )
      .join('\n') +
    `\n\n## 3. Detalle de Datos e Interfaces Estándar (YAML / JSON — 0 Código Fuente)\n` +
    `| Campo | Tipo | Obligatorio | Descripción |\n` +
    `| :--- | :--- | :--- | :--- |\n` +
    `| \`id\` | \`string\` | Sí | Identificador único de entidad de dominio |\n` +
    `| \`payload\` | \`object\` | Sí | Datos de entrada validados según contrato |\n` +
    `| \`createdAt\` | \`string (ISO-8601)\` | Sí | Marca temporal de auditoría |\n\n` +
    `\`\`\`yaml\n${(proposals[0]?.contracts || []).map((c) => c.schema).join('\n---\n')}\n\`\`\`\n\n` +
    `## 4. Diagrama de Secuencia y Relaciones de Componentes\n` +
    `\`\`\`mermaid\nsequenceDiagram\n  participant Actor\n  participant ${compId}\n${depsSequenceLines}\n\`\`\`\n` +
    (externalUiComponents
      ? `\n## 5. Diseño Externo (Catálogo de Componentes Visuales UI)\n` +
        `| Componente Visual | Propósito | Jerarquía | Estados | Eventos / Interacciones |\n` +
        `| :--- | :--- | :--- | :--- | :--- |\n` +
        externalUiComponents
          .map(
            (ui) =>
              `| \`${ui.componentName}\` | ${ui.purpose} | ${ui.visualHierarchy} | ${ui.states.join(', ')} | ${ui.eventsAndInteractions.join(', ')} |`,
          )
          .join('\n') +
        `\n`
      : '')

  try {
    await writeWorkspaceFileDirect(specFilePath, specDocMarkdown)
  } catch (specWriteErr) {
    trace(`[SDLCGraph] Aviso guardando especificación técnica revisable (${specFilePath}): ${specWriteErr}`)
  }

  const specArtifactRef: TechnicalSpecArtifactRef = {
    componentId: compId,
    projectId: comp.projectId,
    specFilePath,
    fileInventory,
    externalUiComponents,
    updatedAt: new Date().toISOString(),
  }

  const updatedComponentsGraph = {
    ...state.componentsGraph,
    [compId]: {
      ...comp,
      specFilePath,
      fileInventory,
    },
  }

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '2_TECHNICAL_DESIGN',
        artifactTitle: `Diseño Técnico de ${comp.name} (${compId})`,
        artifactType: 'technical_design',
        payload: {
          componentId: compId,
          specFilePath,
          fileInventory,
          externalUiComponents,
          proposals,
        },
        tags: [`comp:${compId}`, 'architecture_design', 'technical_spec'],
      })
    } catch {
      // ignore
    }
  }

  return {
    componentsGraph: updatedComponentsGraph,
    technicalDesigns: updatedDesigns,
    technicalSpecArtifacts: {
      ...(state.technicalSpecArtifacts || {}),
      [compId]: specArtifactRef,
    },
    activeSkill: 'EnterpriseArch_Gatekeeper',
  }
}

/**
 * NODO 2.2: Gatekeeper de Arquitectura Empresarial
 * Evalúa opciones, decide trade-offs y sincroniza deuda técnica si aplica.
 */
export async function node_phase2_gatekeeper(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const compId = state.activeComponentId!
  const comp = state.componentsGraph[compId]
  trace(`[SDLCGraph] Evaluando diseño técnico de ${compId} en el Gatekeeper de Arquitectura...`)

  const proposals = state.technicalDesigns[compId] || []
  const chosenProposal = proposals[0] || generateComponentDesign(comp, state.marketArchStandard)

  const isTransition =
    comp.targetState === 'TRANSITION' ||
    comp.id.includes('adapter') ||
    comp.name.toLowerCase().includes('adapter') ||
    comp.name.toLowerCase().includes('transic')

  let debtRecord: TechnicalDebtRecord | undefined
  if (isTransition) {
    debtRecord = {
      id: `DEBT-${compId.toUpperCase()}`,
      componentId: compId,
      title: `Deuda Técnica Transicional de Convivencia: ${comp.name}`,
      description: `Fachada temporal de adaptación. Introduce acoplamiento con la interfaz del sistema legado para evitar un despliegue Big-Bang.`,
      riskLevel: 'MEDIO',
      mitigationPlan: `Desviar el 100% de las transacciones al nuevo módulo core y desmantelar ${compId} al finalizar la transición.`,
      syncedToMcp: Boolean(state.mcpServerConfig?.connected),
      createdAt: new Date().toISOString(),
    }
  }

  const compGraph = { ...state.componentsGraph }
  const decision: GatekeeperDecision = {
    componentId: compId,
    status: isTransition ? 'APPROVED_WITH_DEBT' : 'APPROVED',
    chosenApproachName: chosenProposal.approachName,
    feedback: isTransition
      ? 'Aprobado con registro formal de deuda técnica debido al estadio intermedio de transición.'
      : `Diseño conforme a los estándares de arquitectura empresarial (${state.marketArchStandard}).`,
    debtRecord,
  }

  compGraph[compId].status = 'DESIGN_APPROVED'

  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'EnterpriseArch_Gatekeeper',
  })

  const refinedScaffoldContract = buildComponentScaffoldContract({
    component: comp,
    phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
    scaffold: state.projectScaffold,
    frameworkConfig: state.frameworkConfig,
    declaredDependencies: state.declaredDependencies,
    chosenDesign: chosenProposal,
    gatekeeperDecision: decision,
    debtRecord,
  })

  const isCrossComponentRemediation = comp?.remediationScope === 'cross_component_integration'
  const existingPhase4Remedy = (state.phaseEphemeralContext as Record<string, any> | undefined)
    ?.phase4GateRemediation

  const gatekeeperAtlasMd = isCrossComponentRemediation
    ? formatE2eInterfaceAtlasMarkdown({
        digests: state.componentInterfaceDigests || {},
        dagOrder: Object.keys(state.componentsGraph || {}),
        maxTokenBudget: 2800,
      })
    : ''

  const gatekeeperAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'EnterpriseArch_Gatekeeper',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: isCrossComponentRemediation
      ? `MODO GATEKEEPER TRANSVERSAL (FASE 2): Valida que el plan de remediación multi-componente corrige todos los errores del Gate de Fase 4 sin romper los contratos de los demás componentes. NO plantees preguntas al usuario.`
      : `IMPORTANTE: Esta es una validación técnica interna del flujo de construcción; NO plantees preguntas abiertas al usuario ni solicites una respuesta humana adicional en esta fase.`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: resolvedSkill.tools.map((t) => t.function.name),
    componentId: compId,
    engramSliceMarkdown:
      gatekeeperAtlasMd || formatComponentScaffoldContractMarkdown(refinedScaffoldContract),
    ephemeralTaskPrompt: `Componente a auditar: ${comp.name} (\`${compId}\`)
Propuesta Técnica Seleccionada: ${chosenProposal.approachName}
Descripción: ${chosenProposal.description}
Estado Objetivo: ${comp.targetState === 'TRANSITION' ? 'TRANSITION' : 'DESIRED'}
¿Es componente transicional de convivencia?: ${isTransition ? 'SÍ (Generar Deuda Técnica)' : 'NO'}
${existingPhase4Remedy?.formattedEvidenceMarkdown ? `\n${existingPhase4Remedy.formattedEvidenceMarkdown}\n` : ''}
Genera el informe técnico y dictamen de pase a construcción del Gatekeeper en Markdown conciso, sin solicitar intervención del usuario.`,
  })

  const llmGatekeeper = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: `Fase 2: Dictamen Gatekeeper — ${compId} [Skill: ${resolvedSkill.skill.name}]`,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'EnterpriseArch_Gatekeeper',
    assembledContext: gatekeeperAssembled,
    systemPrompt: gatekeeperAssembled.systemPrompt,
    userPrompt: gatekeeperAssembled.userPrompt,
    tools: resolvedSkill.tools,
    defaultFallback: () => ({
      content:
        `### 📐 Fase 2: Diseño Técnico & Gatekeeper — \`${compId}\`\n\n` +
        `#### 1. Especificación de Diseño Arquitectónico\n` +
        `* **Componente:** ${comp.name} (\`${compId}\`)\n` +
        `* **Enfoque Técnico:** ${chosenProposal.approachName}\n` +
        `* **Estado Objetivo:** ${comp.targetState === 'TRANSITION' ? 'Transición (Estadio Intermedio)' : 'Deseado (To-Be)'}\n` +
        `* **Contratos de Interfaz Estándar (YAML/JSON — 0 código):**\n\`\`\`yaml\n${chosenProposal.contracts.map((c) => c.schema).join('\n\n')}\n\`\`\`\n` +
        `* **Especificación Revisable en Disco:** \`${comp.specFilePath || resolveLocalloopDocPath(`doc/fase-2-diseno-tecnico/${compId}.spec.md`, comp.projectId)}\`\n` +
        `* **Análisis de Trade-offs:** ${chosenProposal.tradeOffAnalysis}\n\n` +
        `#### 2. Dictamen del Gatekeeper de Arquitectura Empresarial\n` +
        `* **Estado:** ${isTransition ? '⚠️ **APROBADO CON REGISTRO DE DEUDA TÉCNICA**' : '✅ **APROBADO CONFORME A ESTÁNDAR**'}\n` +
        `* **Evaluación:** ${decision.feedback}\n` +
        (debtRecord
          ? `* **Deuda Técnica Documentada en Plan:**\n  - **ID:** \`${debtRecord.id}\` | **Riesgo:** \`${debtRecord.riskLevel}\`\n  - **Plan de Mitigación:** ${debtRecord.mitigationPlan}\n  - **Sincronización:** ${debtRecord.syncedToMcp ? 'Sincronizado vía MCP de Arquitectura Empresarial.' : 'Registrado en memoria episódica Engram.'}\n`
          : '* **Deuda Técnica:** 0 ítems registrados.\n') +
        `\n> 🚀 **Pase a Construcción:** Autorizado para implementación de código fuente y pruebas unitarias.`,
      thought: `Evaluando diseño técnico y registro de deuda técnica para ${comp.name}...`,
    }),
  })

  const gatekeeperMsg = {
    role: 'assistant' as const,
    content: llmGatekeeper.content,
    thought: llmGatekeeper.thought,
  }

  await emitSDLCProgress(
    state.sessionId,
    gatekeeperMsg,
    `Aprobado diseño de ${compId} en Gatekeeper`,
    '2_TECHNICAL_DESIGN_GATE',
    llmGatekeeper.tokenUsage,
    `Fase 2: Dictamen Gatekeeper (${compId})`,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '2_GATEKEEPER',
        artifactTitle: `Dictamen Gatekeeper: ${comp.name} (${compId})`,
        artifactType: 'gatekeeper_decision',
        payload: {
          componentId: compId,
          decision,
          debtRecord,
        },
        tags: [`comp:${compId}`, 'gatekeeper_audit'],
      })
    } catch {
      // ignore
    }
  }

  // Persistir en Engram el contrato de scaffolding consolidado del componente (solo enfoque elegido, purgando descartados)
  try {
    await upsertScopedEngramArtifact({
      sessionId: state.sessionId,
      scope: `component_${compId}`,
      artifactType: 'component_scaffold_contract',
      title: `Scaffolding y Contratos Aprobados (Fase 2): ${comp.name} (${compId})`,
      payload: refinedScaffoldContract,
      tags: [`comp:${compId}`, 'scaffold_constraints', 'approved_design', 'phase:2_TECHNICAL_DESIGN_GATE'],
    })
  } catch (engramErr) {
    trace(`[SDLCGraph] Aviso actualizando component_scaffold_contract en Engram: ${engramErr}`)
  }

  // Extraer hallazgos y directrices operativas del Gatekeeper como Lecciones Aprendidas (LearnedGuardrails)
  // para que el resto de Diseños Técnicos y la Construcción (Fase 3) se alineen automáticamente.
  const gatekeeperGuardrails = await extractAndPersistGatekeeperGuardrails({
    sessionId: state.sessionId,
    componentId: compId,
    gatekeeperMarkdown: llmGatekeeper.content,
    feedback: decision.feedback,
    debtMitigationPlan: debtRecord?.mitigationPlan,
  }).catch(() => [])

  return {
    componentsGraph: compGraph,
    gatekeeperDecisions: { ...state.gatekeeperDecisions, [compId]: decision },
    technicalDebtList: debtRecord ? [...state.technicalDebtList, debtRecord] : state.technicalDebtList,
    ...(gatekeeperGuardrails.length > 0 ? { learnedGuardrails: gatekeeperGuardrails } : {}),
    activeSkill: isCrossComponentRemediation ? 'Component_Implementer' : 'ComponentTechnical_Designer',
    currentPhase: isCrossComponentRemediation ? '3_COMPONENT_CONSTRUCTION' : '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext:
      isCrossComponentRemediation && existingPhase4Remedy
        ? {
            phase4GateRemediation: {
              ...existingPhase4Remedy,
              approvedRemediationPlan: chosenProposal.description,
            },
          }
        : {},
    messages: [...state.messages, gatekeeperMsg],
  }
}