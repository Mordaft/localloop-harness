import { trace } from '../../../diagnostics'
import {
  getLatestScopedEngramArtifact,
  saveSdlcPhaseArtifact,
  upsertScopedEngramArtifact,
} from '../../../memory/engram-memory'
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
  PendingPhase2GatekeeperHitl,
  Phase2GatekeeperConflictItem,
  Phase2GatekeeperHitlResponse,
  SDLCStateType,
  TechnicalDebtRecord,
  TechnicalDesignProposal,
  TechnicalSpecArtifactRef,
} from '../../sdlc-state'
import { streamLlmPhase } from '../execution/llm-phase-streamer'
import { emitSDLCProgress } from '../execution/progress-emitter'
import { generateComponentDesign } from '../codegen/component-design'
import { generateComponentCode } from '../codegen/component-codegen'
import { extractComponentInterfaceDigest } from '../../context/interface-digest-extractor'
import {
  ComponentSubagentPool,
  getSubAgentToolSpecs,
  hasSubagentRunnerOverride,
  type SubagentFileTaskInput,
} from '../execution/subagent-file-worker'
import { resolveLocalloopDocPath } from '../guardrails'
import { hasExplicitFileExtension, isTestFilePath, resolveComponentProjectContext, scopePathToProjectRoot } from '../project-paths'
import { writeWorkspaceFileDirect } from '../../../fs/workspace-fs'
import { extractAndPersistGatekeeperGuardrails } from '../../context/error-learning'

import {
  PHASE2_HITL_ACCEPT_DEBT_MARKER,
  PHASE2_HITL_INSTRUCTIONS_MARKER,
  formatPhase2GatekeeperHitlSubmission,
} from '../hitl-markers'
export {
  PHASE2_HITL_ACCEPT_DEBT_MARKER,
  PHASE2_HITL_INSTRUCTIONS_MARKER,
  formatPhase2GatekeeperHitlSubmission,
}

export const MAX_PHASE2_GATEKEEPER_AUTO_RETRIES = 2

export interface Phase2GatekeeperFeedbackContext {
  componentId: string
  attempt: number
  fromHumanHitl?: boolean
  summary: string
  conflicts: Phase2GatekeeperConflictItem[]
  humanInstructions?: Array<{
    conflictId: string
    point: string
    instruction: string
  }>
  generalNotes?: string
}

/**
 * Parsea la respuesta humana (desde el widget HITL o el chat libre) para `node_phase2_gatekeeper_hitl`.
 */
export function parsePhase2GatekeeperHitlUserResponse(
  rawText: string,
  pendingHitl: PendingPhase2GatekeeperHitl,
): Phase2GatekeeperHitlResponse | null {
  const text = (rawText || '').trim()
  if (!text) return null
  const nowIso = new Date().toISOString()

  if (text.includes(PHASE2_HITL_ACCEPT_DEBT_MARKER)) {
    const notesMatch = text.match(/Notas adicionales:\s*([\s\S]+)$/i)
    return {
      decision: 'accept_with_debt',
      generalNotes: notesMatch?.[1]?.trim(),
      submittedAt: nowIso,
    }
  }

  if (text.includes(PHASE2_HITL_INSTRUCTIONS_MARKER)) {
    const instructionsByConflict: Array<{ conflictId: string; point: string; instruction: string }> = []
    const lineRegex = /^\s*-\s*\[([^\]]+)\]\s*(?:\(([^)]*)\))?\s*:\s*(.+)$/gm
    let match: RegExpExecArray | null
    while ((match = lineRegex.exec(text)) !== null) {
      const conflictId = match[1].trim()
      const matchedConflict = pendingHitl.conflicts.find((c) => c.id === conflictId)
      instructionsByConflict.push({
        conflictId,
        point: matchedConflict?.point || match[2]?.trim() || conflictId,
        instruction: match[3].trim(),
      })
    }
    const notesMatch = text.match(/Notas adicionales:\s*([\s\S]+)$/i)
    return {
      decision: 'provide_instructions',
      instructionsByConflict,
      generalNotes: notesMatch?.[1]?.trim(),
      submittedAt: nowIso,
    }
  }

  // Fallback para respuesta en lenguaje natural desde el chat
  const lower = text.toLowerCase()
  const isAcceptDebt =
    /\b(deuda\s*t[eé]cnica|aceptar\s+con\s+deuda|aceptar\s+deuda|anotar\s+deuda|accept[_\s]+with[_\s]+debt|apruebo\s+con\s+deuda)\b/i.test(
      lower,
    )
  if (isAcceptDebt) {
    return {
      decision: 'accept_with_debt',
      generalNotes: text,
      submittedAt: nowIso,
    }
  }

  // Si el usuario escribe instrucciones concretas directamente, tratarlo como camino 2
  if (text.length >= 6) {
    const fallbackConflicts =
      pendingHitl.conflicts.length > 0
        ? pendingHitl.conflicts
        : [{ id: 'CONFLICT-1', point: pendingHitl.summary, expectedImpact: 'Impacto en integración/desarrollo' }]
    return {
      decision: 'provide_instructions',
      instructionsByConflict: fallbackConflicts.map((c) => ({
        conflictId: c.id,
        point: c.point,
        instruction: text,
      })),
      generalNotes: text,
      submittedAt: nowIso,
    }
  }

  return null
}

function normalizeGatekeeperConflicts(
  rawConflicts: Array<{ point?: unknown; expectedImpact?: unknown }> | undefined,
  rawReasons: unknown[] | undefined,
): Phase2GatekeeperConflictItem[] {
  const items: Phase2GatekeeperConflictItem[] = []
  if (Array.isArray(rawConflicts)) {
    rawConflicts.forEach((c, idx) => {
      const point = String(c?.point || '').trim()
      if (!point) return
      const expectedImpact =
        String(c?.expectedImpact || '').trim() ||
        'Riesgo de desalineación arquitectónica o errores de integración en Fase 3.'
      items.push({
        id: `CONFLICT-${idx + 1}`,
        point,
        expectedImpact,
      })
    })
  }
  if (items.length === 0 && Array.isArray(rawReasons)) {
    rawReasons.forEach((r, idx) => {
      const point = String(r || '').trim()
      if (!point) return
      items.push({
        id: `CONFLICT-${idx + 1}`,
        point,
        expectedImpact: 'Riesgo de incumplimiento funcional o desajuste en contratos con dependencias durante Fase 3.',
      })
    })
  }
  return items
}

function evaluateGatekeeperVerdict(params: {
  toolCalls: Array<{ name: string; args: Record<string, unknown> }>
  content: string
  usedFallback?: boolean
}): {
  rejected: boolean
  rationale?: string
  conflicts: Phase2GatekeeperConflictItem[]
} {
  const rejectCall = params.toolCalls.find((tc) => tc.name === 'reject_with_redesign')
  if (rejectCall) {
    const conflicts = normalizeGatekeeperConflicts(
      rejectCall.args.conflicts as Array<{ point?: unknown; expectedImpact?: unknown }> | undefined,
      rejectCall.args.rejectionReasons as unknown[] | undefined,
    )
    return {
      rejected: true,
      conflicts:
        conflicts.length > 0
          ? conflicts
          : [
              {
                id: 'CONFLICT-1',
                point: 'El diseño de Fase 2.1 requiere ajustes para alinearse con la arquitectura de solución y dependencias.',
                expectedImpact: 'Riesgo de retrabajo o fallos de integración en Fase 3.',
              },
            ],
    }
  }

  const approveCall = params.toolCalls.find((tc) => tc.name === 'approve_design')
  if (approveCall) {
    return {
      rejected: false,
      rationale: String(approveCall.args.rationale || '').trim() || undefined,
      conflicts: [],
    }
  }

  if (params.usedFallback) {
    return { rejected: false, conflicts: [] }
  }

  // Respaldo si el modelo respondió en texto sin invocar tool
  const verdictLine = params.content.match(/veredicto[^:\n]*:\s*([^\n]+)/i)?.[1] || ''
  const explicitReject =
    /\b(RECHAZADO|REJECTED_NEEDS_REDESIGN|NO\s+CUMPLE|REQUIERE\s+AJUSTE)\b/i.test(verdictLine) ||
    (/^\s*#{1,4}.*(RECHAZADO|NO\s+CUMPLE)/im.test(params.content) &&
      !/\bAPROBADO\b/i.test(verdictLine))

  if (explicitReject) {
    const bulletLines = params.content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^[-*]\s+/.test(l) && !/veredicto|estado|componente/i.test(l))
      .map((l) => l.replace(/^[-*]\s+/, '').trim())
      .filter((l) => l.length > 8)
      .slice(0, 6)
    const conflicts = normalizeGatekeeperConflicts(
      undefined,
      bulletLines.length > 0
        ? bulletLines
        : ['Incumplimiento detectado por el Gatekeeper en la validación de Fase 2.2.'],
    )
    return { rejected: true, conflicts }
  }

  return { rejected: false, conflicts: [] }
}

function formatDependencyPhase2ContextMarkdown(
  state: SDLCStateType,
  dependsOn: string[],
): string {
  if (!dependsOn || dependsOn.length === 0) return ''
  const blocks: string[] = []
  for (const depId of dependsOn) {
    const depComp = state.componentsGraph?.[depId]
    const depSpec = state.technicalSpecArtifacts?.[depId]
    const depDesign = state.technicalDesigns?.[depId]?.[0]
    if (!depComp && !depSpec && !depDesign) continue

    const parts: string[] = [
      `- Dependencia \`${depId}\`${depComp ? ` (${depComp.name}) [${depComp.status}]` : ''}:`,
    ]
    if (depDesign?.approachName) {
      parts.push(`  * Enfoque: ${depDesign.approachName}`)
    }
    if (depSpec?.fileInventory?.length) {
      parts.push(
        `  * Ficheros declarados: ${depSpec.fileInventory.map((f) => `\`${f.path}\` (${f.classesOrSymbols.join(', ')})`).join('; ')}`,
      )
    }
    if (depDesign?.contracts?.length) {
      parts.push(`  * Contratos: ${depDesign.contracts.map((c) => c.name).join(', ')}`)
    }
    if (depSpec?.specMarkdown) {
      parts.push(`  * Resumen especificación Fase 2.1:\n${depSpec.specMarkdown.slice(0, 900)}`)
    }
    blocks.push(parts.join('\n'))
  }
  if (blocks.length === 0) return ''
  return `[DISEÑOS TÉCNICOS DE DEPENDENCIAS (FASE 2)]\n${blocks.join('\n\n')}`
}

/**
 * NODO FASE 2: Implementación de Componente (Diseño Técnico + Sub-Agentes Asíncronos)
 * Unifica las antiguas Fases 2 y 3 por componente:
 * - El modelo principal (`primary`) define el diseño técnico (.spec.md) e invoca sin límite
 *   la tool asíncrona `sub_agent` por cada fichero necesario (código + test).
 * - Sincroniza mediante `sub_agent_working(id_componente)` (bloqueante con timeout de 30s)
 *   y verifica que todos los ficheros del diseño se han implementado antes de cerrar.
 * - Extrae determinísticamente el `ComponentInterfaceDigest` para los componentes dependientes del DAG.
 */
export async function node_phase2_implement_component(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const compId = state.activeComponentId!
  const comp = state.componentsGraph[compId]
  const ephemeral = (state.phaseEphemeralContext as Record<string, any> | undefined) || {}

  trace(`[SDLCGraph] Fase 2 (Implementación): Diseñando e implementando ${compId} vía sub-agentes...`)

  const isCrossComponentRemediation = comp?.remediationScope === 'cross_component_integration'
  const phase5Plan = state.phase5RemediationPlan
  const phase5RemediationTask = phase5Plan?.componentTasks?.[compId]
  const isPhase5Remediation = Boolean(phase5RemediationTask)
  const useSurgicalFixMode =
    isCrossComponentRemediation || Boolean(phase5RemediationTask?.preferFixMode)
  const phase4GateRemedy = ephemeral.phase4GateRemediation as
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
  const projectCtx = resolveComponentProjectContext(comp, state)
  const ownerProject = projectCtx.ownerProject
  const scopedProjectRoot = projectCtx.projectRootDir
  const baseDir = projectCtx.sourceDir
  const testDir = projectCtx.testDir
  const rawExt = state.projectScaffold?.fileExtension || 'ts'
  const ext = rawExt.startsWith('.') ? rawExt : `.${rawExt}`
  const primaryPath =
    comp.targetPath && hasExplicitFileExtension(comp.targetPath)
      ? comp.targetPath
      : `${baseDir}/${compId}${ext}`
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
      responsibility: `Suite de pruebas unitarias obligatorias para ${comp.name} (objetivo cobertura >85% por fichero, suelo duro 75%).`,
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
    scopedProjectRoot || comp.projectRootDir || ownerProject?.rootDir || comp.projectId,
  )
  const depsSequenceLines =
    (comp.dependsOn || []).length > 0
      ? comp.dependsOn
          .map((d) => `  ${compId}->>${d}: Invocar interfaz interna/externa\n  ${d}-->>${compId}: Resultado tipado`)
          .join('\n')
      : `  Actor->>${compId}: Solicitud de caso de uso\n  ${compId}-->>Actor: Respuesta validada`

  const buildFallbackSpecMarkdown = (proposal: TechnicalDesignProposal): string =>
    `### 📐 Fase 2.1: Diseño Técnico${isUiComp ? ' y Diseño Externo (UI)' : ''} — \`${compId}\`\n\n` +
    `- **Componente:** ${comp.name} (\`${compId}\`)\n` +
    `- **Proyecto:** \`${comp.projectId || 'default'}\`\n` +
    `- **Estándar Arquitectónico:** \`${state.marketArchStandard}\`\n` +
    `- **Enfoque de Diseño:** ${proposal.approachName || 'Diseño Modular'}\n` +
    `- **Dependencias Fin-Inicio:** ${comp.dependsOn.length > 0 ? comp.dependsOn.map((d) => `\`${d}\``).join(', ') : 'Ninguna (Raíz)'}\n` +
    `- **Especificación Revisable en Disco:** \`${specFilePath}\`\n\n` +
    `#### 1. Descripción y Alcance Funcional\n${proposal.description || comp.description}\n\n` +
    `#### 2. Inventario Cerrado de Carpetas, Ficheros y Símbolos a Implementar\n` +
    `| Fichero | Carpeta / Módulo | Rol / Capa | Símbolos / Clases | Funcionalidad a Codificar |\n` +
    `| :--- | :--- | :--- | :--- | :--- |\n` +
    fileInventory
      .map(
        (fi) =>
          `| \`${fi.path}\` | \`${fi.moduleOrPackage || '-'}\` | \`${fi.dddLayer || 'core'}\` | ${fi.classesOrSymbols.map((s) => `\`${s}\``).join(', ')} | ${fi.responsibility} |`,
      )
      .join('\n') +
    `\n\n#### 3. Contratos e Interfaces Estándar (YAML / JSON — 0 Código Fuente)\n` +
    `\`\`\`yaml\n${(proposal.contracts || []).map((c) => c.schema).join('\n---\n')}\n\`\`\`\n\n` +
    `#### 4. Diagrama de Secuencia y Relaciones de Componentes\n` +
    `\`\`\`mermaid\nsequenceDiagram\n  participant Actor\n  participant ${compId}\n${depsSequenceLines}\n\`\`\`\n` +
    (externalUiComponents
      ? `\n#### 5. Diseño Externo (Catálogo de Componentes Visuales UI)\n` +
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

  // Construir contexto enriquecido y ejecutar siempre Fase 2.1 con el LLM (con fallback determinista si no hay LLM en vivo)
  const designDoc = state.designDocument || state.phase0Data?.step1?.designDocument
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
      projects: state.projects,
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

  const depPhase2ContextMd = formatDependencyPhase2ContextMarkdown(state, comp.dependsOn || [])
  const fullSystemAtlasMd = isCrossComponentRemediation
    ? formatE2eInterfaceAtlasMarkdown({
        digests: state.componentInterfaceDigests || {},
        dagOrder: Object.keys(state.componentsGraph || {}),
        maxTokenBudget: 3200,
      })
    : ''

  const projectScopeInstruction = scopedProjectRoot
    ? ` VISIBILIDAD ACOTADA AL PROYECTO: este componente pertenece exclusivamente al proyecto "${ownerProject?.name || comp.projectId || scopedProjectRoot}" ubicado en \`${scopedProjectRoot}/\`. Todas las rutas de ficheros de código fuente (\`${baseDir}/\`) y de pruebas unitarias (\`${testDir}/\`) que diseñes DEBEN quedar acotadas dentro de \`${scopedProjectRoot}/\` e incluir explícitamente la extensión adecuada para cada fichero según su tecnología/rol, sin mezclar desarrollos de otros proyectos.`
    : ''

  const engramSliceParts = [
    isCrossComponentRemediation
      ? fullSystemAtlasMd || formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests)
      : formatComponentScaffoldContractMarkdown(scaffoldContract, depDigests),
    depPhase2ContextMd,
  ].filter(Boolean)

  const codingRulesMap = state.projectCodingRules || {}
  const ownerCodingRules =
    (ownerProject?.projectId ? codingRulesMap[ownerProject.projectId] : undefined) ||
    (comp.projectId ? codingRulesMap[comp.projectId] : undefined) ||
    ownerProject?.codingRules ||
    Object.values(codingRulesMap)[0]

  const subagentToolSpecs = getSubAgentToolSpecs()
  const phase2Tools = [...resolvedSkill.tools]
  for (const spec of subagentToolSpecs) {
    if (!phase2Tools.some((t) => t.function.name === spec.function.name)) {
      phase2Tools.push(spec)
    }
  }

  const phase2DesignAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'ComponentTechnical_Designer',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: isCrossComponentRemediation
      ? `MODO REMEDIACIÓN TRANSVERSAL (FASE 2): Analiza los errores detectados y despacha \`sub_agent\` (\`mode: "fix"\`) sobre cada archivo implicado, esperando con \`sub_agent_working\` hasta \`pending === 0\`. NO pegues código fuente en la conversación.`
      : isPhase5Remediation
        ? `MODO REMEDIACIÓN PLANIFICADA DESDE FASE 5 (FASE 2 — QUIRÚRGICO):
1. Este componente fue replanificado desde Fase 5 (Ciclo #${phase5Plan?.cycleNumber ?? 1}) para corregir defectos concretos preservando todos los contratos existentes y los símbolos consumidos por otros componentes.
2. INVOCACIÓN OBLIGATORIA DE \`sub_agent\` (\`mode: "${phase5RemediationTask!.preferFixMode ? 'fix' : 'create'}"\`): invoca \`sub_agent\` por CADA fichero objetivo listado abajo (\`${phase5RemediationTask!.targetFiles.join('`, `') || primaryPath}\`), pasando \`id_componente: "${compId}"\`, \`errores_a_corregir\` e \`instrucciones_reparacion\` exactas.
3. SINCRONIZACIÓN OBLIGATORIA: llama a \`sub_agent_working({ id_componente: "${compId}" })\` hasta \`pending === 0\`.
4. NO borres símbolos exportados ni casos de prueba existentes y NO pegues código fuente en la conversación.${projectScopeInstruction}`
        : `IMPORTANTE — FASE 2 IMPLEMENTACIÓN (DISEÑO + CONSTRUCCIÓN VÍA SUB-AGENTES):
1. El usuario YA aprobó el alcance y el DAG en Fase 1. Esta fase es autónoma: define la especificación técnica del componente SIN hacer preguntas al usuario y SIN pegar código fuente en la conversación.
2. INVOCACIÓN OBLIGATORIA DE \`sub_agent\`: por CADA fichero que identifiques como necesario en el diseño (código fuente y pruebas unitarias), DEBES invocar la herramienta asíncrona \`sub_agent\` (\`mode: "create"\`). Puedes emitir múltiples llamadas en paralelo en el mismo turno indicando \`id_componente: "${compId}"\`, \`ruta_codigo\`, \`ruta_test\`, \`depends_on_files\` (todos los ficheros internos de los que importa), \`importaciones\` (relativas a \`ruta_codigo\`), \`interfaces_exportadas\`, \`metodos_publicos\`, \`responsabilidad_e_invariantes\` y \`casos_prueba_clave\`. El harness inyecta automáticamente las reglas de lenguaje de Fase 1.5 ([S5]) y las lecciones aprendidas.
3. SINCRONIZACIÓN OBLIGATORIA CON \`sub_agent_working\`: una vez lanzadas todas las invocaciones de \`sub_agent\`, DEBES llamar a \`sub_agent_working({ id_componente: "${compId}" })\`. Si vence el timeout (30s) y devuelve \`pending > 0\`, vuelve a llamarla hasta que \`pending === 0\`.
4. CIERRE EFICIENTE SIN AUDITORÍA MANUAL FICHERO A FICHERO: cuando \`sub_agent_working\` devuelva \`pending === 0\` y \`failedCount === 0\` con todos los ficheros del diseño creados, NO leas de vuelta los ficheros generados con \`fs_read_file\` para revisarlos línea a línea (la compilación real \`tsc\` y \`vitest\` se ejecutan automáticamente en Fase 3). Reinvoca \`sub_agent\` únicamente si algún job reportó \`failed\` o falta algún fichero del diseño; en caso contrario, cierra inmediatamente la fase redactando la especificación técnica final.${projectScopeInstruction}`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: phase2Tools.map((t) => t.function.name),
    componentId: compId,
    engramSliceMarkdown: engramSliceParts.join('\n\n'),
    ephemeralTaskPrompt: isCrossComponentRemediation
      ? `Iteración transversal de remediación: ${comp.name} (\`${compId}\`)
Objetivo: ${comp.description}
${phase4GateRemedy?.formattedEvidenceMarkdown ? `\n${phase4GateRemedy.formattedEvidenceMarkdown}\n` : ''}
Identifica cada fichero con error e invoca \`sub_agent\` (\`mode: "fix"\`) para corregirlos, sincronizando con \`sub_agent_working\` hasta \`pending === 0\`.`
      : isPhase5Remediation
        ? `Remediación planificada desde Fase 5 para componente: ${comp.name} (\`${compId}\`)
Motivo global del plan: ${phase5Plan?.reason || 'Múltiples defectos detectados en Fase 5'}
Ficheros objetivo a corregir: ${phase5RemediationTask!.targetFiles.length > 0 ? phase5RemediationTask!.targetFiles.join(', ') : primaryPath}

${phase5RemediationTask!.remediationInstructions}

Invoca obligatoriamente \`sub_agent\` (\`mode: "${phase5RemediationTask!.preferFixMode ? 'fix' : 'create'}"\`) sobre cada fichero objetivo y sincroniza con \`sub_agent_working({ id_componente: "${compId}" })\` hasta \`pending === 0\`.`
        : `Componente objetivo: ${comp.name} (\`${compId}\`)
Descripción: ${comp.description}
Dependencias Fin-Inicio: ${comp.dependsOn.length > 0 ? comp.dependsOn.join(', ') : 'Ninguna (Raíz)'}
Directorio de código base: \`${baseDir}\` | Directorio de tests base: \`${testDir}\`
Ruta canónica de persistencia de esta especificación en disco: \`${specFilePath}\`

Pasos obligatorios:
1. Redacta el Diseño Técnico${isUiComp ? ' y Diseño Externo (UI)' : ''} del componente (alcance, inventario cerrado de ficheros, contratos e invariantes; sin bloques de código ejecutable en la conversación).
2. Invoca obligatoriamente \`sub_agent\` por CADA fichero del diseño (código + pruebas unitarias) sin límite de llamadas.
3. Llama a \`sub_agent_working({ id_componente: "${compId}" })\` hasta obtener \`pending === 0\` y verifica que todos los ficheros del diseño están implementados.`,
  })

  const designPhaseLabel = isCrossComponentRemediation
    ? `Fase 2: Implementación Transversal (${compId})`
    : isPhase5Remediation
      ? `Fase 2: Remediación Planificada (${compId})`
      : `Fase 2: Implementación (${compId})`

  const llmDesign = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: designPhaseLabel,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'ComponentTechnical_Designer',
    modelProfile: 'primary',
    projectRootDir: scopedProjectRoot || undefined,
    projectId: ownerProject?.projectId || comp.projectId,
    images:
      isUiComp && designDoc?.dataUrl
        ? [{ dataUrl: designDoc.dataUrl, mimeType: designDoc.mimeType }]
        : undefined,
    assembledContext: phase2DesignAssembled,
    systemPrompt: phase2DesignAssembled.systemPrompt,
    userPrompt: phase2DesignAssembled.userPrompt,
    tools: phase2Tools,
    maxToolIterations: 8,
    unlimitedSubagentIterations: true,
    requireSubagentExecution: true,
    subagentEnrichment: {
      sessionId: state.sessionId,
      defaultComponentId: compId,
      projectRootDir: scopedProjectRoot || undefined,
      sourceDir: baseDir || undefined,
      testDir: testDir || undefined,
      knownProjectRoots: (state.projects || []).map((p) => p.rootDir).filter(Boolean),
      projectId: ownerProject?.projectId || comp.projectId,
      codingRules: ownerCodingRules,
      learnedGuardrails: state.learnedGuardrails,
      persistedFileTaskSpecs: state.fileTaskSpecsByPath,
      projectFiles: Object.values(state.componentsGraph || {}).flatMap((c) => c.files || []),
      defaultMode: useSurgicalFixMode ? 'fix' : 'create',
    },
    defaultFallback: () => ({
      content: buildFallbackSpecMarkdown(proposals[0]),
      thought: `Diseñando e implementando ${comp.name} en Fase 2...`,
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
  } else if (!llmDesign.usedFallback && llmDesign.content.trim().length > 20) {
    proposals = [
      {
        ...proposals[0],
        description: llmDesign.content.trim().slice(0, 2600),
      },
    ]
  }

  // Recolectar ficheros generados por los sub-agentes (o fallback determinista offline para tests)
  let implementedFiles = [...(llmDesign.subagentFiles || [])]
  const summaryLines = [...(llmDesign.subagentSummaryLines || [])]

  // Garantía anti-bucle en Remediación Planificada desde Fase 5:
  // si el LLM de Fase 2 no invocó `sub_agent` sobre alguno de los ficheros objetivo del plan,
  // los despachamos determinísticamente vía `ComponentSubagentPool` (mode: 'fix') para garantizar la modificación.
  if (
    isPhase5Remediation &&
    phase5RemediationTask &&
    phase5RemediationTask.targetFiles.length > 0 &&
    (!llmDesign.usedFallback || hasSubagentRunnerOverride())
  ) {
    const alreadyFixedLower = new Set(
      implementedFiles.map((f) => f.path.replace(/\\/g, '/').toLowerCase()),
    )
    const missedTargets = phase5RemediationTask.targetFiles.filter(
      (fp) => !alreadyFixedLower.has(fp.replace(/\\/g, '/').toLowerCase()),
    )
    if (missedTargets.length > 0) {
      trace(
        `[SDLCGraph] Fase 2 remediación planificada (${compId}): ejecutando sub-agentes deterministas para ${missedTargets.length} fichero(s) pendientes (${missedTargets.join(', ')})...`,
      )
      const fallbackPool = new ComponentSubagentPool({
        sessionId: state.sessionId,
        defaultComponentId: compId,
        projectRootDir: scopedProjectRoot || undefined,
        sourceDir: baseDir || undefined,
        testDir: testDir || undefined,
        knownProjectRoots: (state.projects || []).map((p) => p.rootDir).filter(Boolean),
        projectId: ownerProject?.projectId || comp.projectId,
        codingRules: ownerCodingRules,
        learnedGuardrails: state.learnedGuardrails,
        persistedFileTaskSpecs: state.fileTaskSpecsByPath,
        projectFiles: Object.values(state.componentsGraph || {}).flatMap((c) => c.files || []),
        defaultMode: phase5RemediationTask.preferFixMode ? 'fix' : 'create',
      })
      for (const targetFile of missedTargets) {
        const isTest = isTestFilePath(targetFile, testDir)
        const fileDefects = phase5Plan?.fileDefectsByPath?.[targetFile] || []
        const taskInput: SubagentFileTaskInput = {
          id_componente: compId,
          mode: phase5RemediationTask.preferFixMode ? 'fix' : 'create',
          ...(isTest ? { ruta_test: targetFile } : { ruta_codigo: targetFile }),
          errores_a_corregir:
            fileDefects.length > 0 ? fileDefects.join('\n') : phase5RemediationTask.defectsSummary,
          instrucciones_reparacion: phase5RemediationTask.remediationInstructions,
        }
        fallbackPool.enqueue(taskInput)
      }
      const drainedFallback = await fallbackPool.drainAndCollectFiles(compId)
      for (const rf of drainedFallback.files) {
        const idx = implementedFiles.findIndex(
          (f) => f.path.replace(/\\/g, '/').toLowerCase() === rf.path.replace(/\\/g, '/').toLowerCase(),
        )
        if (idx >= 0) implementedFiles[idx] = rf
        else implementedFiles.push(rf)
      }
      for (const line of drainedFallback.summaryLines) {
        if (!summaryLines.includes(line)) summaryLines.push(line)
      }
    }
  }

  if (implementedFiles.length === 0 && llmDesign.usedFallback) {
    const defaultGen = generateComponentCode(comp, {
      frameworkConfig: state.frameworkConfig,
      projectScaffold: state.projectScaffold,
      marketArchStandard: state.marketArchStandard,
      contracts: proposals[0]?.contracts,
      targetPath: scopePathToProjectRoot(primaryPath, scopedProjectRoot),
      projectRootDir: scopedProjectRoot,
      testDir,
    })
    const fallbackFiles =
      defaultGen.files && defaultGen.files.length > 0
        ? defaultGen.files.map((f) => ({
            ...f,
            path: scopePathToProjectRoot(f.path, scopedProjectRoot),
          }))
        : [
            {
              path: scopePathToProjectRoot(primaryPath, scopedProjectRoot),
              content: defaultGen.code,
              description: comp.name,
            },
          ]
    for (const ff of fallbackFiles) {
      try {
        await writeWorkspaceFileDirect(ff.path, ff.content)
      } catch (wErr) {
        trace(`[SDLCGraph] Aviso guardando archivo fallback de Fase 2 (${ff.path}): ${wErr}`)
      }
    }
    implementedFiles = fallbackFiles
    if (fallbackFiles.length === 1) {
      summaryLines.push(`Sub-agent tool ha generado el fichero ${fallbackFiles[0].path}`)
    } else if (fallbackFiles.length > 1) {
      const last = fallbackFiles[fallbackFiles.length - 1].path
      const rest = fallbackFiles.slice(0, -1).map((f) => f.path).join(', ')
      summaryLines.push(`Sub-agent tool ha generado los ficheros ${rest} y ${last}`)
    }
  }

  const baseSpecMarkdown =
    !llmDesign.usedFallback && llmDesign.content.trim().length > 40
      ? llmDesign.content.trim()
      : buildFallbackSpecMarkdown(proposals[0])

  const subagentSummarySection =
    summaryLines.length > 0
      ? `\n\n---\n### 🤖 Resultado de Implementación (Sub-Agentes)\n${summaryLines.map((l) => `- ${l}`).join('\n')}`
      : ''

  const finalSpecMarkdown = `${baseSpecMarkdown}${subagentSummarySection}`
  const updatedDesigns = { ...state.technicalDesigns, [compId]: proposals }

  try {
    await writeWorkspaceFileDirect(specFilePath, baseSpecMarkdown)
  } catch (specWriteErr) {
    trace(`[SDLCGraph] Aviso guardando especificación técnica revisable (${specFilePath}): ${specWriteErr}`)
  }

  const primaryImplFile =
    implementedFiles.find((f) => !isTestFilePath(f.path, testDir)) || implementedFiles[0]

  const finalFileInventory: FileImplementationSpec[] =
    implementedFiles.length > 0
      ? implementedFiles.map((f) => ({
          path: f.path,
          projectId: comp.projectId,
          moduleOrPackage: isTestFilePath(f.path, testDir) ? testDir : baseDir,
          classesOrSymbols: [],
          responsibility: f.description || comp.description,
          dddLayer: isTestFilePath(f.path, testDir) ? 'test' : isUiComp ? 'presentation' : 'domain',
          internalDependencies: comp.dependsOn || [],
        }))
      : fileInventory

  const specArtifactRef: TechnicalSpecArtifactRef = {
    componentId: compId,
    projectId: comp.projectId,
    specFilePath,
    specMarkdown: baseSpecMarkdown,
    fileInventory: finalFileInventory,
    externalUiComponents,
    updatedAt: new Date().toISOString(),
  }

  // En modo remediación quirúrgica, fusionar los ficheros reparados con los ficheros existentes del componente
  // para nunca perder ficheros sanos del mismo componente que no requerían modificación.
  const mergedComponentFiles = (() => {
    if (!useSurgicalFixMode || !comp.files || comp.files.length === 0) {
      return implementedFiles.length > 0 ? implementedFiles : comp.files
    }
    const merged = comp.files.map((f) => ({ ...f }))
    for (const rf of implementedFiles) {
      const idx = merged.findIndex(
        (existing) => existing.path.replace(/\\/g, '/').toLowerCase() === rf.path.replace(/\\/g, '/').toLowerCase(),
      )
      if (idx >= 0) merged[idx] = rf
      else merged.push(rf)
    }
    return merged
  })()

  const componentImplementedOk = llmDesign.usedFallback || implementedFiles.length > 0
  const updatedCompNode = {
    ...comp,
    status: (componentImplementedOk ? 'VERIFIED' : 'FAILED') as 'VERIFIED' | 'FAILED',
    specFilePath,
    fileInventory: finalFileInventory,
    targetPath: primaryImplFile?.path || comp.targetPath || primaryPath,
    targetPaths:
      mergedComponentFiles && mergedComponentFiles.length > 0
        ? Array.from(new Set(mergedComponentFiles.map((f) => f.path)))
        : comp.targetPaths,
    files: mergedComponentFiles,
  }

  // Actualizar el plan de remediación de Fase 5 eliminando el componente ya procesado y sus ficheros reparados
  let nextPhase5RemediationPlan = state.phase5RemediationPlan ?? null
  if (isPhase5Remediation && phase5Plan) {
    const remainingTasks = { ...(phase5Plan.componentTasks || {}) }
    delete remainingTasks[compId]
    const repairedPathsLower = new Set(
      implementedFiles.map((f) => f.path.replace(/\\/g, '/').toLowerCase()),
    )
    const remainingFileDefects: Record<string, string[]> = {}
    for (const [fp, errs] of Object.entries(phase5Plan.fileDefectsByPath || {})) {
      if (!repairedPathsLower.has(fp.replace(/\\/g, '/').toLowerCase())) {
        remainingFileDefects[fp] = errs
      }
    }
    const hasRemainingTasks = Object.keys(remainingTasks).length > 0
    const hasRemainingFiles = Object.keys(remainingFileDefects).length > 0
    nextPhase5RemediationPlan =
      hasRemainingTasks || hasRemainingFiles
        ? {
            ...phase5Plan,
            componentTasks: remainingTasks,
            affectedComponentIds: phase5Plan.affectedComponentIds.filter((id) => id !== compId),
            affectedFilePaths: Object.keys(remainingFileDefects),
            fileDefectsByPath: hasRemainingFiles ? remainingFileDefects : undefined,
          }
        : null
  }

  const updatedComponentsGraph = {
    ...state.componentsGraph,
    [compId]: updatedCompNode,
  }

  // Extraer determinísticamente (0 LLM) el Digest de Interfaces reales para los siguientes componentes del DAG
  const componentDigest = extractComponentInterfaceDigest({
    component: updatedCompNode,
    approvedDesign: proposals[0],
  })
  try {
    await upsertScopedEngramArtifact({
      sessionId: state.sessionId,
      scope: `component_${compId}`,
      artifactType: 'component_interface_digest',
      title: `Digest de Interfaces Implementadas: ${comp.name} (${compId})`,
      payload: componentDigest,
      tags: [`comp:${compId}`, 'interface_digest', 'implemented'],
    })
  } catch (digestErr) {
    trace(`[SDLCGraph] Aviso guardando component_interface_digest en Fase 2: ${digestErr}`)
  }

  const designMsg = {
    role: 'assistant' as const,
    content: finalSpecMarkdown,
    thought: llmDesign.thought,
  }

  await emitSDLCProgress(
    state.sessionId,
    designMsg,
    `Implementación de ${compId} completada en Fase 2 (${implementedFiles.length} fichero(s))`,
    '2_TECHNICAL_DESIGN_GATE',
    llmDesign.tokenUsage,
    designPhaseLabel,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '2_COMPONENT_IMPLEMENTATION',
        artifactTitle: `Implementación de ${comp.name} (${compId})`,
        artifactType: 'technical_design',
        payload: {
          componentId: compId,
          specFilePath,
          fileInventory: finalFileInventory,
          implementedPaths: implementedFiles.map((f) => f.path),
          externalUiComponents,
          proposals,
        },
        tags: [`comp:${compId}`, 'architecture_design', 'implementation'],
      })
    } catch {
      // ignore
    }
  }

  const nextEphemeral: Record<string, unknown> = {}
  if (ephemeral.phase4GateRemediation) {
    nextEphemeral.phase4GateRemediation = ephemeral.phase4GateRemediation
  }

  return {
    componentsGraph: updatedComponentsGraph,
    technicalDesigns: updatedDesigns,
    ...(isPhase5Remediation ? { phase5RemediationPlan: nextPhase5RemediationPlan } : {}),
    technicalSpecArtifacts: {
      ...(state.technicalSpecArtifacts || {}),
      [compId]: specArtifactRef,
    },
    componentInterfaceDigests: {
      ...(state.componentInterfaceDigests || {}),
      [compId]: componentDigest,
    },
    ...(llmDesign.subagentTaskSpecsByPath && Object.keys(llmDesign.subagentTaskSpecsByPath).length > 0
      ? { fileTaskSpecsByPath: llmDesign.subagentTaskSpecsByPath }
      : {}),
    activeComponentId: null,
    activeSkill: 'ComponentTechnical_Designer',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext: nextEphemeral,
    messages: [...state.messages, designMsg],
  }
}

/** Alias retrocompatible para consumidores existentes. */
export const node_phase2_technical_design = node_phase2_implement_component

/**
 * NODO 2.2: Gatekeeper de Arquitectura Empresarial (Validador Breve)
 * Valida alineación y completitud del diseño generado en Fase 2.1 frente a la arquitectura de solución
 * y las integraciones con sus dependencias. Si detecta incumplimientos, realimenta hacia Fase 2.1
 * hasta el tope de reintentos automáticos y luego escala a HITL.
 */
export async function node_phase2_gatekeeper(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const compId = state.activeComponentId!
  const comp = state.componentsGraph[compId]
  const currentRetries = state.phase2RedesignCounts?.[compId] ?? 0
  trace(`[SDLCGraph] Fase 2.2: Validando diseño técnico de ${compId} en Gatekeeper (intento ${currentRetries + 1})...`)

  const proposals = state.technicalDesigns[compId] || []
  const chosenProposal = proposals[0] || generateComponentDesign(comp, state.marketArchStandard)
  const specArtifact = state.technicalSpecArtifacts?.[compId]

  const isTransition =
    comp.targetState === 'TRANSITION' ||
    comp.id.includes('adapter') ||
    comp.name.toLowerCase().includes('adapter') ||
    comp.name.toLowerCase().includes('transic')

  let transitionalDebtRecord: TechnicalDebtRecord | undefined
  if (isTransition) {
    transitionalDebtRecord = {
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

  const resolvedSkill = RuntimeSkillLoader.resolveContext({
    ...state,
    activeSkill: 'EnterpriseArch_Gatekeeper',
  })

  const isCrossComponentRemediation = comp?.remediationScope === 'cross_component_integration'
  const existingPhase4Remedy = (state.phaseEphemeralContext as Record<string, any> | undefined)
    ?.phase4GateRemediation

  const depPhase2ContextMd = formatDependencyPhase2ContextMarkdown(state, comp.dependsOn || [])
  const gatekeeperAtlasMd = isCrossComponentRemediation
    ? formatE2eInterfaceAtlasMarkdown({
        digests: state.componentInterfaceDigests || {},
        dagOrder: Object.keys(state.componentsGraph || {}),
        maxTokenBudget: 2400,
      })
    : ''

  const specToValidate = (specArtifact?.specMarkdown || chosenProposal.description || comp.description).slice(0, 6000)
  const validationSliceParts = [
    `[DISEÑO TÉCNICO GENERADO EN FASE 2.1 PARA VALIDAR — \`${compId}\`]\n${specToValidate}`,
    gatekeeperAtlasMd,
    depPhase2ContextMd,
  ].filter(Boolean)

  const gatekeeperAssembled = assemblePhaseContext({
    state,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'EnterpriseArch_Gatekeeper',
    rolePrologue: resolvedSkill.rolePrologue,
    roleAddendum: isCrossComponentRemediation
      ? `MODO VALIDADOR GATEKEEPER TRANSVERSAL (FASE 2.2): Verifica de forma BREVE que el plan de remediación de Fase 2.1 corrige los errores del Gate de Fase 4 sin romper contratos de otros componentes. NO rediseñes ni generes interfaces, diagramas ni preguntas al usuario.`
      : `RESTRICCIÓN ESTRICTA DE VALIDADOR (FASE 2.2): Tu respuesta debe ser BREVE (máximo ~12 líneas). NO redactes código, NO reescribas interfaces/esquemas YAML/JSON, NO generes diagramas de secuencia/flujo ni inventarios de ficheros. Limítate a validar si el diseño de Fase 2.1 cumple con la funcionalidad solicitada, la arquitectura de solución de Fase 1 y las integraciones con sus dependencias (\`${(comp.dependsOn || []).join(', ') || 'ninguna'}\`). Invoca \`approve_design\` si cumple, o \`reject_with_redesign\` con cada punto incumplido y su impacto previsto en el desarrollo si debe actualizarse en Fase 2.1.`,
    validatedMcpSupplement: resolvedSkill.mcpPromptSupplement,
    allowedToolNames: resolvedSkill.tools.map((t) => t.function.name),
    componentId: compId,
    engramSliceMarkdown: validationSliceParts.join('\n\n'),
    ephemeralTaskPrompt: `Componente a validar: ${comp.name} (\`${compId}\`)
Estado Objetivo: ${comp.targetState === 'TRANSITION' ? 'TRANSITION (requiere registro de deuda técnica)' : 'DESIRED'}
Dependencias Fin-Inicio: ${comp.dependsOn.length > 0 ? comp.dependsOn.join(', ') : 'Ninguna (Raíz)'}
Ruta esperada de la especificación técnica en disco: \`${specArtifact?.specFilePath || comp.specFilePath || 'N/A'}\`
${existingPhase4Remedy?.formattedEvidenceMarkdown ? `\n${existingPhase4Remedy.formattedEvidenceMarkdown}\n` : ''}
Emite un dictamen BREVE de validación:
1. **Veredicto:** \`APROBADO\` | \`APROBADO CON DEUDA TÉCNICA\` | \`RECHAZADO (ACTUALIZAR FASE 2.1)\`
2. **Alineación Funcional y Arquitectura de Solución:** Cumple / No cumple (1 frase).
3. **Integración con Dependencias:** Cumple / No cumple (1 frase).
4. **Acción para Fase 2.1** (solo si RECHAZADO): lista concisa de cada punto a actualizar y su impacto previsto en el desarrollo.`,
  })

  const gatekeeperPhaseLabel =
    currentRetries > 0
      ? `Fase 2.2: Validación Gatekeeper #${currentRetries + 1} (${compId})`
      : `Fase 2.2: Validación Gatekeeper (${compId})`

  const llmGatekeeper = await streamLlmPhase({
    sessionId: state.sessionId,
    phaseName: gatekeeperPhaseLabel,
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    roleId: 'EnterpriseArch_Gatekeeper',
    assembledContext: gatekeeperAssembled,
    systemPrompt: gatekeeperAssembled.systemPrompt,
    userPrompt: gatekeeperAssembled.userPrompt,
    tools: resolvedSkill.tools,
    defaultFallback: () => ({
      content:
        `### 🛡️ Fase 2.2: Validación Gatekeeper — \`${compId}\`\n\n` +
        `- **Veredicto:** ${isTransition ? '⚠️ **APROBADO CON DEUDA TÉCNICA**' : '✅ **APROBADO**'}\n` +
        `- **Alineación Funcional y Arquitectura de Solución:** Cumple con los requisitos y el estándar \`${state.marketArchStandard}\`.\n` +
        `- **Integración con Dependencias:** ${comp.dependsOn.length > 0 ? `Contratos coherentes con ${comp.dependsOn.map((d) => `\`${d}\``).join(', ')}.` : 'Componente raíz sin dependencias previas.'}\n` +
        (transitionalDebtRecord
          ? `- **Deuda Técnica Transicional:** \`${transitionalDebtRecord.id}\` (${transitionalDebtRecord.riskLevel}) — ${transitionalDebtRecord.mitigationPlan}\n`
          : '- **Deuda Técnica:** Ninguna.\n'),
      thought: `Validando alineación y completitud del diseño de Fase 2.1 para ${comp.name}...`,
    }),
  })

  const verdict = evaluateGatekeeperVerdict({
    toolCalls: llmGatekeeper.toolCalls,
    content: llmGatekeeper.content,
    usedFallback: llmGatekeeper.usedFallback,
  })

  const compGraph = { ...state.componentsGraph }

  // CASO A: RECHAZADO POR EL GATEKEEPER
  if (verdict.rejected) {
    const conflicts = verdict.conflicts
    const rejectionSummary = conflicts.map((c) => `${c.id}: ${c.point}`).join(' | ')
    const rejectedDecision: GatekeeperDecision = {
      componentId: compId,
      status: 'REJECTED_NEEDS_REDESIGN',
      chosenApproachName: chosenProposal.approachName,
      feedback: rejectionSummary,
      conflicts,
    }

    // A1: Aún hay margen para bucle automático 2.2 -> 2.1
    if (currentRetries < MAX_PHASE2_GATEKEEPER_AUTO_RETRIES) {
      const nextRetries = currentRetries + 1
      compGraph[compId] = { ...comp, status: 'IN_DESIGN' }

      const feedbackMarkdown =
        `### ⚠️ Fase 2.2: Validación Gatekeeper — \`${compId}\` (Ajuste Requerido ${nextRetries}/${MAX_PHASE2_GATEKEEPER_AUTO_RETRIES})\n\n` +
        `- **Veredicto:** ❌ **NO CUMPLE — Realimentando a Fase 2.1**\n` +
        `- **Puntos a actualizar en el diseño de \`${compId}\`:**\n` +
        conflicts
          .map((c) => `  - **${c.id}:** ${c.point} _(Impacto previsto: ${c.expectedImpact})_`)
          .join('\n') +
        `\n\n> 🔁 Reenviando realimentación a **Fase 2.1** para actualizar el diseño técnico de \`${compId}\`.`

      const rejectMsg = {
        role: 'assistant' as const,
        content: feedbackMarkdown,
        thought: llmGatekeeper.thought,
      }

      await emitSDLCProgress(
        state.sessionId,
        rejectMsg,
        `Gatekeeper solicita ajuste en Fase 2.1 para ${compId} (${nextRetries}/${MAX_PHASE2_GATEKEEPER_AUTO_RETRIES})`,
        '2_TECHNICAL_DESIGN_GATE',
        llmGatekeeper.tokenUsage,
        `${gatekeeperPhaseLabel} — Ajuste Requerido`,
      )

      const feedbackContext: Phase2GatekeeperFeedbackContext = {
        componentId: compId,
        attempt: nextRetries,
        summary: rejectionSummary,
        conflicts,
      }

      return {
        componentsGraph: compGraph,
        gatekeeperDecisions: { ...state.gatekeeperDecisions, [compId]: rejectedDecision },
        phase2RedesignCounts: { ...(state.phase2RedesignCounts || {}), [compId]: nextRetries },
        pendingPhase2GatekeeperHitl: null,
        phase2GatekeeperHitlResponse: null,
        activeSkill: 'ComponentTechnical_Designer',
        currentPhase: '2_TECHNICAL_DESIGN_GATE',
        phaseEphemeralContext: {
          ...(existingPhase4Remedy ? { phase4GateRemediation: existingPhase4Remedy } : {}),
          phase2GatekeeperFeedback: feedbackContext,
        },
        messages: [...state.messages, rejectMsg],
      }
    }

    // A2: Se alcanzó el límite de reintentos automáticos -> ESCALADO A HITL
    compGraph[compId] = { ...comp, status: 'IN_DESIGN' }
    const pendingHitl: PendingPhase2GatekeeperHitl = {
      componentId: compId,
      componentName: comp.name,
      attemptsUsed: currentRetries + 1,
      conflicts,
      summary: `El diseño técnico de ${comp.name} (${compId}) mantiene ${conflicts.length} punto(s) sin cumplir tras ${currentRetries + 1} validación(es) del Gatekeeper.`,
      createdAt: new Date().toISOString(),
    }

    const hitlMarkdown =
      `### 🛑 Fase 2.2: Decisión Gatekeeper Requerida (HITL) — \`${compId}\`\n\n` +
      `Tras **${pendingHitl.attemptsUsed} validación(es)** entre Fase 2.1 y Fase 2.2, persisten puntos de incumplimiento en el diseño técnico de **${comp.name}** (\`${compId}\`):\n\n` +
      `| ID | Punto No Cumplido | Impacto Previsto en el Desarrollo |\n` +
      `| :--- | :--- | :--- |\n` +
      conflicts.map((c) => `| \`${c.id}\` | ${c.point} | ${c.expectedImpact} |`).join('\n') +
      `\n\n> ⚙️ **Asistencia Humana Requerida (HITL):** Selecciona cómo proceder en el panel inferior:\n` +
      `> 1. **Anotar como Deuda Técnica y Aceptar:** se registra formalmente la deuda técnica con los puntos pendientes y el diseño pasa a construcción.\n` +
      `> 2. **Indicar Instrucciones por Punto Conflictivo:** aporta directrices concretas para cada punto y Fase 2.1 actualizará el diseño técnico.`

    const hitlMsg = {
      role: 'assistant' as const,
      content: hitlMarkdown,
      thought: llmGatekeeper.thought,
    }

    await emitSDLCProgress(
      state.sessionId,
      hitlMsg,
      `Esperando decisión HITL de Fase 2.2 para ${compId}`,
      '2_TECHNICAL_DESIGN_GATE',
      llmGatekeeper.tokenUsage,
      `${gatekeeperPhaseLabel} — HITL`,
    )

    return {
      componentsGraph: compGraph,
      gatekeeperDecisions: { ...state.gatekeeperDecisions, [compId]: rejectedDecision },
      pendingPhase2GatekeeperHitl: pendingHitl,
      phase2GatekeeperHitlResponse: null,
      activeSkill: 'EnterpriseArch_Gatekeeper',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      messages: [...state.messages, hitlMsg],
    }
  }

  // CASO B: APROBADO (O APROBADO CON DEUDA TÉCNICA TRANSICIONAL)
  const decision: GatekeeperDecision = {
    componentId: compId,
    status: isTransition ? 'APPROVED_WITH_DEBT' : 'APPROVED',
    chosenApproachName: chosenProposal.approachName,
    feedback:
      verdict.rationale ||
      (isTransition
        ? 'Aprobado con registro formal de deuda técnica debido al estadio intermedio de transición.'
        : `Diseño conforme a los requisitos funcionales, dependencias y estándar (${state.marketArchStandard}).`),
    debtRecord: transitionalDebtRecord,
  }

  compGraph[compId] = { ...comp, status: 'DESIGN_APPROVED' }

  const refinedScaffoldContract = buildComponentScaffoldContract({
    component: comp,
    phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
    scaffold: state.projectScaffold,
    projects: state.projects,
    frameworkConfig: state.frameworkConfig,
    declaredDependencies: state.declaredDependencies,
    chosenDesign: chosenProposal,
    gatekeeperDecision: decision,
    debtRecord: transitionalDebtRecord,
  })

  const trimmedLlmGatekeeperContent = llmGatekeeper.content.trim()
  const hasSubstantiveGatekeeperText =
    !llmGatekeeper.usedFallback &&
    trimmedLlmGatekeeperContent.length > 0 &&
    !trimmedLlmGatekeeperContent.startsWith('Herramientas ejecutadas:')

  const approvedGatekeeperContent = hasSubstantiveGatekeeperText
    ? trimmedLlmGatekeeperContent
    : `### 🛡️ Fase 2.2: Validación Gatekeeper — \`${compId}\`\n\n` +
      `- **Veredicto:** ${isTransition ? '⚠️ **APROBADO CON DEUDA TÉCNICA**' : '✅ **APROBADO**'}\n` +
      `- **Alineación Funcional y Arquitectura de Solución:** ${decision.feedback}\n` +
      `- **Integración con Dependencias:** ${comp.dependsOn.length > 0 ? `Contratos coherentes con ${comp.dependsOn.map((d) => `\`${d}\``).join(', ')}.` : 'Componente raíz sin dependencias previas.'}\n` +
      (transitionalDebtRecord
        ? `- **Deuda Técnica Transicional:** \`${transitionalDebtRecord.id}\` (${transitionalDebtRecord.riskLevel}) — ${transitionalDebtRecord.mitigationPlan}\n`
        : '- **Deuda Técnica:** Ninguna.\n')

  const gatekeeperMsg = {
    role: 'assistant' as const,
    content: approvedGatekeeperContent,
    thought: llmGatekeeper.thought,
  }

  await emitSDLCProgress(
    state.sessionId,
    gatekeeperMsg,
    `Diseño de ${compId} validado en Fase 2.2`,
    '2_TECHNICAL_DESIGN_GATE',
    llmGatekeeper.tokenUsage,
    gatekeeperPhaseLabel,
  )

  if (state.sessionId) {
    try {
      await saveSdlcPhaseArtifact({
        sessionId: state.sessionId,
        phaseName: '2_GATEKEEPER',
        artifactTitle: `Validación Gatekeeper: ${comp.name} (${compId})`,
        artifactType: 'gatekeeper_decision',
        payload: {
          componentId: compId,
          decision,
          debtRecord: transitionalDebtRecord,
        },
        tags: [`comp:${compId}`, 'gatekeeper_audit'],
      })
    } catch {
      // ignore
    }
  }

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

  const gatekeeperGuardrails = await extractAndPersistGatekeeperGuardrails({
    sessionId: state.sessionId,
    componentId: compId,
    gatekeeperMarkdown: approvedGatekeeperContent,
    feedback: decision.feedback,
    debtMitigationPlan: transitionalDebtRecord?.mitigationPlan,
  }).catch(() => [])

  return {
    componentsGraph: compGraph,
    gatekeeperDecisions: { ...state.gatekeeperDecisions, [compId]: decision },
    technicalDebtList: transitionalDebtRecord
      ? [...state.technicalDebtList, transitionalDebtRecord]
      : state.technicalDebtList,
    pendingPhase2GatekeeperHitl: null,
    phase2GatekeeperHitlResponse: null,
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

/**
 * NODO 2.2-HITL: Resolución Humana de Conflictos del Gatekeeper
 * Procesa la decisión humana tras alcanzar el límite de reintentos 2.2 -> 2.1:
 *  1) Aceptar el diseño anotando formalmente la deuda técnica con los puntos incumplidos e impacto.
 *  2) Proveer instrucciones específicas por cada punto conflictivo para realimentar Fase 2.1.
 */
export async function node_phase2_gatekeeper_hitl(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  const pendingHitl = state.pendingPhase2GatekeeperHitl
  const compId = pendingHitl?.componentId || state.activeComponentId
  if (!pendingHitl || !compId || !state.componentsGraph?.[compId]) {
    return {
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
    }
  }

  const comp = state.componentsGraph[compId]
  let response = state.phase2GatekeeperHitlResponse
  if (!response) {
    const lastUserMsg = [...(state.messages || [])].reverse().find((m) => m.role === 'user')
    const rawContent = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : ''
    response = parsePhase2GatekeeperHitlUserResponse(rawContent, pendingHitl)
  }

  if (!response) {
    // Mantener pausa HITL hasta recibir una decisión clara
    return {
      pendingPhase2GatekeeperHitl: pendingHitl,
      phase2GatekeeperHitlResponse: null,
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  const compGraph = { ...state.componentsGraph }
  const isCrossComponentRemediation = comp?.remediationScope === 'cross_component_integration'
  const existingPhase4Remedy = (state.phaseEphemeralContext as Record<string, any> | undefined)
    ?.phase4GateRemediation
  const chosenProposal =
    (state.technicalDesigns?.[compId] || [])[0] || generateComponentDesign(comp, state.marketArchStandard)

  // CAMINO 1: Anotar deuda técnica y aceptar el diseño
  if (response.decision === 'accept_with_debt') {
    const conflictsSummary = pendingHitl.conflicts
      .map((c) => `[${c.id}] ${c.point} (Impacto: ${c.expectedImpact})`)
      .join('; ')
    const debtRecord: TechnicalDebtRecord = {
      id: `DEBT-GK-${compId.toUpperCase()}-${Date.now().toString(36).slice(-4).toUpperCase()}`,
      componentId: compId,
      title: `Deuda Técnica Aceptada en Gatekeeper (Fase 2.2 HITL): ${comp.name}`,
      description: conflictsSummary || pendingHitl.summary,
      riskLevel: 'ALTO',
      mitigationPlan:
        response.generalNotes?.trim() ||
        'Mitigar los puntos de incumplimiento documentados durante el desarrollo o en una iteración correctiva posterior.',
      syncedToMcp: Boolean(state.mcpServerConfig?.connected),
      createdAt: new Date().toISOString(),
    }

    const decision: GatekeeperDecision = {
      componentId: compId,
      status: 'APPROVED_WITH_DEBT',
      chosenApproachName: chosenProposal.approachName,
      feedback: `Aprobado por decisión humana (HITL) anotando deuda técnica: ${conflictsSummary}`,
      conflicts: pendingHitl.conflicts,
      debtRecord,
    }

    compGraph[compId] = { ...comp, status: 'DESIGN_APPROVED' }

    const refinedScaffoldContract = buildComponentScaffoldContract({
      component: comp,
      phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
      scaffold: state.projectScaffold,
      projects: state.projects,
      frameworkConfig: state.frameworkConfig,
      declaredDependencies: state.declaredDependencies,
      chosenDesign: chosenProposal,
      gatekeeperDecision: decision,
      debtRecord,
    })

    const confirmMarkdown =
      `### ✅ Fase 2.2 (HITL): Diseño Aceptado con Deuda Técnica — \`${compId}\`\n\n` +
      `- **Decisión Humana:** Se acepta el diseño técnico de **${comp.name}** registrando deuda técnica formal.\n` +
      `- **ID Deuda Técnica:** \`${debtRecord.id}\` (Riesgo: \`${debtRecord.riskLevel}\`)\n` +
      `- **Puntos registrados:**\n` +
      pendingHitl.conflicts
        .map((c) => `  - **${c.id}:** ${c.point} _(Impacto: ${c.expectedImpact})_`)
        .join('\n') +
      (response.generalNotes ? `\n- **Notas:** ${response.generalNotes}` : '')

    const confirmMsg = {
      role: 'assistant' as const,
      content: confirmMarkdown,
    }

    await emitSDLCProgress(
      state.sessionId,
      confirmMsg,
      `Deuda técnica registrada y diseño de ${compId} aceptado (HITL)`,
      '2_TECHNICAL_DESIGN_GATE',
      undefined,
      `Fase 2.2: Deuda Técnica Aceptada (${compId})`,
    )

    if (state.sessionId) {
      try {
        await saveSdlcPhaseArtifact({
          sessionId: state.sessionId,
          phaseName: '2_GATEKEEPER',
          artifactTitle: `Deuda Técnica HITL Aceptada: ${comp.name} (${compId})`,
          artifactType: 'gatekeeper_decision',
          payload: {
            componentId: compId,
            decision,
            debtRecord,
          },
          tags: [`comp:${compId}`, 'gatekeeper_audit', 'hitl_accepted_debt'],
        })
      } catch {
        // ignore
      }
    }

    try {
      await upsertScopedEngramArtifact({
        sessionId: state.sessionId,
        scope: `component_${compId}`,
        artifactType: 'component_scaffold_contract',
        title: `Scaffolding y Contratos Aprobados con Deuda HITL (Fase 2): ${comp.name} (${compId})`,
        payload: refinedScaffoldContract,
        tags: [`comp:${compId}`, 'scaffold_constraints', 'approved_design', 'phase:2_TECHNICAL_DESIGN_GATE'],
      })
    } catch {
      // ignore
    }

    return {
      componentsGraph: compGraph,
      gatekeeperDecisions: { ...state.gatekeeperDecisions, [compId]: decision },
      technicalDebtList: [...state.technicalDebtList, debtRecord],
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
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
      messages: [...state.messages, confirmMsg],
    }
  }

  // CAMINO 2: Instrucciones humanas por cada punto conflictivo -> realimentar Fase 2.1
  compGraph[compId] = { ...comp, status: 'IN_DESIGN' }
  const humanInstructions = response.instructionsByConflict || []
  const feedbackContext: Phase2GatekeeperFeedbackContext = {
    componentId: compId,
    attempt: 1,
    fromHumanHitl: true,
    summary: `Instrucciones humanas HITL para resolver ${pendingHitl.conflicts.length} punto(s) conflictivo(s).`,
    conflicts: pendingHitl.conflicts,
    humanInstructions,
    generalNotes: response.generalNotes,
  }

  const instructionsMarkdown =
    `### 🔁 Fase 2.2 (HITL): Instrucciones Enviadas a Fase 2.1 — \`${compId}\`\n\n` +
    `Se relanza **Fase 2.1 (Diseño Técnico)** para actualizar **${comp.name}** (\`${compId}\`) aplicando las instrucciones recibidas:\n` +
    (humanInstructions.length > 0
      ? humanInstructions.map((h) => `- **${h.conflictId} (${h.point}):** ${h.instruction}`).join('\n')
      : `- **Directriz:** ${response.generalNotes || 'Resolver los puntos conflictivos señalados.'}`)

  const instrMsg = {
    role: 'assistant' as const,
    content: instructionsMarkdown,
  }

  await emitSDLCProgress(
    state.sessionId,
    instrMsg,
    `Relanzando Fase 2.1 para ${compId} con instrucciones HITL`,
    '2_TECHNICAL_DESIGN_GATE',
    undefined,
    `Fase 2.2: Instrucciones HITL → Fase 2.1 (${compId})`,
  )

  return {
    componentsGraph: compGraph,
    phase2RedesignCounts: { ...(state.phase2RedesignCounts || {}), [compId]: 0 },
    pendingPhase2GatekeeperHitl: null,
    phase2GatekeeperHitlResponse: null,
    activeSkill: 'ComponentTechnical_Designer',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    phaseEphemeralContext: {
      ...(existingPhase4Remedy ? { phase4GateRemediation: existingPhase4Remedy } : {}),
      phase2GatekeeperFeedback: feedbackContext,
    },
    messages: [...state.messages, instrMsg],
  }
}
