import type { AtomicTestEvidence } from '../../memory/engram-memory'
import type { ComponentNode, TechnicalDesignProposal } from '../sdlc-state'
import type { ComponentTechnicalSpec } from '../sdlc/contracts/technical-spec-schema'
import type { ComponentInterfaceDigest, ComponentInterfaceDigestFile } from './types'

/**
 * Devuelve una etiqueta descriptiva del tipo de fichero basada únicamente en su extensión.
 * Uso estrictamente informativo/metadato: el extractor estructural NO ramifica por lenguaje.
 */
export function detectLanguageFromPath(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || ''
  return ext || 'text'
}

function dedupePreserveOrder(items: string[], maxCount = 120): string[] {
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

function readBalancedSegment(
  content: string,
  openIdx: number,
  openChar: string,
  closeChar: string,
  maxScan = 1600,
): { text: string; endIdx: number } | null {
  if (content[openIdx] !== openChar) return null
  let depth = 0
  let inQuote: string | null = null
  const limit = Math.min(content.length, openIdx + maxScan)
  for (let i = openIdx; i < limit; i++) {
    const ch = content[i]
    if (inQuote) {
      if (ch === '\\') {
        i++
        continue
      }
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inQuote = ch
      continue
    }
    if (ch === openChar) depth++
    else if (ch === closeChar) {
      depth--
      if (depth === 0) {
        return { text: content.slice(openIdx + 1, i), endIdx: i + 1 }
      }
    }
  }
  return null
}

/**
 * Lee el sufijo de tipo de retorno tras `)` hasta el inicio del cuerpo (`{`, `;`, `=>`, `:` de bloque)
 * de forma agnóstica a sintaxis (`: T`, `-> T`, `T {`, `(T, error) {`).
 */
function readReturnTypeSuffix(content: string, afterParenIdx: number): string {
  const tail = content.slice(afterParenIdx, Math.min(content.length, afterParenIdx + 280))
  let i = 0
  let braceDepth = 0
  let parenDepth = 0
  let angleDepth = 0
  let bracketDepth = 0
  let inQuote: string | null = null
  let end = 0

  // Si empieza por `:` seguido de salto de línea o espacio+comentario (bloque estilo Python), no hay retorno explícito
  if (/^\s*:\s*(?:\r?\n|$|#)/.test(tail)) return ''

  for (; i < tail.length; i++) {
    const ch = tail[i]
    if (inQuote) {
      if (ch === '\\') {
        i++
        continue
      }
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inQuote = ch
      continue
    }
    if (ch === '(') parenDepth++
    else if (ch === ')' && parenDepth > 0) parenDepth--
    else if (ch === '[') bracketDepth++
    else if (ch === ']' && bracketDepth > 0) bracketDepth--
    else if (ch === '<') angleDepth++
    else if (ch === '>' && angleDepth > 0 && tail[i - 1] !== '=' && tail[i - 1] !== '-') angleDepth--
    else if (ch === '{') {
      const soFar = tail.slice(0, i).trim()
      // Un `{` al principio tras `:` (ej. `: { a: number } {`) es un tipo objeto literal; tras un tipo ya escrito es inicio de cuerpo.
      const isLiteralObjectReturn = /^:\s*$/.test(soFar) || /[|&]\s*$/.test(soFar)
      if (braceDepth === 0 && parenDepth === 0 && angleDepth === 0 && bracketDepth === 0 && !isLiteralObjectReturn) {
        end = i
        break
      }
      braceDepth++
    } else if (ch === '}') {
      if (braceDepth > 0) braceDepth--
    } else if (
      braceDepth === 0 &&
      parenDepth === 0 &&
      angleDepth === 0 &&
      bracketDepth === 0 &&
      (ch === ';' ||
        (ch === '=' && tail[i + 1] === '>') ||
        (ch === ':' && i > 0 && /^\s*->/.test(tail.slice(0, i))))
    ) {
      end = i
      break
    } else if (
      ch === '\n' &&
      braceDepth === 0 &&
      parenDepth === 0 &&
      angleDepth === 0 &&
      bracketDepth === 0 &&
      tail.slice(0, i).trim().length === 0
    ) {
      return ''
    }
    end = i + 1
  }

  const raw = tail.slice(0, end).replace(/\s+/g, ' ').trim()
  if (!raw || raw === ':' || raw === '{') return ''
  return raw.length > 100 ? ` ${raw.slice(0, 97)}...` : ` ${raw}`
}

const CONTROL_FLOW_KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'catch',
  'finally',
  'try',
  'return',
  'throw',
  'yield',
  'await',
  'match',
  'when',
  'select',
  'defer',
  'sizeof',
  'typeof',
  'new',
  'delete',
])

const PRIVATE_MODIFIER_RE = /\b(?:private|protected|fileprivate)\b/

/**
 * Extrae las firmas de miembros públicos directos (profundidad 1) dentro de un bloque `{ ... }`
 * de un contenedor (clase, struct, trait, interface, impl, módulo) de forma agnóstica a lenguaje.
 */
function extractContainerPublicMembers(body: string): string[] {
  const members: string[] = []
  let depth = 0
  let inQuote: string | null = null
  let lineStart = 0

  for (let i = 0; i <= body.length; i++) {
    const ch = i < body.length ? body[i] : '\n'
    if (inQuote) {
      if (ch === '\\') {
        i++
        continue
      }
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inQuote = ch
      continue
    }
    if (ch === '{') {
      if (depth === 0) {
        const headerCandidate = body.slice(lineStart, i).trim()
        const parenIdx = headerCandidate.indexOf('(')
        if (
          parenIdx > 0 &&
          !PRIVATE_MODIFIER_RE.test(headerCandidate.slice(0, parenIdx)) &&
          !/^(?:\/\/|\/\*|\*|#)/.test(headerCandidate)
        ) {
          const nameMatch = headerCandidate
            .slice(0, parenIdx)
            .match(/([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]+>)?\s*$/)
          const memberName = nameMatch?.[1]
          if (
            memberName &&
            !CONTROL_FLOW_KEYWORDS.has(memberName) &&
            !memberName.startsWith('_')
          ) {
            const balanced = readBalancedSegment(headerCandidate, parenIdx, '(', ')')
            if (balanced) {
              const params = balanced.text.replace(/\s+/g, ' ').trim()
              const paramsShort = params.length > 100 ? `${params.slice(0, 97)}...` : params
              const ret = readReturnTypeSuffix(headerCandidate, balanced.endIdx)
              members.push(`${memberName}(${paramsShort})${ret}`)
              if (members.length >= 20) break
            }
          }
        }
      }
      depth++
    } else if (ch === '}') {
      if (depth > 0) depth--
      if (depth === 0) lineStart = i + 1
    } else if (ch === '\n' || ch === ';') {
      if (depth === 0) lineStart = i + 1
    }
  }

  return dedupePreserveOrder(members, 20)
}

/**
 * Construye un esquema compacto (agnóstico a tecnología) de las declaraciones de nivel superior
 * de cualquier fichero de código, útil tanto para el digest estructural como para que el auditor
 * contractual LLM vea las declaraciones reales de dependencias en cualquier lenguaje.
 */
export function extractAgnosticDeclarationOutline(content: string, maxChars = 2500): string {
  if (!content.trim()) return ''
  const lines = content.split(/\r?\n/)
  const out: string[] = []
  let braceDepth = 0
  let inBlockComment = false
  let insideDeclarativeBlock = false
  let declarativeMembersEmitted = 0
  const MAX_MEMBERS_PER_BLOCK = 40

  const isDeclarativeOpeningLine = (line: string): boolean => {
    if (/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|def|fn|func)\b/.test(line)) {
      return false
    }
    return (
      /\b(?:interface|struct|record|enum|trait|protocol|class)\b/.test(line) ||
      /^(?:export\s+|pub(?:\([^)]*\))?\s+|public\s+)?type\s+[A-Za-z_$][A-Za-z0-9_$]*[\s<][^=]*=\s*\{/.test(line) ||
      /^(?:export\s+|pub(?:\([^)]*\))?\s+|public\s+)?(?:const|let|val|static|readonly)\s+[A-Za-z_$][A-Za-z0-9_$]*[^=]*=\s*\{/.test(line)
    )
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    if (inBlockComment) {
      if (trimmed.includes('*/')) inBlockComment = false
      continue
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true
      continue
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('--')) {
      continue
    }

    const indent = rawLine.length - rawLine.trimStart().length
    const depthBefore = braceDepth
    const isTopLevel = depthBefore === 0 && indent === 0
    if (isTopLevel) {
      // Omitir líneas puras de import/using/include/package para concentrar el presupuesto en declaraciones públicas
      const isImportBoilerplate =
        /^(?:import|from\s+\S+\s+import|using|include|#include|package|use\s+[^*]+;|require)\b/.test(trimmed) &&
        !/^(?:pub\s+use|export\b)/.test(trimmed)
      if (!isImportBoilerplate) {
        out.push(trimmed.length > 200 ? `${trimmed.slice(0, 197)}...` : trimmed)
        if (isDeclarativeOpeningLine(trimmed) && trimmed.includes('{')) {
          insideDeclarativeBlock = true
          declarativeMembersEmitted = 0
        }
      }
    } else if (insideDeclarativeBlock && depthBefore === 1 && !trimmed.startsWith('}')) {
      // Incluir miembros declarativos (campos, cabeceras de métodos, claves de enums/constantes)
      // omitiendo sentencias de flujo de control o cuerpos de implementación.
      const isControlFlow = /^(?:if|else|for|while|switch|case|default|try|catch|finally|return|throw|const|let|var)\b/.test(trimmed)
      if (!isControlFlow && declarativeMembersEmitted < MAX_MEMBERS_PER_BLOCK) {
        // Si es un método de clase con cuerpo inline `{ ... }`, conservar únicamente la firma hasta `{`
        const methodWithBodyMatch = trimmed.match(/^([^(]+\([^)]*\)(?:\s*[:\->][^{=;]+)?)\s*\{/)
        const memberLine = methodWithBodyMatch
          ? `${methodWithBodyMatch[1].trim()};`
          : trimmed.length > 160
            ? `${trimmed.slice(0, 157)}...`
            : trimmed
        out.push(`  ${memberLine}`)
        declarativeMembersEmitted++
      }
    }

    // Actualizar profundidad de llaves ignorando literales de cadena simples
    let inQuote: string | null = null
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i]
      if (inQuote) {
        if (ch === '\\') {
          i++
          continue
        }
        if (ch === inQuote) inQuote = null
        continue
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        inQuote = ch
        continue
      }
      if (ch === '/' && trimmed[i + 1] === '/') break
      if (ch === '{') braceDepth++
      else if (ch === '}' && braceDepth > 0) braceDepth--
    }

    if (insideDeclarativeBlock && braceDepth === 0) {
      if (declarativeMembersEmitted > 0) {
        out.push('}')
      }
      insideDeclarativeBlock = false
      declarativeMembersEmitted = 0
    }
  }

  const joined = out.join('\n')
  return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars)}\n...`
}

/**
 * Extractor estructural 100 % agnóstico de lenguaje:
 * Analiza cualquier fichero fuente mediante estructura léxica universal (visibilidad explícita
 * o declaraciones de nivel superior, paréntesis balanceados, bloques contenedor y re-exports),
 * sin adaptadores ni ramificaciones por lenguaje de programación.
 */
function extractAgnosticInterfaceSurface(content: string): {
  exports: string[]
  domSelectors: string[]
  events: string[]
} {
  const exports: string[] = []
  const domSelectors: string[] = []
  const events: string[] = []

  // Detectar de forma puramente estructural si el fichero usa visibilidad explícita (`export`/`pub`/`public`)
  // o convención de paquete con visibilidad por mayúscula inicial (`package <id>` sin `export`/`pub`/`public`).
  const hasExplicitVisibility = /^\s*(?:export|pub(?:\([^)]*\))?|public)\s+/m.test(content)
  const usesPackageCapitalizationVisibility =
    !hasExplicitVisibility && /^\s*package\s+[A-Za-z_][A-Za-z0-9_]*\s*$/m.test(content)

  const isVisibleIdentifier = (name: string, hasExplicitPrefix: boolean): boolean => {
    if (!name || CONTROL_FLOW_KEYWORDS.has(name)) return false
    if (name.startsWith('_')) return false
    if (hasExplicitPrefix) return true
    if (usesPackageCapitalizationVisibility) return /^[A-Z]/.test(name)
    return true
  }

  // 1. Contenedores declarativos de nivel superior (class, interface, struct, trait, protocol, record, enum, type, module)
  const containerRe =
    /(?:^|\n)(?:(export(?:\s+default)?|pub(?:\([^)]*\))?|public|open)\s+)?(?:(?:abstract|sealed|partial|final|static|readonly|data|case|async)\s+)*(class|interface|struct|trait|protocol|record|enum|type|module)\s+([A-Za-z_$][A-Za-z0-9_$]*(?:\s*<[^>{=\n]+>)?(?:\s+(?:extends|implements)\s+[A-Za-z0-9_$.<>,\s]+)?)/g
  let m: RegExpExecArray | null
  while ((m = containerRe.exec(content)) !== null) {
    const visPrefix = (m[1] || '').trim()
    const kind = m[2]
    const rawHeader = m[3].replace(/\s+/g, ' ').trim()
    const baseName = rawHeader.match(/^([A-Za-z_$][A-Za-z0-9_$]*)/)?.[1] || ''
    if (hasExplicitVisibility && !visPrefix) continue
    if (!isVisibleIdentifier(baseName, Boolean(visPrefix))) continue

    const afterHeader = content.slice(m.index + m[0].length, m.index + m[0].length + 40)
    const braceRelIdx = afterHeader.search(/\{/)
    const isBlockContainer =
      (kind === 'class' || kind === 'trait' || kind === 'protocol' || kind === 'record' || kind === 'module') &&
      braceRelIdx >= 0 &&
      !/^\s*=/.test(afterHeader.slice(0, braceRelIdx))

    if (isBlockContainer) {
      const openBraceAbs = m.index + m[0].length + braceRelIdx
      const balancedBody = readBalancedSegment(content, openBraceAbs, '{', '}', 16_000)
      const members = balancedBody ? extractContainerPublicMembers(balancedBody.text) : []
      exports.push(
        members.length > 0
          ? `${kind} ${rawHeader} { ${members.join('; ')} }`
          : `${kind} ${rawHeader}`,
      )
    } else {
      exports.push(`${kind} ${rawHeader}`)
    }
  }

  // 2. Funciones/métodos de nivel superior con paréntesis balanceados (soporta callbacks anidados y firmas multilínea)
  //    Cubre sintaxis con palabra clave (`function`, `func`, `fn`, `def`, `fun`, `sub`, `proc`) con o sin receptor `(r *T)`.
  const fnKeywordRe =
    /(?:^|\n)(?:(export(?:\s+default)?|pub(?:\([^)]*\))?|public|open)\s+)?(?:(?:async|static|extern|inline|override|virtual|suspend)\s+)*(function|func|fn|def|fun|sub|proc)\s+(?:(\([^)\n]{1,60}\))\s+)?([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*<[^>\n]+>)?\s*\(/g
  while ((m = fnKeywordRe.exec(content)) !== null) {
    const visPrefix = (m[1] || '').trim()
    const kw = m[2]
    const receiver = m[3] ? `${m[3].replace(/\s+/g, ' ').trim()} ` : ''
    const fnName = m[4].trim()
    if (hasExplicitVisibility && !visPrefix) continue
    if (!isVisibleIdentifier(fnName, Boolean(visPrefix))) continue

    const openParenIdx = m.index + m[0].length - 1
    const balanced = readBalancedSegment(content, openParenIdx, '(', ')')
    if (balanced) {
      const compactParams = balanced.text.replace(/\s+/g, ' ').trim()
      const paramsSummary =
        compactParams.length > 140 ? `${compactParams.slice(0, 137)}...` : compactParams
      const ret = readReturnTypeSuffix(content, balanced.endIdx)
      exports.push(`${kw} ${receiver}${fnName}(${paramsSummary})${ret}`)
    } else {
      exports.push(`${kw} ${receiver}${fnName}(...)`)
    }
  }

  // 2b. Métodos/funciones con tipo de retorno prefijo (estilo C#/Java/C++: `public ReturnType Name(...)`)
  const prefixTypedFnRe =
    /(?:^|\n)[ \t]*(public|pub|export)\s+(?:(?:static|async|virtual|override|final|synchronized|extern)\s+)*([A-Za-z_][A-Za-z0-9_<>\[\]?.,\s]{0,50}?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g
  while ((m = prefixTypedFnRe.exec(content)) !== null) {
    const visPrefix = m[1]
    const retType = m[2].replace(/\s+/g, ' ').trim()
    const fnName = m[3].trim()
    if (
      /^(?:class|interface|struct|trait|protocol|record|enum|type|module|function|func|fn|def|fun|const|let|var|val|new|return)$/.test(
        retType,
      )
    ) {
      continue
    }
    if (!isVisibleIdentifier(fnName, true)) continue
    const openParenIdx = m.index + m[0].length - 1
    const balanced = readBalancedSegment(content, openParenIdx, '(', ')')
    if (balanced) {
      const compactParams = balanced.text.replace(/\s+/g, ' ').trim()
      const paramsSummary =
        compactParams.length > 140 ? `${compactParams.slice(0, 137)}...` : compactParams
      exports.push(`${visPrefix} ${retType} ${fnName}(${paramsSummary})`)
    }
  }

  // 3. Constantes y variables explícitamente exportadas (soporta tipos anotados multilínea y arrow functions)
  const constRe =
    /(?:^|\n)(?:export(?:\s+default)?|pub(?:\([^)]*\))?|public)\s+(?:(?:static|readonly|final)\s+)*(const|let|var|val)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g
  while ((m = constRe.exec(content)) !== null) {
    const kw = m[1]
    const name = m[2]
    if (!isVisibleIdentifier(name, true)) continue
    const afterName = content.slice(m.index + m[0].length, m.index + m[0].length + 260)
    const singleLineArrow = afterName.match(
      /^(?:\s*:\s*([^=\n]{1,70}))?\s*=\s*(?:async\s*)?\(([^)\n]{0,120})\)\s*(?::\s*([^=\n]{1,60}))?\s*=>/,
    )
    if (singleLineArrow) {
      const ret = singleLineArrow[3] ? `: ${singleLineArrow[3].replace(/\s+/g, ' ').trim()}` : ''
      exports.push(`${kw} ${name} = (${singleLineArrow[2].replace(/\s+/g, ' ').trim()})${ret} => ...`)
      continue
    }
    const singleLineTyped = afterName.match(/^\s*:\s*([^=\n{]{1,80})\s*=/)
    if (singleLineTyped) {
      exports.push(`${kw} ${name}: ${singleLineTyped[1].replace(/\s+/g, ' ').trim()}`)
    } else {
      exports.push(`${kw} ${name}`)
    }
  }

  // 4. Bloques de re-export nombrados (barrels en cualquier sintaxis: `export { ... }`, `pub use ...::{ ... }`, `__all__ = [...]`)
  const bracedReExportRe = /\b(?:export(?:\s+type)?|pub\s+use\s+[A-Za-z0-9_:.]+::)\s*\{([^}]+)\}/g
  while ((m = bracedReExportRe.exec(content)) !== null) {
    const isBlockType = /\bexport\s+type\b/.test(m[0])
    for (const part of m[1].split(',')) {
      const clean = part.trim()
      if (!clean || clean === '*') continue
      const isType = isBlockType || /^type\s+/.test(clean)
      const withoutType = clean.replace(/^type\s+/, '').trim()
      const asMatch = withoutType.match(/^([A-Za-z_$][A-Za-z0-9_$]*)(?:\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*))?$/)
      if (!asMatch) continue
      const exportedName = asMatch[2] || asMatch[1]
      if (exportedName === 'default') continue
      exports.push(isType ? `type ${exportedName}` : exportedName)
    }
  }

  const allListRe = /\b__all__\s*=\s*[\[(]([^\]\)]+)[\])]/g
  while ((m = allListRe.exec(content)) !== null) {
    for (const symMatch of m[1].matchAll(/['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g)) {
      exports.push(symMatch[1])
    }
  }

  // 5. Superficie observable UI/DOM y eventos (extraída en cualquier fichero que la contenga, sin distinguir extensión)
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
  for (const namedInput of content.matchAll(/<(form|button|input|select|textarea|canvas|main|nav)\b[^>]*\bname=["']([A-Za-z0-9_-]{1,40})["']/gi)) {
    domSelectors.push(`${namedInput[1].toLowerCase()}[name="${namedInput[2]}"]`)
  }
  for (const evMatch of content.matchAll(/\baddEventListener\(\s*['"`]([A-Za-z0-9_:-]{2,40})['"`]/g)) {
    events.push(`on:${evMatch[1]}`)
  }
  for (const ceMatch of content.matchAll(/\bnew\s+CustomEvent\(\s*['"`]([A-Za-z0-9_:-]{2,50})['"`]/g)) {
    events.push(`emit:${ceMatch[1]}`)
  }
  for (const inlineEv of content.matchAll(/\bon(click|submit|change|input)=["']/gi)) {
    events.push(`dom:${inlineEv[1].toLowerCase()}`)
  }

  return {
    exports: dedupePreserveOrder(exports, 120),
    domSelectors: dedupePreserveOrder(domSelectors, 24),
    events: dedupePreserveOrder(events, 16),
  }
}

/**
 * Extrae de forma estática, determinista (coste 0 de tokens), browser-safe y 100 % agnóstica
 * de tecnología el digest comprimido de interfaces y superficie observable de un componente.
 * Si se aporta `technicalSpec` (`.spec.json`), prioriza sus símbolos contractuales como fuente
 * de verdad agnóstica y los complementa con la superficie estructural real del fichero en disco.
 */
export function extractComponentInterfaceDigest(params: {
  component: ComponentNode
  unitEvidence?: AtomicTestEvidence
  approvedDesign?: TechnicalDesignProposal
  technicalSpec?: ComponentTechnicalSpec
}): ComponentInterfaceDigest {
  const { component, unitEvidence, approvedDesign, technicalSpec } = params
  const digestFiles: ComponentInterfaceDigestFile[] = []

  const specFilesByNormPath = new Map<string, ComponentTechnicalSpec['files'][number]>()
  if (technicalSpec?.files) {
    for (const sf of technicalSpec.files) {
      specFilesByNormPath.set(sf.path.replace(/\\/g, '/').toLowerCase(), sf)
    }
  }

  for (const file of component.files || []) {
    const language = detectLanguageFromPath(file.path)
    const content = file.content || ''
    const extracted = extractAgnosticInterfaceSurface(content)
    const matchedSpecFile = specFilesByNormPath.get(file.path.replace(/\\/g, '/').toLowerCase())
    const specExports = matchedSpecFile
      ? matchedSpecFile.exports.map((e) => e.signature || `${e.kind} ${e.name}`)
      : []

    const combinedExports = dedupePreserveOrder([...specExports, ...extracted.exports], 120)
    const finalExports =
      combinedExports.length > 0
        ? combinedExports
        : file.description
          ? [file.description]
          : []

    digestFiles.push({
      path: file.path,
      language,
      exports: finalExports,
      ...(extracted.domSelectors.length > 0 ? { domSelectors: extracted.domSelectors } : {}),
      ...(extracted.events.length > 0 ? { events: extracted.events } : {}),
    })
  }

  // Respaldo con contratos de Fase 2 si todavía no hay archivos construidos
  if (digestFiles.length === 0 && approvedDesign && approvedDesign.contracts.length > 0) {
    digestFiles.push({
      path: component.targetPath || `src/components/${component.id}`,
      language: detectLanguageFromPath(component.targetPath || ''),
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
