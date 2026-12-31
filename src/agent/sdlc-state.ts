import { Annotation } from '@langchain/langgraph'
import type { ChatMessage, ParsedToolCall } from '../llm/llm-client'
import type { AtomicTestEvidence } from '../memory/engram-memory'
import type {
  ComponentInterfaceDigest,
  GlobalPhase0Anchor,
  GlobalPhase1DesignAnchor,
  LearnedGuardrail,
  ProjectCodingRulesProfile,
  TogafMcpArchitectureSnapshot,
} from './context/types'
import {
  DEFAULT_ARCHITECTURE_STANDARD,
  type ArchitectureSourceMode,
} from './sdlc/architecture-standards'
import type {
  ComponentFixSpec,
  ComponentTechnicalSpec,
} from './sdlc/contracts/technical-spec-schema'

export type {
  AssembledPhaseContext,
  ComponentInterfaceDigest,
  ComponentInterfaceDigestFile,
  ComponentScaffoldContract,
  ContextTokenBreakdown,
  GlobalPhase0Anchor,
  GlobalPhase1DesignAnchor,
  LearnedGuardrail,
  ProjectCodingRulesProfile,
  RepairAttemptEntry,
  RepairAttemptLedger,
  ScopedArtifactType,
  TogafMcpArchitectureSnapshot,
  VerificationRoutingContext,
} from './context/types'
export type { ArchitectureSourceMode } from './sdlc/architecture-standards'
export type {
  ComponentFixSpec,
  ComponentTechnicalSpec,
  DesignCoordinationReportJson,
  DesignValidationIssue,
  PartialFileSpecJson,
} from './sdlc/contracts/technical-spec-schema'

export type SdlcPhase =
  | '0_DISCOVERY_RIGOR'
  | '1_STRATEGY_AND_PLAN'
  | '1_5_PROJECT_SCAFFOLDING'
  | '2_TECHNICAL_DESIGN_GATE'
  | '3_COMPONENT_CONSTRUCTION'
  | '4_E2E_BUSINESS_AUDIT'
  | '5_STRATEGIC_RESILIENCE'
  | '6_DOCUMENTATION_PROJECTION'
  | 'COMPLETED'

/**
 * Modo de interrupción HITL configurable por el director de proyecto:
 * - 'full': pausa en todos los puntos HITL (incluyendo revisión de Diseño Técnico Fase 2).
 * - 'critical_only': solo detiene en decisiones críticas (arquitectura Fase 1, ausencia de Tether/fallo compilación, dispensa cobertura 75-85% y aprobación final de negocio).
 */
export type HitlInterruptionMode = 'full' | 'critical_only'

export type ShellInterpreter = 'bash' | 'cmd' | 'powershell'

export type Phase1_5Step =
  | 'tether_check'
  | 'mkdir_root'
  | 'base_scaffold'
  | 'extra_dirs'
  | 'initial_build'
  | 'coding_rules_analysis'

export interface ScaffoldingCursorState {
  projectIndex: number
  step: Phase1_5Step
  interpreter?: ShellInterpreter
  lastAttemptedCommand?: string
  lastFailureOutput?: string
  lastFailureExitCode?: number
  lastFailureReason?: string
  hitlTrigger?: 'tether_missing' | 'no_noninteractive_command' | 'tether_failed' | 'mandatory_initial_build'
  lastHitlInstructions?: string
}

export interface ScaffoldingStepEvidence {
  status: 'verified' | 'not_needed' | 'pending'
  via: 'tether' | 'hitl' | 'inspection'
  /** Paso A: comando o evaluación automática intentada previamente antes de escalar a HITL (si aplica). */
  attemptedAutoCommand?: string
  /** Paso B: resultado / salida del intento automático previo. */
  attemptedAutoExitCode?: number
  attemptedAutoSummary?: string
  attemptedAutoOutput?: string
  /** Justificación explícita de por qué se accedió (o no) al flujo HITL. */
  hitlEntryReason?: string
  /** Paso C: comando definitivo con el que se confirmó el resultado OK. */
  command?: string
  /** Paso D: resultado definitivo confirmado OK. */
  exitCode?: number
  summary: string
  output?: string
  directorySnapshot?: string
  /** Paso E: lección aprendida registrada en Engram (scope: scaffolding), si corresponde. */
  learnedLessonSummary?: string
  completedAt: string
}

export interface ProjectScaffoldingEvidences {
  baseScaffold?: ScaffoldingStepEvidence
  extraDirs?: ScaffoldingStepEvidence
  initialBuild?: ScaffoldingStepEvidence
  codingRulesAnalysis?: ScaffoldingStepEvidence
}

export interface ProjectWorkspaceSpec {
  projectId: string
  name: string
  /** Carpeta raíz relativa al workspace (ej. 'mi-app', 'apps/web', 'services/billing') */
  rootDir: string
  /** Carpeta de código fuente relativa a `rootDir` (ej. 'src', 'app', 'pkg') */
  sourceDirectory?: string
  /** Carpeta de pruebas unitarias relativa a `rootDir` (ej. 'tests', 'src/tests', '__tests__') */
  testDirectory?: string
  runtime: string
  archetype: string
  frameworkTitle: string
  hasUI: boolean
  packageManager?: string
  /** Estructura de carpetas sugerida en la arquitectura de Fase 1 (texto o lista) */
  suggestedStructure?: string
  /** IDs de los componentes del DAG asignados a este proyecto */
  componentIds?: string[]
  /** Intérprete de comandos detectado o utilizado en Tether para este proyecto */
  interpreter?: ShellInterpreter
  /** Generador estándar de estructura para la tecnología (ej. 'pnpm create vite . --template react-ts', 'dotnet new webapi', 'go mod init ...') */
  standardGeneratorCmd?: string
  /** Carpetas iniciales del WBS/módulos derivadas del entregable de Fase 1 que deben crearse por comando CLI */
  wbsDirectories?: string[]
  /** Ficheros o rutas mínimas esperadas tras ejecutar el generador y crear la estructura WBS */
  expectedFiles?: string[]
  setupCmd?: string
  buildCmd?: string
  /** Comando agnóstico de verificación/compilación rápida extraído en Fase 1.5 */
  checkCmd?: string
  testCmd?: string
  coverageCmd?: string
  /** Paquetes externos permitidos extraídos estrictamente de los manifiestos reales de Fase 1.5 */
  allowedExternalPackages?: string[]
  externalInterfaces?: Array<{
    name: string
    standard: 'openapi' | 'asyncapi' | 'json-schema' | 'graphql' | 'protobuf'
    specPath?: string
  }>
  baseScaffoldValidated?: boolean
  extraDirsValidated?: boolean
  initialBuildValidated?: boolean
  codingRulesValidated?: boolean
  scaffoldValidated?: boolean
  scaffoldValidationOutput?: string
  /** Reglas de codificación, compilación y pruebas extraídas automáticamente tras el build inicial de Fase 1.5 */
  codingRules?: ProjectCodingRulesProfile
  /** Evidencias acumuladas de los puntos de Fase 1.5 (persisten entre pausas HITL en checkpoint). */
  scaffoldingEvidences?: ProjectScaffoldingEvidences
}

export interface FileImplementationSpec {
  path: string
  projectId?: string
  moduleOrPackage?: string
  classesOrSymbols: string[]
  responsibility: string
  dddLayer?: 'domain' | 'application' | 'infrastructure' | 'presentation' | 'test'
  internalDependencies?: string[]
  externalApiDependencies?: string[]
}

export interface ExternalUiComponentSpec {
  componentName: string
  purpose: string
  visualHierarchy: string
  propsOrInputs: string[]
  states: string[]
  eventsAndInteractions: string[]
}

export interface TechnicalSpecArtifactRef {
  componentId: string
  projectId?: string
  specFilePath: string
  /** Contrato determinista JSON del componente (`<compId>.spec.json`) — fuente de verdad canónica. */
  specJson?: ComponentTechnicalSpec
  /** Ruta de especificación adicional de corrección en remediaciones Fase 5 (`<compId>.fix.spec.json` o `.fix.spec.md` legacy) */
  fixSpecFilePath?: string
  /** Contrato determinista JSON de remediación (`<compId>.fix.spec.json`). */
  fixSpecJson?: ComponentFixSpec
  /** Rutas de especificaciones adicionales por fichero en remediaciones Fase 5 (`[file].fix.spec.json` o `.md` legacy) */
  fixSpecFilePaths?: string[]
  /** Rutas de especificaciones parciales generadas antes de invocar cada sub-agente (`[file].partial.spec.json` o `.md` legacy) */
  partialSpecPaths?: string[]
  /** Rutas de logs de ejecución de sub-agentes (`[file].execution.logs.md`) */
  executionLogPaths?: string[]
  externalDesignFilePath?: string
  /** Proyección Markdown (o contenido legacy `.spec.md` para retrocompatibilidad con sesiones guardadas). */
  specMarkdown?: string
  fileInventory: FileImplementationSpec[]
  externalUiComponents?: ExternalUiComponentSpec[]
  updatedAt: string
}

export interface BusinessUseCase {
  id: string
  title: string
  actor: string
  happyPath: string[]
  exceptions: string[]
  expectedBusinessOutcome: string
  acceptanceCriteriaGherkin: string
}

// -------------------------------------------------------------------------------------
// ESPECIFICACIÓN DETALLADA EN 3 PASOS PARA LA FASE 0
// -------------------------------------------------------------------------------------

// Paso 1: Necesidades de Negocio
export interface BusinessNeedItem {
  id: string
  description: string
  expectedImpact: string
}

export interface Phase0DesignDocument {
  name: string
  mimeType: string
  dataUrl: string
  size?: number
  description?: string
}

export interface Phase0Step1BusinessNeeds {
  featureTitle?: string
  rawBusinessLanguageText: string
  designDocument?: Phase0DesignDocument
  needsList: BusinessNeedItem[]
}

// Paso 2: Arquitectura Empresarial (Plantilla de Caso de Negocio)
export interface ArchitectureSituation {
  title: string
  description: string
  limitationsOrCapabilities: string[]
}

export interface Phase0Step2EnterpriseArch {
  /** Origen exclusivo de arquitectura: estándar de la lista o MCP corporativo TOGAF */
  architectureSource?: ArchitectureSourceMode
  marketStandard: string
  mcpUrl?: string
  /** Principios y artefactos descargados del servidor MCP TOGAF en Fase 0 */
  togafMcpArtifacts?: TogafMcpArchitectureSnapshot
  currentSituation: ArchitectureSituation // As-Is (Soluciones actuales y limitaciones que imponen al negocio)
  desiredSituation: ArchitectureSituation // To-Be (Soluciones futuras y capacidades objetivo)
  transitionSituation?: ArchitectureSituation // Transición (Estadio intermedio de transición si aplica)
}

// Paso 3: Arquitectura de Soluciones & Componentes a Definir / Evolucionar
export interface SolutionComponentMapping {
  componentId: string
  name: string
  action: 'CREATE' | 'EVOLVE'
  targetState: 'DESIRED' | 'TRANSITION'
  description: string
  dependsOn: string[] // Dependencias Fin-Inicio
}

export interface Phase0Step3SolutionArch {
  featureComponentMappings: SolutionComponentMapping[]
}

export interface Phase0ThreeStepData {
  step1: Phase0Step1BusinessNeeds
  step2: Phase0Step2EnterpriseArch
  step3: Phase0Step3SolutionArch
}

export interface GeneratedComponentFile {
  path: string
  content: string
  description?: string
}

export interface ComponentDataUsageSpec {
  /** Nombre funcional del dato o información requerida (lenguaje de negocio, sin tipos de código) */
  info: string
  /** Cómo se usa, valida o transforma esta información en la funcionalidad */
  howUsed: string
  /** Por qué es necesaria esta información para cumplir el objetivo funcional */
  whyRequired: string
}

export interface ComponentFunctionalitySpec {
  /** Identificador corto único dentro del componente (ej. "F1", "F2") */
  id: string
  /** Nombre breve e imperativo de la funcionalidad */
  name: string
  /** Descripción funcional clara: qué hace y qué resultado funcional produce */
  description: string
  /** Lista telegráfica de validaciones y reglas de negocio obligatorias */
  validations: string[]
  /** Información que requiere la funcionalidad, explicando cómo y por qué se usa */
  dataUsage: ComponentDataUsageSpec[]
}

export interface ComponentDependencyJustification {
  /** ID exacto del componente del DAG del que depende */
  targetComponentId: string
  /** Por qué se usa este componente (capacidad o responsabilidad delegada) */
  whyUsed: string
  /** En qué casos/escenarios concretos se invoca (referenciando IDs F1..Fn si aplica) */
  whenUsedCases: string[]
}

export interface ComponentNode {
  id: string
  name: string
  description: string
  /** Módulo lógico asignado en Fase 1 (ej. "Módulo B · Capacidad de organización") */
  module?: string
  /** Catálogo funcional completo definido en Fase 1 (funcionalidades, validaciones y uso de información) */
  functionalities?: ComponentFunctionalitySpec[]
  /** Justificación explícita de cada dependencia en `dependsOn` (por qué se usa y en qué casos) */
  dependencyJustifications?: ComponentDependencyJustification[]
  /** Identificador de proyecto en entornos multi-proyecto (opcional en mono-proyecto) */
  projectId?: string
  /** Carpeta raíz del proyecto dentro del workspace para acotar la visibilidad de Fase 2 y Fase 3 */
  projectRootDir?: string
  /** Ruta del fichero revisable de especificación técnica en .localloop/[proyecto/]doc/fase-2-diseno-tecnico/ */
  specFilePath?: string
  /** Ruta de especificación adicional de corrección (Fase 5 -> Fase 2) */
  fixSpecFilePath?: string
  /** Rutas de especificaciones adicionales por fichero (`[file].fix.spec.md`) en remediación Fase 5 */
  fixSpecFilePaths?: string[]
  /** Inventario cerrado de ficheros y funcionalidades derivadas del Diseño Técnico */
  fileInventory?: FileImplementationSpec[]
  targetPath?: string
  /** Rutas de todos los archivos generados si el componente es multi-fichero */
  targetPaths?: string[]
  /** Ficheros generados con su contenido y descripción */
  files?: GeneratedComponentFile[]
  targetState?: 'DESIRED' | 'TRANSITION'
  /** Alcance de remediación cuando el nodo representa una iteración transversal de integración */
  remediationScope?: 'single_component' | 'cross_component_integration'
  /** IDs de componentes que deben estar en estado VERIFIED antes de poder iniciar este componente (Fin-Inicio) */
  dependsOn: string[]
  /** Motivos concretos del último fallo de construcción en Fase 2.3 (evita fallback ciego en Fase 5). */
  lastBuildFailureReasons?: string[]
  /** Errores concretos por fichero (sub-agentes fallidos o checkCommand) del último fallo de Fase 2.3. */
  lastBuildErrorsByFile?: Record<string, string[]>
  status:
    | 'BLOCKED'
    | 'READY'
    | 'IN_DESIGN'
    | 'DESIGN_PENDING_APPROVAL'
    | 'DESIGN_APPROVED'
    | 'IN_BUILD'
    | 'UNIT_TESTING'
    | 'VERIFIED'
    | 'FAILED'
}

export interface TechnicalDesignProposal {
  componentId: string
  approachName: string
  isChosen: boolean
  description: string
  contracts: Array<{ name: string; schema: string }>
  dependencies: string[]
  tradeOffAnalysis?: string
}

export interface TechnicalDebtRecord {
  id: string
  componentId: string
  title: string
  description: string
  riskLevel: 'BAJO' | 'MEDIO' | 'ALTO'
  mitigationPlan: string
  syncedToMcp: boolean
  createdAt: string
}

export interface Phase2GatekeeperConflictItem {
  id: string
  point: string
  expectedImpact: string
}

export interface PendingPhase2GatekeeperHitl {
  componentId: string
  componentName: string
  /** Fase que originó la pausa HITL: validación de contrato en Fase 2.1 o coordinación/gatekeeper en Fase 2.2. */
  origin?: 'phase2_1_design' | 'phase2_2_coordination'
  /** Indica en Fase 2.1 si existe un borrador real del LLM que pueda aceptarse con deuda técnica. */
  hasRecoverableDraft?: boolean
  attemptsUsed: number
  conflicts: Phase2GatekeeperConflictItem[]
  summary: string
  createdAt: string
}

export interface Phase2GatekeeperHitlResponse {
  decision: 'accept_with_debt' | 'provide_instructions' | 'revalidate'
  instructionsByConflict?: Array<{
    conflictId: string
    point: string
    instruction: string
  }>
  generalNotes?: string
  submittedAt: string
}

export interface PendingPhase2BuildHitl {
  componentId: string
  componentName: string
  specFilePath: string
  attemptsUsed: number
  failedFiles: string[]
  errorsByFile: Record<string, string[]>
  failureReasons: string[]
  summary: string
  createdAt: string
}

export interface Phase2BuildHitlResponse {
  decision: 'revalidate_manual' | 'reimplement_clean'
  implementationNotes?: string
  submittedAt: string
}

export interface GatekeeperDecision {
  componentId: string
  status: 'APPROVED' | 'REJECTED_NEEDS_REDESIGN' | 'APPROVED_WITH_DEBT'
  chosenApproachName: string
  feedback: string
  conflicts?: Phase2GatekeeperConflictItem[]
  debtRecord?: TechnicalDebtRecord
}

export const MAX_PHASE5_RCA_CYCLES = 2

export interface PersistedFileBuildSpec {
  id_componente: string
  ruta_codigo?: string
  ruta_test?: string
  depends_on_files?: string[]
  importaciones?: string | Array<{ from: string; symbols: string[]; type_only?: boolean }>
  interfaces_exportadas?: string | string[]
  metodos_publicos?: string | string[]
  interfaces_consumidas?: string | string[]
  responsabilidad_e_invariantes?: string
  casos_prueba_clave?: string[]
  limitaciones_lenguaje?: string
  lecciones_aprendidas?: string
  restricciones_especificas?: string
}

export interface QaRepairIterationRecord {
  iteration: number
  stage: 'build' | 'tests' | 'phase5_replan'
  errorCategory?: 'syntax' | 'local_compile' | 'contract_type' | 'test_failure' | 'global_env'
  errorCountBefore: number
  errorCountAfter: number
  targetedFiles: string[]
  repairedFiles: string[]
  outcome: 'resolved' | 'improved' | 'grace_retry' | 'stagnated' | 'no_file_errors' | 'escalated_to_phase5'
}

export interface QaProjectBuildReport {
  projectId: string
  projectName: string
  projectRootDir: string
  installedDependencies: string[]
  modifiedManifests: string[]
  buildCommand?: string
  buildOk: boolean
  buildOutputSummary: string
  testCommand?: string
  testsOk: boolean
  testsTotal?: number
  testsPassed?: number
  testsFailed?: number
  testOutputSummary: string
  coveragePercent?: number
  coverageOk?: boolean
  implicatedPaths: string[]
  errors: string[]
  /** Errores detallados agrupados por fichero normalizado del proyecto (para reparación dirigida e informe HITL). */
  errorsByFile?: Record<string, string[]>
  /** Trazabilidad de iteraciones de auto-reparación por sub-agentes ejecutadas dentro de Fase 3. */
  repairIterations?: QaRepairIterationRecord[]
  /** True si el bucle de auto-reparación de Fase 3 se estancó sin reducir el número de errores. */
  stagnated?: boolean
}

export interface QaBuildReport {
  passed: boolean
  cycleNumber: number
  executedAt: string
  usedTether: boolean
  reportFilePath?: string
  summaryMarkdown: string
  projects: QaProjectBuildReport[]
  allImplicatedPaths: string[]
  allErrors: string[]
  requiresAssistedExecution?: boolean
  /** Número total de iteraciones de reparación por sub-agentes realizadas dentro de este ciclo de Fase 3. */
  repairIterationsCount?: number
  /** True si Fase 3 detuvo el bucle iterativo al no reducirse el número de errores y escaló a HITL. */
  stagnated?: boolean
}

export interface PendingManualResolutionHitl {
  reason: string
  cyclesExhausted: number
  maxCycles: number
  reportSummary: string
  implicatedPaths: string[]
  errors: string[]
  createdAt: string
  /** Origen del escalado HITL: estancamiento en bucle de Fase 3, Fase 5 sin ficheros modificables o agotamiento de ciclos de Fase 4/5. */
  sourcePhase?: '3_COMPONENT_CONSTRUCTION' | '4_E2E_BUSINESS_AUDIT' | '5_STRATEGIC_RESILIENCE'
  /** Historial resumido de iteraciones de reparación de Fase 3 (errores antes -> después). */
  repairHistorySummary?: string[]
}

export interface Phase5ComponentRemediationTask {
  componentId: string
  targetFiles: string[]
  defectsSummary: string
  remediationInstructions: string
  /** Qué capacidad o comportamiento funcional debe proporcionar el componente para cubrir el requisito de negocio. */
  requiredCapabilities?: string
  /** Cómo debe integrarse o exponerse la nueva capacidad respetando el resto del proyecto. */
  howToDeliver?: string
  /** True cuando se permite parche quirúrgico; en remediaciones de diseño (nueva línea base Fase 2.1/2.2) se recodifica desde cero tras clean slate. */
  preferFixMode: boolean
  /** True cuando Fase 2.3 debe purgar antes todo lo generado en disco y recodificar el componente completo desde la nueva línea base. */
  requiresCleanSlateRebuild?: boolean
}

export interface Phase5RemediationPlan {
  cycleNumber: number
  /**
   * - `replan_phase2_then_phase3`: remediación de diseño acotada por déficit de cobertura de negocio (Fase 4 -> Fase 5):
   *   Fase 2.1 acotada -> Fase 2.2 (nueva línea base) -> Clean Slate de disco -> Fase 2.3 recodificación limpia -> Fase 3.
   * - `replan_phase1_business`: cambio macro de alcance o arquitectura que exige volver a Fase 1.
   * - `direct_phase3_subagent_repair`: corrección pura de código sin alterar diseño cerrado.
   * - `direct_phase2_3_rebuild`: legacy (conservado por retrocompatibilidad de tipos).
   */
  strategy:
    | 'replan_phase2_then_phase3'
    | 'replan_phase1_business'
    | 'direct_phase2_3_rebuild'
    | 'direct_phase3_subagent_repair'
  reason: string
  /** Requisito de negocio no cubierto identificado en Fase 4 (cuando aplica). */
  businessRequirementGap?: string
  totalDefectsDetected: number
  affectedComponentIds: string[]
  affectedFilePaths: string[]
  componentTasks: Record<string, Phase5ComponentRemediationTask>
  /** Mapa filePath -> lista de defectos/instrucciones para reparación dirigida por fichero en Fase 3. */
  fileDefectsByPath?: Record<string, string[]>
  createdAt: string
}

export interface ManualResolutionHitlResponse {
  resolvedByUser: boolean
  userNotes?: string
  submittedAt: string
}

export interface FormalBusinessApproval {
  approved: boolean
  stakeholderComments?: string
  evaluatedAt: string
}

export type ProjectRuntime = string

export type ProjectArchetype = string

export interface ScaffoldValidationResult {
  ok: boolean
  attempts: number
  copiedFiles: string[]
  validationCommand?: string
  output: string
  exitCode: number
  requiresUserAssistance?: boolean
  error?: string
}

export interface UniversalProjectScaffold {
  runtime: ProjectRuntime
  archetype: ProjectArchetype
  frameworkTitle: string
  hasUI: boolean
  packageManager?: string
  componentDirectory: string
  serviceDirectory: string
  testDirectory: string
  fileExtension?: string
  manifestFiles: Array<{ path: string; content: string; purpose: string }>
  configFiles: Array<{ path: string; content: string; purpose: string }>
  skeletonFiles: Array<{ path: string; content: string; purpose: string }>
  dependencies: {
    runtime: Record<string, string>
    devOrTest: Record<string, string>
  }
  testing: {
    unitTestRunner: string
    unitTestDir: string
    e2eTestRunner: string
    e2eTestDir: string
  }
  lifecycle: {
    setupCmd: string
    setupSh: string
    buildCmd?: string
    buildSh?: string
    startCmd: string
    startSh: string
    testCmd: string
    testSh: string
    coverageCmd?: string
    coverageSh?: string
  }
  /** Generador oficial de estructura de proyecto si existe para la tecnología (ej. pnpm create vite, dotnet new, cargo init) */
  standardGeneratorCmd?: string
  /** Carpetas iniciales del WBS/módulos derivadas del entregable de Fase 1 para crear por comando CLI */
  wbsDirectories?: string[]
  /** Ficheros o rutas mínimas esperadas para verificar que la estructura generada existe */
  expectedFiles?: string[]
  /** Carpeta raíz relativa del proyecto en entornos multi-proyecto (default '.') */
  projectRootDir?: string
  /** Identificador del proyecto en entornos multi-proyecto */
  projectId?: string
  validationResult?: ScaffoldValidationResult
}

export interface ProjectFrameworkConfig {
  framework: string
  packageManager?: string
  bundler?: string
  testRunner?: string
  devCommand?: string
  buildCommand?: string
  testCommand?: string
  projectStructureSummary: string
  setupScriptsGenerated: boolean
  setupInstructions?: string
  startScriptsGenerated?: boolean
  startInstructions?: string
  runtime?: ProjectRuntime
  archetype?: ProjectArchetype
  hasUI?: boolean
}

export interface ProjectProgressEvent {
  id: string
  timestamp: string
  type:
    | 'UNIT_TEST_PASS'
    | 'UNIT_TEST_FAIL'
    | 'UNIT_TEST_ASSISTED_WAIT'
    | 'E2E_AUDIT_PASS'
    | 'E2E_AUDIT_FAIL'
    | 'E2E_SIMULATION'
    | 'BACKLOG_UPDATED'
    | 'DEBT_RECORDED'
    | 'COMPONENT_VERIFIED'
  componentId?: string
  evidenceSummary: string
}

export type SdlcActivityKind = 'planned' | 'remediation' | 'hitl' | 'rca' | 'routing'
export type SdlcActivityStatus = 'planned' | 'running' | 'completed' | 'waiting' | 'failed' | 'skipped'

export interface SdlcActivityEntry {
  id: string
  executionOrder?: number
  nodeName: string
  label: string
  phase: SdlcPhase
  iteration: number
  kind: SdlcActivityKind
  status: SdlcActivityStatus
  componentId?: string
  parentId?: string
  dependsOn?: string[]
  startedAt: string
  endedAt?: string
  durationMs?: number
  attempt?: number
  verificationRoute?: 'js_sandbox' | 'browser_iframe_sandbox' | 'tether_cli' | 'assisted_hitl'
  summary?: string
  supportFiles?: string[]
  triggeredByActivityId?: string
}

export interface AssistedExecutionRequest {
  requestId: string
  componentId?: string
  phase: SdlcPhase
  /** Comando previo opcional para instalar librerías públicas requeridas antes de build y tests */
  installCommand?: string
  /** Comando obligatorio de compilación/build previo a las pruebas unitarias (si aplica al stack) */
  buildCommand?: string
  command: string
  shell?: string
  workingDir?: string
  userInstructions?: string
  reason: string
  sandboxError?: string
  expectedOutcome?: string
  requestedAt: string
}

export interface AssistedExecutionResponse {
  requestId?: string
  mode: 'manual_output' | 'tether_connected'
  confirmed: boolean
  command: string
  output: string
  exitCode: number
  respondedAt: string
}

export interface RcaDiagnosis {
  failureSummary: string
  rootCauseCategory: 'BUSINESS_ASSUMPTION' | 'ARCH_LIMITATION' | 'TECH_DEFECT'
  detail: string
  remedyRecommendation: string
  newBacklogItem?: {
    id: string
    title: string
    spec: string
    priority: number
    acceptanceCriteria: string
  }
}

export const SDLCState = Annotation.Root({
  sessionId: Annotation<number>,
  threadId: Annotation<string>,
  workspacePath: Annotation<string | undefined>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => undefined,
  }),

  currentPhase: Annotation<SdlcPhase>({
    reducer: (_, next) => next,
    default: () => '0_DISCOVERY_RIGOR',
  }),

  activeSkill: Annotation<string>({
    reducer: (_, next) => next,
    default: () => 'ProjectRigor_Interviewer',
  }),

  // FASE 0: Descubrimiento & Calibración de Rigor
  discoveryInputValid: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  discoveryCompleted: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  useCases: Annotation<BusinessUseCase[]>({
    reducer: (curr, next) => next ?? curr,
    default: () => [],
  }),
  marketArchStandard: Annotation<string>({
    reducer: (_, next) => next,
    default: () => DEFAULT_ARCHITECTURE_STANDARD,
  }),
  mcpServerConfig: Annotation<{ url?: string; connected: boolean }>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({ connected: false }),
  }),
  phase0Data: Annotation<Phase0ThreeStepData | null>({
    reducer: (curr, next) => next ?? curr,
    default: () => null,
  }),
  designDocument: Annotation<Phase0DesignDocument | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),

  // FASE 1: Estrategia, Fundamentos y Planificación Fin-Inicio
  componentsGraph: Annotation<Record<string, ComponentNode>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  projectPlan: Annotation<{
    milestones: Array<{ id: string; target: string; completed: boolean }>
    backlog: Array<{ id: string; title: string; priority: number; status: string }>
  }>({
    reducer: (curr, next) => next ?? curr,
    default: () => ({ milestones: [], backlog: [] }),
  }),
  frameworkConfig: Annotation<ProjectFrameworkConfig | null>({
    reducer: (curr, next) => (next ? { ...curr, ...next } : curr),
    default: () => null,
  }),
  projectScaffold: Annotation<UniversalProjectScaffold | null>({
    reducer: (curr, next) => (next ? { ...curr, ...next } : curr),
    default: () => null,
  }),
  declaredDependencies: Annotation<Record<string, string>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  declaredDevDependencies: Annotation<Record<string, string>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  phase1FrameworkAgreed: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  hitlMode: Annotation<HitlInterruptionMode>({
    reducer: (curr, next) => next ?? curr,
    default: () => 'full',
  }),
  projects: Annotation<ProjectWorkspaceSpec[]>({
    reducer: (curr, next) => (next && next.length > 0 ? next : curr),
    default: () => [],
  }),
  phase2DesignApproved: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  /** True cuando todos los componentes activos de la oleada ya tienen su .spec.md (o .fix.spec.md) y esperan al nodo de coordinación global */
  phase2CoordinationPending: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  /** Ruta en disco del último acta de coordinación de diseños de Fase 2 */
  phase2CoordinationReportPath: Annotation<string | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  phase1_5ScaffoldingCompleted: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  scaffoldingCursor: Annotation<ScaffoldingCursorState | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  technicalSpecArtifacts: Annotation<Record<string, TechnicalSpecArtifactRef>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  coverageWaivers: Annotation<
    Record<string, { filePath: string; approvedPercent: number; justification: string; approvedAt: string }>
  >({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  coverageEvaluations: Annotation<Record<string, any>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),

  // FASE 2 & 3: Componentes en Curso y Control
  activeComponentId: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  /** Componente asignado a la rama `primary` (Fase 2) cuando se solapan `primary` y `coding`. */
  parallelDesignComponentId: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  /** Componente asignado a la rama `coding` (Fase 3) cuando se solapan `primary` y `coding`. */
  parallelBuildComponentId: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  technicalDesigns: Annotation<Record<string, TechnicalDesignProposal[]>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  gatekeeperDecisions: Annotation<Record<string, GatekeeperDecision>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  phase2RedesignCounts: Annotation<Record<string, number>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  pendingPhase2GatekeeperHitl: Annotation<PendingPhase2GatekeeperHitl | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  phase2GatekeeperHitlResponse: Annotation<Phase2GatekeeperHitlResponse | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  pendingPhase2BuildHitl: Annotation<PendingPhase2BuildHitl | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  phase2BuildHitlResponse: Annotation<Phase2BuildHitlResponse | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  technicalDebtList: Annotation<TechnicalDebtRecord[]>({
    reducer: (curr, next) => {
      if (!next) return curr
      const existingIds = new Set(curr.map((r) => r.id))
      const newItems = next.filter((r) => !existingIds.has(r.id))
      return [...curr, ...newItems]
    },
    default: () => [],
  }),
  unitEvidences: Annotation<Record<string, AtomicTestEvidence>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  componentRepairCounts: Annotation<Record<string, number>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  pendingAssistedExecution: Annotation<AssistedExecutionRequest | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  assistedExecutionResponse: Annotation<AssistedExecutionResponse | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),

  // FASE 3 (QA Tester & Builder global) y control de ciclos de remediación (Fase 4 <-> Fase 5 <-> Fase 3)
  qaBuildReport: Annotation<QaBuildReport | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  phase5RcaCycles: Annotation<number>({
    reducer: (curr, next) => (typeof next === 'number' && next >= 0 ? next : curr),
    default: () => 0,
  }),
  pendingManualResolutionHitl: Annotation<PendingManualResolutionHitl | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  manualResolutionHitlResponse: Annotation<ManualResolutionHitlResponse | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),

  // FASE 4: E2E y Aprobación Formal de Negocio (HITL)
  e2eEvidences: Annotation<any>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  businessApproval: Annotation<FormalBusinessApproval | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // FASE 5: Resiliencia Estratégica (RCA -> Re-especificación -> Backlog)
  rcaDiagnosis: Annotation<RcaDiagnosis | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  phase5RemediationPlan: Annotation<Phase5RemediationPlan | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  rcaHistory: Annotation<RcaDiagnosis[]>({
    reducer: (curr, next) => {
      if (!next || next.length === 0) return curr
      const existingKeys = new Set(curr.map((r) => `${r.rootCauseCategory}::${r.failureSummary}`))
      const additions = next.filter((r) => !existingKeys.has(`${r.rootCauseCategory}::${r.failureSummary}`))
      return [...curr, ...additions]
    },
    default: () => [],
  }),

  // INGENIERÍA DE CONTEXTO (cache-first): Anclas Globales, Digests, Lecciones y Canal Efímero
  initialGlobalLessons: Annotation<LearnedGuardrail[]>({
    reducer: (curr, next) => (curr.length > 0 ? curr : (next ?? curr)),
    default: () => [],
  }),
  globalPhase0Anchor: Annotation<GlobalPhase0Anchor | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  phase1ProposalDraft: Annotation<string | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  globalPhase1Anchor: Annotation<GlobalPhase1DesignAnchor | null>({
    reducer: (curr, next) => (next !== undefined ? next : curr),
    default: () => null,
  }),
  /** Reglas de codificación/compilación/pruebas por proyecto congeladas al cierre de Fase 1.5 para bloque fijo [S5] de Fase 3 */
  projectCodingRules: Annotation<Record<string, ProjectCodingRulesProfile>>({
    reducer: (curr, next) => ({ ...curr, ...next }),
    default: () => ({}),
  }),
  componentInterfaceDigests: Annotation<Record<string, ComponentInterfaceDigest>>({
    reducer: (curr, next) => {
      if (!next) return curr
      const merged = { ...curr }
      for (const [k, v] of Object.entries(next)) {
        if (v === undefined) delete merged[k]
        else merged[k] = v
      }
      return merged
    },
    default: () => ({}),
  }),
  /** Contratos originales de construcción (`SubagentFileTaskInput`) persistidos por fichero en Fase 2 para reutilizarlos en reparaciones de Fase 3/5 sin pérdida de contexto. */
  fileTaskSpecsByPath: Annotation<Record<string, PersistedFileBuildSpec>>({
    reducer: (curr, next) => {
      if (!next) return curr
      const merged = { ...curr }
      for (const [k, v] of Object.entries(next)) {
        if (v === undefined) delete merged[k]
        else merged[k] = v
      }
      return merged
    },
    default: () => ({}),
  }),
  learnedGuardrails: Annotation<LearnedGuardrail[]>({
    reducer: (curr, next) => {
      if (!next || next.length === 0) return curr
      const normRule = (g: LearnedGuardrail) =>
        `${g.scope}::${g.componentId ?? ''}::${g.rule.trim().toLowerCase().replace(/\s+/g, ' ')}`
      const seen = new Set(curr.map(normRule))
      const additions = next.filter((g) => {
        const key = normRule(g)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      return [...curr, ...additions]
    },
    default: () => [],
  }),
  phaseEphemeralContext: Annotation<Record<string, unknown>>({
    reducer: (_, next) => next ?? {},
    default: () => ({}),
  }),

  // FASE 6 / Proyección Desacoplada hacia entregables humanos
  progressEvents: Annotation<ProjectProgressEvent[]>({
    reducer: (curr, next) => {
      if (!next) return curr
      const existingIds = new Set(curr.map((e) => e.id))
      const newItems = next.filter((e) => !existingIds.has(e.id))
      return [...curr, ...newItems]
    },
    default: () => [],
  }),

  // TRAZABILIDAD TEMPORAL EN VIVO (Mapa & Timeline SDLC con rondas e iteraciones)
  iterationNumber: Annotation<number>({
    reducer: (curr, next) => (typeof next === 'number' && next >= 1 ? Math.max(curr, next) : curr),
    default: () => 1,
  }),
  activityTimeline: Annotation<SdlcActivityEntry[]>({
    reducer: (curr, next) => {
      if (!next || next.length === 0) return curr
      const map = new Map<string, SdlcActivityEntry>()
      for (const item of curr) {
        map.set(item.id, item)
      }
      for (const item of next) {
        const prev = map.get(item.id)
        map.set(item.id, prev ? { ...prev, ...item } : item)
      }
      return Array.from(map.values())
    },
    default: () => [],
  }),

  // Mensajería, turnos y herramientas del agente de LangGraph
  messages: Annotation<ChatMessage[]>({
    reducer: (curr, next) => next ?? curr,
    default: () => [],
  }),
  pendingToolCalls: Annotation<ParsedToolCall[]>({
    reducer: (curr, next) => next ?? curr,
    default: () => [],
  }),
  turnsUsed: Annotation<number>({
    reducer: (curr, next) => next ?? curr,
    default: () => 0,
  }),
  maxTurns: Annotation<number>({
    reducer: (curr, next) => next ?? curr,
    default: () => 20,
  }),
})

export type SDLCStateType = typeof SDLCState.State
