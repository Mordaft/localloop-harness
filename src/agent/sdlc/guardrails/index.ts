export {
  ROLE_GUARDRAIL_POLICIES,
  SPEC_ALLOWED_FENCE_LANGUAGES,
  normalizeGuardrailPath,
  resolveLocalloopDocPath,
  isSourceCodeFilePath,
  isAutomatedTestFilePath,
  getRoleGuardrailPolicy,
  evaluateFileWritePolicy,
  type WriteScopeKind,
  type RoleGuardrailPolicy,
  type FileWritePolicyCheckParams,
  type FileWritePolicyResult,
} from './role-policy'

export {
  validateLlmOutputForRole,
  validateTechnicalSpecCompleteness,
  type OutputGuardrailViolation,
  type OutputGuardrailResult,
} from './output-validator'

export {
  COVERAGE_TARGET_PERCENT,
  COVERAGE_HARD_FLOOR_PERCENT,
  parseLcovCoverage,
  parseCoverageSummaryJson,
  parseTextTableCoverage,
  parseCoverageOutput,
  evaluatePerFileCoverage,
  type FileCoverageEntry,
  type CoverageWaiverApproval,
  type CoverageGateEvaluation,
} from './coverage-guardrail'
