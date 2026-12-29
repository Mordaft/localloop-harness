import { trace } from '../../diagnostics'
import { hashCodeSlice } from '../../memory/engram-memory'
import type {
  ComponentNode,
  GatekeeperDecision,
  ProjectFrameworkConfig,
  ProjectWorkspaceSpec,
  SDLCStateType,
  SdlcPhase,
  TechnicalDebtRecord,
  TechnicalDesignProposal,
  UniversalProjectScaffold,
} from '../sdlc-state'
import {
  hasExplicitFileExtension,
  isTestFilePath,
  resolveComponentProjectContext,
  scopePathToProjectRoot,
} from '../sdlc/project-paths'
import {
  DEFAULT_ARCHITECTURE_STANDARD,
  TOGAF_MCP_BASE_DIRECTIVES,
  TOGAF_MCP_STANDARD_ID,
  getArchitectureStandardShortLabel,
  resolveArchitectureStandard,
} from '../sdlc/architecture-standards'
import type {
  AssembledPhaseContext,
  ComponentInterfaceDigest,
  ComponentScaffoldContract,
  ContextTokenBreakdown,
  GlobalPhase0Anchor,
  GlobalPhase1DesignAnchor,
  LearnedGuardrail,
  ProjectCodingRulesProfile,
  VerificationRoutingContext,
} from './types'
import type { Phase1SolutionPlan } from '../sdlc/contracts/phase1-plan-schema'

export const HARNESS_FIXED_GLOBAL_RULES = `[REGLAS GLOBALES DEL HARNESS LOCALLOOP — GUARDRAILS ESTRICTOS SDLC]
1. Separación Estricta de Responsabilidades (Cero Código Fuera de Desarrollo):
   - Fase 1 (Planificación de Solución): TERMINANTEMENTE PROHIBIDO emitir código fuente, definir contratos/interfaces técnicas (OpenAPI/AsyncAPI/JSON Schema/firmas), definir tablas o estructuras de datos técnicas o crear/definir carpetas de proyectos. Su alcance es la planificación funcional y estructural para las fases posteriores: proyectos (añadiendo su tecnología específica si aplica), módulos y componentes con su **lista completa de funcionalidades** (descripción clara, validaciones y uso funcional de información: qué, cómo y por qué), sus relaciones con **justificación de cada dependencia** (por qué se usa y en qué casos) y el orden lógico de implementación (DAG Fin-Inicio en Mermaid \`graph TD\` + \`create_components_dag\`). Su aprobación HITL es únicamente formal (coherencia y completitud), sin solicitar ejecuciones.
   - Fase 1.5 (Scaffolding por Proyecto): Único responsable de materializar el scaffolding para los 1..N proyectos encargados por Fase 1. Tiene dependencia 100% de Tether CLI, crea una carpeta raíz por proyecto y ejecuta acotado a cada proyecto: (A) herramienta generadora oficial en modo no interactivo (o HITL si no existe/falla), (B) estructura adicional de carpetas sugerida en Fase 1 (si aplica, vía comandos del intérprete concreto o HITL), (C) build básico inicial mediante HITL obligatorio analizando la salida completa, y (D) análisis automático de los ficheros de configuración generados para congelar las reglas de codificación y pruebas del proyecto en \`[S5]\` (exclusivo para Fase 3). Aprende lecciones subsanables en Engram (scope \`scaffolding\`).
   - Fase 2 (Diseño, Coordinación Global e Implementación por Componente): Se ejecuta en 3 etapas estrictas respetando el orden DAG Fin-Inicio: (2.1) por cada componente se genera y persiste inmediatamente su especificación técnica (\`.localloop/[proyecto/]doc/fase-2-diseno-tecnico/<compId>.spec.md\`, o \`[file].fix.spec.md\` en remediaciones de Fase 5) dejando el componente en espera de aprobación; (2.2) un nodo de coordinación global analiza y actualiza todas las especificaciones frente a la arquitectura de solución, los requisitos de plataforma del scaffolding (Fase 1.5) y el rigor de contratos/integraciones/dependencias; (2.3) en el mismo orden DAG cada componente lee su \`.spec.md\` aprobado desde disco, genera y persiste \`[file].partial.spec.md\` por cada fichero (funcionalidad y prueba unitaria) antes de invocar \`sub_agent\` y sincronizar con \`sub_agent_working\`, registrando trazas de ejecución exclusivamente en \`[file].execution.logs.md\` sin contaminar los ficheros de especificaciones. TERMINANTEMENTE PROHIBIDO pegar código fuente en la conversación.
   - Fase 3 (QA Tester & Builder — Global tras toda la Fase 2): Resuelve e instala dependencias estándar modificando únicamente archivos de compilación/manifiestos vía Tether (ej. \`package.json\`, \`requirements.txt\`, \`pyproject.toml\`, \`go.mod\`), consigue un build limpio global y ejecuta todas las pruebas unitarias generando un Informe QA & Build para Fase 4. TERMINANTEMENTE PROHIBIDO modificar ficheros fuente de la aplicación o ficheros de pruebas unitarias para solucionar errores.
   - Fase 4 (Evaluación, E2E y Decisión HITL): Evalúa el informe de Fase 3 (+ E2E): si todo pasa, entra en HITL de cierre formal; si hay errores recuperables (hasta 2 ciclos), reconduce a Fase 5; si tras 2 ciclos persisten errores, entra en HITL de resolución manual. Solo lectura sobre el código fuente.
   - Fase 5 (RCA & Resolución de Errores — Simétrica a Fase 2): Analiza el informe de errores de Fase 3/4, diseña la resolución indicando qué arreglar en cada fichero con error e invoca \`sub_agent\` (\`mode: "fix"\`) + \`sub_agent_working\` hasta completar las correcciones, retornando después a Fase 3 para revalidar.
2. Fidelidad Arquitectónica y Multi-Proyecto: Respeta estrictamente el marco tecnológico, estándares y contratos aprobados. Entre proyectos distintos de un entorno multi-proyecto el acoplamiento se limita a interfaces externas (APIs); dentro de un mismo proyecto se respetan las decisiones estructurales e interfaces internas cerradas en Fase 2.
3. Persistencia Controlada en Workspace: Toda escritura con \`fs_write_file\` está sujeta a la política de rutas de tu rol/fase. La documentación de LocalLoop se almacena bajo \`.localloop/[proyecto(opcional)]/doc/...\`.
4. Disciplina de Turno: Tu identidad operativa, herramientas autorizadas y objetivo específico se definen exclusivamente en el prólogo de rol del mensaje de turno. No arrastres instrucciones de fases anteriores.
5. Verificación Adaptativa y Reconducción de Caminos (Tether Prioritario / HITL): Tether CLI es obligatorio en Fase 1.5 y prioritario para compilación y cobertura. Cuando un comando no es automatizable o falla, se acude a ejecución asistida HITL (\`request_assisted_execution\`) solicitando la salida completa de consola para su análisis.`

export function estimateTextTokens(text: string): number {
  if (!text) return 0
  return Math.max(1, Math.ceil(text.length / 4))
}

export function computePrefixFingerprint(systemPrompt: string): string {
  return `pfx_${hashCodeSlice(systemPrompt)}`
}

export function normalizeGuardrailKey(rule: string): string {
  return rule.trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * Construye y congela el ancla global breve de Fase 0 (Negocio + Alineación EA + Casos de Uso BDD).
 */
export function buildGlobalPhase0Anchor(state: Partial<SDLCStateType>): GlobalPhase0Anchor {
  const step1 = state.phase0Data?.step1
  const step2 = state.phase0Data?.step2
  const designDoc = state.designDocument || step1?.designDocument

  const featureTitle =
    step1?.featureTitle?.trim() ||
    state.useCases?.[0]?.title?.trim() ||
    'Desarrollo de Funcionalidad Empresarial'

  const businessNarrative =
    step1?.rawBusinessLanguageText?.trim() ||
    state.useCases?.[0]?.expectedBusinessOutcome?.trim() ||
    'Especificación funcional capturada en Fase 0.'

  const needs = (step1?.needsList || []).map((n, idx) => ({
    id: n.id || `NEED-${idx + 1}`,
    description: n.description,
    expectedImpact: n.expectedImpact || '',
  }))

  const rawStandard =
    step2?.marketStandard?.trim() ||
    state.marketArchStandard?.trim() ||
    DEFAULT_ARCHITECTURE_STANDARD

  const architectureSource: 'STANDARD' | 'TOGAF_MCP' =
    step2?.architectureSource === 'TOGAF_MCP' ||
    rawStandard === TOGAF_MCP_STANDARD_ID ||
    Boolean(step2?.togafMcpArtifacts)
      ? 'TOGAF_MCP'
      : 'STANDARD'

  const marketArchStandard =
    architectureSource === 'TOGAF_MCP' ? TOGAF_MCP_STANDARD_ID : rawStandard

  const resolvedStandardDef =
    architectureSource === 'STANDARD' ? resolveArchitectureStandard(marketArchStandard) : undefined

  const architectureDirectives =
    architectureSource === 'TOGAF_MCP'
      ? [...TOGAF_MCP_BASE_DIRECTIVES]
      : resolvedStandardDef
        ? [...resolvedStandardDef.contextDirectives]
        : [
            `Aplica de forma coherente y proporcionada el estándar de arquitectura "${marketArchStandard}" definido en Fase 0, evitando sobreingeniería innecesaria.`,
          ]

  const togafMcpArtifacts =
    architectureSource === 'TOGAF_MCP' ? step2?.togafMcpArtifacts : undefined

  const useCases = (state.useCases || []).map((u) => ({
    id: u.id,
    title: u.title,
    actor: u.actor,
    expectedBusinessOutcome: u.expectedBusinessOutcome,
    acceptanceCriteriaGherkin: u.acceptanceCriteriaGherkin,
  }))

  return {
    frozenAt: new Date().toISOString(),
    featureTitle,
    businessNarrative,
    needs,
    architectureSource,
    marketArchStandard,
    architectureDirectives,
    ...(togafMcpArtifacts ? { togafMcpArtifacts } : {}),
    enterpriseArch: {
      asIs: {
        title: step2?.currentSituation?.title || 'Situación actual base',
        points: step2?.currentSituation?.limitationsOrCapabilities || [],
      },
      toBe: {
        title: step2?.desiredSituation?.title || 'Arquitectura objetivo modular',
        points: step2?.desiredSituation?.limitationsOrCapabilities || [],
      },
      ...(step2?.transitionSituation
        ? {
          transition: {
            title: step2.transitionSituation.title,
            points: step2.transitionSituation.limitationsOrCapabilities || [],
          },
        }
        : {}),
    },
    useCases,
    ...(designDoc
      ? {
        designDocumentRef: {
          name: designDoc.name,
          mimeType: designDoc.mimeType,
          description: designDoc.description,
        },
      }
      : {}),
  }
}

/**
 * Construye y congela el ancla global de Fase 1 (Diseño Detallado de Alto Nivel Aprobado + DAG + Stack).
 * Estructurado por secciones para soportar particionado en proyectos complejos en el futuro sin refactor.
 */
export function buildGlobalPhase1Anchor(params: {
  proposalDraft?: string | null
  phase1PlanJson?: Phase1SolutionPlan | null
  userHitlDirectives: string
  frameworkConfig: ProjectFrameworkConfig
  scaffold: UniversalProjectScaffold
  componentsGraph: Record<string, ComponentNode>
  declaredDependencies?: Record<string, string>
  declaredDevDependencies?: Record<string, string>
  technicalDesigns?: Record<string, TechnicalDesignProposal[]>
}): GlobalPhase1DesignAnchor {
  const {
    proposalDraft,
    phase1PlanJson,
    userHitlDirectives,
    frameworkConfig,
    scaffold,
    componentsGraph,
    declaredDependencies,
    declaredDevDependencies,
    technicalDesigns,
  } = params

  const sortedComps = Object.values(componentsGraph).sort((a, b) => a.id.localeCompare(b.id))
  const planCompByLower = new Map(
    (phase1PlanJson?.components || []).map((c) => [c.id.toLowerCase(), c]),
  )

  const dagSummary = sortedComps.map((c) => {
    const planComp = planCompByLower.get(c.id.toLowerCase())
    const purpose = (planComp?.purpose || c.description || '').trim()
    const funcs =
      planComp?.functionalities && planComp.functionalities.length > 0
        ? planComp.functionalities
        : c.functionalities
    const justs =
      planComp?.dependencyJustifications && planComp.dependencyJustifications.length > 0
        ? planComp.dependencyJustifications
        : c.dependencyJustifications
    return {
      id: c.id,
      name: planComp?.name || c.name,
      ...(planComp?.module || c.module ? { module: planComp?.module || c.module } : {}),
      ...(purpose ? { purpose } : {}),
      targetState: (c.targetState === 'TRANSITION' ? 'TRANSITION' : 'DESIRED') as 'DESIRED' | 'TRANSITION',
      dependsOn: [...(c.dependsOn || [])],
      ...(funcs && funcs.length > 0 ? { functionalities: funcs } : {}),
      ...(justs && justs.length > 0 ? { dependencyJustifications: justs } : {}),
    }
  })

  const componentBlueprints: Record<string, string> = {}
  for (const c of sortedComps) {
    const design = technicalDesigns?.[c.id]?.[0]
    const contractNames = (design?.contracts || []).map((ct) => ct.name).filter(Boolean)
    const funcsSummary =
      c.functionalities && c.functionalities.length > 0
        ? `Funcionalidades (${c.functionalities.length}): ` +
          c.functionalities
            .map((f) => {
              const vals = f.validations?.length ? ` | Validaciones: ${f.validations.join('; ')}` : ''
              const data = f.dataUsage?.length
                ? ` | Info: ${f.dataUsage.map((d) => `${d.info} (cómo: ${d.howUsed}; por qué: ${d.whyRequired})`).join('; ')}`
                : ''
              return `[${f.id}] ${f.name}: ${f.description}${vals}${data}`
            })
            .join(' || ')
        : ''
    const depsJustSummary =
      c.dependencyJustifications && c.dependencyJustifications.length > 0
        ? `Justificación de dependencias: ` +
          c.dependencyJustifications
            .map((dj) => `${dj.targetComponentId} (por qué: ${dj.whyUsed}; casos: ${dj.whenUsedCases.join('; ')})`)
            .join(' || ')
        : c.dependsOn.length > 0
          ? `Depende de (Fin-Inicio): ${c.dependsOn.join(', ')}`
          : 'Componente raíz (sin dependencias)'
    const parts = [
      `${c.name} (${c.id}) -> ruta base: ${c.targetPath || `${scaffold.componentDirectory}/${c.id}.${scaffold.fileExtension || 'ts'}`}`,
      `Responsabilidad: ${c.description}`,
      funcsSummary,
      depsJustSummary,
      design?.approachName ? `Enfoque base: ${design.approachName}` : '',
      contractNames.length > 0 ? `Contratos previstos: ${contractNames.join(', ')}` : '',
    ].filter(Boolean)
    componentBlueprints[c.id] = parts.join(' | ')
  }

  // Preservar el diseño de alto nivel propuesto sin arrastrar banners de pausa HITL
  const cleanedDraft = (proposalDraft || '')
    .replace(/>\s*⚙️\s*\*\*Pausa de Fase 1[\s\S]*$/i, '')
    .trim()

  const fallbackSummary =
    `Solución técnica modular sobre ${frameworkConfig.framework} (${scaffold.runtime}/${scaffold.archetype}) con ${sortedComps.length} componente(s) orquestados mediante DAG Fin-Inicio.`

  const architectureSummary =
    phase1PlanJson?.architectureSummary?.trim() ||
    (cleanedDraft && cleanedDraft.length <= 420
      ? cleanedDraft
      : fallbackSummary)

  const architectureOverview = cleanedDraft || fallbackSummary

  return {
    frozenAt: new Date().toISOString(),
    architectureSummary,
    ...(phase1PlanJson ? { phase1PlanJson } : {}),
    architectureOverview,
    stackAndConventions: {
      framework: frameworkConfig.framework || scaffold.frameworkTitle,
      runtime: scaffold.runtime,
      archetype: scaffold.archetype,
      hasUI: scaffold.hasUI,
      packageManager: scaffold.packageManager || frameworkConfig.packageManager,
      bundler: frameworkConfig.bundler,
      testRunner: scaffold.testing.unitTestRunner || frameworkConfig.testRunner,
      directories: {
        components: scaffold.componentDirectory,
        services: scaffold.serviceDirectory,
        tests: scaffold.testDirectory,
      },
      manifestPaths: [
        ...scaffold.manifestFiles.map((m) => m.path),
        ...scaffold.configFiles.map((c) => c.path),
      ],
      lifecycleCommands: {
        setup: scaffold.lifecycle.setupCmd,
        start: scaffold.lifecycle.startCmd,
        test: scaffold.lifecycle.testCmd,
      },
      declaredDependencies: {
        ...(scaffold.dependencies?.runtime || {}),
        ...(declaredDependencies || {}),
      },
      declaredDevDependencies: {
        ...(scaffold.dependencies?.devOrTest || {}),
        ...(declaredDevDependencies || {}),
      },
    },
    dagSummary,
    userHitlDirectives: userHitlDirectives.trim() || 'Aprobación conforme a la propuesta técnica de Fase 1.',
    componentBlueprints,
  }
}

/**
 * Construye el contrato de scaffolding y restricciones de estructura para un componente individual (Fase 1-2).
 */
export function buildComponentScaffoldContract(params: {
  component: ComponentNode
  phaseOrigin: '1_STRATEGY_AND_PLAN' | '2_TECHNICAL_DESIGN_GATE'
  scaffold?: UniversalProjectScaffold | null
  projects?: ProjectWorkspaceSpec[]
  frameworkConfig?: ProjectFrameworkConfig | null
  declaredDependencies?: Record<string, string>
  chosenDesign?: TechnicalDesignProposal
  gatekeeperDecision?: GatekeeperDecision
  debtRecord?: TechnicalDebtRecord
}): ComponentScaffoldContract {
  const {
    component,
    phaseOrigin,
    scaffold,
    projects,
    frameworkConfig,
    declaredDependencies,
    chosenDesign,
    gatekeeperDecision,
    debtRecord,
  } = params

  const projectCtx = resolveComponentProjectContext(component, {
    projects: projects || [],
    projectScaffold: scaffold ?? null,
  })
  const isService =
    component.id.includes('service') || component.name.toLowerCase().includes('servicio')
  const baseDir =
    isService && scaffold?.serviceDirectory && !projectCtx.ownerProject?.sourceDirectory
      ? scopePathToProjectRoot(scaffold.serviceDirectory, projectCtx.projectRootDir)
      : projectCtx.sourceDir
  const testDir = projectCtx.testDir
  const rawExt = scaffold?.fileExtension || ''
  const fileExtension = rawExt ? (rawExt.startsWith('.') ? rawExt : `.${rawExt}`) : ''

  const scopedTargetPaths = (component.targetPaths || [])
    .filter((p) => Boolean(p && hasExplicitFileExtension(p)))
    .map((p) => scopePathToProjectRoot(p, projectCtx.projectRootDir))
  const scopedPrimary =
    component.targetPath && hasExplicitFileExtension(component.targetPath)
      ? scopePathToProjectRoot(component.targetPath, projectCtx.projectRootDir)
      : undefined
  const allowedPaths =
    scopedTargetPaths.length > 0
      ? scopedTargetPaths
      : scopedPrimary
        ? [scopedPrimary]
        : [`${baseDir}/`, `${testDir}/`]

  const mergedDeps = Object.keys({
    ...(scaffold?.dependencies?.runtime || {}),
    ...(declaredDependencies || {}),
  }).sort()

  return {
    componentId: component.id,
    componentName: component.name,
    phaseOrigin,
    updatedAt: new Date().toISOString(),
    allowedPaths,
    directoryConstraints: {
      baseDir,
      testDir,
      fileExtension,
    },
    runtimeConstraints: {
      runtime: projectCtx.ownerProject?.runtime || scaffold?.runtime || frameworkConfig?.runtime || 'typescript',
      framework: projectCtx.ownerProject?.frameworkTitle || frameworkConfig?.framework || scaffold?.frameworkTitle || 'Arquitectura acordada',
      hasUI: projectCtx.ownerProject?.hasUI ?? scaffold?.hasUI ?? frameworkConfig?.hasUI ?? false,
      allowedDependencies: mergedDeps,
    },
    approvedApproachName: chosenDesign?.approachName || gatekeeperDecision?.chosenApproachName,
    approvedApproachDescription: chosenDesign?.description,
    contracts: (chosenDesign?.contracts || []).map((c) => ({ name: c.name, schema: c.schema })),
    gatekeeperFeedback: gatekeeperDecision?.feedback,
    technicalDebtNote: debtRecord
      ? `${debtRecord.id} [${debtRecord.riskLevel}]: ${debtRecord.title} — Mitigación: ${debtRecord.mitigationPlan}`
      : undefined,
    dependsOn: [...(component.dependsOn || [])],
  }
}

function renderGlobalLessonsSection(lessons: LearnedGuardrail[]): string {
  if (!lessons || lessons.length === 0) return ''
  const lines = lessons.map((l) => `- [${l.category}] ${l.rule.trim()}`)
  return `[S2: LECCIONES APRENDIDAS GLOBALES DE INGENIERÍA]\nPatrones y restricciones verificados en desarrollos previos (aplícalos proactivamente):\n${lines.join('\n')}`
}

function renderPhase0AnchorSection(anchor: GlobalPhase0Anchor): string {
  const isTogafMcp =
    anchor.architectureSource === 'TOGAF_MCP' || anchor.marketArchStandard === TOGAF_MCP_STANDARD_ID
  const standardDef = !isTogafMcp ? resolveArchitectureStandard(anchor.marketArchStandard) : undefined
  const standardLabel = getArchitectureStandardShortLabel(anchor.marketArchStandard)
  const directives =
    anchor.architectureDirectives && anchor.architectureDirectives.length > 0
      ? anchor.architectureDirectives
      : isTogafMcp
        ? [...TOGAF_MCP_BASE_DIRECTIVES]
        : standardDef
          ? [...standardDef.contextDirectives]
          : []

  const parts: string[] = [
    `[S3: BASE GLOBAL FASE 0 — NEGOCIO Y ALINEACIÓN DE ARQUITECTURA EMPRESARIAL]`,
    `- Iniciativa: ${anchor.featureTitle}`,
    `- Narrativa de Negocio: ${anchor.businessNarrative}`,
    `- Origen de Arquitectura: ${isTogafMcp ? 'MCP de Arquitectura Empresarial (TOGAF)' : 'Estándar de Arquitectura Seleccionado'}`,
    `- Estándar de Arquitectura: ${standardLabel} (${anchor.marketArchStandard})`,
  ]

  if (standardDef?.structureHint) {
    parts.push(`- Estructura de Proyecto Orientativa: ${standardDef.structureHint}`)
  }

  if (directives.length > 0) {
    parts.push(
      `- Directrices Arquitectónicas Obligatorias (fuente única de verdad para todas las fases):\n${directives
        .map((d) => `  * ${d}`)
        .join('\n')}`,
    )
  }

  if (anchor.togafMcpArtifacts) {
    const togaf = anchor.togafMcpArtifacts
    parts.push(`- Servidor MCP TOGAF: ${togaf.serverUrl} (sincronizado ${togaf.fetchedAt})`)
    if (togaf.principles.length > 0) {
      parts.push(
        `- Principios de Arquitectura Descargados (MCP TOGAF):\n${togaf.principles
          .map((p) => `  * ${p}`)
          .join('\n')}`,
      )
    }
    if (togaf.artifacts.length > 0) {
      parts.push(
        `- Artefactos de Arquitectura Descargados (MCP TOGAF):\n${togaf.artifacts
          .map((a) => `  * ${a.title}${a.uri ? ` (${a.uri})` : ''}: ${a.summary}`)
          .join('\n')}`,
      )
    }
  }

  parts.push(
    `- Situación Actual (As-Is): ${anchor.enterpriseArch.asIs.title}${anchor.enterpriseArch.asIs.points.length > 0 ? ` (${anchor.enterpriseArch.asIs.points.join('; ')})` : ''}`,
    `- Situación Deseada (To-Be): ${anchor.enterpriseArch.toBe.title}${anchor.enterpriseArch.toBe.points.length > 0 ? ` (${anchor.enterpriseArch.toBe.points.join('; ')})` : ''}`,
  )

  if (anchor.enterpriseArch.transition) {
    parts.push(
      `- Transición: ${anchor.enterpriseArch.transition.title}${anchor.enterpriseArch.transition.points.length > 0 ? ` (${anchor.enterpriseArch.transition.points.join('; ')})` : ''}`,
    )
  }

  if (anchor.designDocumentRef) {
    parts.push(
      `- Diseño Conceptual / Sistema de Diseño: ${anchor.designDocumentRef.name} (${anchor.designDocumentRef.mimeType})${anchor.designDocumentRef.description ? ` — ${anchor.designDocumentRef.description}` : ''}`,
    )
  }

  if (anchor.needs.length > 0) {
    parts.push(
      `Necesidades de Negocio:\n${anchor.needs
        .map((n) => `  - ${n.id}: ${n.description}${n.expectedImpact ? ` (Impacto: ${n.expectedImpact})` : ''}`)
        .join('\n')}`,
    )
  }

  if (anchor.useCases.length > 0) {
    parts.push(
      `Casos de Uso y Criterios de Aceptación (BDD):\n${anchor.useCases
        .map(
          (u) =>
            `  - ${u.id} (${u.title}) [Actor: ${u.actor}] | Resultado: ${u.expectedBusinessOutcome} | BDD: ${u.acceptanceCriteriaGherkin}`,
        )
        .join('\n')}`,
    )
  }

  return parts.join('\n')
}

function renderPhase1AnchorSection(anchor: GlobalPhase1DesignAnchor): string {
  const s = anchor.stackAndConventions
  const runtimeDeps = Object.entries(s.declaredDependencies)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}@${v}`)
  const devDeps = Object.entries(s.declaredDevDependencies)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}@${v}`)

  // Resumen ejecutivo compacto (NUNCA inyectar el Markdown completo de Fase 1 ni las 88 funcionalidades
  // de todos los componentes en [S4]: el contrato JSON completo del componente activo se inyecta en [U3]).
  const conciseSummary = (
    anchor.architectureSummary ||
    anchor.phase1PlanJson?.architectureSummary ||
    (anchor.architectureOverview.length <= 420
      ? anchor.architectureOverview
      : `${anchor.architectureOverview.slice(0, 380).trim()}...`)
  ).trim()

  const parts: string[] = [
    `[S4: DISEÑO DETALLADO DE ALTO NIVEL APROBADO (FASE 1)]`,
    `- Resumen Arquitectónico: ${conciseSummary}`,
    `- Marco Tecnológico: ${s.framework} (Runtime: ${s.runtime}, Arquetipo: ${s.archetype}, UI: ${s.hasUI ? 'Sí' : 'No'})`,
    `- Herramientas: Gestor=${s.packageManager || 'nativo'} | Bundler=${s.bundler || 'none'} | TestRunner=${s.testRunner || 'estándar'}`,
    `- Directorios Canónicos: componentes=\`${s.directories.components}/\`, servicios=\`${s.directories.services}/\`, tests=\`${s.directories.tests}/\``,
    `- Manifiestos y Configs: ${s.manifestPaths.join(', ') || 'estándar'}`,
    `- Comandos Ciclo de Vida: setup=\`${s.lifecycleCommands.setup}\` | start=\`${s.lifecycleCommands.start}\` | test=\`${s.lifecycleCommands.test}\``,
    ...(runtimeDeps.length > 0 ? [`- Dependencias Runtime: ${runtimeDeps.join(', ')}`] : []),
    ...(devDeps.length > 0 ? [`- Dependencias Dev/Test: ${devDeps.join(', ')}`] : []),
    `- Directrices HITL Aprobadas por el Usuario: ${anchor.userHitlDirectives}`,
    `Mapa Global Compacto del DAG Fin-Inicio (el contrato funcional JSON detallado del componente activo se entrega en [U3]):\n${anchor.dagSummary
      .map((d) => {
        const purposeText = d.purpose
          ? ` | Propósito: ${d.purpose.length > 140 ? `${d.purpose.slice(0, 137)}...` : d.purpose}`
          : ''
        const featSummary =
          d.functionalities && d.functionalities.length > 0
            ? ` | Funcionalidades: ${d.functionalities.map((f) => f.id).join(', ')} (${d.functionalities.length})`
            : ''
        return `  - \`${d.id}\` (${d.name}) [${d.targetState}] | dependsOn: ${d.dependsOn.length > 0 ? d.dependsOn.join(', ') : 'ninguno'}${purposeText}${featSummary}`
      })
      .join('\n')}`,
  ]

  return parts.join('\n')
}

export function resolveProjectCodingRulesMap(
  state: Partial<SDLCStateType>,
): Record<string, ProjectCodingRulesProfile> {
  const merged: Record<string, ProjectCodingRulesProfile> = {}
  for (const p of state.projects || []) {
    if (p.codingRules) {
      merged[p.projectId] = p.codingRules
    }
  }
  for (const [projectId, profile] of Object.entries(state.projectCodingRules || {})) {
    if (profile) {
      merged[projectId] = profile
    }
  }
  return merged
}

/**
 * Formatea los requisitos de plataforma, estructura de scaffolding y reglas de codificación/pruebas
 * generados en Fase 1.5 para su inyección en [U3] de Fase 2.1 (Diseño) y Fase 2.2 (Coordinación)
 * sin alterar el prefijo fijo cacheado `[S1]+[S2]+[S3]+[S4]` de Fase 2.
 */
export function formatPlatformScaffoldingRequirementsMarkdown(
  state: Partial<SDLCStateType>,
  projectIdFilter?: string,
): string {
  const projects = state.projects || []
  const rulesMap = resolveProjectCodingRulesMap(state)
  const targetProjects = projectIdFilter
    ? projects.filter(
        (p) =>
          p.projectId === projectIdFilter ||
          p.rootDir === projectIdFilter ||
          p.name === projectIdFilter,
      )
    : projects

  const blocks: string[] = []
  const renderedRuleIds = new Set<string>()

  for (const proj of targetProjects) {
    const lines: string[] = [
      `### Proyecto \`${proj.projectId}\` (${proj.name})`,
      `- **Raíz:** \`${proj.rootDir}\` | **Fuente:** \`${proj.sourceDirectory || 'src'}\` | **Tests:** \`${proj.testDirectory || 'tests'}\``,
      `- **Stack / Runtime:** ${proj.frameworkTitle} (\`${proj.runtime}\`, arquetipo \`${proj.archetype}\`${proj.packageManager ? `, PM: \`${proj.packageManager}\`` : ''})`,
    ]
    if (proj.buildCmd || proj.testCmd || proj.checkCmd) {
      lines.push(
        `- **Comandos verificados:** build=\`${proj.buildCmd || 'N/A'}\` | test=\`${proj.testCmd || 'N/A'}\`${proj.checkCmd ? ` | check=\`${proj.checkCmd}\`` : ''}${proj.coverageCmd ? ` | coverage=\`${proj.coverageCmd}\`` : ''}`,
      )
    }
    if (proj.wbsDirectories && proj.wbsDirectories.length > 0) {
      lines.push(`- **Carpetas scaffolding WBS:** ${proj.wbsDirectories.map((d) => `\`${d}\``).join(', ')}`)
    }
    if (proj.externalInterfaces && proj.externalInterfaces.length > 0) {
      lines.push(
        `- **Interfaces externas declaradas:** ${proj.externalInterfaces.map((e) => `${e.name} (${e.standard}${e.specPath ? `: ${e.specPath}` : ''})`).join('; ')}`,
      )
    }
    const rules = rulesMap[proj.projectId] || proj.codingRules
    if (rules) {
      renderedRuleIds.add(rules.projectId)
      if (rules.applicable) {
        if (rules.sourceConfigFiles.length > 0) {
          lines.push(`- **Configs de plataforma analizadas:** ${rules.sourceConfigFiles.map((f) => `\`${f}\``).join(', ')}`)
        }
        if (rules.compilerAndLanguageRules.length > 0) {
          lines.push(`- **Reglas de compilador y lenguaje:** ${rules.compilerAndLanguageRules.join(' | ')}`)
        }
        if (rules.forbiddenPatterns.length > 0) {
          lines.push(`- **Patrones prohibidos:** ${rules.forbiddenPatterns.join(' | ')}`)
        }
        if (rules.moduleAndImportConventions.length > 0) {
          lines.push(`- **Convenciones de módulos e imports:** ${rules.moduleAndImportConventions.join(' | ')}`)
        }
        if (rules.lintAndQualityRules.length > 0) {
          lines.push(`- **Reglas de linting y calidad:** ${rules.lintAndQualityRules.join(' | ')}`)
        }
        if (rules.testingRules.length > 0) {
          lines.push(`- **Requisitos de pruebas unitarias:** ${rules.testingRules.join(' | ')}`)
        }
      } else if (rules.summary) {
        lines.push(`- **Reglas de plataforma:** ${rules.summary}`)
      }
      const allowedPkgs = rules.allowedExternalPackages ?? proj.allowedExternalPackages
      if (Array.isArray(allowedPkgs)) {
        lines.push(
          `- **Paquetes externos permitidos (Fase 1.5 — lista cerrada):** ${allowedPkgs.length > 0 ? allowedPkgs.map((p) => `\`${p}\``).join(', ') : '(ninguno; usar solo stdlib/ficheros internos)'}`,
        )
      }
      const checkCmd = rules.checkCommand || proj.checkCmd
      if (checkCmd) {
        lines.push(`- **Comando de verificación rápida (\`checkCommand\`):** \`${checkCmd}\``)
      }
      const testCmd = rules.testCommand || proj.testCmd
      if (testCmd) {
        lines.push(`- **Comando de pruebas unitarias (\`testCommand\`):** \`${testCmd}\``)
      }
    } else if (Array.isArray(proj.allowedExternalPackages)) {
      lines.push(
        `- **Paquetes externos permitidos (Fase 1.5 — lista cerrada):** ${proj.allowedExternalPackages.length > 0 ? proj.allowedExternalPackages.map((p) => `\`${p}\``).join(', ') : '(ninguno; usar solo stdlib/ficheros internos)'}`,
      )
    }
    blocks.push(lines.join('\n'))
  }

  for (const [pid, rules] of Object.entries(rulesMap)) {
    if (renderedRuleIds.has(pid)) continue
    if (projectIdFilter && pid !== projectIdFilter && rules.projectRootDir !== projectIdFilter) continue
    if (!rules.applicable) continue
    const lines: string[] = [
      `### Reglas de Plataforma \`${pid}\` (${rules.stackTitle})`,
      ...(rules.compilerAndLanguageRules.length > 0
        ? [`- **Compilador y lenguaje:** ${rules.compilerAndLanguageRules.join(' | ')}`]
        : []),
      ...(rules.forbiddenPatterns.length > 0
        ? [`- **Patrones prohibidos:** ${rules.forbiddenPatterns.join(' | ')}`]
        : []),
      ...(rules.moduleAndImportConventions.length > 0
        ? [`- **Módulos e imports:** ${rules.moduleAndImportConventions.join(' | ')}`]
        : []),
      ...(rules.lintAndQualityRules.length > 0
        ? [`- **Reglas de linting y calidad:** ${rules.lintAndQualityRules.join(' | ')}`]
        : []),
      ...(rules.testingRules.length > 0
        ? [`- **Pruebas unitarias:** ${rules.testingRules.join(' | ')}`]
        : []),
    ]
    blocks.push(lines.join('\n'))
  }

  if (blocks.length === 0 && state.projectScaffold) {
    const sc = state.projectScaffold
    blocks.push(
      `### Plataforma Scaffolding Base (${sc.frameworkTitle})\n` +
        `- **Runtime:** \`${sc.runtime}\` | **Arquetipo:** \`${sc.archetype}\` | **Extensión:** \`${sc.fileExtension || 'ts'}\`\n` +
        `- **Directorios:** componentes=\`${sc.componentDirectory}\`, servicios=\`${sc.serviceDirectory}\`, tests=\`${sc.testDirectory}\`\n` +
        `- **Runner unitario:** \`${sc.testing?.unitTestRunner || 'N/A'}\` | **Build:** \`${sc.lifecycle?.buildCmd || 'N/A'}\` | **Test:** \`${sc.lifecycle?.testCmd || 'N/A'}\``,
    )
  }

  if (blocks.length === 0) return ''
  return `[REQUISITOS DE PLATAFORMA Y SCAFFOLDING GENERADOS EN FASE 1.5]\n${blocks.join('\n\n')}`
}

/**
 * Renderiza el bloque fijo `[S5]` con las reglas de codificación, compilación y pruebas
 * extraídas automáticamente en Fase 1.5. Se inyecta EXCLUSIVAMENTE en Fase 3 (`3_COMPONENT_CONSTRUCTION`),
 * sustituyendo a `[S4]` para mantener separado e inmutable el KV-cache del modelo de programación.
 */
export function renderProjectCodingRulesSection(
  rulesByProject: Record<string, ProjectCodingRulesProfile>,
): string {
  const projectIds = Object.keys(rulesByProject).sort((a, b) => a.localeCompare(b))
  if (projectIds.length === 0) return ''

  const blocks: string[] = [
    '[S5: REGLAS DE CODIFICACIÓN, COMPILACIÓN Y PRUEBAS DEL PROYECTO (FASE 1.5)]',
    'Cumplimiento OBLIGATORIO para todo archivo de implementación y pruebas unitarias generado o modificado en Fase 3:',
  ]

  for (const pid of projectIds) {
    const profile = rulesByProject[pid]
    if (!profile) continue

    if (!profile.applicable) {
      blocks.push(
        `- Proyecto \`${profile.projectId}\` (${profile.projectName}, carpeta \`${profile.projectRootDir}/\` | ${profile.stackTitle}): Sin restricciones adicionales de compilador/linter detectadas (${profile.summary}).`,
      )
      continue
    }

    const projLines: string[] = [
      `### Proyecto \`${profile.projectId}\` — ${profile.projectName} (\`${profile.projectRootDir}/\` | ${profile.stackTitle})`,
      `- Resumen: ${profile.summary}`,
      ...(profile.sourceConfigFiles.length > 0
        ? [`- Ficheros de configuración analizados: ${profile.sourceConfigFiles.map((f) => `\`${f}\``).join(', ')}`]
        : []),
    ]

    if (profile.compilerAndLanguageRules.length > 0) {
      projLines.push(
        `Reglas obligatorias de compilador y lenguaje:\n${profile.compilerAndLanguageRules.map((r) => `  - ${r}`).join('\n')}`,
      )
    }
    if (profile.forbiddenPatterns.length > 0) {
      projLines.push(
        `PATRONES PROHIBIDOS (rompen build/compilación):\n${profile.forbiddenPatterns.map((r) => `  - ${r}`).join('\n')}`,
      )
    }
    if (profile.moduleAndImportConventions.length > 0) {
      projLines.push(
        `Convenciones de módulos e imports:\n${profile.moduleAndImportConventions.map((r) => `  - ${r}`).join('\n')}`,
      )
    }
    if (profile.lintAndQualityRules.length > 0) {
      projLines.push(
        `Reglas de linter y calidad estática:\n${profile.lintAndQualityRules.map((r) => `  - ${r}`).join('\n')}`,
      )
    }
    if (profile.testingRules.length > 0) {
      projLines.push(
        `Reglas obligatorias para pruebas unitarias:\n${profile.testingRules.map((r) => `  - ${r}`).join('\n')}`,
      )
    }
    if (profile.observedToolchain && profile.observedToolchain.length > 0) {
      projLines.push(`- Toolchain observado: ${profile.observedToolchain.join(' | ')}`)
    }
    if (Array.isArray(profile.allowedExternalPackages)) {
      projLines.push(
        `- Paquetes externos permitidos (lista cerrada de Fase 1.5 — NO importar paquetes fuera de esta lista salvo stdlib): ${profile.allowedExternalPackages.length > 0 ? profile.allowedExternalPackages.join(', ') : '(ninguno)'}`,
      )
    }
    if (profile.checkCommand) {
      projLines.push(`- Comando de verificación rápida: \`${profile.checkCommand}\``)
    }
    if (profile.testCommand) {
      projLines.push(`- Comando de pruebas unitarias: \`${profile.testCommand}\``)
    }

    blocks.push(projLines.join('\n'))
  }

  return blocks.join('\n\n')
}

/**
 * Construye MESSAGE 0 (role: 'system') 100% determinista e inmutable por perfil de modelo
 * para maximizar el Prefix / KV Cache y el estado recurrente de Gated DeltaNet:
 * - Fases de Diseño/Auditoría/Razonamiento (2, 4, 5, 6): `[S1] + [S2] + [S3] + [S4]` (sin `[S5]`).
 * - Fase 3 (Programación y Pruebas Unitarias): `[S1] + [S2] + [S3] + [S5]` (sin `[S4]`, preservando un KV-cache dedicado para el modelo de programación).
 */
export function buildFixedSystemPrefix(
  state: Partial<SDLCStateType>,
  options?: { sdlcPhase?: SdlcPhase },
): {
  systemPrompt: string
  systemHarnessTokens: number
  systemGlobalLessonsTokens: number
  systemPhase0Tokens: number
  systemPhase1Tokens: number
  systemCodingRulesTokens: number
  systemPrefixFingerprint: string
} {
  const isCodingPhase = options?.sdlcPhase === '3_COMPONENT_CONSTRUCTION'
  const s1 = HARNESS_FIXED_GLOBAL_RULES
  const s2 = renderGlobalLessonsSection(state.initialGlobalLessons || [])

  const hasPhase0Source = Boolean(
    state.globalPhase0Anchor ||
    state.phase0Data ||
    (state.useCases && state.useCases.length > 0),
  )
  const effectivePhase0 = state.globalPhase0Anchor ?? (hasPhase0Source ? buildGlobalPhase0Anchor(state) : null)
  const s3 = effectivePhase0 ? renderPhase0AnchorSection(effectivePhase0) : ''
  const s4 = !isCodingPhase && state.globalPhase1Anchor ? renderPhase1AnchorSection(state.globalPhase1Anchor) : ''
  const s5 = isCodingPhase ? renderProjectCodingRulesSection(resolveProjectCodingRulesMap(state)) : ''

  const systemPrompt = [s1, s2, s3, s4, s5].filter(Boolean).join('\n\n')

  return {
    systemPrompt,
    systemHarnessTokens: estimateTextTokens(s1),
    systemGlobalLessonsTokens: estimateTextTokens(s2),
    systemPhase0Tokens: estimateTextTokens(s3),
    systemPhase1Tokens: estimateTextTokens(s4),
    systemCodingRulesTokens: estimateTextTokens(s5),
    systemPrefixFingerprint: computePrefixFingerprint(systemPrompt),
  }
}

/**
 * Renderiza únicamente el delta de lecciones descubiertas durante la sesión en curso
 * (que aún no están congeladas en `[S2]`), preservando intacto el caché de MESSAGE 0.
 */
export function formatSessionDeltaLessonsMarkdown(params: {
  initialGlobalLessons?: LearnedGuardrail[]
  sessionGuardrails?: LearnedGuardrail[]
  componentId?: string
}): string {
  const frozenKeys = new Set(
    (params.initialGlobalLessons || []).map((g) => normalizeGuardrailKey(g.rule)),
  )
  const seenDelta = new Set<string>()
  const applicable: LearnedGuardrail[] = []

  for (const g of params.sessionGuardrails || []) {
    const key = normalizeGuardrailKey(g.rule)
    if (!key || frozenKeys.has(key) || seenDelta.has(key)) continue
    if (g.scope === 'component' && (!params.componentId || g.componentId !== params.componentId)) {
      continue
    }
    seenDelta.add(key)
    applicable.push(g)
  }

  if (applicable.length === 0) return ''

  return (
    `[U2: NUEVAS LECCIONES APRENDIDAS EN ESTA SESIÓN]\n` +
    `Aplica estas reglas derivadas de errores ya resueltos en esta ejecución:\n` +
    applicable
      .map(
        (g) =>
          `- [${g.category}${g.scope === 'component' && g.componentId ? ` | ${g.componentId}` : ' | GLOBAL'}] ${g.rule.trim()}`,
      )
      .join('\n')
  )
}

/**
 * Formatea el slice determinista de scaffolding y restricciones de un componente (Fases 2 y 3).
 */
export function formatComponentScaffoldContractMarkdown(
  contract: ComponentScaffoldContract | null,
  dependencyDigests: ComponentInterfaceDigest[] = [],
): string {
  const sections: string[] = []

  if (contract) {
    const lines = [
      `[U3: SCAFFOLDING Y RESTRICCIONES DEL COMPONENTE \`${contract.componentId}\`]`,
      `- Componente: ${contract.componentName} (\`${contract.componentId}\`) | Origen: ${contract.phaseOrigin}`,
      `- Rutas asignadas: ${contract.allowedPaths.map((p) => `\`${p}\``).join(', ')}`,
      `- Directorios obligatorios: base=\`${contract.directoryConstraints.baseDir}/\`, tests=\`${contract.directoryConstraints.testDir}/\`${contract.directoryConstraints.fileExtension ? `, ext_por_defecto=\`${contract.directoryConstraints.fileExtension}\`` : ' (cada fichero debe declarar su extensión explícita acorde a su tecnología)'}`,
      `- Runtime y Marco: ${contract.runtimeConstraints.framework} (runtime: ${contract.runtimeConstraints.runtime}, UI: ${contract.runtimeConstraints.hasUI ? 'Sí' : 'No'})`,
      ...(contract.runtimeConstraints.allowedDependencies.length > 0
        ? [`- Dependencias npm/runtime autorizadas: ${contract.runtimeConstraints.allowedDependencies.join(', ')}`]
        : []),
      ...(contract.approvedApproachName ? [`- Enfoque Técnico Aprobado: ${contract.approvedApproachName}`] : []),
      ...(contract.approvedApproachDescription ? [`- Descripción Técnica: ${contract.approvedApproachDescription}`] : []),
      ...(contract.gatekeeperFeedback ? [`- Dictamen Gatekeeper: ${contract.gatekeeperFeedback}`] : []),
      ...(contract.technicalDebtNote ? [`- Deuda Técnica Transicional: ${contract.technicalDebtNote}`] : []),
    ]

    if (contract.contracts.length > 0) {
      lines.push(
        `Contratos de Interfaz Aprobados:\n${contract.contracts
          .map((c) => `\`\`\`yaml\n# Contrato: ${c.name}\n${c.schema}\n\`\`\``)
          .join('\n')}`,
      )
    }
    sections.push(lines.join('\n'))
  }

  if (dependencyDigests.length > 0) {
    const depBlocks = dependencyDigests.map((dep) => {
      const fileLines = dep.files
        .map((f) => {
          const exps = f.exports.length > 0 ? f.exports.join('; ') : 'sin exports explícitos'
          const sels = f.domSelectors && f.domSelectors.length > 0 ? ` | Selectores DOM: ${f.domSelectors.join(', ')}` : ''
          return `  * \`${f.path}\`: ${exps}${sels}`
        })
        .join('\n')
      return `- Dependencia verificada \`${dep.componentId}\` (${dep.componentName}) [${dep.status}]:\n${fileLines}`
    })
    sections.push(`[DEPENDENCIAS FIN-INICIO VERIFICADAS (FIRMAS REALES)]\n${depBlocks.join('\n')}`)
  }

  return sections.join('\n\n')
}

/**
 * Formatea el Atlas Comprimido de Interfaces de TODOS los componentes para Fase 4 (E2E) y Auto-reparación.
 * Ordenado topológicamente y acotado por presupuesto de tokens con compresión progresiva determinista.
 */
export function formatE2eInterfaceAtlasMarkdown(params: {
  digests: Record<string, ComponentInterfaceDigest>
  dagOrder?: string[]
  maxTokenBudget?: number
}): string {
  const { digests, dagOrder = [], maxTokenBudget = 3600 } = params
  const allIds = Object.keys(digests)
  if (allIds.length === 0) return ''

  const orderedIds: string[] = []
  for (const id of dagOrder) {
    if (digests[id] && !orderedIds.includes(id)) orderedIds.push(id)
  }
  for (const id of allIds.sort()) {
    if (!orderedIds.includes(id)) orderedIds.push(id)
  }

  const renderWithExportLimit = (maxExportsPerFile: number): string => {
    const blocks = orderedIds.map((id) => {
      const d = digests[id]
      const filesSummary = d.files
        .map((f) => {
          const shownExports = f.exports.slice(0, maxExportsPerFile)
          const overflow = f.exports.length - shownExports.length
          const exportsText =
            shownExports.length > 0
              ? `${shownExports.join(' | ')}${overflow > 0 ? ` (+${overflow} más)` : ''}`
              : 'módulo interno / entry point'
          const domText =
            f.domSelectors && f.domSelectors.length > 0
              ? `\n      DOM: ${f.domSelectors.slice(0, 12).join(', ')}`
              : ''
          const eventsText =
            f.events && f.events.length > 0
              ? `\n      Eventos: ${f.events.slice(0, 8).join(', ')}`
              : ''
          return `    - \`${f.path}\` (${f.language}): ${exportsText}${domText}${eventsText}`
        })
        .join('\n')

      return (
        `### Componente \`${d.componentId}\` — ${d.componentName} [${d.status}]\n` +
        `- Depende de: ${d.dependsOn.length > 0 ? d.dependsOn.join(', ') : 'ninguno'}\n` +
        `- Verificación unitaria: ${d.unitVerificationSummary}\n` +
        `- Interfaces y superficie observable:\n${filesSummary || '    - (sin archivos registrados)'}`
      )
    })

    return `[U3: ATLAS COMPRIMIDO DE INTERFACES DEL SISTEMA (${orderedIds.length} componentes)]\n${blocks.join('\n\n')}`
  }

  for (const limit of [24, 12, 6, 3]) {
    const candidate = renderWithExportLimit(limit)
    if (estimateTextTokens(candidate) <= maxTokenBudget) {
      return candidate
    }
  }

  const tightest = renderWithExportLimit(2)
  const maxChars = maxTokenBudget * 4
  return tightest.length > maxChars
    ? `${tightest.slice(0, maxChars)}\n... [Atlas comprimido al límite de presupuesto; usa fs_read_file para inspeccionar detalles puntuales]`
    : tightest
}

/**
 * Apartado especial de Ingeniería de Contexto:
 * Construye el protocolo determinista de Reconducción de Verificación y Caminos Alternativos
 * para desacoplar las limitaciones del sandbox de navegador/JS respecto a defectos reales del código.
 */
export function buildVerificationRoutingMarkdown(ctx?: VerificationRoutingContext | null): string {
  if (!ctx) return ''
  const lines = [
    `[ESTRATEGIA DE INGENIERÍA DE CONTEXTO — RECONDUCCIÓN DE VERIFICACIÓN Y CAMINOS ALTERNATIVOS]`,
    `- Método por defecto evaluado: \`${ctx.defaultMethod}\` -> ${ctx.defaultMethodViable
      ? 'VIABLE (entorno autocontenido compatible)'
      : `NO VIABLE (${ctx.unviabilityReason || 'código TypeScript modular o dependencias incompatibles con el sandbox de navegador'})`
    }`,
    `- Estado de Tether MCP (Ejecución CLI en Anfitrión): ${ctx.tetherAvailable
      ? `ACTIVO (\`${ctx.tetherToolName || 'mcp_tether'}\`) — disponible como camino alternativo directo`
      : 'NO ACTIVO (certeza de ausencia de daemon Tether conectado)'
    }`,
    ...(ctx.selectedShell ? [`- Intérprete / Shell seleccionado: \`${ctx.selectedShell}\`${ctx.workingDir ? ` (directorio: \`${ctx.workingDir}\`)` : ''}`] : []),
    `- Comando de verificación canónico del componente: \`${ctx.recommendedTestCommand}\``,
    `- Ruta operativa seleccionada: \`${ctx.activeRoute}\``,
    `Reglas de Reconducción por Herramientas:`,
    `  1. Si el método por defecto en sandbox no es viable y Tether MCP está ACTIVO: reconducir inmediatamente la prueba unitaria ejecutando \`${ctx.recommendedTestCommand}\` mediante Tether MCP y validando la salida con rigor LLD.`,
    `  2. Si el método por defecto en sandbox no es viable y existe certeza de que Tether MCP NO está activo: solicitar asistencia del usuario mediante \`${ctx.assistedHitlToolName}\` informando que la validación en sandbox no es viable y ofreciendo (a) conectar Tether MCP como método alternativo o (b) ejecutar manualmente \`${ctx.recommendedTestCommand}\` y entregar la salida en el ciclo HITL (tratada como herramienta equivalente a Tether).`,
    `  3. Si el entorno de prueba es viable (o la salida de Tether / Ejecución Manual Asistida reporta un error real de tipos, compilación o aserciones): realimentar el bucle de construcción para reparar el código fuente sin cortar el grafo.`,
  ]
  return lines.join('\n')
}

export interface AssemblePhaseContextParams {
  state: Partial<SDLCStateType>
  sdlcPhase?: SdlcPhase
  roleId: string
  rolePrologue: string
  roleAddendum?: string
  /** Suplemento MCP ya filtrado SOLO a servidores habilitados y validados (Tether, Context7, etc.) */
  validatedMcpSupplement?: string
  /** Lista de herramientas permitidas por rol (para aviso cuando stableToolCatalog esté activo) */
  allowedToolNames?: string[]
  stableToolCatalogActive?: boolean
  componentId?: string
  /** Bloque [U3] determinista recuperado de Engram (scaffolding por componente o Atlas E2E) */
  engramSliceMarkdown?: string
  /** Contenido variable recuperado de Engram (scope: scaffolding) en cada ejecución de Fase 1.5 */
  scaffoldingLessonsMarkdown?: string
  /** Apartado especial de Ingeniería de Contexto para reconducción de validación hacia caminos alternativos */
  verificationRouting?: VerificationRoutingContext
  /** Bloque [U4] tarea efímera del nodo actual */
  ephemeralTaskPrompt: string
  /** Segmento opcional efímero de trayectoria de auto-reparación intra-bucle */
  repairLedgerMarkdown?: string
}

/**
 * Ensamblador central `cache-first` de LocalLoop:
 * - MESSAGE 0 (`systemPrompt`): Prefijo global inmutable por perfil (`[S1]+[S2]+[S3]+[S4]` en Diseño/Auditoría; `[S1]+[S2]+[S3]+[S5]` en Fase 3 Programación)
 * - MESSAGE 1 (`userPrompt`): Prólogo de Rol efímero ([U1]) + Delta Lecciones ([U2]) + Slice Engram ([U3]) + Tarea ([U4])
 */
export function assemblePhaseContext(params: AssemblePhaseContextParams): AssembledPhaseContext {
  const fixed = buildFixedSystemPrefix(params.state, { sdlcPhase: params.sdlcPhase })

  // [U1] Prólogo de rol efímero (nunca propagable entre fases)
  const prologueParts: string[] = [
    `[U1: PRÓLOGO DE ROL DE FASE — EFÍMERO, NO PROPAGAR]`,
    params.rolePrologue.trim(),
  ]
  if (params.roleAddendum?.trim()) {
    prologueParts.push(params.roleAddendum.trim())
  }
  if (params.validatedMcpSupplement?.trim()) {
    prologueParts.push(params.validatedMcpSupplement.trim())
  }
  if (params.stableToolCatalogActive && params.allowedToolNames && params.allowedToolNames.length > 0) {
    prologueParts.push(
      `[HERRAMIENTAS AUTORIZADAS PARA TU ROL EN ESTA FASE]: ${[...params.allowedToolNames].sort().join(', ')}. No invoques herramientas fuera de esta lista.`,
    )
  }
  const u1 = prologueParts.join('\n\n')

  // [U2] Delta de lecciones aprendidas durante la sesión en curso
  const u2 = formatSessionDeltaLessonsMarkdown({
    initialGlobalLessons: params.state.initialGlobalLessons,
    sessionGuardrails: params.state.learnedGuardrails,
    componentId: params.componentId,
  })

  // [U3] Slice determinista de Engram + Lecciones variables de Scaffolding + Reconducción de Verificación
  const routingMd = buildVerificationRoutingMarkdown(params.verificationRouting)
  const u3 = [
    params.engramSliceMarkdown?.trim() || '',
    params.scaffoldingLessonsMarkdown?.trim() || '',
    routingMd.trim(),
  ]
    .filter(Boolean)
    .join('\n\n')

  // [U4] Tarea efímera del turno + RepairAttemptLedger (si aplica)
  const taskParts = [
    `[U4: TAREA EFÍMERA DEL TURNO ACTUAL]`,
    params.ephemeralTaskPrompt.trim(),
  ]
  if (params.repairLedgerMarkdown?.trim()) {
    taskParts.push(params.repairLedgerMarkdown.trim())
  }
  const u4 = taskParts.join('\n\n')

  const userPrompt = [u1, u2, u3, u4].filter(Boolean).join('\n\n---\n\n')

  const userRolePrologueTokens = estimateTextTokens(u1)
  const userSessionLessonsTokens = estimateTextTokens(u2)
  const userEngramSliceTokens = estimateTextTokens(u3)
  const userTaskAndRepairTokens = estimateTextTokens(u4)

  const breakdown: ContextTokenBreakdown = {
    sdlcPhase: params.sdlcPhase,
    roleId: params.roleId,
    componentId: params.componentId,
    systemHarnessTokens: fixed.systemHarnessTokens,
    systemGlobalLessonsTokens: fixed.systemGlobalLessonsTokens,
    systemPhase0Tokens: fixed.systemPhase0Tokens,
    systemPhase1Tokens: fixed.systemPhase1Tokens,
    systemCodingRulesTokens: fixed.systemCodingRulesTokens,
    userRolePrologueTokens,
    userSessionLessonsTokens,
    userEngramSliceTokens,
    userTaskAndRepairTokens,
    totalEstimatedTokens:
      fixed.systemHarnessTokens +
      fixed.systemGlobalLessonsTokens +
      fixed.systemPhase0Tokens +
      fixed.systemPhase1Tokens +
      fixed.systemCodingRulesTokens +
      userRolePrologueTokens +
      userSessionLessonsTokens +
      userEngramSliceTokens +
      userTaskAndRepairTokens,
    systemPrefixFingerprint: fixed.systemPrefixFingerprint,
  }

  trace('context.assembled', { ...breakdown })

  return {
    systemPrompt: fixed.systemPrompt,
    userPrompt,
    roleId: params.roleId,
    allowedToolNames: params.allowedToolNames ? [...params.allowedToolNames].sort() : undefined,
    breakdown,
  }
}

export interface ScopedPhase1ComponentTestContext {
  componentId: string
  projectRootDir: string
  projectName: string
  stackTitle: string
  runtime: string
  archetype: string
  packageManager: string
  testRunner: string
  testDir: string
  declaredSetupCmd: string
  declaredTestCmd: string
  declaredBuildCmd: string
  declaredCoverageCmd: string
  declaredDependencies: string[]
  externalPackagesImported: string[]
  missingDeclaredPackages: string[]
  componentBlueprint: string
  implFilePaths: string[]
  testFilePaths: string[]
  codingRules?: ProjectCodingRulesProfile
  contextMarkdown: string
}

const NODE_BUILTIN_MODULES_SET = new Set([
  'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console', 'constants',
  'crypto', 'dgram', 'diagnostics_channel', 'dns', 'domain', 'events', 'fs', 'http',
  'http2', 'https', 'inspector', 'module', 'net', 'os', 'path', 'perf_hooks', 'process',
  'punycode', 'querystring', 'readline', 'repl', 'stream', 'string_decoder', 'sys',
  'test', 'timers', 'tls', 'trace_events', 'tty', 'url', 'util', 'v8', 'vm', 'wasi',
  'worker_threads', 'zlib',
])

const PYTHON_STDLIB_SET = new Set([
  'abc', 'argparse', 'asyncio', 'base64', 'collections', 'contextlib', 'copy', 'csv',
  'dataclasses', 'datetime', 'decimal', 'enum', 'functools', 'glob', 'hashlib', 'hmac',
  'http', 'importlib', 'inspect', 'io', 'itertools', 'json', 'logging', 'math', 'os',
  'pathlib', 'pickle', 'platform', 'queue', 'random', 're', 'secrets', 'shutil', 'signal',
  'socket', 'sqlite3', 'ssl', 'statistics', 'string', 'struct', 'subprocess', 'sys',
  'tempfile', 'threading', 'time', 'traceback', 'typing', 'unittest', 'urllib', 'uuid',
  'warnings', 'weakref', 'xml', 'zipfile',
])

function normalizeJsPackageName(specifier: string): string | null {
  const clean = specifier.trim()
  if (!clean || clean.startsWith('.') || clean.startsWith('/') || clean.startsWith('#') || clean.startsWith('node:')) {
    return null
  }
  if (/^(?:virtual:|@\/|~\/|src\/|app\/|lib\/|tests\/)/i.test(clean)) return null
  if (clean.startsWith('@')) {
    const parts = clean.split('/')
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null
  }
  const pkg = clean.split('/')[0]
  if (!pkg || NODE_BUILTIN_MODULES_SET.has(pkg) || /^(?:dom|html|browser|std)$/i.test(pkg)) {
    return null
  }
  return pkg
}

/**
 * Extrae de forma determinista (0 llamadas LLM) los nombres de librerías/paquetes públicos
 * importados por los ficheros (implementación y tests) de un componente para validar
 * si requieren instalación previa desde repositorios públicos antes de build y tests.
 */
export function extractPublicImportedPackagesFromFiles(
  files: Array<{ path: string; content: string }>,
): string[] {
  const pkgs = new Set<string>()

  for (const file of files || []) {
    const path = (file.path || '').toLowerCase()
    const content = file.content || ''
    if (!content.trim()) continue

    // JS / TS / JSX / TSX / Vue / Svelte
    if (/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|svelte)$/i.test(path)) {
      const importFromRe = /\b(?:import|export)\s+(?:type\s+)?[\s\S]*?\bfrom\s+['"]([^'"]+)['"]/g
      let m: RegExpExecArray | null
      while ((m = importFromRe.exec(content)) !== null) {
        const pkg = normalizeJsPackageName(m[1])
        if (pkg) pkgs.add(pkg)
      }
      const sideEffectImportRe = /^\s*import\s+['"]([^'"]+)['"]/gm
      while ((m = sideEffectImportRe.exec(content)) !== null) {
        const pkg = normalizeJsPackageName(m[1])
        if (pkg) pkgs.add(pkg)
      }
      const requireRe = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g
      while ((m = requireRe.exec(content)) !== null) {
        const pkg = normalizeJsPackageName(m[1])
        if (pkg) pkgs.add(pkg)
      }
      continue
    }

    // Python
    if (path.endsWith('.py')) {
      const pyImportRe = /^\s*(?:from\s+([a-zA-Z0-9_]+)(?:\.[a-zA-Z0-9_.]+)?\s+import|import\s+([a-zA-Z0-9_]+))/gm
      let m: RegExpExecArray | null
      while ((m = pyImportRe.exec(content)) !== null) {
        const mod = (m[1] || m[2] || '').trim()
        if (mod && !mod.startsWith('_') && !PYTHON_STDLIB_SET.has(mod) && mod !== 'app' && mod !== 'src') {
          pkgs.add(mod)
        }
      }
      continue
    }

    // Go (módulos externos con dominio tipo github.com/..., golang.org/...)
    if (path.endsWith('.go')) {
      const goImportRe = /"([a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\/[^"]+)"/g
      let m: RegExpExecArray | null
      while ((m = goImportRe.exec(content)) !== null) {
        if (m[1]) pkgs.add(m[1])
      }
      continue
    }

    // Dart / Flutter
    if (path.endsWith('.dart')) {
      const dartPkgRe = /^\s*import\s+['"]package:([a-zA-Z0-9_]+)\//gm
      let m: RegExpExecArray | null
      while ((m = dartPkgRe.exec(content)) !== null) {
        const pkg = m[1]?.trim()
        if (pkg && pkg !== 'flutter' && pkg !== 'flutter_test') {
          pkgs.add(pkg)
        }
      }
    }
  }

  return Array.from(pkgs).sort()
}

/**
 * Construye un slice mínimo y acotado del contexto de Fase 1 correspondiente EXCLUSIVAMENTE
 * al componente concreto a validar en Paso 3.2 (Validación mediante instalación previa, build y tests).
 * Evita inyectar Fase 0 completa, architectureOverview global o blueprints de otros componentes,
 * minimizando drásticamente el prefill en el modelo principal (`primary`).
 */
export function buildScopedPhase1ComponentTestContext(params: {
  state: Partial<SDLCStateType>
  compId: string
  comp: ComponentNode
}): ScopedPhase1ComponentTestContext {
  const { state, compId, comp } = params
  const projectCtx = resolveComponentProjectContext(comp, {
    projects: state.projects || [],
    projectScaffold: state.projectScaffold ?? null,
  })
  const ownerProject = projectCtx.ownerProject
  const projectRootDir = projectCtx.projectRootDir || '.'
  const projectName = ownerProject?.name || 'principal'

  const phase1Anchor = state.globalPhase1Anchor
  const p1Stack = phase1Anchor?.stackAndConventions

  const stackTitle =
    ownerProject?.frameworkTitle ||
    state.frameworkConfig?.framework ||
    state.projectScaffold?.frameworkTitle ||
    p1Stack?.framework ||
    state.marketArchStandard ||
    'Stack del proyecto'
  const runtime =
    ownerProject?.runtime ||
    state.projectScaffold?.runtime ||
    state.frameworkConfig?.runtime ||
    p1Stack?.runtime ||
    'desconocido'
  const archetype =
    ownerProject?.archetype ||
    state.projectScaffold?.archetype ||
    state.frameworkConfig?.archetype ||
    p1Stack?.archetype ||
    'GENERAL'
  const packageManager =
    ownerProject?.packageManager ||
    state.frameworkConfig?.packageManager ||
    state.projectScaffold?.packageManager ||
    p1Stack?.packageManager ||
    ''
  const testRunner =
    state.projectScaffold?.testing?.unitTestRunner ||
    state.frameworkConfig?.testRunner ||
    p1Stack?.testRunner ||
    ''
  const declaredSetupCmd =
    ownerProject?.setupCmd ||
    state.projectScaffold?.lifecycle?.setupCmd ||
    p1Stack?.lifecycleCommands?.setup ||
    ''
  const declaredTestCmd =
    ownerProject?.testCmd ||
    state.projectScaffold?.lifecycle?.testCmd ||
    state.frameworkConfig?.testCommand ||
    p1Stack?.lifecycleCommands?.test ||
    ''
  const declaredBuildCmd =
    ownerProject?.buildCmd ||
    state.frameworkConfig?.buildCommand ||
    state.projectScaffold?.lifecycle?.buildCmd ||
    ''
  const declaredCoverageCmd =
    ownerProject?.coverageCmd ||
    state.projectScaffold?.lifecycle?.coverageCmd ||
    ''

  const declaredDepsSet = new Set<string>([
    ...Object.keys(state.projectScaffold?.dependencies?.runtime || {}),
    ...Object.keys(state.projectScaffold?.dependencies?.devOrTest || {}),
    ...Object.keys(state.declaredDependencies || {}),
    ...Object.keys(state.declaredDevDependencies || {}),
    ...Object.keys(p1Stack?.declaredDependencies || {}),
    ...Object.keys(p1Stack?.declaredDevDependencies || {}),
  ])
  const declaredDependencies = Array.from(declaredDepsSet).sort()

  const compFiles = comp.files || []
  const testFilePaths = compFiles
    .filter((f) => isTestFilePath(f.path, projectCtx.testDir))
    .map((f) => f.path)
  const implFilePaths = compFiles
    .filter((f) => !isTestFilePath(f.path, projectCtx.testDir))
    .map((f) => f.path)

  const externalPackagesImported = extractPublicImportedPackagesFromFiles(compFiles)
  const declaredLower = new Set(declaredDependencies.map((d) => d.toLowerCase()))
  const missingDeclaredPackages = externalPackagesImported.filter(
    (pkg) => !declaredLower.has(pkg.toLowerCase()),
  )

  const componentBlueprint =
    phase1Anchor?.componentBlueprints?.[compId] ||
    `${comp.name} (${compId}) | Responsabilidad: ${comp.description}${
      comp.dependsOn && comp.dependsOn.length > 0
        ? ` | Depende de: ${comp.dependsOn.join(', ')}`
        : ''
    }`

  const codingRulesMap = resolveProjectCodingRulesMap(state)
  const ownerCodingRules =
    (ownerProject?.projectId ? codingRulesMap[ownerProject.projectId] : undefined) ||
    (comp.projectId ? codingRulesMap[comp.projectId] : undefined) ||
    ownerProject?.codingRules

  const hitlDirectives = phase1Anchor?.userHitlDirectives?.trim()
  const lines: string[] = [
    `[CONTEXTO ACOTADO DE FASE 1 — COMPONENTE \`${compId}\`]`,
    `- Componente: ${comp.name} (\`${compId}\`)`,
    `- Alcance de Fase 1 del componente: ${componentBlueprint}`,
    `- Proyecto propietario: ${projectName} | Carpeta raíz (\`workingDir\`): \`${projectRootDir}\``,
    `- Stack / Tecnología: ${stackTitle} | Runtime: ${runtime} | Arquetipo: ${archetype}${packageManager ? ` | Gestor: ${packageManager}` : ''}${testRunner ? ` | TestRunner: ${testRunner}` : ''}`,
    `- Directorio de pruebas: \`${projectCtx.testDir}\``,
    ...(declaredSetupCmd ? [`- Comando de instalación/setup declarado: \`${declaredSetupCmd}\``] : []),
    ...(declaredBuildCmd ? [`- Comando de build/compilación declarado (OBLIGATORIO antes de tests): \`${declaredBuildCmd}\``] : []),
    ...(declaredTestCmd ? [`- Comando de test declarado: \`${declaredTestCmd}\``] : []),
    ...(declaredCoverageCmd ? [`- Comando de cobertura declarado: \`${declaredCoverageCmd}\``] : []),
    ...(declaredDependencies.length > 0
      ? [`- Librerías declaradas en manifiestos del proyecto: ${declaredDependencies.join(', ')}`]
      : []),
    `- Librerías externas/públicas importadas por este componente (código + tests): ${externalPackagesImported.length > 0 ? externalPackagesImported.join(', ') : '(ninguna detectada)'}`,
    ...(missingDeclaredPackages.length > 0
      ? [`- ⚠️ Librerías públicas importadas NO presentes aún en manifiestos (requieren instalación previa antes de build y tests): ${missingDeclaredPackages.join(', ')}`]
      : []),
    ...(hitlDirectives ? [`- Directrices HITL Fase 1: ${hitlDirectives.slice(0, 320)}`] : []),
    `- Ficheros de implementación del componente: ${implFilePaths.map((p) => `\`${p}\``).join(', ') || '(ninguno registrado)'}`,
    `- Ficheros de pruebas unitarias del componente: ${testFilePaths.map((p) => `\`${p}\``).join(', ') || '(ninguno registrado)'}`,
  ]

  if (ownerCodingRules?.applicable) {
    const testAndBuildRules = [
      ...ownerCodingRules.testingRules,
      ...ownerCodingRules.compilerAndLanguageRules.slice(0, 3),
    ]
    if (testAndBuildRules.length > 0) {
      lines.push(
        '',
        `[REGLAS DE PRUEBAS Y COMPILACIÓN DEL PROYECTO (FASE 1.5 — \`${ownerCodingRules.projectId}\`)]`,
        ...testAndBuildRules.map((r) => `- ${r}`),
      )
    }
  }

  return {
    componentId: compId,
    projectRootDir,
    projectName,
    stackTitle,
    runtime,
    archetype,
    packageManager,
    testRunner,
    testDir: projectCtx.testDir,
    declaredSetupCmd,
    declaredTestCmd,
    declaredBuildCmd,
    declaredCoverageCmd,
    declaredDependencies,
    externalPackagesImported,
    missingDeclaredPackages,
    componentBlueprint,
    implFilePaths,
    testFilePaths,
    ...(ownerCodingRules ? { codingRules: ownerCodingRules } : {}),
    contextMarkdown: lines.join('\n'),
  }
}
