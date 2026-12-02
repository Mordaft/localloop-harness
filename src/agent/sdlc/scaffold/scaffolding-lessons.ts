import type { MemoryHeader, MemoryStore } from 'engram-ts'
import {
  getPersistentEngram,
  getPersistentMemoryStore,
  resolveScopedEngramProject,
  upsertScopedEngramArtifact,
} from '../../../memory/engram-memory'
import { trace } from '../../../diagnostics'
import type { ShellInterpreter } from '../../sdlc-state'

export const SCAFFOLDING_LESSONS_SCOPE = 'scaffolding'
export const SCAFFOLDING_LESSON_ARTIFACT_TYPE = 'scaffolding_lesson'

export interface ScaffoldingLesson {
  id: string
  scope: 'scaffolding'
  interpreter: ShellInterpreter | 'any'
  stack: string
  problem: string
  fixRule: string
  failedCommand?: string
  workingCommand?: string
  createdAt: string
}

/**
 * Persiste una lección aprendida de Fase 1.5 en Engram bajo el scope global `scaffolding`
 * para que las ejecuciones futuras eviten errores subsanables (ej. separadores `&&` vs `;`,
 * flags no interactivos, sintaxis de mkdir en cmd/powershell/bash, etc.).
 */
export async function saveScaffoldingLesson(
  input: Omit<ScaffoldingLesson, 'id' | 'scope' | 'createdAt'> & { id?: string; createdAt?: string },
  options?: { store?: MemoryStore },
): Promise<MemoryHeader> {
  const lesson: ScaffoldingLesson = {
    id: input.id || `scaffold_lesson_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    scope: 'scaffolding',
    interpreter: input.interpreter || 'any',
    stack: input.stack.trim() || 'general',
    problem: input.problem.trim(),
    fixRule: input.fixRule.trim(),
    ...(input.failedCommand?.trim() ? { failedCommand: input.failedCommand.trim() } : {}),
    ...(input.workingCommand?.trim() ? { workingCommand: input.workingCommand.trim() } : {}),
    createdAt: input.createdAt || new Date().toISOString(),
  }

  const header = await upsertScopedEngramArtifact<ScaffoldingLesson>({
    isGlobal: true,
    scope: SCAFFOLDING_LESSONS_SCOPE,
    artifactType: SCAFFOLDING_LESSON_ARTIFACT_TYPE,
    title: `Lección Scaffolding (${lesson.interpreter} / ${lesson.stack}): ${lesson.fixRule.slice(0, 80)}`,
    payload: lesson,
    tags: [
      'scaffolding',
      'lesson',
      `interpreter:${lesson.interpreter}`,
      `stack:${lesson.stack.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').slice(0, 40)}`,
    ],
    store: options?.store,
  })

  trace('scaffolding.lesson.saved', {
    lessonId: lesson.id,
    interpreter: lesson.interpreter,
    stack: lesson.stack,
    fixRule: lesson.fixRule,
  })

  return header
}

/**
 * Recupera dinámicamente todas las lecciones aprendidas del scope `scaffolding` en Engram
 * para inyectarlas como contexto variable en cada ejecución de Fase 1.5.
 */
export async function loadScaffoldingLessons(options?: {
  store?: MemoryStore
  limit?: number
  interpreter?: ShellInterpreter
}): Promise<ScaffoldingLesson[]> {
  const store = options?.store ?? getPersistentMemoryStore()
  const engram = getPersistentEngram(store)
  const project = resolveScopedEngramProject(undefined, true)
  const limit = options?.limit ?? 15

  let headers: MemoryHeader[] = []
  try {
    headers = await store.listHeaders()
  } catch {
    return []
  }

  const matching = headers
    .filter(
      (h) =>
        h.project === project &&
        h.type === SCAFFOLDING_LESSON_ARTIFACT_TYPE &&
        h.tags.includes('sdlc_scoped') &&
        h.tags.includes(`scope:${SCAFFOLDING_LESSONS_SCOPE}`),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

  const lessons: ScaffoldingLesson[] = []
  const seenRules = new Set<string>()

  for (const h of matching) {
    if (lessons.length >= limit) break
    try {
      const full = await engram.getById(h.id)
      const content = full?.records?.[0]?.content
      if (!content) continue
      const parsed = JSON.parse(content) as ScaffoldingLesson
      if (!parsed?.fixRule) continue

      if (
        options?.interpreter &&
        parsed.interpreter !== 'any' &&
        parsed.interpreter !== options.interpreter
      ) {
        continue
      }

      const normKey = `${parsed.interpreter}::${parsed.fixRule.trim().toLowerCase().replace(/\s+/g, ' ')}`
      if (seenRules.has(normKey)) continue
      seenRules.add(normKey)
      lessons.push(parsed)
    } catch {
      // Ignorar registros corruptos
    }
  }

  return lessons
}

/**
 * Formatea las lecciones de Engram (`scope: scaffolding`) como sección de contexto variable
 * para la ingeniería de contexto de Fase 1.5.
 */
export function formatScaffoldingLessonsForContext(lessons: ScaffoldingLesson[]): string {
  if (!lessons || lessons.length === 0) return ''
  const lines = lessons.map((l) => {
    const parts = [
      `- [${l.interpreter} | ${l.stack}] **Regla:** ${l.fixRule}`,
      l.problem ? `  - *Problema evitado:* ${l.problem}` : '',
      l.failedCommand ? `  - *Evitar:* \`${l.failedCommand}\`` : '',
      l.workingCommand ? `  - *Preferir:* \`${l.workingCommand}\`` : '',
    ].filter(Boolean)
    return parts.join('\n')
  })
  return (
    `[LECCIONES APRENDIDAS DE SCAFFOLDING (ENGRAM — scope: scaffolding)]\n` +
    `Aplica obligatoriamente estas lecciones aprendidas de ejecuciones anteriores antes de proponer comandos:\n` +
    lines.join('\n')
  )
}
