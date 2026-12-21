import type { SdlcPhase } from '../../sdlc-state'
import { getRoleGuardrailPolicy } from './role-policy'

export interface OutputGuardrailViolation {
  code:
    | 'FORBIDDEN_SOURCE_CODE_BLOCK'
    | 'FORBIDDEN_INLINE_CODE_IMPLEMENTATION'
    | 'MISSING_REQUIRED_SPEC_SECTION'
  language?: string
  message: string
  snippet?: string
}

export interface OutputGuardrailResult {
  ok: boolean
  violations: OutputGuardrailViolation[]
  correctivePrompt?: string
}

const PROGRAMMING_FENCE_LANGS = new Set([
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
  'c#',
  'java',
  'kt',
  'kotlin',
  'rb',
  'ruby',
  'php',
  'cpp',
  'c++',
  'c',
  'h',
  'hpp',
  'swift',
  'dart',
  'zig',
  'elixir',
  'ex',
  'scala',
  'html',
  'css',
  'scss',
  'sass',
  'less',
  'vue',
  'svelte',
  'astro',
])

const ALLOWED_SPEC_FENCE_LANGS = new Set([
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
  'sh',
  'bash',
  'cmd',
  'powershell',
  'sql',
])

const CODE_HEURISTIC_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'TS/JS export/import', regex: /^\s*(?:export\s+(?:default\s+)?(?:class|function|interface|type|const|let|async\s+function)|import\s+[\s\S]{1,80}\s+from\s+['"])/m },
  { label: 'Python def/class', regex: /^\s*(?:def\s+[a-zA-Z_]\w*\s*\(|class\s+[A-Z]\w*[\s(:])/m },
  { label: 'Go package/func', regex: /^\s*(?:package\s+[a-z]\w*\b|func\s+(?:\([^)]+\)\s*)?[A-Za-z_]\w*\s*\()/m },
  { label: 'C#/Java class/namespace', regex: /^\s*(?:namespace\s+[A-Za-z_][\w.]*|public\s+(?:sealed\s+|abstract\s+)?(?:class|interface|record)\s+[A-Za-z_]\w*)/m },
  { label: 'Rust fn/struct/impl', regex: /^\s*(?:pub\s+)?(?:fn\s+[a-z_]\w*\s*\(|impl\s+[A-Za-z_]\w*)/m },
  { label: 'HTML document', regex: /^\s*(?:<!doctype\s+html|<html\b|<script\b)/im },
]

function looksLikeSourceCodeBlock(body: string): string | null {
  const trimmed = body.trim()
  if (trimmed.length < 18) return null
  for (const h of CODE_HEURISTIC_PATTERNS) {
    if (h.regex.test(trimmed)) return h.label
  }
  return null
}

/**
 * Valida determinísticamente que una respuesta textual del LLM respete la política
 * de cero código fuente en fases de Arquitectura (Fase 1), Diseño Técnico/Externo (Fase 2),
 * Gatekeeper, Auditoría E2E (Fase 4) y RCA (Fase 5).
 */
export function validateLlmOutputForRole(params: {
  roleId?: string
  sdlcPhase?: SdlcPhase
  content: string
}): OutputGuardrailResult {
  const policy = getRoleGuardrailPolicy(params.roleId, params.sdlcPhase)
  if (policy.allowSourceCodeInLlmOutput) {
    return { ok: true, violations: [] }
  }

  // En Fase 1.5 Scaffolding el flujo trabaja con manifiestos/configs y comandos estructurados
  if (policy.writeScope === 'SCAFFOLD_PROJECT_BASE') {
    return { ok: true, violations: [] }
  }

  const normalized = (params.content || '').replace(/\r\n/g, '\n')
  const violations: OutputGuardrailViolation[] = []
  const fenceRegex = /```([^\n]*)\n([\s\S]*?)```/g
  let match: RegExpExecArray | null

  while ((match = fenceRegex.exec(normalized)) !== null) {
    const rawHeader = (match[1] || '').trim()
    const body = (match[2] || '').trim()
    if (!body) continue

    const langToken = rawHeader.split(/[\s:]/)[0]?.toLowerCase() || ''

    if (langToken && PROGRAMMING_FENCE_LANGS.has(langToken)) {
      violations.push({
        code: 'FORBIDDEN_SOURCE_CODE_BLOCK',
        language: langToken,
        message: `Bloque de código fuente prohibido (\`\`\`${langToken}\`\`\`) emitido por el rol "${policy.roleId}" en fase "${params.sdlcPhase || 'N/A'}".`,
        snippet: body.slice(0, 140),
      })
      continue
    }

    if (!langToken || !ALLOWED_SPEC_FENCE_LANGS.has(langToken)) {
      const detected = looksLikeSourceCodeBlock(body)
      if (detected) {
        violations.push({
          code: 'FORBIDDEN_INLINE_CODE_IMPLEMENTATION',
          language: langToken || 'plain',
          message: `Bloque sin etiqueta permitida que contiene código fuente (${detected}) emitido por "${policy.roleId}".`,
          snippet: body.slice(0, 140),
        })
      }
    }
  }

  if (violations.length === 0) {
    return { ok: true, violations: [] }
  }

  const isPhase1 = params.sdlcPhase === '1_STRATEGY_AND_PLAN'
  const isPhase2 = params.sdlcPhase === '2_TECHNICAL_DESIGN_GATE'
  const correctivePrompt = isPhase1
    ? `⛔ GUARDRAIL FASE 1 VIOLADO: Has incluido ${violations.length} bloque(s) de código fuente (${violations.map((v) => v.language || 'code').join(', ')}). En Fase 1 está TERMINANTEMENTE PROHIBIDO generar código fuente, contratos técnicos, tipos/tablas de datos o árboles de carpetas. CONSERVA ÍNTEGRAS las secciones de planificación (proyectos y su tecnología específica si aplica, módulos y componentes con su catálogo completo de funcionalidades, validaciones, uso funcional de información, relaciones con justificación/casos de uso de cada dependencia y diagrama Mermaid \`\`\`mermaid con \`graph TD\` del orden lógico de implementación), eliminando ÚNICAMENTE los bloques de código fuente. NO resumas ni acortes la planificación.`
    : isPhase2
      ? `⛔ GUARDRAIL DISEÑO TÉCNICO VIOLADO: Has incluido ${violations.length} bloque(s) de código fuente (${violations.map((v) => v.language || 'code').join(', ')}). El Diseño Técnico y el Diseño Externo NO generan código fuente ejecutable. CONSERVA ÍNTEGRAS todas las secciones y el detalle de tu especificación anterior, sustituyendo ÚNICAMENTE los bloques de código por tablas de detalle de datos, nombres exactos de carpetas/módulos/ficheros/clases, diagramas Mermaid, contratos en \`\`\`yaml/\`\`\`json y catálogo UI. NO resumas ni acortes la especificación.`
      : `⛔ GUARDRAIL SDLC VIOLADO: El rol "${policy.roleId}" no está autorizado a emitir código fuente (${violations.map((v) => v.language || 'code').join(', ')}). Conserva íntegro el informe sustituyendo únicamente los bloques de código fuente.`

  return {
    ok: false,
    violations,
    correctivePrompt,
  }
}

/**
 * Valida que una especificación de Diseño Técnico (Fase 2) incluya las secciones mínimas
 * exigidas antes de cerrar el diseño y pasar al Scaffolding y Fase 3.
 */
export function validateTechnicalSpecCompleteness(
  content: string,
  options?: { requireExternalDesign?: boolean },
): { ok: boolean; missingSections: string[] } {
  const text = (content || '').toLowerCase()
  const missingSections: string[] = []

  const hasDataDetail =
    /\|\s*campo|\|\s*field|\|\s*tipo|\|\s*type|```(?:json|yaml|yml)/i.test(content) ||
    text.includes('modelo de datos') ||
    text.includes('detalle de datos')
  if (!hasDataDetail) {
    missingSections.push('Tablas de detalle de datos o esquemas JSON/YAML')
  }

  const hasFileAndClassInventory =
    /(?:fichero|archivo|file|ruta|path)/i.test(content) &&
    /(?:clase|class|módulo|modulo|module|package|carpeta|directorio)/i.test(content)
  if (!hasFileAndClassInventory) {
    missingSections.push('Inventario de carpetas/módulos, ficheros y nombres de clases')
  }

  const hasDiagram = /```mermaid[\s\S]*?(?:sequenceDiagram|graph\s+|flowchart\s+|classDiagram|erDiagram)/i.test(
    content,
  )
  if (!hasDiagram) {
    missingSections.push('Diagrama Mermaid de secuencia o relaciones de componentes')
  }

  if (options?.requireExternalDesign) {
    const hasUiCatalog =
      /(?:diseño externo|componentes visuales|ui|interfaz de usuario|pantalla|vista|estado visual|evento)/i.test(
        content,
      )
    if (!hasUiCatalog) {
      missingSections.push('Diseño Externo (catálogo de componentes visuales e interacciones UI)')
    }
  }

  return {
    ok: missingSections.length === 0,
    missingSections,
  }
}
