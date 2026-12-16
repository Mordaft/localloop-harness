import type { SdlcPhase } from '../../sdlc-state'
import { hasExplicitFileExtension } from '../project-paths'

export type WriteScopeKind =
  | 'NONE'
  | 'LOCALLOOP_ARCH_DOCS'
  | 'LOCALLOOP_TECH_SPECS'
  | 'LOCALLOOP_PHASE2_SPECS_ONLY'
  | 'SCAFFOLD_PROJECT_BASE'
  | 'QA_BUILD_MANIFESTS_ONLY'
  | 'DEVELOPER_CODE_AND_TESTS'
  | 'LOCALLOOP_AUDIT_ONLY'
  | 'LOCALLOOP_AND_DOCS_ONLY'

export interface RoleGuardrailPolicy {
  roleId: string
  writeScope: WriteScopeKind
  allowSourceCodeInLlmOutput: boolean
  allowAutomatedTestCodeInLlmOutput: boolean
  allowedFenceLanguages: readonly string[]
  description: string
}

export interface FileWritePolicyCheckParams {
  roleId?: string
  sdlcPhase?: SdlcPhase
  path: string
  projectRootDir?: string
  projectId?: string
  /** Lista opcional de rutas declaradas en el Diseño Técnico */
  declaredImplementationPaths?: string[]
}

export interface FileWritePolicyResult {
  allowed: boolean
  normalizedPath: string
  reason?: string
  policyApplied: WriteScopeKind
}

const SOURCE_CODE_EXT_RE =
  /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|cs|java|kt|kts|rb|php|cpp|cc|cxx|c|h|hpp|swift|dart|zig|ex|exs|scala|vue|svelte|astro|html?|css|scss|sass|less|sql)$/i

const SPEC_DOC_EXT_RE = /\.(md|markdown|ya?ml|json|txt|mmd|puml|gherkin|feature)$/i

const SCAFFOLD_ALLOWED_BASENAMES = new Set([
  'package.json',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json',
  'vite.config.ts',
  'vite.config.js',
  'vite.config.mjs',
  'vitest.config.ts',
  'vitest.config.js',
  'next.config.js',
  'next.config.mjs',
  'next.config.ts',
  'tailwind.config.js',
  'tailwind.config.ts',
  'postcss.config.js',
  'postcss.config.cjs',
  'eslint.config.js',
  'eslint.config.mjs',
  '.eslintrc.json',
  '.gitignore',
  '.env.example',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'go.mod',
  'go.sum',
  'cargo.toml',
  'pyproject.toml',
  'requirements.txt',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'project.godot',
  'pubspec.yaml',
  'composer.json',
  'gemfile',
  'makefile',
  'cmakelists.txt',
  'setup.cmd',
  'setup.sh',
  'start.cmd',
  'start.sh',
  'readme.md',
])

const SCAFFOLD_CONFIG_EXT_RE =
  /\.(json|ya?ml|toml|xml|csproj|sln|fsproj|vbproj|gradle|ini|cfg|conf|env|lock|sh|cmd|bat|tscn|tres|godot|webmanifest|md)$/i

export const SPEC_ALLOWED_FENCE_LANGUAGES = [
  'mermaid',
  'json',
  'json5',
  'jsonc',
  'yaml',
  'yml',
  'gherkin',
  'markdown',
  'md',
  'text',
  'txt',
  'http',
  'graphql',
  'proto',
  'protobuf',
  'openapi',
  'asyncapi',
  'csv',
] as const

const ALL_CODE_FENCE_LANGUAGES = [
  ...SPEC_ALLOWED_FENCE_LANGUAGES,
  'ts',
  'typescript',
  'tsx',
  'js',
  'javascript',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'python',
  'go',
  'golang',
  'rs',
  'rust',
  'cs',
  'csharp',
  'java',
  'kt',
  'kotlin',
  'rb',
  'ruby',
  'php',
  'cpp',
  'c',
  'h',
  'hpp',
  'swift',
  'dart',
  'zig',
  'elixir',
  'ex',
  'html',
  'css',
  'scss',
  'less',
  'vue',
  'svelte',
  'sql',
  'sh',
  'bash',
  'cmd',
  'bat',
  'powershell',
  'ps1',
  'xml',
  'toml',
  'ini',
] as const

export const ROLE_GUARDRAIL_POLICIES: Record<string, RoleGuardrailPolicy> = {
  ProjectRigor_Interviewer: {
    roleId: 'ProjectRigor_Interviewer',
    writeScope: 'NONE',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description: 'Fase 0 Discovery: solo captura de negocio, casos de uso BDD y rigor. 0 líneas de código.',
  },
  EnterpriseArch_MCP_Connector: {
    roleId: 'EnterpriseArch_MCP_Connector',
    writeScope: 'NONE',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description: 'Fase 0 MCP: ingesta de catálogo empresarial. 0 líneas de código.',
  },
  BusinessEnterpriseArch_Alignment: {
    roleId: 'BusinessEnterpriseArch_Alignment',
    writeScope: 'LOCALLOOP_ARCH_DOCS',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description: 'Fase 1 Alineación EA: solo documentación y mapas de capacidades. 0 líneas de código.',
  },
  GovernanceProject_Planner: {
    roleId: 'GovernanceProject_Planner',
    writeScope: 'LOCALLOOP_ARCH_DOCS',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description:
      'Fase 1 Planificación de Solución: proyectos (con tecnología específica si aplica), módulos y componentes justificados, relaciones y orden lógico de implementación (DAG Mermaid). 0 contratos, 0 estructuras de datos, 0 carpetas de proyecto y 0 código fuente.',
  },
  ComponentTechnical_Designer: {
    roleId: 'ComponentTechnical_Designer',
    writeScope: 'LOCALLOOP_TECH_SPECS',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description:
      'Fase 2 Diseño y Orquestación: genera y persiste la especificación técnica (.spec.md / .fix.spec.md) bajo .localloop/[proyecto/]doc/fase-2-diseno-tecnico/ y, tras la coordinación global, orquesta desde el .spec.md en disco generando [file].partial.spec.md e invocando sub_agent por fichero sin volcar código en la conversación.',
  },
  Design_Coordinator: {
    roleId: 'Design_Coordinator',
    writeScope: 'LOCALLOOP_PHASE2_SPECS_ONLY',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description:
      'Fase 2 Coordinación de Diseños: audita todas las especificaciones en .localloop/[proyecto/]doc/fase-2-diseno-tecnico/ frente a la arquitectura de solución y los requisitos de plataforma del scaffolding, actualiza selectivamente solo los .spec.md/.fix.spec.md que necesiten armonización y emite el acta de coordinación. 0 líneas de código fuente.',
  },
  EnterpriseArch_Gatekeeper: {
    roleId: 'EnterpriseArch_Gatekeeper',
    writeScope: 'NONE',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description: 'Fase 2.2 Gatekeeper: auditoría de coherencia de interfaces y deuda técnica. 0 código.',
  },
  Project_Scaffolder: {
    roleId: 'Project_Scaffolder',
    writeScope: 'SCAFFOLD_PROJECT_BASE',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: ALL_CODE_FENCE_LANGUAGES,
    description:
      'Fase 1.5 Scaffolding por Proyecto: generadores automáticos de la tecnología vía Tether, estructura de carpetas WBS por CLI, verificación de existencia y build básico sin errores.',
  },
  Component_Implementer: {
    roleId: 'Component_Implementer',
    writeScope: 'DEVELOPER_CODE_AND_TESTS',
    allowSourceCodeInLlmOutput: true,
    allowAutomatedTestCodeInLlmOutput: true,
    allowedFenceLanguages: ALL_CODE_FENCE_LANGUAGES,
    description:
      'Fase 3 Desarrollador de Componente: único perfil autorizado para escribir código funcional y pruebas automatizadas con cobertura >85% por fichero.',
  },
  UnitTest_Engineer: {
    roleId: 'UnitTest_Engineer',
    writeScope: 'QA_BUILD_MANIFESTS_ONLY',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description:
      'Fase 3 QA Tester & Builder: puede modificar únicamente manifiestos/archivos de compilación y dependencias vía Tether (ej. package.json, requirements.txt) para resolver dependencias estándar y lograr build limpio + ejecutar todas las pruebas unitarias. Prohibido modificar ficheros fuente o tests.',
  },
  QA_Tester_Builder: {
    roleId: 'QA_Tester_Builder',
    writeScope: 'QA_BUILD_MANIFESTS_ONLY',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description:
      'Fase 3 QA Tester & Builder: resuelve dependencias estándar en archivos de compilación/manifiestos vía Tether, consigue un build limpio y ejecuta todas las pruebas unitarias generando un informe para Fase 4. Prohibido modificar ficheros fuente o pruebas unitarias.',
  },
  E2EAutomation_Runner: {
    roleId: 'E2EAutomation_Runner',
    writeScope: 'LOCALLOOP_AUDIT_ONLY',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description: 'Fase 4 E2E: auditoría read-only sobre el código fuente. Solo evidencias bajo .localloop/.',
  },
  BusinessOutcome_Auditor: {
    roleId: 'BusinessOutcome_Auditor',
    writeScope: 'LOCALLOOP_AUDIT_ONLY',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description: 'Fase 4 Auditoría de Negocio: read-only sobre el código fuente. Solo evidencias bajo .localloop/.',
  },
  RootCause_Analyzer: {
    roleId: 'RootCause_Analyzer',
    writeScope: 'LOCALLOOP_TECH_SPECS',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description:
      'Fase 5 RCA & Resolución de Errores: diagnostica la causa raíz del informe de Fase 3, diseña el plan de corrección fichero a fichero y despacha la tool sub_agent (modo fix) sobre los ficheros implicados sin volcar código en la conversación.',
  },
  BusinessEnterpriseArch_ReSpec: {
    roleId: 'BusinessEnterpriseArch_ReSpec',
    writeScope: 'NONE',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description: 'Fase 5 Re-Spec: re-especificación funcional sin escritura de código.',
  },
  Backlog_Manager: {
    roleId: 'Backlog_Manager',
    writeScope: 'NONE',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description: 'Fase 5 Backlog: priorización sin escritura de código.',
  },
  ProjectProgress_Projector: {
    roleId: 'ProjectProgress_Projector',
    writeScope: 'LOCALLOOP_AND_DOCS_ONLY',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description: 'Fase 6 Proyector de Progreso: solo escritura documental en .localloop/ y doc/.',
  },
  SystemDocumentation_Synchronizer: {
    roleId: 'SystemDocumentation_Synchronizer',
    writeScope: 'LOCALLOOP_AND_DOCS_ONLY',
    allowSourceCodeInLlmOutput: false,
    allowAutomatedTestCodeInLlmOutput: false,
    allowedFenceLanguages: SPEC_ALLOWED_FENCE_LANGUAGES,
    description: 'Fase 6 Sincronizador Documental: solo escritura documental en .localloop/ y doc/.',
  },
}

const PHASE_FALLBACK_SCOPE: Partial<Record<SdlcPhase, WriteScopeKind>> = {
  '0_DISCOVERY_RIGOR': 'NONE',
  '1_STRATEGY_AND_PLAN': 'LOCALLOOP_ARCH_DOCS',
  '1_5_PROJECT_SCAFFOLDING': 'SCAFFOLD_PROJECT_BASE',
  '2_TECHNICAL_DESIGN_GATE': 'LOCALLOOP_TECH_SPECS',
  '3_COMPONENT_CONSTRUCTION': 'QA_BUILD_MANIFESTS_ONLY',
  '4_E2E_BUSINESS_AUDIT': 'LOCALLOOP_AUDIT_ONLY',
  '5_STRATEGIC_RESILIENCE': 'LOCALLOOP_TECH_SPECS',
  '6_DOCUMENTATION_PROJECTION': 'LOCALLOOP_AND_DOCS_ONLY',
}

export function normalizeGuardrailPath(rawPath: string): string {
  return String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/')
}

/**
 * Construye rutas canónicas de documentación de LocalLoop bajo `.localloop/[carpetaRaizProyecto(opcional)]/...`.
 * Prioriza siempre la carpeta raíz definida para el proyecto (`projectRootDir`) en lugar de IDs improvisados.
 */
export function resolveLocalloopDocPath(relativeSubpath: string, projectRootDir?: string): string {
  const cleanSub = normalizeGuardrailPath(relativeSubpath).replace(/^\.localloop\/+/i, '')
  const cleanSegments = normalizeGuardrailPath(projectRootDir || '')
    .split('/')
    .map((seg) =>
      seg
        .trim()
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, ''),
    )
    .filter((seg) => seg && seg !== '.' && seg !== '..' && seg !== 'default')

  if (cleanSegments.length > 0) {
    return normalizeGuardrailPath(`.localloop/${cleanSegments.join('/')}/${cleanSub}`)
  }
  return normalizeGuardrailPath(`.localloop/${cleanSub}`)
}

export function isSourceCodeFilePath(path: string): boolean {
  const norm = normalizeGuardrailPath(path).toLowerCase()
  const base = norm.split('/').pop() || ''
  if (SCAFFOLD_ALLOWED_BASENAMES.has(base)) return false
  return SOURCE_CODE_EXT_RE.test(norm)
}

export function isAutomatedTestFilePath(path: string): boolean {
  const norm = normalizeGuardrailPath(path).toLowerCase()
  return (
    norm.startsWith('tests/') ||
    norm.includes('/tests/') ||
    norm.includes('/__tests__/') ||
    /\.(test|spec)\.[a-z0-9]+$/i.test(norm) ||
    /_test\.go$/i.test(norm) ||
    /tests?\.(cs|java|kt|py)$/i.test(norm)
  )
}

export function getRoleGuardrailPolicy(roleId?: string, sdlcPhase?: SdlcPhase): RoleGuardrailPolicy {
  if (roleId && ROLE_GUARDRAIL_POLICIES[roleId]) {
    return ROLE_GUARDRAIL_POLICIES[roleId]
  }
  const fallbackScope: WriteScopeKind = (sdlcPhase && PHASE_FALLBACK_SCOPE[sdlcPhase]) || 'NONE'
  const isDev = fallbackScope === 'DEVELOPER_CODE_AND_TESTS'
  return {
    roleId: roleId || 'unknown_role',
    writeScope: fallbackScope,
    allowSourceCodeInLlmOutput: isDev,
    allowAutomatedTestCodeInLlmOutput: isDev,
    allowedFenceLanguages: isDev ? ALL_CODE_FENCE_LANGUAGES : SPEC_ALLOWED_FENCE_LANGUAGES,
    description: `Política por defecto para fase ${sdlcPhase || 'desconocida'} (${fallbackScope}).`,
  }
}

/**
 * Evalúa determinísticamente si un rol/fase tiene permiso para escribir en una ruta concreta del workspace.
 */
export function evaluateFileWritePolicy(params: FileWritePolicyCheckParams): FileWritePolicyResult {
  const normalizedPath = normalizeGuardrailPath(params.path)
  if (!normalizedPath || normalizedPath.includes('..')) {
    return {
      allowed: false,
      normalizedPath,
      policyApplied: 'NONE',
      reason: `Ruta inválida o fuera del workspace: "${params.path}".`,
    }
  }

  const policy = getRoleGuardrailPolicy(params.roleId, params.sdlcPhase)
  const scope = policy.writeScope
  const lower = normalizedPath.toLowerCase()
  const base = lower.split('/').pop() || ''

  if (scope === 'NONE') {
    return {
      allowed: false,
      normalizedPath,
      policyApplied: scope,
      reason: `Guardrail SDLC: el rol "${policy.roleId}" no tiene permisos de escritura en disco (intentó escribir "${normalizedPath}").`,
    }
  }

  if (scope === 'LOCALLOOP_ARCH_DOCS') {
    const inLocalloopArch =
      lower.startsWith('.localloop/') &&
      (lower.includes('/fase-1-arquitectura/') || lower.includes('/specs/') || lower.includes('/doc/'))
    if (!inLocalloopArch || !SPEC_DOC_EXT_RE.test(lower) || isSourceCodeFilePath(lower)) {
      return {
        allowed: false,
        normalizedPath,
        policyApplied: scope,
        reason: `Guardrail Fase 1 (Arquitectura de Solución): prohibido escribir código fuente o fuera de ".localloop/[proyecto/]doc/fase-1-arquitectura/" o ".localloop/[proyecto/]doc/specs/" (ruta rechazada: "${normalizedPath}").`,
      }
    }
    return { allowed: true, normalizedPath, policyApplied: scope }
  }

  if (scope === 'LOCALLOOP_PHASE2_SPECS_ONLY') {
    const inPhase2Specs =
      lower.startsWith('.localloop/') && lower.includes('/fase-2-diseno-tecnico/')
    if (!inPhase2Specs || !SPEC_DOC_EXT_RE.test(lower) || isSourceCodeFilePath(lower)) {
      return {
        allowed: false,
        normalizedPath,
        policyApplied: scope,
        reason: `Guardrail Fase 2 (Coordinador de Diseños): solo se permite escribir/actualizar especificaciones (.md/.yaml/.json) estrictamente dentro de ".localloop/[proyecto/]doc/fase-2-diseno-tecnico/" (ruta rechazada: "${normalizedPath}").`,
      }
    }
    return { allowed: true, normalizedPath, policyApplied: scope }
  }

  if (scope === 'LOCALLOOP_TECH_SPECS') {
    const inLocalloopSpecs =
      lower.startsWith('.localloop/') &&
      (lower.includes('/fase-2-diseno-tecnico/') || lower.includes('/specs/') || lower.includes('/doc/'))
    if (!inLocalloopSpecs || !SPEC_DOC_EXT_RE.test(lower) || isSourceCodeFilePath(lower)) {
      return {
        allowed: false,
        normalizedPath,
        policyApplied: scope,
        reason: `Guardrail Fase 2 (Diseño Técnico/Externo): prohibido escribir código fuente; solo se permiten especificaciones revisables (.md/.yaml/.json) bajo ".localloop/[proyecto/]doc/fase-2-diseno-tecnico/" o ".localloop/[proyecto/]doc/specs/" (ruta rechazada: "${normalizedPath}").`,
      }
    }
    return { allowed: true, normalizedPath, policyApplied: scope }
  }

  if (scope === 'SCAFFOLD_PROJECT_BASE') {
    if (lower.startsWith('.localloop/')) {
      return { allowed: true, normalizedPath, policyApplied: scope }
    }
    const isManifestOrConfig =
      SCAFFOLD_ALLOWED_BASENAMES.has(base) || SCAFFOLD_CONFIG_EXT_RE.test(lower)
    const isMinimalEntrypoint =
      /(?:^|\/)(?:main|index|app|program|mod|lib)\.(?:ts|tsx|js|jsx|py|go|rs|cs|java|dart|html|css)$/i.test(
        lower,
      )
    if (!isManifestOrConfig && !isMinimalEntrypoint) {
      return {
        allowed: false,
        normalizedPath,
        policyApplied: scope,
        reason: `Guardrail Fase 1.5 (Scaffolding): solo se permiten manifiestos, configuraciones, scripts de ciclo de vida y puntos de entrada mínimos compilables (ruta rechazada: "${normalizedPath}").`,
      }
    }
    return { allowed: true, normalizedPath, policyApplied: scope }
  }

  if (scope === 'QA_BUILD_MANIFESTS_ONLY') {
    if (lower.startsWith('.localloop/')) {
      return { allowed: true, normalizedPath, policyApplied: scope }
    }
    if (isAutomatedTestFilePath(lower)) {
      return {
        allowed: false,
        normalizedPath,
        policyApplied: scope,
        reason: `Guardrail Fase 3 (QA Tester & Builder): prohibido modificar ficheros de pruebas unitarias para corregir fallos (ruta rechazada: "${normalizedPath}").`,
      }
    }
    const isManifestOrBuildConfig =
      SCAFFOLD_ALLOWED_BASENAMES.has(base) ||
      (SCAFFOLD_CONFIG_EXT_RE.test(lower) && !isSourceCodeFilePath(lower))
    if (!isManifestOrBuildConfig) {
      return {
        allowed: false,
        normalizedPath,
        policyApplied: scope,
        reason: `Guardrail Fase 3 (QA Tester & Builder): solo se permite modificar manifiestos/archivos de compilación y dependencias (ej. package.json, requirements.txt, pyproject.toml, go.mod); prohibido modificar código fuente de la aplicación (ruta rechazada: "${normalizedPath}").`,
      }
    }
    return { allowed: true, normalizedPath, policyApplied: scope }
  }

  if (scope === 'LOCALLOOP_AUDIT_ONLY') {
    if (lower.startsWith('.localloop/') || base === 'start.cmd' || base === 'start.sh') {
      return { allowed: true, normalizedPath, policyApplied: scope }
    }
    return {
      allowed: false,
      normalizedPath,
      policyApplied: scope,
      reason: `Guardrail Fase 4 (Auditoría E2E Read-Only): prohibido generar o modificar código fuente en Fase 4 (ruta rechazada: "${normalizedPath}").`,
    }
  }

  if (scope === 'LOCALLOOP_AND_DOCS_ONLY') {
    const allowedDocPath =
      lower.startsWith('.localloop/') ||
      lower.startsWith('doc/') ||
      lower === 'landscape.md' ||
      lower === 'manual_de_procesos.md'
    if (!allowedDocPath || isSourceCodeFilePath(lower)) {
      return {
        allowed: false,
        normalizedPath,
        policyApplied: scope,
        reason: `Guardrail Fase 6 (Proyección Documental): solo se permite escribir documentación bajo ".localloop/" o "doc/" (ruta rechazada: "${normalizedPath}").`,
      }
    }
    return { allowed: true, normalizedPath, policyApplied: scope }
  }

  // DEVELOPER_CODE_AND_TESTS (Fase 3): único perfil autorizado a escribir código funcional y tests
  if (params.projectRootDir) {
    const cleanRoot = normalizeGuardrailPath(params.projectRootDir)
    if (
      cleanRoot &&
      cleanRoot !== '.' &&
      !lower.startsWith(`${cleanRoot.toLowerCase()}/`) &&
      !lower.startsWith('.localloop/')
    ) {
      return {
        allowed: false,
        normalizedPath,
        policyApplied: scope,
        reason: `Guardrail Multi-Proyecto (Fase 3): el archivo "${normalizedPath}" está fuera de la carpeta raíz asignada al proyecto ("${cleanRoot}/").`,
      }
    }
  }

  if (!lower.startsWith('.localloop/') && !hasExplicitFileExtension(normalizedPath)) {
    return {
      allowed: false,
      normalizedPath,
      policyApplied: scope,
      reason: `Guardrail de Extensión Explícita (Fase 3): el archivo "${normalizedPath}" carece de extensión de fichero. Indica la ruta completa con la extensión adecuada acorde al diseño técnico y la tecnología del proyecto.`,
    }
  }

  return { allowed: true, normalizedPath, policyApplied: scope }
}
