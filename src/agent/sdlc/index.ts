// Motor de ejecución y streaming LLM
export {
  streamLlmPhase,
  setRequireLiveLlm,
  getRequireLiveLlm,
  inferRoleIdForPhase,
  type SubagentComponentDeliverable,
} from './execution/llm-phase-streamer'
export { emitSDLCProgress } from './execution/progress-emitter'
export {
  ComponentSubagentPool,
  buildPhase2FileSpecDocPath,
  renderPartialFileSpecMarkdown,
  renderSubagentExecutionLogEntry,
  findConsumerImportedSymbols,
  hasSubagentRunnerOverride,
  SUB_AGENT_TOOL_NAME,
  SUB_AGENT_WORKING_TOOL_NAME,
  DEFAULT_SUB_AGENT_WORKING_TIMEOUT_MS,
  getSubAgentToolSpecs,
  formatSubagentCompletionLine,
  parseSubagentOutputFiles,
  resolveSubagentTargetPath,
  computeRelativeImportPath,
  validateGeneratedSubagentCode,
  AUDIT_GENERATED_FILE_CONTRACT_TOOL_NAME,
  SubagentContractAuditResultSchema,
  auditGeneratedFileContractWithLlm,
  setSubagentContractAuditorOverride,
  hasSubagentContractAuditorOverride,
  buildSubagentSystemPromptKey,
  isContextExceededError,
  setSubagentRunnerOverride,
  setSubagentWorkingTimeoutOverride,
  getEffectiveSubagentWorkingTimeoutMs,
  type SubagentWorkMode,
  type SubagentImportSpec,
  type SubagentFileTaskInput,
  type SubagentEnrichmentContext,
  type SubagentJobRecord,
  type SubagentWorkingSnapshot,
  type SubagentCustomLlmRunner,
  type ResolvedDependencyContext,
  type StaticSubagentValidationResult,
  type SubagentContractAuditResult,
  type SubagentContractAuditorOverride,
} from './execution/subagent-file-worker'

// Contratos Deterministas JSON (Fase 2) y Validadores Estáticos Nivel 1 + Nivel 2
export {
  SUBMIT_COMPONENT_SPEC_TOOL_NAME,
  SUBMIT_FIX_SPEC_TOOL_NAME,
  PATCH_COMPONENT_SPEC_TOOL_NAME,
  SPEC_SCHEMA_VERSION,
  SpecExportKindSchema,
  SpecFileKindSchema,
  SpecLayerSchema,
  SpecImportSourceTypeSchema,
  SpecImportSymbolSchema,
  SpecFileImportSchema,
  SpecFieldSchema,
  SpecMethodParamSchema,
  SpecMethodSchema,
  SpecExportSchema,
  SpecTestCaseSchema,
  SpecFileContractSchema,
  SpecUiComponentSchema,
  ComponentTechnicalSpecSchema,
  ComponentFixSpecSchema,
  PartialFileSpecJsonSchema,
  extractJsonObjectFromText,
  parseComponentTechnicalSpec,
  parseComponentFixSpec,
  deriveFileInventoryFromSpec,
  buildDefaultComponentTechnicalSpec,
  buildDefaultComponentFixSpec,
  getPhase2DesignToolSpecs,
  getPhase2CoordinatorToolSpecs,
  autoCorrectTestToCodeSpecPaths,
  computeRelativeImportFromTo,
  validateComponentSpecLevel1,
  validateGlobalSpecsCoherence,
  validateSpecAntiRegression,
  topologicalSortSpecFiles,
  compilePartialFileSpecJson,
  renderComponentSpecToMarkdown,
  renderFixSpecToMarkdown,
  renderCoordinationReportToMarkdown,
  PHASE1_PLAN_SCHEMA_VERSION,
  SUBMIT_PHASE1_PLAN_TOOL_NAME,
  PHASE1_PLAN_JSON_RELATIVE_PATH,
  Phase1DataUsageSchema,
  Phase1FunctionalitySchema,
  Phase1DependencyJustificationSchema,
  Phase1ProjectSpecSchema,
  Phase1ComponentSpecSchema,
  Phase1SolutionPlanSchema,
  parsePhase1SolutionPlan,
  validatePhase1SolutionPlan,
  phase1PlanToComponentsAndProjects,
  buildPhase1SolutionPlanFromState,
  renderPhase1PlanToMarkdown,
  buildPhase1ComponentTaskSlice,
  formatPhase1ComponentTaskSliceMarkdown,
  getPhase1PlanToolSpecs,
  type Phase1DataUsage,
  type Phase1Functionality,
  type Phase1DependencyJustification,
  type Phase1ProjectSpec,
  type Phase1ComponentSpec,
  type Phase1SolutionPlan,
  type Phase1ValidationIssue,
  type Phase1ComponentTaskSlice,
  type TestToCodePathCorrection,
  type SpecExportKind,
  type SpecFileKind,
  type SpecLayer,
  type SpecImportSymbol,
  type SpecFileImport,
  type SpecExport,
  type SpecTestCase,
  type SpecFileContract,
  type SpecUiComponent,
  type ComponentTechnicalSpec,
  type PreservedContractRef,
  type FixFilePatch,
  type ComponentFixSpec,
  type ResolvedConsumedContract,
  type PartialFileSpecJson,
  type DesignValidationIssue,
  type ContractMatrixRow,
  type DesignCoordinationReportJson,
  type ComponentSpecValidationContext,
  type GlobalValidationResult,
} from './contracts'

// Generación de código y diseño técnico
export {
  generateComponentDesign,
  type ComponentDesignResult,
} from './codegen/component-design'
export {
  generateComponentCode,
  type GeneratedComponentArtifacts,
  type ComponentCodegenOptions,
} from './codegen/component-codegen'

// Scaffolding universal agnóstico
export {
  buildUniversalScaffold,
  materializeUniversalScaffold,
  executeMultiProjectScaffolding,
  buildWbsDirectoryCreateCommand,
  buildStructureVerificationCommand,
  registerScaffoldPresetProvider,
  assembleScaffoldDefinition,
  resolveValidationCommand,
  ScaffoldViabilityError,
  ScaffoldAssistanceRequiredError,
  type ScaffoldPresetProvider,
  type BuildScaffoldParams,
  type MultiProjectScaffoldExecutionItem,
  type MultiProjectScaffoldResult,
} from './scaffold/scaffold-engine'

// Catálogo único de estándares de arquitectura y modo MCP TOGAF (Fase 0 -> [S3])
export {
  ARCHITECTURE_STANDARDS,
  DEFAULT_ARCHITECTURE_STANDARD,
  TOGAF_MCP_STANDARD_ID,
  TOGAF_MCP_HELP_DESCRIPTION,
  TOGAF_MCP_BASE_DIRECTIVES,
  VALID_ARCHITECTURE_STANDARD_IDS,
  isKnownArchitectureStandardId,
  getArchitectureStandardById,
  resolveArchitectureStandard,
  getArchitectureStandardShortLabel,
  type ArchitectureSourceMode,
  type ArchitectureStandardId,
  type ArchitectureComplexityGroup,
  type ArchitectureStandardDefinition,
} from './architecture-standards'

// Guardrails estrictos SDLC (ACL por rol/ruta, validador de salida 0-código y cobertura por fichero)
export {
  ROLE_GUARDRAIL_POLICIES,
  SPEC_ALLOWED_FENCE_LANGUAGES,
  normalizeGuardrailPath,
  resolveLocalloopDocPath,
  isSourceCodeFilePath,
  isAutomatedTestFilePath,
  getRoleGuardrailPolicy,
  evaluateFileWritePolicy,
  validateLlmOutputForRole,
  validateTechnicalSpecCompleteness,
  COVERAGE_TARGET_PERCENT,
  COVERAGE_HARD_FLOOR_PERCENT,
  parseLcovCoverage,
  parseCoverageSummaryJson,
  parseTextTableCoverage,
  parseCoverageOutput,
  evaluatePerFileCoverage,
  type WriteScopeKind,
  type RoleGuardrailPolicy,
  type FileWritePolicyCheckParams,
  type FileWritePolicyResult,
  type OutputGuardrailViolation,
  type OutputGuardrailResult,
  type FileCoverageEntry,
  type CoverageWaiverApproval,
  type CoverageGateEvaluation,
} from './guardrails'

// Planificador topológico Fin-Inicio y Pipeline Dual primary+coding
export { node_component_scheduler } from './scheduler/component-scheduler'
export { node_dual_pipeline_design_and_build } from './scheduler/dual-pipeline-executor'

// Verificación y validación de ejecución LLD
export {
  validateExecutionWithLld,
  classifyCliFailureKind,
  type LldFailureKind,
  type LldExtractedFileCoverage,
  type LldExecutionValidationResult,
  type ValidateExecutionParams,
} from './verification/lld-execution-validator'
export {
  planUnitTestExecutionWithLlm,
  mapShellNameToInterpreter,
  buildUnitTestCommandTemplate,
  tryInstantiateCachedUnitTestRecipe,
  UNIT_TEST_FILE_PLACEHOLDER,
  type UnitTestExecutionStrategy,
  type UnitTestExecutionPlan,
  type ProjectUnitTestRecipe,
  type PlanUnitTestExecutionParams,
} from './verification/unit-test-planner'
export {
  verifyAndRepairApplicationCompilation,
  validateAndCleanWorkspaceImports,
  runStaticCrossComponentIntegrationAudit,
  resolveProductionQualityGateStages,
  type CompilationVerificationResult,
  type StaticIntegrationIssue,
  type StaticIntegrationAuditResult,
  type ProductionQualityStageResult,
} from './verification/compilation-verifier'
export {
  ASSISTED_EXECUTION_TOOL_NAME,
  TETHER_CONNECTED_RETRY_MARKER,
  MANUAL_EXECUTION_SUBMIT_MARKER,
  getAssistedExecutionToolSpec,
  detectSandboxUnviability,
  extractRuntimeExternalImports,
  resolveComponentUnitTestCommand,
  buildAssistedUnitExecutionPromptMarkdown,
  formatManualExecutionSubmissionPrompt,
  parseAssistedExecutionUserResponse,
  type SandboxViabilityAssessment,
} from './verification/assisted-execution'

// Nodos del Grafo SDLC por Fase
export {
  node_phase0_assess,
  node_phase0_ask_discovery,
  node_phase0_process_discovery,
  CriticalWorkspacePathError,
  resolveRequiredSessionWorkspacePath,
} from './nodes/phase0-discovery'

export {
  node_phase1_strategy_and_plan,
  node_phase1_confirm_framework,
  PHASE1_DIRECT_APPROVAL_MARKER,
} from './nodes/phase1-plan'

export {
  node_phase2_design_component,
  node_phase2_coordinate_designs,
  node_phase2_coordination_hitl,
  node_phase2_implement_component,
  node_phase2_technical_design,
  node_phase2_gatekeeper,
  node_phase2_gatekeeper_hitl,
  MAX_PHASE2_GATEKEEPER_AUTO_RETRIES,
  MAX_PHASE2_INCREMENTAL_CHECK_REPAIRS,
  setPhase2IncrementalCheckRunnerOverride,
  type Phase2IncrementalCheckRunnerOverride,
  PHASE2_HITL_ACCEPT_DEBT_MARKER,
  PHASE2_HITL_INSTRUCTIONS_MARKER,
  PHASE2_HITL_REVALIDATE_MARKER,
  formatPhase2GatekeeperHitlSubmission,
  parsePhase2GatekeeperHitlUserResponse,
  type Phase2GatekeeperFeedbackContext,
} from './nodes/phase2-design'

export {
  node_phase1_5_scaffolding,
  runPhase1_5Scaffolding,
  type Phase1_5Dependencies,
} from './nodes/phase1-5-scaffolding'

export {
  detectHostInterpreter,
  pascalCaseToKebabCase,
  extractComponentRootNamespace,
  extractComponentScopedNamespace,
  deriveProjectSlugFromComponents,
  alignProjectsWithComponentNamespaces,
  normalizeProjectRootDir,
  buildCreateProjectDirCommand,
  wrapCommandInProjectDir,
  planBaseScaffoldWithLlm,
  planExtraDirsWithLlm,
  planInitialBuildHitlWithLlm,
  isInstallOnlyWithoutBuild,
  analyzeCommandOutputWithLlm,
  extractAndPersistScaffoldingLesson,
  type BaseScaffoldPlan,
  type ExtraDirsPlan,
  type InitialBuildHitlPlan,
  type CliOutputAnalysis,
} from './scaffold/phase1-5-runner'

export {
  SCAFFOLDING_LESSONS_SCOPE,
  SCAFFOLDING_LESSON_ARTIFACT_TYPE,
  saveScaffoldingLesson,
  loadScaffoldingLessons,
  formatScaffoldingLessonsForContext,
  type ScaffoldingLesson,
} from './scaffold/scaffolding-lessons'

export {
  node_phase3_implement_component,
  node_phase3_unit_tests,
  node_phase3_assisted_execution,
  setUnitTestPlannerOverride,
  setUnitTestValidatorOverride,
} from './nodes/phase3-construction'

export {
  CLASSIFY_BUILD_DIAGNOSTICS_TOOL_NAME,
  classifyBuildDiagnostics,
  MAX_QA_REPAIR_ITERATIONS,
  node_phase3_qa_builder,
  parseBuildAndTestErrorsByFile,
  setQaBuilderRunnerOverride,
  setQaDiagnosticsClassifierOverride,
  type ClassifiedQaDiagnostic,
  type ClassifiedQaDiagnosticsResult,
  type ParsedQaDiagnostics,
  type QaBuilderProjectExecutionResult,
  type QaBuilderRunnerOverride,
  type QaDiagnosticCategory,
  type QaDiagnosticsClassifierOverride,
} from './nodes/phase3-qa-builder'

export {
  node_phase4_e2e_runner,
  node_phase4_business_compile,
  node_phase4_business_decision,
  node_phase4_manual_resolution_hitl,
} from './nodes/phase4-e2e-audit'

export {
  PHASE5_REPLAN_COMPONENT_THRESHOLD,
  PHASE5_REPLAN_DEFECT_THRESHOLD,
  analyzePhase5DefectsScope,
  deriveRcaFromEvidence,
  node_phase5_resilience,
  type Phase5DefectScopeAnalysis,
} from './nodes/phase5-resilience'

export { node_phase6_doc_projection } from './documentation/doc-projector'

// Proyector de Mapa Vivo y Timeline SDLC
export {
  buildLiveSdlcTimeline,
  withActivityTimeline,
  type LiveSdlcTimelineModel,
  type LiveSdlcTimelineSummary,
  type TimelineIterationGroup,
  type TimelineLane,
  type TimelinePill,
} from './timeline/live-timeline-projector'
