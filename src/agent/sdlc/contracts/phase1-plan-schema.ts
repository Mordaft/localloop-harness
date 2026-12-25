import { z } from 'zod'
import type { OpenAiToolSpec } from '../../../llm/llm-client'
import { generateMermaidDag } from '../../../mermaid'
import type {
  ComponentDependencyJustification,
  ComponentFunctionalitySpec,
  ComponentNode,
  ProjectWorkspaceSpec,
} from '../../sdlc-state'
import { isNamespacedComponentId } from '../scaffold/dag-parser'
import { normalizeProjectRootDir, pascalCaseToKebabCase } from '../scaffold/phase1-5-runner'
import { extractJsonObjectFromText } from './technical-spec-schema'
import { deepUnwrapStringifiedJson, formatMalformedJsonDiagnostics } from './json-repair'

export const PHASE1_PLAN_SCHEMA_VERSION = '1.0' as const
export const SUBMIT_PHASE1_PLAN_TOOL_NAME = 'submit_phase1_plan'
export const PHASE1_PLAN_JSON_RELATIVE_PATH = 'doc/fase-1-arquitectura/plan-solucion.json'

const FORBIDDEN_CODE_IN_PHASE1_RE =
  /(?:```(?:ts|typescript|tsx|js|javascript|jsx|py|python|go|rs|cs|java|html|css|sql)\b|^\s*(?:export\s+(?:default\s+)?(?:(?:async\s+)?function|class|interface|type|const)\s+\w+|import\s+\{[^}]+\}\s+from\s+['"]|CREATE\s+TABLE\s+\w+))/im

export const Phase1DataUsageSchema = z.object({
  info: z.string().trim().min(1, 'El nombre funcional de la información requerida es obligatorio'),
  howUsed: z
    .string()
    .trim()
    .min(1)
    .default('Consumido durante el flujo funcional.'),
  whyRequired: z
    .string()
    .trim()
    .min(1)
    .default('Necesario para completar la funcionalidad.'),
})

export const Phase1FunctionalitySchema = z.object({
  id: z.string().trim().min(1, 'El identificador de funcionalidad (ej. F1) es obligatorio'),
  name: z.string().trim().min(2, 'El nombre de la funcionalidad es obligatorio'),
  description: z.string().trim().min(5, 'La descripción funcional es obligatoria'),
  validations: z.array(z.string().trim().min(1)).default([]),
  dataUsage: z.array(Phase1DataUsageSchema).default([]),
})

export const Phase1DependencyJustificationSchema = z.object({
  targetComponentId: z.string().trim().min(1, 'targetComponentId es obligatorio'),
  whyUsed: z.string().trim().min(3, 'whyUsed debe explicar por qué se usa la dependencia'),
  whenUsedCases: z
    .array(z.string().trim().min(1))
    .min(1, 'whenUsedCases debe incluir al menos un caso de uso concreto'),
})

export const Phase1ProjectSpecSchema = z.object({
  projectId: z.string().trim().min(1, 'projectId es obligatorio'),
  name: z.string().trim().min(1, 'El nombre del proyecto es obligatorio'),
  rootDir: z.string().trim().optional(),
  purpose: z.string().trim().min(3, 'El propósito del proyecto es obligatorio'),
  frameworkTitle: z.string().trim().default('Proyecto Principal'),
  runtime: z.string().trim().default('generic'),
  archetype: z.string().trim().default('MODULAR_SOLUTION'),
  hasUI: z.boolean().default(false),
  componentIds: z.array(z.string().trim().min(1)).default([]),
})

export const Phase1ComponentSpecSchema = z.object({
  id: z.string().trim().min(2, 'El identificador del componente es obligatorio'),
  name: z.string().trim().min(1, 'El nombre del componente es obligatorio'),
  module: z.string().trim().optional(),
  projectId: z.string().trim().optional(),
  purpose: z.string().trim().min(5, 'El propósito del componente es obligatorio'),
  targetState: z.enum(['DESIRED', 'TRANSITION']).default('DESIRED'),
  dependsOn: z.array(z.string().trim().min(1)).default([]),
  functionalities: z
    .array(Phase1FunctionalitySchema)
    .min(1, 'Cada componente debe declarar al menos una funcionalidad (F1..Fn)'),
  dependencyJustifications: z.array(Phase1DependencyJustificationSchema).default([]),
})

export const Phase1SolutionPlanSchema = z.object({
  schemaVersion: z.literal(PHASE1_PLAN_SCHEMA_VERSION).default(PHASE1_PLAN_SCHEMA_VERSION),
  initiativeTitle: z.string().trim().min(1).default('Planificación de Solución'),
  archStandard: z.string().trim().min(1).default('MODULAR_SOLUTION'),
  architectureSummary: z
    .string()
    .trim()
    .min(5, 'El resumen ejecutivo de la arquitectura es obligatorio'),
  projects: z
    .array(Phase1ProjectSpecSchema)
    .min(1, 'Debe declararse al menos un proyecto en projects[]'),
  components: z
    .array(Phase1ComponentSpecSchema)
    .min(1, 'Debe declararse al menos un componente en components[]'),
})

export type Phase1DataUsage = z.infer<typeof Phase1DataUsageSchema>
export type Phase1Functionality = z.infer<typeof Phase1FunctionalitySchema>
export type Phase1DependencyJustification = z.infer<typeof Phase1DependencyJustificationSchema>
export type Phase1ProjectSpec = z.infer<typeof Phase1ProjectSpecSchema>
export type Phase1ComponentSpec = z.infer<typeof Phase1ComponentSpecSchema>
export type Phase1SolutionPlan = z.infer<typeof Phase1SolutionPlanSchema>

export interface Phase1ValidationIssue {
  code:
    | 'SCHEMA_INVALID'
    | 'DUPLICATE_COMPONENT_ID'
    | 'INVALID_COMPONENT_ID_FORMAT'
    | 'COMPONENT_PURPOSE_TOO_GENERIC'
    | 'EMPTY_FUNCTIONALITIES'
    | 'DUPLICATE_FEATURE_ID'
    | 'UNKNOWN_DEPENDENCY'
    | 'SELF_DEPENDENCY'
    | 'MISSING_DEPENDENCY_JUSTIFICATION'
    | 'DAG_CYCLE_DETECTED'
    | 'FORBIDDEN_CODE_IN_PHASE1'
    | 'UNASSIGNED_COMPONENT_PROJECT'
  severity: 'ERROR' | 'WARNING'
  componentId?: string
  message: string
}

export interface Phase1ComponentTaskSlice {
  schemaVersion: typeof PHASE1_PLAN_SCHEMA_VERSION
  componentId: string
  name: string
  module?: string
  projectId?: string
  purpose: string
  dependsOn: string[]
  functionalities: ComponentFunctionalitySpec[]
  dependencyJustifications: ComponentDependencyJustification[]
  directDependencySummaries: Array<{
    componentId: string
    name: string
    purpose: string
  }>
}

function formatZodErrors(issues: z.ZodIssue[]): string[] {
  return issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join('.') : 'root'
    return `${path}: ${issue.message}`
  })
}

function normalizeRawPhase1PlanInput(
  rawObj: Record<string, unknown>,
  defaults?: {
    initiativeTitle?: string
    archStandard?: string
  },
): Record<string, unknown> {
  const unwrapped =
    rawObj.plan && typeof rawObj.plan === 'object' && !Array.isArray(rawObj.plan)
      ? (rawObj.plan as Record<string, unknown>)
      : rawObj

  const rawComponents = Array.isArray(unwrapped.components) ? unwrapped.components : []
  const normalizedComponents = rawComponents.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const comp = item as Record<string, unknown>
    const rawPurpose =
      typeof comp.purpose === 'string' && comp.purpose.trim()
        ? comp.purpose.trim()
        : typeof comp.description === 'string' && comp.description.trim()
          ? comp.description.trim()
          : ''
    const rawFuncs = Array.isArray(comp.functionalities) ? comp.functionalities : []
    const normalizedFuncs = rawFuncs.map((f, fIdx) => {
      if (!f || typeof f !== 'object' || Array.isArray(f)) return f
      const fRec = f as Record<string, unknown>
      const rawDataUsage = Array.isArray(fRec.dataUsage) ? fRec.dataUsage : []
      const normalizedDataUsage = rawDataUsage
        .map((du) => {
          if (typeof du === 'string' && du.trim()) {
            return {
              info: du.trim(),
              howUsed: 'Consumido durante el flujo funcional.',
              whyRequired: 'Necesario para completar la funcionalidad.',
            }
          }
          if (!du || typeof du !== 'object' || Array.isArray(du)) return null
          const dRec = du as Record<string, unknown>
          const info = String(dRec.info || dRec.name || '').trim()
          if (!info) return null
          return {
            info,
            howUsed: String(dRec.howUsed || 'Consumido durante el flujo funcional.').trim(),
            whyRequired: String(dRec.whyRequired || 'Necesario para completar la funcionalidad.').trim(),
          }
        })
        .filter(Boolean)
      return {
        ...fRec,
        id: String(fRec.id || `F${fIdx + 1}`).trim(),
        name: String(fRec.name || fRec.id || `Funcionalidad ${fIdx + 1}`).trim(),
        description: String(fRec.description || fRec.name || '').trim(),
        validations: Array.isArray(fRec.validations)
          ? fRec.validations.map((v) => String(v || '').trim()).filter(Boolean)
          : [],
        dataUsage: normalizedDataUsage,
      }
    })

    const rawJusts = Array.isArray(comp.dependencyJustifications)
      ? comp.dependencyJustifications
      : []
    const normalizedJusts = rawJusts.map((j) => {
      if (!j || typeof j !== 'object' || Array.isArray(j)) return j
      const jRec = j as Record<string, unknown>
      const rawCasesField = jRec.whenUsedCases ?? jRec.cases ?? jRec.when ?? jRec.scenarios
      const rawCases = Array.isArray(rawCasesField)
        ? rawCasesField.map((c) => String(c || '').trim()).filter(Boolean)
        : typeof rawCasesField === 'string' && rawCasesField.trim()
          ? [rawCasesField.trim()]
          : []
      const targetId = String(
        jRec.targetComponentId ?? jRec.componentId ?? jRec.target ?? jRec.dependency ?? jRec.id ?? '',
      ).trim()
      const whyUsed = String(
        jRec.whyUsed ?? jRec.reason ?? jRec.why ?? jRec.justification ?? '',
      ).trim()
      return {
        ...jRec,
        targetComponentId: targetId,
        whyUsed: whyUsed || (targetId ? `Consume capacidades base de ${targetId}.` : ''),
        whenUsedCases: rawCases.length > 0 ? rawCases : ['Durante el flujo principal del componente.'],
      }
    })

    return {
      ...comp,
      id: String(comp.id || '').trim(),
      name: String(comp.name || comp.id || '').trim(),
      purpose: rawPurpose,
      dependsOn: Array.isArray(comp.dependsOn)
        ? Array.from(new Set(comp.dependsOn.map((d) => String(d || '').trim()).filter(Boolean)))
        : [],
      functionalities: normalizedFuncs,
      dependencyJustifications: normalizedJusts,
    }
  })

  const rawProjects = Array.isArray(unwrapped.projects) ? unwrapped.projects : []
  const normalizedProjects = rawProjects.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const p = item as Record<string, unknown>
    const rawId = String(p.projectId || p.id || `project-${idx + 1}`).trim()
    const projectId = pascalCaseToKebabCase(rawId) || `project-${idx + 1}`
    return {
      ...p,
      projectId,
      name: String(p.name || rawId).trim(),
      rootDir: normalizeProjectRootDir(
        typeof p.rootDir === 'string' && p.rootDir.trim() ? p.rootDir : projectId,
        projectId,
      ),
      purpose: String(p.purpose || p.description || p.name || 'Proyecto principal de la solución.').trim(),
      frameworkTitle: String(p.frameworkTitle || p.stack || 'Proyecto Principal').trim(),
      runtime: String(p.runtime || 'generic').trim(),
      archetype: String(p.archetype || 'MODULAR_SOLUTION').trim(),
      hasUI: typeof p.hasUI === 'boolean' ? p.hasUI : false,
      componentIds: Array.isArray(p.componentIds)
        ? p.componentIds.map((c) => String(c || '').trim()).filter(Boolean)
        : [],
    }
  })

  const rawSummary =
    typeof unwrapped.architectureSummary === 'string' && unwrapped.architectureSummary.trim().length >= 5
      ? unwrapped.architectureSummary.trim()
      : `Planificación modular de ${normalizedProjects.length || 1} proyecto(s) y ${normalizedComponents.length} componente(s) bajo ${defaults?.archStandard || 'MODULAR_SOLUTION'}.`

  return {
    ...(defaults?.initiativeTitle ? { initiativeTitle: defaults.initiativeTitle } : {}),
    ...(defaults?.archStandard ? { archStandard: defaults.archStandard } : {}),
    ...unwrapped,
    architectureSummary: rawSummary,
    schemaVersion: PHASE1_PLAN_SCHEMA_VERSION,
    projects: normalizedProjects,
    components: normalizedComponents,
  }
}

/**
 * Red de seguridad no destructiva: si un `Phase1SolutionPlan` ya superó Zod con sus proyectos,
 * componentes y funcionalidades reales pero tras los reintentos aún le falta alguna entrada en
 * `dependencyJustifications[]` o arrastra alguna dependencia desconocida/auto-referencial,
 * sanea las referencias y completa únicamente las justificaciones faltantes sin perder el plan real.
 */
export function sanitizeRecoverablePhase1Plan(plan: Phase1SolutionPlan): {
  plan: Phase1SolutionPlan
  autoCompletedJustifications: number
} {
  const canonicalIdByLower = new Map<string, string>()
  const uniqueComponents: Phase1ComponentSpec[] = []
  for (const c of plan.components) {
    const key = c.id.toLowerCase()
    if (canonicalIdByLower.has(key)) continue
    canonicalIdByLower.set(key, c.id)
    uniqueComponents.push(c)
  }

  let autoCompletedJustifications = 0
  const cleanedComponents: Phase1ComponentSpec[] = uniqueComponents.map((c) => {
    const validDeps = Array.from(
      new Set(
        c.dependsOn
          .map((d) => canonicalIdByLower.get(d.toLowerCase()))
          .filter((d): d is string => typeof d === 'string' && d.toLowerCase() !== c.id.toLowerCase()),
      ),
    )
    const justByTargetLower = new Map<string, Phase1DependencyJustification>()
    for (const j of c.dependencyJustifications || []) {
      const canonical = canonicalIdByLower.get(j.targetComponentId.toLowerCase())
      if (canonical && validDeps.includes(canonical)) {
        justByTargetLower.set(canonical.toLowerCase(), {
          ...j,
          targetComponentId: canonical,
        })
      }
    }
    const completedJusts: Phase1DependencyJustification[] = validDeps.map((depId) => {
      const existing = justByTargetLower.get(depId.toLowerCase())
      if (existing) return existing
      autoCompletedJustifications++
      return {
        targetComponentId: depId,
        whyUsed: `Consume las capacidades funcionales provistas por ${depId}.`,
        whenUsedCases: [
          c.functionalities[0]
            ? `Durante ${c.functionalities[0].id} (${c.functionalities[0].name}) y operaciones del componente.`
            : 'Durante el flujo principal del componente.',
        ],
      }
    })
    return {
      ...c,
      dependsOn: validDeps,
      dependencyJustifications: completedJusts,
    }
  })

  return {
    plan: {
      ...plan,
      components: cleanedComponents,
    },
    autoCompletedJustifications,
  }
}

export function parsePhase1SolutionPlan(
  rawInput: unknown,
  defaults?: {
    initiativeTitle?: string
    archStandard?: string
  },
): { ok: true; data: Phase1SolutionPlan } | { ok: false; errors: string[] } {
  let obj: unknown = rawInput
  if (typeof obj === 'string') {
    obj = extractJsonObjectFromText(obj)
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return {
      ok: false,
      errors: ['La entrada no es un objeto JSON válido de Phase1SolutionPlan.'],
    }
  }

  const deepUnwrapped = deepUnwrapStringifiedJson(obj as Record<string, unknown>)
  if (deepUnwrapped.malformedFields.length > 0) {
    return {
      ok: false,
      errors: formatMalformedJsonDiagnostics(deepUnwrapped.malformedFields),
    }
  }

  const normalized = normalizeRawPhase1PlanInput(deepUnwrapped.value, defaults)
  const parsed = Phase1SolutionPlanSchema.safeParse(normalized)
  if (!parsed.success) {
    return { ok: false, errors: formatZodErrors(parsed.error.issues) }
  }
  return { ok: true, data: parsed.data }
}

function detectPhase1DagCycles(components: Phase1ComponentSpec[]): string[][] {
  const byLower = new Map<string, Phase1ComponentSpec>()
  for (const c of components) byLower.set(c.id.toLowerCase(), c)

  const visited = new Set<string>()
  const stack = new Set<string>()
  const path: string[] = []
  const cycles: string[][] = []

  const dfs = (comp: Phase1ComponentSpec): void => {
    const key = comp.id.toLowerCase()
    visited.add(key)
    stack.add(key)
    path.push(comp.id)

    for (const depId of comp.dependsOn) {
      const depKey = depId.toLowerCase()
      const depComp = byLower.get(depKey)
      if (!depComp) continue
      if (stack.has(depKey)) {
        const startIdx = path.findIndex((p) => p.toLowerCase() === depKey)
        cycles.push([...(startIdx >= 0 ? path.slice(startIdx) : [depComp.id]), depComp.id])
      } else if (!visited.has(depKey)) {
        dfs(depComp)
      }
    }

    path.pop()
    stack.delete(key)
  }

  for (const comp of components) {
    if (!visited.has(comp.id.toLowerCase())) {
      dfs(comp)
    }
  }

  return cycles
}

/**
 * Validación determinista (0 LLM) del contrato JSON de Fase 1:
 * garantiza integridad del DAG, ausencia de ciclos, cobertura completa de funcionalidades
 * (`F1..Fn`) y justificaciones de todas las dependencias antes de pasar a Fase 1.5 y Fase 2.
 */
export function validatePhase1SolutionPlan(plan: Phase1SolutionPlan): Phase1ValidationIssue[] {
  const issues: Phase1ValidationIssue[] = []
  const seenIdsLower = new Map<string, string>()

  if (FORBIDDEN_CODE_IN_PHASE1_RE.test(plan.architectureSummary)) {
    issues.push({
      code: 'FORBIDDEN_CODE_IN_PHASE1',
      severity: 'ERROR',
      message: 'architectureSummary contiene código fuente o contratos técnicos prohibidos en Fase 1.',
    })
  }

  for (const comp of plan.components) {
    const lower = comp.id.toLowerCase()
    if (seenIdsLower.has(lower)) {
      issues.push({
        code: 'DUPLICATE_COMPONENT_ID',
        severity: 'ERROR',
        componentId: comp.id,
        message: `Identificador de componente duplicado "${comp.id}" (ya declarado como "${seenIdsLower.get(lower)}").`,
      })
    } else {
      seenIdsLower.set(lower, comp.id)
    }

    if (!isNamespacedComponentId(comp.id)) {
      issues.push({
        code: 'INVALID_COMPONENT_ID_FORMAT',
        severity: 'WARNING',
        componentId: comp.id,
        message: `El identificador "${comp.id}" debería seguir el formato PascalCase con separador "." (ej. Namespace.Component).`,
      })
    }

    if (!comp.purpose.trim() || comp.purpose.trim().toLowerCase() === comp.id.toLowerCase()) {
      issues.push({
        code: 'COMPONENT_PURPOSE_TOO_GENERIC',
        severity: 'ERROR',
        componentId: comp.id,
        message: `El componente "${comp.id}" debe declarar un propósito funcional concreto distinto de su identificador.`,
      })
    }

    if (FORBIDDEN_CODE_IN_PHASE1_RE.test(comp.purpose)) {
      issues.push({
        code: 'FORBIDDEN_CODE_IN_PHASE1',
        severity: 'ERROR',
        componentId: comp.id,
        message: `El propósito de "${comp.id}" contiene código fuente prohibido en Fase 1.`,
      })
    }

    if (!comp.functionalities || comp.functionalities.length === 0) {
      issues.push({
        code: 'EMPTY_FUNCTIONALITIES',
        severity: 'ERROR',
        componentId: comp.id,
        message: `El componente "${comp.id}" no declara functionalities[] (debe incluir F1..Fn completas).`,
      })
    } else {
      const seenFeatIds = new Set<string>()
      for (const f of comp.functionalities) {
        const fKey = f.id.trim().toLowerCase()
        if (seenFeatIds.has(fKey)) {
          issues.push({
            code: 'DUPLICATE_FEATURE_ID',
            severity: 'ERROR',
            componentId: comp.id,
            message: `Funcionalidad duplicada "${f.id}" dentro de "${comp.id}".`,
          })
        }
        seenFeatIds.add(fKey)
        if (FORBIDDEN_CODE_IN_PHASE1_RE.test(f.description)) {
          issues.push({
            code: 'FORBIDDEN_CODE_IN_PHASE1',
            severity: 'ERROR',
            componentId: comp.id,
            message: `La descripción de "${comp.id}.${f.id}" contiene código fuente prohibido en Fase 1.`,
          })
        }
      }
    }
  }

  for (const comp of plan.components) {
    const justifiedTargets = new Set(
      (comp.dependencyJustifications || []).map((j) => j.targetComponentId.trim().toLowerCase()),
    )
    for (const depId of comp.dependsOn) {
      const depLower = depId.trim().toLowerCase()
      if (depLower === comp.id.toLowerCase()) {
        issues.push({
          code: 'SELF_DEPENDENCY',
          severity: 'ERROR',
          componentId: comp.id,
          message: `El componente "${comp.id}" no puede depender de sí mismo.`,
        })
        continue
      }
      if (!seenIdsLower.has(depLower)) {
        issues.push({
          code: 'UNKNOWN_DEPENDENCY',
          severity: 'ERROR',
          componentId: comp.id,
          message: `El componente "${comp.id}" declara dependencia "${depId}", pero no existe en components[].`,
        })
        continue
      }
      if (!justifiedTargets.has(depLower)) {
        issues.push({
          code: 'MISSING_DEPENDENCY_JUSTIFICATION',
          severity: 'ERROR',
          componentId: comp.id,
          message: `El componente "${comp.id}" depende de "${depId}" pero no incluye su entrada en dependencyJustifications[].`,
        })
      }
    }
  }

  const cycles = detectPhase1DagCycles(plan.components)
  for (const cycle of cycles) {
    issues.push({
      code: 'DAG_CYCLE_DETECTED',
      severity: 'ERROR',
      message: `Ciclo detectado en el DAG Fin-Inicio: ${cycle.join(' -> ')}.`,
    })
  }

  return issues
}

export function phase1PlanToComponentsAndProjects(
  plan: Phase1SolutionPlan,
  existingComponents: Record<string, ComponentNode> = {},
): {
  componentsGraph: Record<string, ComponentNode>
  projects: ProjectWorkspaceSpec[]
} {
  const canonicalIdByLower = new Map<string, string>()
  for (const c of plan.components) {
    canonicalIdByLower.set(c.id.toLowerCase(), c.id)
  }

  const defaultProject = plan.projects[0]
  const componentsGraph: Record<string, ComponentNode> = {}

  for (const c of plan.components) {
    const prev = existingComponents[c.id]
    const cleanDeps = Array.from(
      new Set(
        c.dependsOn
          .map((d) => canonicalIdByLower.get(d.toLowerCase()) || d)
          .filter((d) => d.toLowerCase() !== c.id.toLowerCase() && canonicalIdByLower.has(d.toLowerCase())),
      ),
    )
    const depSetLower = new Set(cleanDeps.map((d) => d.toLowerCase()))
    const cleanJusts: ComponentDependencyJustification[] = c.dependencyJustifications
      .map((j) => {
        const canonicalTarget = canonicalIdByLower.get(j.targetComponentId.toLowerCase())
        if (!canonicalTarget || !depSetLower.has(canonicalTarget.toLowerCase())) return null
        return {
          targetComponentId: canonicalTarget,
          whyUsed: j.whyUsed,
          whenUsedCases: j.whenUsedCases,
        }
      })
      .filter((j): j is ComponentDependencyJustification => Boolean(j))

    const ownerProj =
      plan.projects.find((p) => p.projectId === c.projectId) ||
      plan.projects.find((p) => p.componentIds.some((cid) => cid.toLowerCase() === c.id.toLowerCase())) ||
      defaultProject

    componentsGraph[c.id] = {
      id: c.id,
      name: c.name,
      description: c.purpose,
      ...(c.module ? { module: c.module } : {}),
      functionalities: c.functionalities.map((f) => ({
        id: f.id,
        name: f.name,
        description: f.description,
        validations: [...f.validations],
        dataUsage: f.dataUsage.map((du) => ({
          info: du.info,
          howUsed: du.howUsed,
          whyRequired: du.whyRequired,
        })),
      })),
      ...(cleanJusts.length > 0 ? { dependencyJustifications: cleanJusts } : {}),
      projectId: ownerProj?.projectId,
      projectRootDir: ownerProj
        ? normalizeProjectRootDir(ownerProj.rootDir || ownerProj.projectId, ownerProj.projectId)
        : undefined,
      targetState: c.targetState || prev?.targetState || 'DESIRED',
      dependsOn: cleanDeps,
      status: cleanDeps.length > 0 ? 'BLOCKED' : 'READY',
    }
  }

  const allCompIds = Object.keys(componentsGraph)
  const projects: ProjectWorkspaceSpec[] = plan.projects.map((p) => {
    const projectId = pascalCaseToKebabCase(p.projectId) || p.projectId
    const rootDir = normalizeProjectRootDir(p.rootDir || projectId, projectId)
    const explicitIds = p.componentIds
      .map((cid) => canonicalIdByLower.get(cid.toLowerCase()))
      .filter((cid): cid is string => Boolean(cid))
    const assignedIds =
      explicitIds.length > 0
        ? explicitIds
        : plan.projects.length === 1
          ? allCompIds
          : allCompIds.filter((cid) => componentsGraph[cid].projectId === projectId)
    return {
      projectId,
      name: p.name,
      rootDir,
      runtime: p.runtime || 'generic',
      archetype: p.archetype || 'MODULAR_SOLUTION',
      frameworkTitle: p.frameworkTitle || 'Proyecto Principal',
      hasUI: Boolean(p.hasUI),
      componentIds: assignedIds,
    }
  })

  return { componentsGraph, projects }
}

export function buildPhase1SolutionPlanFromState(params: {
  initiativeTitle: string
  archStandard: string
  architectureSummary?: string
  projects: ProjectWorkspaceSpec[]
  componentsGraph: Record<string, ComponentNode>
}): Phase1SolutionPlan {
  const { initiativeTitle, archStandard, architectureSummary, projects, componentsGraph } = params
  const comps = Object.values(componentsGraph)
  const effectiveProjects: Phase1ProjectSpec[] =
    projects.length > 0
      ? projects.map((p) => ({
          projectId: p.projectId,
          name: p.name,
          rootDir: p.rootDir,
          purpose: `Proyecto ${p.name} (${p.frameworkTitle || archStandard}).`,
          frameworkTitle: p.frameworkTitle || 'Proyecto Principal',
          runtime: p.runtime || 'generic',
          archetype: p.archetype || 'MODULAR_SOLUTION',
          hasUI: Boolean(p.hasUI),
          componentIds:
            p.componentIds && p.componentIds.length > 0
              ? p.componentIds
              : comps.filter((c) => !c.projectId || c.projectId === p.projectId).map((c) => c.id),
        }))
      : [
          {
            projectId: 'app',
            name: initiativeTitle || 'App',
            rootDir: 'app',
            purpose: `Proyecto principal para ${initiativeTitle || 'la solución'}.`,
            frameworkTitle: archStandard || 'Proyecto Principal',
            runtime: 'generic',
            archetype: 'MODULAR_SOLUTION',
            hasUI: false,
            componentIds: comps.map((c) => c.id),
          },
        ]

  const effectiveComponents: Phase1ComponentSpec[] = comps.map((c) => {
    const funcs: Phase1Functionality[] =
      c.functionalities && c.functionalities.length > 0
        ? c.functionalities.map((f) => ({
            id: f.id,
            name: f.name,
            description: f.description,
            validations: [...(f.validations || [])],
            dataUsage: (f.dataUsage || []).map((du) => ({
              info: du.info,
              howUsed: du.howUsed,
              whyRequired: du.whyRequired,
            })),
          }))
        : [
            {
              id: 'F1',
              name: c.name || c.id,
              description: c.description || `Funcionalidad principal de ${c.name || c.id}.`,
              validations: ['Validar entradas obligatorias y reglas de consistencia del componente.'],
              dataUsage: [
                {
                  info: `Datos de entrada de ${c.name || c.id}`,
                  howUsed: 'Validados y procesados en el flujo principal.',
                  whyRequired: 'Necesarios para producir el resultado funcional esperado.',
                },
              ],
            },
          ]

    const justMap = new Map(
      (c.dependencyJustifications || []).map((j) => [j.targetComponentId.toLowerCase(), j]),
    )
    const justs: Phase1DependencyJustification[] = (c.dependsOn || []).map((depId) => {
      const existing = justMap.get(depId.toLowerCase())
      return (
        existing || {
          targetComponentId: depId,
          whyUsed: `Consume las capacidades base proporcionadas por ${depId}.`,
          whenUsedCases: ['Durante la ejecución del flujo principal del componente.'],
        }
      )
    })

    return {
      id: c.id,
      name: c.name || c.id,
      ...(c.module ? { module: c.module } : {}),
      ...(c.projectId ? { projectId: c.projectId } : {}),
      purpose:
        c.description && c.description.trim().toLowerCase() !== c.id.toLowerCase()
          ? c.description.trim()
          : `Responsabilidad modular del componente ${c.name || c.id}.`,
      targetState: c.targetState === 'TRANSITION' ? 'TRANSITION' : 'DESIRED',
      dependsOn: [...(c.dependsOn || [])],
      functionalities: funcs,
      dependencyJustifications: justs,
    }
  })

  return {
    schemaVersion: PHASE1_PLAN_SCHEMA_VERSION,
    initiativeTitle: initiativeTitle || 'Planificación de Solución',
    archStandard: archStandard || 'MODULAR_SOLUTION',
    architectureSummary:
      architectureSummary?.trim() ||
      `Planificación modular de ${effectiveProjects.length} proyecto(s) y ${effectiveComponents.length} componente(s) bajo ${archStandard}.`,
    projects: effectiveProjects,
    components: effectiveComponents,
  }
}

/**
 * Proyector determinista (0 LLM): renderiza un `Phase1SolutionPlan` JSON validado
 * a un `ARQUITECTURA_SOLUCION.md` claro y completo para revisión humana HITL,
 * incluyendo el diagrama Mermaid generado desde las aristas exactas del JSON.
 */
export function renderPhase1PlanToMarkdown(
  plan: Phase1SolutionPlan,
  options?: {
    planJsonPath?: string
    capturedNeedsMd?: string
  },
): string {
  const { componentsGraph } = phase1PlanToComponentsAndProjects(plan)
  const totalFeatures = plan.components.reduce((acc, c) => acc + c.functionalities.length, 0)

  const projectsTable = [
    '| Proyecto | Identificador | Propósito | Tecnología específica |',
    '|---|---|---|---|',
    ...plan.projects.map(
      (p) =>
        `| **${p.name}** | \`${p.projectId}\` | ${p.purpose.replace(/\|/g, '\\|')} | ${p.frameworkTitle.replace(/\|/g, '\\|')} |`,
    ),
  ].join('\n')

  // Agrupar componentes por módulo preservando orden de aparición
  const moduleGroups = new Map<string, Phase1ComponentSpec[]>()
  for (const comp of plan.components) {
    const modKey = comp.module?.trim() || 'Componentes de la Solución'
    const list = moduleGroups.get(modKey) || []
    list.push(comp)
    moduleGroups.set(modKey, list)
  }

  const modulesMdParts: string[] = []
  for (const [modName, comps] of moduleGroups.entries()) {
    const compBlocks = comps.map((c) => {
      const funcsMd = c.functionalities
        .map((f) => {
          const vals =
            f.validations.length > 0 ? ` *Validaciones:* ${f.validations.join('; ')}.` : ''
          const data =
            f.dataUsage.length > 0
              ? ` *Información:* ${f.dataUsage
                  .map((d) => `**${d.info}** (cómo: ${d.howUsed}; por qué: ${d.whyRequired})`)
                  .join('; ')}.`
              : ''
          return `- **${f.id} · ${f.name}** — ${f.description}${vals}${data}`
        })
        .join('\n')

      const depsMd =
        c.dependencyJustifications.length > 0
          ? `\n\n**Dependencias justificadas:**\n` +
            c.dependencyJustifications
              .map(
                (dj) =>
                  `- \`${dj.targetComponentId}\`: ${dj.whyUsed} *(casos: ${dj.whenUsedCases.join('; ')})*`,
              )
              .join('\n')
          : c.dependsOn.length > 0
            ? `\n\n**Depende de:** ${c.dependsOn.map((d) => `\`${d}\``).join(', ')}`
            : `\n\n**Depende de:** Ninguno (componente raíz)`

      return `#### \`${c.id}\`${c.name && c.name !== c.id ? ` — ${c.name}` : ''}\n**Propósito:** ${c.purpose}\n\n${funcsMd}${depsMd}`
    })
    modulesMdParts.push(`### ${modName}\n\n${compBlocks.join('\n\n')}`)
  }

  // Calcular orden topológico por niveles Fin-Inicio
  const remaining = new Set(plan.components.map((c) => c.id))
  const completed = new Set<string>()
  const stages: string[][] = []
  let guard = 0
  while (remaining.size > 0 && guard < 32) {
    guard++
    const stage: string[] = []
    for (const c of plan.components) {
      if (!remaining.has(c.id)) continue
      if (c.dependsOn.every((d) => completed.has(d))) {
        stage.push(c.id)
      }
    }
    if (stage.length === 0) {
      stage.push(...Array.from(remaining))
    }
    for (const id of stage) {
      remaining.delete(id)
      completed.add(id)
    }
    stages.push(stage)
  }

  const stagesMd = stages
    .map((stage, idx) => `${idx + 1}. ${stage.map((id) => `\`${id}\``).join(' · ')}`)
    .join('\n')

  return [
    `# Fase 1 · Planificación de Solución — ${plan.initiativeTitle}`,
    '',
    `**Estándar de referencia (Fase 0):** \`${plan.archStandard}\``,
    `**Resumen ejecutivo:** ${plan.architectureSummary}`,
    ...(options?.planJsonPath
      ? [`**Contrato JSON determinista:** \`${options.planJsonPath}\` (${plan.projects.length} proyecto(s), ${plan.components.length} componente(s), ${totalFeatures} funcionalidad(es) validadas)`]
      : []),
    ...(options?.capturedNeedsMd ? ['', '## 0. Síntesis de Necesidades (Fase 0)', options.capturedNeedsMd] : []),
    '',
    '---',
    '',
    '## 1. Proyectos de la solución',
    '',
    projectsTable,
    '',
    '---',
    '',
    '## 2. Módulos, componentes y catálogo funcional',
    '',
    modulesMdParts.join('\n\n'),
    '',
    '---',
    '',
    '## 3. Relaciones y orden lógico de implementación (DAG Fin-Inicio)',
    '',
    generateMermaidDag(componentsGraph),
    '',
    '**Orden lógico por etapas (Fin-Inicio):**',
    stagesMd,
    '',
    '---',
    '',
    '## 4. Aprobación formal (HITL · Fase 1)',
    '',
    `La planificación cubre **${plan.projects.length} proyecto(s)**, **${plan.components.length} componente(s)** y **${totalFeatures} funcionalidad(es)** validadas en formato JSON determinista sin ciclos ni dependencias rotas.`,
    '',
    '💬 **Iteración con el Usuario (Fase 1 - Aprobación Formal):** Revisa la planificación de proyectos, módulos, componentes, relaciones y orden lógico de implementación, y confirma formalmente que la solución es **coherente y completa** (o indica los ajustes deseados).',
    '',
    '> ⚙️ **Pausa de Fase 1 (HITL):** Esperando únicamente tu aprobación formal de coherencia y completitud de la solución planificada.',
  ].join('\n')
}

/**
 * Construye el slice JSON focalizado de Fase 1 para UN ÚNICO componente activo en Fase 2.1 `[U3]`.
 * Evita ahogar al modelo con el documento completo de todos los demás componentes.
 */
export function buildPhase1ComponentTaskSlice(params: {
  comp: ComponentNode
  allComponents?: Record<string, ComponentNode>
  phase1Plan?: Phase1SolutionPlan | null
}): Phase1ComponentTaskSlice {
  const { comp, allComponents = {}, phase1Plan } = params
  const planComp = phase1Plan?.components.find(
    (c) => c.id.toLowerCase() === comp.id.toLowerCase(),
  )

  const functionalities: ComponentFunctionalitySpec[] =
    planComp?.functionalities && planComp.functionalities.length > 0
      ? planComp.functionalities
      : comp.functionalities || []
  const dependencyJustifications: ComponentDependencyJustification[] =
    planComp?.dependencyJustifications && planComp.dependencyJustifications.length > 0
      ? planComp.dependencyJustifications
      : comp.dependencyJustifications || []
  const dependsOn =
    planComp?.dependsOn && planComp.dependsOn.length > 0
      ? planComp.dependsOn
      : comp.dependsOn || []
  const purpose =
    planComp?.purpose ||
    comp.description ||
    `Componente ${comp.name}`

  const directDependencySummaries = dependsOn.map((depId) => {
    const depPlan = phase1Plan?.components.find((c) => c.id.toLowerCase() === depId.toLowerCase())
    const depNode = allComponents[depId]
    return {
      componentId: depPlan?.id || depNode?.id || depId,
      name: depPlan?.name || depNode?.name || depId,
      purpose: depPlan?.purpose || depNode?.description || `Dependencia ${depId}`,
    }
  })

  return {
    schemaVersion: PHASE1_PLAN_SCHEMA_VERSION,
    componentId: planComp?.id || comp.id,
    name: planComp?.name || comp.name,
    ...(planComp?.module || comp.module ? { module: planComp?.module || comp.module } : {}),
    ...(planComp?.projectId || comp.projectId ? { projectId: planComp?.projectId || comp.projectId } : {}),
    purpose,
    dependsOn,
    functionalities,
    dependencyJustifications,
    directDependencySummaries,
  }
}

export function formatPhase1ComponentTaskSliceMarkdown(
  slice: Phase1ComponentTaskSlice | null,
): string {
  if (!slice) return ''
  return [
    `[CONTRATO JSON DE FASE 1 PARA \`${slice.componentId}\` (PRE-CARGADO DESDE \`.localloop/${PHASE1_PLAN_JSON_RELATIVE_PATH}\` — NO NECESITAS RELEERLO CON \`fs_read_file\`)]`,
    `Traduce el 100% de las funcionalidades (\`F1..Fn\`), validaciones, uso de información y dependencias justificadas de este contrato JSON en \`submit_component_spec\`:`,
    '```json',
    JSON.stringify(slice, null, 2),
    '```',
  ].join('\n')
}

export function getPhase1PlanToolSpecs(): OpenAiToolSpec[] {
  return [
    {
      type: 'function',
      function: {
        name: SUBMIT_PHASE1_PLAN_TOOL_NAME,
        description:
          'Entrega el contrato JSON determinista de la Planificación de Solución de Fase 1 (`Phase1SolutionPlan` v1.0). Sustituye la redacción manual de prosa extensa: declara los proyectos, módulos, componentes (`Namespace.Component` sin duplicados), todas sus funcionalidades (`F1..Fn` con validaciones y uso funcional de información), dependencias Fin-Inicio (`dependsOn`) y sus justificaciones (`dependencyJustifications`). Se valida con Zod + DAG acíclico y se proyecta automáticamente a ARQUITECTURA_SOLUCION.md.',
        parameters: {
          type: 'object',
          properties: {
            initiativeTitle: {
              type: 'string',
              description: 'Título breve de la iniciativa/producto.',
            },
            archStandard: {
              type: 'string',
              description: 'Estándar arquitectónico aprobado en Fase 0 (ej. COMPONENT_DRIVEN_UI).',
            },
            architectureSummary: {
              type: 'string',
              description:
                'Resumen ejecutivo conciso (2-4 frases) de la estrategia de solución y principios de acoplamiento (0 código).',
            },
            projects: {
              type: 'array',
              description: 'Lista de 1..N proyectos de la solución.',
              items: {
                type: 'object',
                properties: {
                  projectId: {
                    type: 'string',
                    description:
                      'Identificador kebab-case derivado del namespace raíz PascalCase de sus componentes (ej. WorkBoardApp -> work-board-app).',
                  },
                  name: { type: 'string', description: 'Nombre legible del proyecto.' },
                  purpose: { type: 'string', description: 'Propósito y razón de ser del proyecto.' },
                  frameworkTitle: {
                    type: 'string',
                    description: 'Tecnología específica del proyecto (ej. Vanilla TypeScript + Vite + Dexie.js + Vitest).',
                  },
                  runtime: { type: 'string', description: 'Runtime principal (ej. browser, node, python, go).' },
                  archetype: { type: 'string', description: 'Arquetipo (ej. web-pwa, web-spa, api-service).' },
                  hasUI: { type: 'boolean', description: 'true si el proyecto tiene interfaz de usuario.' },
                  componentIds: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Lista exacta de IDs de componentes pertenecientes a este proyecto.',
                  },
                },
                required: ['projectId', 'name', 'purpose', 'frameworkTitle', 'hasUI', 'componentIds'],
              },
            },
            components: {
              type: 'array',
              description:
                'Catálogo completo y sin duplicados de componentes del DAG Fin-Inicio con todas sus funcionalidades F1..Fn y justificaciones de dependencias.',
              items: {
                type: 'object',
                properties: {
                  id: {
                    type: 'string',
                    description: 'Identificador único en PascalCase con separador "." (ej. WorkBoardApp.Boards).',
                  },
                  name: { type: 'string', description: 'Nombre descriptivo del componente.' },
                  module: { type: 'string', description: 'Módulo lógico al que pertenece (ej. Módulo B · Organización).' },
                  projectId: { type: 'string', description: 'projectId al que pertenece.' },
                  purpose: {
                    type: 'string',
                    description: 'Propósito y responsabilidad funcional clara del componente (sin código ni contratos técnicos).',
                  },
                  targetState: { type: 'string', enum: ['DESIRED', 'TRANSITION'] },
                  dependsOn: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'IDs exactos de otros componentes en components[] de los que depende (DAG acíclico Fin-Inicio).',
                  },
                  functionalities: {
                    type: 'array',
                    description: 'Lista completa de funcionalidades del componente (F1..Fn, mínimo 1).',
                    items: {
                      type: 'object',
                      properties: {
                        id: { type: 'string', description: 'ID corto (ej. F1, F2).' },
                        name: { type: 'string', description: 'Nombre breve e imperativo.' },
                        description: { type: 'string', description: 'Qué hace y qué resultado funcional logra.' },
                        validations: {
                          type: 'array',
                          items: { type: 'string' },
                          description: 'Validaciones y reglas de negocio obligatorias.',
                        },
                        dataUsage: {
                          type: 'array',
                          description: 'Información funcional requerida (qué, cómo y por qué, sin tipos técnicos).',
                          items: {
                            type: 'object',
                            properties: {
                              info: { type: 'string' },
                              howUsed: { type: 'string' },
                              whyRequired: { type: 'string' },
                            },
                            required: ['info', 'howUsed', 'whyRequired'],
                          },
                        },
                      },
                      required: ['id', 'name', 'description', 'validations', 'dataUsage'],
                    },
                  },
                  dependencyJustifications: {
                    type: 'array',
                    description:
                      'Obligatorio si dependsOn no está vacío: 1 entrada por cada componente en dependsOn.',
                    items: {
                      type: 'object',
                      properties: {
                        targetComponentId: { type: 'string' },
                        whyUsed: { type: 'string' },
                        whenUsedCases: { type: 'array', items: { type: 'string' } },
                      },
                      required: ['targetComponentId', 'whyUsed', 'whenUsedCases'],
                    },
                  },
                },
                required: ['id', 'name', 'purpose', 'dependsOn', 'functionalities'],
              },
            },
          },
          required: ['initiativeTitle', 'architectureSummary', 'projects', 'components'],
        },
      },
    },
  ]
}
