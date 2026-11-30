import {
  hashCodeSlice,
  saveLearnedGuardrailArtifact,
} from '../../memory/engram-memory'
import type { MemoryStore } from 'engram-ts'
import type { RcaDiagnosis } from '../sdlc-state'
import type {
  LearnedGuardrail,
  RepairAttemptEntry,
  RepairAttemptLedger,
} from './types'

export function createRepairAttemptLedger(
  scope: RepairAttemptLedger['scope'],
  componentId?: string,
): RepairAttemptLedger {
  return {
    loopId: `repair_${scope}_${componentId || 'project'}_${Date.now().toString(36)}`,
    scope,
    componentId,
    attempts: [],
  }
}

export function computeErrorSignature(errorText: string): string {
  const normalized = errorText
    .replace(/\bline\s+\d+\b/gi, 'line N')
    .replace(/:\d+:\d+/g, ':L:C')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240)
  return `err_${hashCodeSlice(normalized || 'unknown')}`
}

export function recordRepairAttempt(
  ledger: RepairAttemptLedger,
  entry: {
    attempt: number
    errorText: string
    filesModified: string[]
    changeSummary: string
    resolved: boolean
  },
): RepairAttemptEntry {
  const signature = computeErrorSignature(entry.errorText)
  const prev = ledger.attempts[ledger.attempts.length - 1]
  const outcome: RepairAttemptEntry['outcome'] = entry.resolved
    ? 'RESOLVED'
    : prev && prev.errorSignature === signature
      ? 'STILL_FAILING'
      : prev
        ? 'NEW_ERROR'
        : 'STILL_FAILING'

  const recorded: RepairAttemptEntry = {
    attempt: entry.attempt,
    timestamp: new Date().toISOString(),
    errorSignature: signature,
    errorSummary: entry.errorText.replace(/\s+/g, ' ').trim().slice(0, 320),
    filesModified: [...entry.filesModified],
    changeSummary: entry.changeSummary.trim().slice(0, 240),
    outcome,
  }
  ledger.attempts.push(recorded)
  return recorded
}

/**
 * Formatea la trayectoria efímera de intentos de auto-reparación para inyectarla en [U4]
 * y evitar que el modelo repita hipótesis ya descartadas.
 */
export function formatRepairAttemptLedgerMarkdown(ledger: RepairAttemptLedger | null | undefined): string {
  if (!ledger || ledger.attempts.length === 0) return ''

  const lines = ledger.attempts.map((a) => {
    const files = a.filesModified.length > 0 ? a.filesModified.join(', ') : 'ninguno'
    return (
      `- Intento #${a.attempt} [${a.outcome} | sig:${a.errorSignature}]:\n` +
      `  * Error observado: ${a.errorSummary}\n` +
      `  * Archivos modificados: ${files}\n` +
      `  * Acción aplicada: ${a.changeSummary}`
    )
  })

  return (
    `[TRAYECTORIA DE AUTO-REPARACIÓN INTRA-BUCLE (${ledger.scope}${ledger.componentId ? ` / ${ledger.componentId}` : ''})]\n` +
    `${lines.join('\n')}\n\n` +
    `DIRECTIVA ANTI-REPETICIÓN: Analiza por qué los intentos anteriores no resolvieron el fallo y aplica una estrategia distinta. NO repitas exactamente la misma modificación sobre el mismo error.`
  )
}

/**
 * Extrae rutas de archivos mencionadas en salidas de compilación/transpilación (tsc, vite, esbuild, node, go, python, cs).
 */
export function extractImplicatedFilePathsFromError(
  errorOutput: string,
  knownFilePaths: string[],
): string[] {
  if (!errorOutput || knownFilePaths.length === 0) return []
  const normalizedOutput = errorOutput.replace(/\\/g, '/')
  const matched = new Set<string>()

  for (const rawPath of knownFilePaths) {
    const clean = rawPath.replace(/\\/g, '/').replace(/^\.\//, '')
    if (!clean) continue
    if (normalizedOutput.includes(clean)) {
      matched.add(rawPath)
      continue
    }
    const basename = clean.split('/').pop()
    if (basename && basename.length > 4) {
      const escaped = basename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (new RegExp(`(?:^|[\\s(\`"':/])${escaped}(?:[:(\\s\`"']|$)`, 'i').test(normalizedOutput)) {
        matched.add(rawPath)
      }
    }
  }

  return Array.from(matched)
}

/**
 * Destila determinísticamente (sin coste de LLM) una lección aprendida atómica a partir de un error resuelto o RCA.
 * Los patrones transversales de compilación/dependencias/runtime/DOM se guardan con alcance `global`
 * para reutilizarse en todos los desarrollos (`localloop-global`).
 */
export function distillLearnedGuardrail(params: {
  scopeHint?: 'unit_test' | 'compilation' | 'e2e_remediation' | 'rca' | 'verification_routing'
  componentId?: string
  errorText: string
  repairedFiles?: string[]
  rca?: RcaDiagnosis
}): LearnedGuardrail | null {
  const rawErr = (params.errorText || params.rca?.detail || params.rca?.failureSummary || '').trim()
  if (!rawErr && !params.rca) return null

  const lower = rawErr.toLowerCase()
  const filesLabel =
    params.repairedFiles && params.repairedFiles.length > 0
      ? ` (resuelto en ${params.repairedFiles.slice(0, 3).join(', ')})`
      : ''

  let category: LearnedGuardrail['category'] = 'COMPILATION'
  let scope: LearnedGuardrail['scope'] = 'global'
  let rule = ''

  if (params.scopeHint === 'verification_routing') {
    category = 'VERIFICATION_ROUTING'
    scope = 'global'
    const firstLine = rawErr.split(/\r?\n/).find((l) => l.trim().length > 8)?.trim() || rawErr
    rule = `Reconducción de verificación unitaria activa: el sandbox de navegador/JS no es viable directamente (${firstLine.slice(0, 130)}); validar mediante herramienta CLI (Tether MCP o ejecución asistida HITL).`
  } else if (params.rca) {
    if (params.rca.rootCauseCategory === 'BUSINESS_ASSUMPTION') {
      category = 'BUSINESS_RULE'
      scope = params.componentId ? 'component' : 'global'
      rule = `Validar asunción de negocio antes de cerrar implementación: ${params.rca.remedyRecommendation.slice(0, 180)}`
    } else if (params.rca.rootCauseCategory === 'ARCH_LIMITATION') {
      category = 'CONTRACT'
      scope = 'global'
      rule = `Alinear contratos y desacoplamiento arquitectónico: ${params.rca.remedyRecommendation.slice(0, 180)}`
    } else {
      category = 'COMPILATION'
      scope = 'global'
      rule = `Prevenir defecto técnico recurrente (${params.rca.failureSummary.slice(0, 90)}): ${params.rca.remedyRecommendation.slice(0, 140)}`
    }
  } else if (/cannot find module|failed to resolve import|module not found|err_module_not_found/i.test(rawErr)) {
    category = 'DEPENDENCY_API'
    scope = 'global'
    const modMatch = rawErr.match(/['"]([^'"]{2,80})['"]/)
    const modName = modMatch?.[1]
    rule = modName
      ? `Verificar existencia real y ruta/paquete declarado antes de importar "${modName}"${filesLabel}.`
      : `Verificar rutas relativas exactas y dependencias declaradas en manifiestos para evitar imports rotos${filesLabel}.`
  } else if (/has no exported member|does not provide an export named|is not a constructor|is not a function/i.test(rawErr)) {
    category = 'CONTRACT'
    scope = 'global'
    const symMatch = rawErr.match(/['"]([^'"]{2,60})['"]/)
    const symName = symMatch?.[1]
    rule = symName
      ? `Asegurar coincidencia exacta de nombres y firmas exportadas para "${symName}" frente al contrato de la dependencia${filesLabel}.`
      : `Asegurar coincidencia exacta entre símbolos importados y exportaciones reales de cada módulo${filesLabel}.`
  } else if (/from\s+['"](?:dom|html|browser|std)['"]|cannot find name '(?:htmlelement|document|window)'/i.test(rawErr)) {
    category = 'COMPILATION'
    scope = 'global'
    rule = `No importar tipos globales del DOM desde paquetes ficticios ('dom'/'browser'); usar tipos globales nativos de lib.dom.`
  } else if (/vitest|vite\.config|property 'test' does not exist on type/i.test(lower)) {
    category = 'COMPILATION'
    scope = 'global'
    rule = `Cuando vite.config.ts incluya bloque 'test', añadir '/// <reference types="vitest" />' en la primera línea.`
  } else if (/ts\d{4}|type '.*' is not assignable|property '.*' does not exist|syntaxerror/i.test(rawErr)) {
    category = 'COMPILATION'
    scope = 'global'
    const firstLine = rawErr.split(/\r?\n/).find((l) => l.trim().length > 8)?.trim() || rawErr
    rule = `Evitar error de compilación/tipado: ${firstLine.slice(0, 160)}${filesLabel}.`
  } else if (params.scopeHint === 'unit_test' && /dom|selector|innerhtml|queryselector|mount|render|canvas|iframe/i.test(lower)) {
    category = 'SANDBOX_UI'
    scope = 'global'
    const firstLine = rawErr.split(/\r?\n/).find((l) => l.trim().length > 8)?.trim() || rawErr
    rule = `Garantizar montaje defensivo de UI y selectores DOM válidos en Browser Sandbox (${firstLine.slice(0, 130)})${filesLabel}.`
  } else {
    category = params.scopeHint === 'unit_test' ? 'CONTRACT' : 'COMPILATION'
    scope = params.scopeHint === 'unit_test' && params.componentId ? 'component' : 'global'
    const firstLine = rawErr.split(/\r?\n/).find((l) => l.trim().length > 8)?.trim() || rawErr
    rule = `Evitar regresión detectada: ${firstLine.slice(0, 160)}${filesLabel}.`
  }

  const normalizedRule = rule.replace(/\s+/g, ' ').trim()
  const id = `gr_${category.toLowerCase()}_${hashCodeSlice(`${scope}::${params.componentId || ''}::${normalizedRule.toLowerCase()}`)}`

  return {
    id,
    scope,
    ...(scope === 'component' && params.componentId ? { componentId: params.componentId } : {}),
    category,
    rule: normalizedRule,
    evidenceRef: rawErr.slice(0, 180),
    createdAt: new Date().toISOString(),
  }
}

/**
 * Destila y persiste una lección aprendida en Engram (`localloop-global` si es global, o sesión si es de componente).
 */
export async function recordAndPersistLearnedGuardrail(params: {
  sessionId?: number
  scopeHint?: 'unit_test' | 'compilation' | 'e2e_remediation' | 'rca' | 'verification_routing'
  componentId?: string
  errorText: string
  repairedFiles?: string[]
  rca?: RcaDiagnosis
  store?: MemoryStore
}): Promise<LearnedGuardrail | null> {
  const guardrail = distillLearnedGuardrail(params)
  if (!guardrail) return null
  try {
    await saveLearnedGuardrailArtifact({
      guardrail,
      sessionId: params.sessionId,
      store: params.store,
    })
  } catch {
    // No bloquear ejecución por fallo de almacenamiento
  }
  return guardrail
}

/**
 * Extrae hallazgos, defectos y directrices operativas del informe del Gatekeeper de Arquitectura (Fase 2)
 * y los persiste como Lecciones Aprendidas (`LearnedGuardrail`) para que el resto de Diseños Técnicos,
 * el Scaffolding (Fase 2.5) y la Construcción (Fase 3) se alineen automáticamente.
 */
export async function extractAndPersistGatekeeperGuardrails(params: {
  sessionId?: number
  componentId: string
  gatekeeperMarkdown: string
  feedback?: string
  debtMitigationPlan?: string
  store?: MemoryStore
}): Promise<LearnedGuardrail[]> {
  const findings: string[] = []
  const lines = (params.gatekeeperMarkdown || '').split(/\r?\n/)
  let inFindingsSection = false

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^#{1,6}\s+/.test(line)) {
      inFindingsSection = /defect|hallazg|recomend|directri|operar|accion|riesg|inciden|observaci|mejora|requisit|alinea/i.test(
        line,
      )
      continue
    }
    const bulletMatch = line.match(/^(?:[-*+]|\d+[.)])\s+(.+)/)
    if (bulletMatch?.[1]) {
      const candidate = bulletMatch[1]
        .replace(/\*\*/g, '')
        .replace(/`/g, '')
        .trim()
      const isActionableFinding =
        inFindingsSection ||
        /\b(defecto|hallazgo|debe|obligatorio|evitar|alinear|corregir|validar|asegurar|no\s+debe|requiere|mitigaci[oó]n|est[aá]ndar|interfaz|contrato|estructura)\b/i.test(
          candidate,
        )
      if (isActionableFinding && candidate.length >= 18 && candidate.length <= 280) {
        findings.push(candidate)
      }
    }
  }

  if (params.debtMitigationPlan && params.debtMitigationPlan.trim().length >= 15) {
    findings.push(`Mitigación de deuda técnica (${params.componentId}): ${params.debtMitigationPlan.trim()}`)
  }

  // Deduplicar y acotar a los 4 hallazgos más relevantes por dictamen de Gatekeeper
  const uniqueFindings: string[] = []
  const seenKeys = new Set<string>()
  for (const f of findings) {
    const k = f.toLowerCase().replace(/\s+/g, ' ').slice(0, 90)
    if (!seenKeys.has(k)) {
      seenKeys.add(k)
      uniqueFindings.push(f)
    }
    if (uniqueFindings.length >= 4) break
  }

  const persisted: LearnedGuardrail[] = []
  for (const finding of uniqueFindings) {
    const rule = `[Gatekeeper ${params.componentId}] ${finding.slice(0, 220)}`
    const guardrail: LearnedGuardrail = {
      id: `gr_gatekeeper_${hashCodeSlice(`${params.componentId}::${rule.toLowerCase()}`)}`,
      scope: 'global',
      category: 'CONTRACT',
      rule,
      evidenceRef: `Gatekeeper Fase 2 (${params.componentId})`,
      createdAt: new Date().toISOString(),
    }
    try {
      await saveLearnedGuardrailArtifact({
        guardrail,
        sessionId: params.sessionId,
        store: params.store,
      })
    } catch {
      // No bloquear flujo por error de almacenamiento
    }
    persisted.push(guardrail)
  }

  return persisted
}
