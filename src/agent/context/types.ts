import type {
  ComponentDependencyJustification,
  ComponentFunctionalitySpec,
  SdlcPhase,
} from '../sdlc-state'
import type { Phase1SolutionPlan } from '../sdlc/contracts/phase1-plan-schema'

export const ENGRAM_GLOBAL_PROJECT = 'localloop-global'
export const ENGRAM_GLOBAL_LESSONS_SCOPE = 'global_lessons'

export type ScopedArtifactType =
  | 'phase0_anchor'
  | 'phase1_design_anchor'
  | 'phase1_5_coding_rules_anchor'
  | 'component_scaffold_contract'
  | 'component_interface_digest'
  | 'learned_guardrail'

export interface TogafMcpArtifactItem {
  title: string
  uri?: string
  summary: string
}

export interface TogafMcpArchitectureSnapshot {
  serverUrl: string
  fetchedAt: string
  principles: string[]
  artifacts: TogafMcpArtifactItem[]
  discoveredTools: string[]
}

export interface GlobalPhase0Anchor {
  frozenAt: string
  featureTitle: string
  businessNarrative: string
  needs: Array<{ id: string; description: string; expectedImpact: string }>
  architectureSource?: 'STANDARD' | 'TOGAF_MCP'
  marketArchStandard: string
  architectureDirectives?: string[]
  togafMcpArtifacts?: TogafMcpArchitectureSnapshot
  enterpriseArch: {
    asIs: { title: string; points: string[] }
    toBe: { title: string; points: string[] }
    transition?: { title: string; points: string[] }
  }
  useCases: Array<{
    id: string
    title: string
    actor: string
    expectedBusinessOutcome: string
    acceptanceCriteriaGherkin: string
  }>
  designDocumentRef?: {
    name: string
    mimeType: string
    description?: string
  }
}

export interface GlobalPhase1DesignAnchor {
  frozenAt: string
  /** Resumen ejecutivo conciso (2-4 frases) para el bloque cacheado [S4] — nunca prosa extensa */
  architectureSummary?: string
  /** Contrato JSON determinista completo de Fase 1 (fuente autoritativa para slices [U3] por componente) */
  phase1PlanJson?: Phase1SolutionPlan
  /** Secciones estructuradas de archivo (ya NO se vuelca completa en [S4] para evitar ruido en Fase 2.1) */
  architectureOverview: string
  stackAndConventions: {
    framework: string
    runtime: string
    archetype: string
    hasUI: boolean
    packageManager?: string
    bundler?: string
    testRunner?: string
    directories: {
      components: string
      services: string
      tests: string
    }
    manifestPaths: string[]
    lifecycleCommands: {
      setup: string
      start: string
      test: string
    }
    declaredDependencies: Record<string, string>
    declaredDevDependencies: Record<string, string>
  }
  dagSummary: Array<{
    id: string
    name: string
    module?: string
    purpose?: string
    targetState: 'DESIRED' | 'TRANSITION'
    dependsOn: string[]
    functionalities?: ComponentFunctionalitySpec[]
    dependencyJustifications?: ComponentDependencyJustification[]
  }>
  /** Directrices explícitas aprobadas/ajustadas por el usuario en HITL Fase 1 */
  userHitlDirectives: string
  /** Blueprints de alto nivel por componente procedentes de la propuesta aprobada */
  componentBlueprints: Record<string, string>
}

/**
 * Perfil de reglas de codificación, compilación y pruebas extraído automáticamente en Fase 1.5
 * a partir de los ficheros reales generados por el scaffolder de cada proyecto.
 * Se congela en el bloque fijo `[S5]` exclusivamente para Fase 3 (programación y pruebas unitarias).
 */
export interface ProjectCodingRulesProfile {
  projectId: string
  projectName: string
  projectRootDir: string
  stackTitle: string
  analyzedAt: string
  /** True si el proyecto dispone de reglas estrictas de compilador/tipado/lint/pruebas; false si no aplica en su tecnología */
  applicable: boolean
  /** Resumen breve del stack inspeccionado y por qué aplican o no reglas específicas */
  summary: string
  /** Ficheros reales de configuración/manifiesto inspeccionados dentro de `projectRootDir` */
  sourceConfigFiles: string[]
  /** Reglas obligatorias de compilador, lenguaje y tipado (citando fichero y flag) */
  compilerAndLanguageRules: string[]
  /** Patrones explícitamente prohibidos que provocan fallos de compilación/build */
  forbiddenPatterns: string[]
  /** Convenciones de módulos, resolución de imports, extensiones y aliases */
  moduleAndImportConventions: string[]
  /** Reglas de linter o análisis estático que bloquean build o calidad */
  lintAndQualityRules: string[]
  /** Reglas específicas de pruebas unitarias (globals, inclusión en typecheck, runner, entorno DOM) */
  testingRules: string[]
  /** Herramientas y librerías clave observadas en los manifiestos reales del proyecto */
  observedToolchain?: string[]
  /** Paquetes externos permitidos extraídos estrictamente de los manifiestos reales de Fase 1.5 */
  allowedExternalPackages?: string[]
  /** Comando agnóstico de verificación/compilación rápida del stack (ej. tsc --noEmit, cargo check, go vet, mypy) */
  checkCommand?: string
  /** Comando agnóstico de ejecución única (sin watch) de pruebas unitarias observado en los manifiestos reales del proyecto */
  testCommand?: string
  /** True si el compilador del proyecto exige diferenciar imports de solo-tipo (ej. verbatimModuleSyntax) */
  requiresExplicitTypeOnlyImports?: boolean
}

export interface ComponentScaffoldContract {
  componentId: string
  componentName: string
  phaseOrigin: '1_STRATEGY_AND_PLAN' | '2_TECHNICAL_DESIGN_GATE'
  updatedAt: string
  allowedPaths: string[]
  directoryConstraints: {
    baseDir: string
    testDir: string
    fileExtension: string
  }
  runtimeConstraints: {
    runtime: string
    framework: string
    hasUI: boolean
    allowedDependencies: string[]
  }
  approvedApproachName?: string
  approvedApproachDescription?: string
  contracts: Array<{ name: string; schema: string }>
  gatekeeperFeedback?: string
  technicalDebtNote?: string
  dependsOn: string[]
}

export interface ComponentInterfaceDigestFile {
  path: string
  language: string
  /** Firmas reales exportadas sin cuerpos de implementación */
  exports: string[]
  /** Selectores DOM y eventos observables para componentes UI */
  domSelectors?: string[]
  events?: string[]
}

export interface ComponentInterfaceDigest {
  componentId: string
  componentName: string
  updatedAt: string
  status: 'VERIFIED' | 'FAILED' | 'IN_BUILD'
  files: ComponentInterfaceDigestFile[]
  unitVerificationSummary: string
  dependsOn: string[]
}

export interface RepairAttemptEntry {
  attempt: number
  timestamp: string
  errorSignature: string
  errorSummary: string
  filesModified: string[]
  changeSummary: string
  outcome: 'STILL_FAILING' | 'NEW_ERROR' | 'RESOLVED'
}

export interface RepairAttemptLedger {
  loopId: string
  scope: 'unit_test' | 'compilation' | 'e2e_remediation'
  componentId?: string
  attempts: RepairAttemptEntry[]
}

export interface LearnedGuardrail {
  id: string
  /** 'global' persiste entre todos los desarrollos (localloop-global); 'component' es local a un componente */
  scope: 'global' | 'component'
  componentId?: string
  category:
    | 'COMPILATION'
    | 'DEPENDENCY_API'
    | 'SANDBOX_UI'
    | 'SANDBOX_LIMITATION'
    | 'VERIFICATION_ROUTING'
    | 'CONTRACT'
    | 'BUSINESS_RULE'
  /** Regla accionable concisa (máx. 1-2 líneas) */
  rule: string
  /** Error o RCA que originó la lección */
  evidenceRef?: string
  createdAt: string
}

export interface VerificationRoutingContext {
  defaultMethod: 'browser_iframe_sandbox' | 'js_sandbox'
  defaultMethodViable: boolean
  unviabilityReason?: string
  tetherAvailable: boolean
  tetherToolName?: string
  selectedShell?: string
  workingDir?: string
  recommendedTestCommand: string
  assistedHitlToolName: string
  activeRoute: 'default_sandbox' | 'tether_cli' | 'assisted_hitl'
}

export interface ContextTokenBreakdown {
  sdlcPhase?: SdlcPhase
  roleId: string
  componentId?: string
  systemHarnessTokens: number
  systemGlobalLessonsTokens: number
  systemPhase0Tokens: number
  systemPhase1Tokens: number
  systemCodingRulesTokens: number
  userRolePrologueTokens: number
  userSessionLessonsTokens: number
  userEngramSliceTokens: number
  userTaskAndRepairTokens: number
  totalEstimatedTokens: number
  systemPrefixFingerprint: string
}

export interface AssembledPhaseContext {
  /** MESSAGE 0 (role: system) — 100% inmutable post-Fase 1 para maximizar prefix/KV cache */
  systemPrompt: string
  /** MESSAGE 1 (role: user) — Prólogo de rol efímero + lecciones delta + slice Engram + tarea */
  userPrompt: string
  /** Identificador de rol activo (efímero, no propagable) */
  roleId: string
  /** Herramientas permitidas para validación en runtime si stableToolCatalog está activo */
  allowedToolNames?: string[]
  /** Desglose observable de tokens por capa y huella del prefijo system */
  breakdown: ContextTokenBreakdown
}
