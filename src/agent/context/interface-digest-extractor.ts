import type { AtomicTestEvidence } from '../../memory/engram-memory'
import type { ComponentNode, TechnicalDesignProposal } from '../sdlc-state'
import type { ComponentInterfaceDigest, ComponentInterfaceDigestFile } from './types'

export function detectLanguageFromPath(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || ''
  switch (ext) {
    case 'ts':
    case 'tsx':
      return 'typescript'
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'javascript'
    case 'html':
    case 'htm':
      return 'html'
    case 'css':
    case 'scss':
      return 'css'
    case 'py':
      return 'python'
    case 'go':
      return 'go'
    case 'cs':
      return 'csharp'
    case 'rs':
      return 'rust'
    case 'json':
    case 'webmanifest':
      return 'json'
    default:
      return ext || 'text'
  }
}

function dedupePreserveOrder(items: string[], maxCount = 40): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of items) {
    const clean = raw.replace(/\s+/g, ' ').trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= maxCount) break
  }
  return out
}

function extractTsJsSignatures(content: string): {
  exports: string[]
  domSelectors: string[]
  events: string[]
} {
  const exports: string[] = []
  const domSelectors: string[] = []
  const events: string[] = []

  // 1. Clases exportadas y sus métodos públicos (firmas sin cuerpos)
  const classRegex =
    /\bexport\s+(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*(?:\s*<[^>{]+>)?(?:\s+extends\s+[A-Za-z0-9_$.<>,\s]+)?(?:\s+implements\s+[A-Za-z0-9_$.<>,\s]+)?)\s*\{/g
  let m: RegExpExecArray | null
  while ((m = classRegex.exec(content)) !== null) {
    const classHeader = m[1].replace(/\s+/g, ' ').trim()
    // Extraer firmas de métodos públicos dentro del cuerpo aproximado de la clase
    const startIdx = m.index + m[0].length
    let depth = 1
    let endIdx = startIdx
    while (endIdx < content.length && depth > 0) {
      const ch = content[endIdx]
      if (ch === '{') depth++
      else if (ch === '}') depth--
      endIdx++
    }
    const body = content.slice(startIdx, Math.max(startIdx, endIdx - 1))
    const methods: string[] = []
    const methodRegex =
      /(?:^|\n)[ \t]+(?:(?:public|static|async|readonly|get|set)\s+)*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>\n]+>)?\s*\(([^)\n]{0,140})\)(?:\s*:\s*([^\{;\n]{1,80}))?\s*\{/g
    let mm: RegExpExecArray | null
    while ((mm = methodRegex.exec(body)) !== null) {
      const mName = mm[1]
      if (
        ['if', 'for', 'while', 'switch', 'catch', 'return', 'constructor'].includes(mName) &&
        mName !== 'constructor'
      ) {
        continue
      }
      if (mName.startsWith('_')) continue
      // Ignorar métodos explícitamente private/protected
      const linePrefix = body.slice(Math.max(0, mm.index - 20), mm.index + 30)
      if (/\b(?:private|protected)\b/.test(linePrefix)) continue
      const params = mm[2].replace(/\s+/g, ' ').trim()
      const ret = mm[3] ? `: ${mm[3].replace(/\s+/g, ' ').trim()}` : ''
      methods.push(`${mName}(${params})${ret}`)
      if (methods.length >= 12) break
    }
    exports.push(
      methods.length > 0
        ? `class ${classHeader} { ${methods.join('; ')} }`
        : `class ${classHeader}`,
    )
  }

  // 2. Funciones exportadas
  const fnRegex =
    /\bexport\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*(?:\s*<[^>\n]+>)?)\s*\(([^)\n]{0,160})\)(?:\s*:\s*([^\{;\n]{1,90}))?/g
  while ((m = fnRegex.exec(content)) !== null) {
    const ret = m[3] ? `: ${m[3].replace(/\s+/g, ' ').trim()}` : ''
    exports.push(`function ${m[1].trim()}(${m[2].replace(/\s+/g, ' ').trim()})${ret}`)
  }

  // 3. Interfaces y types exportados
  const ifaceRegex =
    /\bexport\s+(interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*(?:\s*<[^>{=\n]+>)?)/g
  while ((m = ifaceRegex.exec(content)) !== null) {
    exports.push(`${m[1]} ${m[2].trim()}`)
  }

  // 4. Constantes y arrow functions exportadas
  const constRegex =
    /\bexport\s+(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*([^=\n]{1,70}))?\s*=\s*(?:async\s*)?(?:\(([^)\n]{0,120})\)\s*(?::\s*([^=\n]{1,60}))?\s*=>)?/g
  while ((m = constRegex.exec(content)) !== null) {
    const name = m[1]
    if (m[3] !== undefined) {
      const ret = m[4] ? `: ${m[4].replace(/\s+/g, ' ').trim()}` : ''
      exports.push(`const ${name} = (${m[3].replace(/\s+/g, ' ').trim()})${ret} => ...`)
    } else if (m[2]) {
      exports.push(`const ${name}: ${m[2].replace(/\s+/g, ' ').trim()}`)
    } else {
      exports.push(`const ${name}`)
    }
  }

  // 5. Selectores DOM observables en templates / código UI
  for (const idMatch of content.matchAll(/\bid=["']([A-Za-z0-9_-]{2,50})["']/g)) {
    domSelectors.push(`#${idMatch[1]}`)
  }
  for (const tidMatch of content.matchAll(/\bdata-testid=["']([A-Za-z0-9_-]{2,60})["']/g)) {
    domSelectors.push(`[data-testid="${tidMatch[1]}"]`)
  }
  for (const qsMatch of content.matchAll(/\b(?:querySelector|querySelectorAll)\(\s*['"`]([^'"`\n]{2,60})['"`]\s*\)/g)) {
    domSelectors.push(qsMatch[1])
  }
  for (const gbiMatch of content.matchAll(/\bgetElementById\(\s*['"`]([A-Za-z0-9_-]{2,50})['"`]\s*\)/g)) {
    domSelectors.push(`#${gbiMatch[1]}`)
  }

  // 6. Eventos observables
  for (const evMatch of content.matchAll(/\baddEventListener\(\s*['"`]([A-Za-z0-9_:-]{2,40})['"`]/g)) {
    events.push(`on:${evMatch[1]}`)
  }
  for (const ceMatch of content.matchAll(/\bnew\s+CustomEvent\(\s*['"`]([A-Za-z0-9_:-]{2,50})['"`]/g)) {
    events.push(`emit:${ceMatch[1]}`)
  }

  return {
    exports: dedupePreserveOrder(exports, 28),
    domSelectors: dedupePreserveOrder(domSelectors, 20),
    events: dedupePreserveOrder(events, 16),
  }
}

function extractHtmlSelectors(content: string): { domSelectors: string[]; events: string[] } {
  const domSelectors: string[] = []
  const events: string[] = []

  for (const m of content.matchAll(/\bid=["']([A-Za-z0-9_-]{2,50})["']/g)) {
    domSelectors.push(`#${m[1]}`)
  }
  for (const m of content.matchAll(/\bdata-testid=["']([A-Za-z0-9_-]{2,60})["']/g)) {
    domSelectors.push(`[data-testid="${m[1]}"]`)
  }
  for (const m of content.matchAll(/<(form|button|input|select|textarea|canvas|main|nav)\b[^>]*\bname=["']([A-Za-z0-9_-]{1,40})["']/gi)) {
    domSelectors.push(`${m[1].toLowerCase()}[name="${m[2]}"]`)
  }
  for (const m of content.matchAll(/\bon(click|submit|change|input)=["']/gi)) {
    events.push(`dom:${m[1].toLowerCase()}`)
  }

  return {
    domSelectors: dedupePreserveOrder(domSelectors, 24),
    events: dedupePreserveOrder(events, 12),
  }
}

function extractPythonSignatures(content: string): string[] {
  const exports: string[] = []
  for (const m of content.matchAll(/^(?:class)\s+([A-Za-z_][A-Za-z0-9_]*(?:\([^)\n]*\))?)\s*:/gm)) {
    if (!m[1].startsWith('_')) exports.push(`class ${m[1].trim()}`)
  }
  for (const m of content.matchAll(/^(?:async\s+)?def\s+([A-Za-z][A-Za-z0-9_]*)\s*\(([^)\n]{0,140})\)(?:\s*->\s*([^:\n]{1,60}))?\s*:/gm)) {
    if (!m[1].startsWith('_')) {
      const ret = m[3] ? ` -> ${m[3].trim()}` : ''
      exports.push(`def ${m[1]}(${m[2].replace(/\s+/g, ' ').trim()})${ret}`)
    }
  }
  return dedupePreserveOrder(exports, 24)
}

function extractGoSignatures(content: string): string[] {
  const exports: string[] = []
  for (const m of content.matchAll(/^type\s+([A-Z][A-Za-z0-9_]*)\s+(struct|interface)\b/gm)) {
    exports.push(`type ${m[1]} ${m[2]}`)
  }
  for (const m of content.matchAll(/^func\s+(?:\(([^)\n]{1,50})\)\s+)?([A-Z][A-Za-z0-9_]*)\s*\(([^)\n]{0,140})\)([^{\n]{0,80})\{/gm)) {
    const recv = m[1] ? `(${m[1].trim()}) ` : ''
    const ret = m[4].trim() ? ` ${m[4].trim()}` : ''
    exports.push(`func ${recv}${m[2]}(${m[3].replace(/\s+/g, ' ').trim()})${ret}`)
  }
  return dedupePreserveOrder(exports, 24)
}

function extractCSharpSignatures(content: string): string[] {
  const exports: string[] = []
  for (const m of content.matchAll(/\bpublic\s+(?:partial\s+|static\s+|abstract\s+|sealed\s+)*(class|interface|struct|record|enum)\s+([A-Za-z_][A-Za-z0-9_<>,\s]*)/g)) {
    exports.push(`public ${m[1]} ${m[2].replace(/\s+/g, ' ').trim()}`)
  }
  for (const m of content.matchAll(/\bpublic\s+(?:static\s+|async\s+|virtual\s+|override\s+)*([A-Za-z0-9_<>\[\]?]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)\n]{0,140})\)/g)) {
    exports.push(`public ${m[1]} ${m[2]}(${m[3].replace(/\s+/g, ' ').trim()})`)
  }
  return dedupePreserveOrder(exports, 24)
}

function extractRustSignatures(content: string): string[] {
  const exports: string[] = []
  for (const m of content.matchAll(/\bpub\s+(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)\n]{0,140})\)(?:\s*->\s*([^{\n]{1,70}))?/g)) {
    const ret = m[3] ? ` -> ${m[3].trim()}` : ''
    exports.push(`pub fn ${m[1]}(${m[2].replace(/\s+/g, ' ').trim()})${ret}`)
  }
  for (const m of content.matchAll(/\bpub\s+(struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
    exports.push(`pub ${m[1]} ${m[2]}`)
  }
  return dedupePreserveOrder(exports, 24)
}

/**
 * Extrae de forma estática, determinista (coste 0 de tokens) y browser-safe
 * el digest comprimido de interfaces y superficie observable de un componente.
 */
export function extractComponentInterfaceDigest(params: {
  component: ComponentNode
  unitEvidence?: AtomicTestEvidence
  approvedDesign?: TechnicalDesignProposal
}): ComponentInterfaceDigest {
  const { component, unitEvidence, approvedDesign } = params
  const digestFiles: ComponentInterfaceDigestFile[] = []

  for (const file of component.files || []) {
    const language = detectLanguageFromPath(file.path)
    const content = file.content || ''

    if (language === 'typescript' || language === 'javascript') {
      const extracted = extractTsJsSignatures(content)
      digestFiles.push({
        path: file.path,
        language,
        exports: extracted.exports,
        ...(extracted.domSelectors.length > 0 ? { domSelectors: extracted.domSelectors } : {}),
        ...(extracted.events.length > 0 ? { events: extracted.events } : {}),
      })
    } else if (language === 'html') {
      const extracted = extractHtmlSelectors(content)
      digestFiles.push({
        path: file.path,
        language,
        exports: ['HTML entry/template'],
        ...(extracted.domSelectors.length > 0 ? { domSelectors: extracted.domSelectors } : {}),
        ...(extracted.events.length > 0 ? { events: extracted.events } : {}),
      })
    } else if (language === 'python') {
      digestFiles.push({ path: file.path, language, exports: extractPythonSignatures(content) })
    } else if (language === 'go') {
      digestFiles.push({ path: file.path, language, exports: extractGoSignatures(content) })
    } else if (language === 'csharp') {
      digestFiles.push({ path: file.path, language, exports: extractCSharpSignatures(content) })
    } else if (language === 'rust') {
      digestFiles.push({ path: file.path, language, exports: extractRustSignatures(content) })
    } else if (language === 'css') {
      const classes = dedupePreserveOrder(
        Array.from(content.matchAll(/(#|\.)([A-Za-z_-][A-Za-z0-9_-]{1,40})\b/g)).map((m) => `${m[1]}${m[2]}`),
        12,
      )
      digestFiles.push({
        path: file.path,
        language,
        exports: ['Stylesheet'],
        ...(classes.length > 0 ? { domSelectors: classes } : {}),
      })
    } else {
      digestFiles.push({
        path: file.path,
        language,
        exports: [file.description || 'Config/Manifest'],
      })
    }
  }

  // Respaldo con contratos de Fase 2 si todavía no hay archivos construidos o si un archivo carecía de exports parseables
  if (digestFiles.length === 0 && approvedDesign && approvedDesign.contracts.length > 0) {
    digestFiles.push({
      path: component.targetPath || `src/components/${component.id}.ts`,
      language: 'typescript',
      exports: approvedDesign.contracts.map((c) => `contract ${c.name}`),
    })
  }

  const normalizedStatus: ComponentInterfaceDigest['status'] =
    component.status === 'VERIFIED'
      ? 'VERIFIED'
      : component.status === 'FAILED'
        ? 'FAILED'
        : 'IN_BUILD'

  const unitVerificationSummary = unitEvidence
    ? unitEvidence.exito
      ? `PASS (${unitEvidence.modo || 'sandbox'}): ${(unitEvidence.resumen || 'Verificado correctamente').slice(0, 160)}`
      : `FAIL (${unitEvidence.modo || 'sandbox'}): ${(unitEvidence.error || unitEvidence.resumen || 'Aserciones fallidas').slice(0, 160)}`
    : normalizedStatus === 'VERIFIED'
      ? 'Verificado en pruebas unitarias.'
      : 'Pendiente de verificación unitaria.'

  return {
    componentId: component.id,
    componentName: component.name,
    updatedAt: new Date().toISOString(),
    status: normalizedStatus,
    files: digestFiles,
    unitVerificationSummary,
    dependsOn: [...(component.dependsOn || [])],
  }
}
