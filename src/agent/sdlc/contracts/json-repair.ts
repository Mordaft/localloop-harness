/**
 * Reparador y desempaquetador determinista de JSON para respuestas de tool-calling de LLMs locales.
 *
 * Resuelve de forma segura y sin dependencias externas los fallos mecánicos más frecuentes
 * observados en modelos locales (Qwen3 / llama.cpp / vLLM / LM Studio):
 *  1. Parámetros estructurados (`files`, `components`, `exports`, etc.) que llegan como `string`
 *     JSON doblemente serializado (o devuelto como string crudo por el parser XML del servidor local).
 *  2. Tipos primitivos TypeScript sin comillas usados como valor JSON (`"type": boolean`,
 *     `"type": string`, `"type": number`, `"type": void`, etc., preservando `true`, `false`, `null`).
 *  3. Comas finales sobrantes antes de `}` o `]` y caracteres de control sin escapar dentro de strings.
 *  4. Un corchete/llave sobrante o faltante al final de un payload JSON largo.
 *
 * Cuando el JSON es realmente irrecuperable, devuelve la posición exacta y un fragmento legible
 * para que el validador informe al LLM del error real en lugar de un genérico `expected array, received string`.
 */

export interface JsonRepairSuccess {
  ok: true
  value: unknown
  repaired: boolean
  repairNotes: string[]
}

export interface JsonRepairFailure {
  ok: false
  error: string
  position?: number
  snippet?: string
}

export type JsonRepairResult = JsonRepairSuccess | JsonRepairFailure

export interface MalformedJsonFieldDiagnostic {
  fieldPath: string
  error: string
  position?: number
  snippet?: string
}

export interface DeepUnwrapResult<T = unknown> {
  value: T
  repairNotes: string[]
  malformedFields: MalformedJsonFieldDiagnostic[]
}

const KNOWN_STRUCTURED_KEYS = new Set([
  'files',
  'file',
  'components',
  'projects',
  'summary',
  'externalDependencies',
  'uiComponents',
  'exports',
  'imports',
  'dependsOnFiles',
  'dependsOnComponents',
  'dependsOn',
  'fields',
  'methods',
  'params',
  'functionBehavior',
  'businessConstants',
  'testCases',
  'constraints',
  'functionalities',
  'dependencyJustifications',
  'dataUsage',
  'validations',
  'failureModes',
  'usedDataEntities',
  'behaviorSteps',
  'sideEffects',
  'mappingRules',
  'collaboratorCalls',
  'spec',
  'filePatches',
  'preservedContracts',
  'targetFiles',
  'nonFunctionalRequirements',
  'globalContracts',
  'removeFilePaths',
])

const VALID_JSON_BARE_LITERALS = new Set(['true', 'false', 'null'])

function stripMarkdownJsonFence(raw: string): string {
  const trimmed = raw.trim()
  const fence = trimmed.match(/^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i)
  return fence?.[1] ? fence[1].trim() : trimmed
}

function buildSyntaxFailure(raw: string, err: unknown): JsonRepairFailure {
  const msg = err instanceof Error ? err.message : String(err)
  const posMatch = msg.match(/position\s+(\d+)/i)
  const position = posMatch ? Number(posMatch[1]) : undefined
  let snippet: string | undefined
  if (typeof position === 'number' && Number.isFinite(position)) {
    const start = Math.max(0, position - 70)
    const end = Math.min(raw.length, position + 70)
    snippet = raw.slice(start, end).replace(/\s+/g, ' ')
  }
  return {
    ok: false,
    error: msg,
    position,
    snippet,
  }
}

/**
 * Escapa saltos de línea / tabuladores crudos dentro de literales string JSON.
 */
function escapeRawControlCharsInStrings(input: string): { text: string; changed: boolean } {
  let out = ''
  let inStr = false
  let esc = false
  let changed = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inStr) {
      if (esc) {
        out += ch
        esc = false
        continue
      }
      if (ch === '\\') {
        out += ch
        esc = true
        continue
      }
      if (ch === '"') {
        out += ch
        inStr = false
        continue
      }
      if (ch === '\n') {
        out += '\\n'
        changed = true
        continue
      }
      if (ch === '\r') {
        out += '\\r'
        changed = true
        continue
      }
      if (ch === '\t') {
        out += '\\t'
        changed = true
        continue
      }
      out += ch
    } else {
      if (ch === '"') inStr = true
      out += ch
    }
  }
  return { text: out, changed }
}

/**
 * Entrecomilla valores bare no válidos en JSON que aparecen tras `:` fuera de strings
 * (ej. `"type": boolean` -> `"type": "boolean"`, `"type": string` -> `"type": "string"`),
 * respetando intactos `true`, `false`, `null`, números, strings, `{` y `[`.
 */
function quoteBareIdentifierValues(input: string): { text: string; count: number } {
  let out = ''
  let inStr = false
  let esc = false
  let count = 0
  let i = 0

  while (i < input.length) {
    const ch = input[i]
    if (inStr) {
      out += ch
      if (esc) {
        esc = false
      } else if (ch === '\\') {
        esc = true
      } else if (ch === '"') {
        inStr = false
      }
      i++
      continue
    }

    if (ch === '"') {
      inStr = true
      out += ch
      i++
      continue
    }

    if (ch === ':') {
      out += ch
      i++
      // Conservar espacios tras `:`
      while (i < input.length && /\s/.test(input[i])) {
        out += input[i]
        i++
      }
      if (i >= input.length) break
      const next = input[i]
      // Si ya empieza por delimitador JSON válido o número, no tocar
      if (
        next === '"' ||
        next === '{' ||
        next === '[' ||
        next === '-' ||
        (next >= '0' && next <= '9')
      ) {
        continue
      }
      // Capturar un valor bare tipo identificador / tipo TS simple hasta `,`, `}`, `]` o fin de línea
      if (/[A-Za-z_$]/.test(next)) {
        let j = i
        let angleDepth = 0
        while (j < input.length) {
          const c = input[j]
          if (c === '<') angleDepth++
          else if (c === '>' && angleDepth > 0) angleDepth--
          else if (angleDepth === 0 && (c === ',' || c === '}' || c === ']' || c === '\n' || c === '\r')) {
            break
          }
          j++
        }
        const token = input.slice(i, j).trim()
        if (token && !VALID_JSON_BARE_LITERALS.has(token)) {
          out += JSON.stringify(token)
          count++
          i = j
          continue
        }
      }
      continue
    }

    out += ch
    i++
  }

  return { text: out, count }
}

/**
 * Escapa comillas dobles sin escapar que aparecen dentro de valores string JSON
 * (ej. `"purpose": "Sistema visual oscuro "Carbon Velvet": tokens"` -> `\"Carbon Velvet\"`).
 * Solo se invoca como fallback cuando `JSON.parse` inicial falla.
 */
function escapeUnescapedInnerQuotes(input: string): { text: string; count: number } {
  const stack: Array<'{' | '['> = []
  let out = ''
  let inStr = false
  let inKeyStr = false
  let expectKey = false
  let esc = false
  let count = 0

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inStr) {
      if (esc) {
        out += ch
        esc = false
        continue
      }
      if (ch === '\\') {
        out += ch
        esc = true
        continue
      }
      if (ch === '"') {
        // Mirar el siguiente carácter no-espacio para decidir si cierra el string JSON real
        let j = i + 1
        while (j < input.length && /\s/.test(input[j])) j++
        const nextCh = j < input.length ? input[j] : ''

        if (inKeyStr) {
          // Una clave JSON válida siempre va seguida de `:`
          if (nextCh === ':') {
            inStr = false
            inKeyStr = false
            out += ch
          } else {
            out += '\\"'
            count++
          }
          continue
        }

        // En un valor string, un cierre real solo puede ir seguido de `,`, `}`, `]` o fin de entrada.
        const isStructuralTerminator =
          nextCh === '' || nextCh === '}' || nextCh === ']' || nextCh === ','
        if (!isStructuralTerminator) {
          out += '\\"'
          count++
          continue
        }
        // Si sigue `,` dentro de un objeto, comprobar que tras `,` viene una clave (`"`) o `}`;
        // si sigue texto plano (ej. `"Carbon Velvet", con bordes`), era una comilla interna.
        if (nextCh === ',' && stack[stack.length - 1] === '{') {
          let k = j + 1
          while (k < input.length && /\s/.test(input[k])) k++
          const afterComma = k < input.length ? input[k] : ''
          if (afterComma !== '"' && afterComma !== '}') {
            out += '\\"'
            count++
            continue
          }
        }
        inStr = false
        out += ch
        continue
      }
      out += ch
      continue
    }

    if (ch === '"') {
      inStr = true
      inKeyStr = expectKey
      expectKey = false
      out += ch
      continue
    }
    if (ch === '{') {
      stack.push('{')
      expectKey = true
      out += ch
      continue
    }
    if (ch === '[') {
      stack.push('[')
      expectKey = false
      out += ch
      continue
    }
    if (ch === '}' || ch === ']') {
      stack.pop()
      expectKey = false
      out += ch
      continue
    }
    if (ch === ',') {
      expectKey = stack[stack.length - 1] === '{'
      out += ch
      continue
    }
    if (ch === ':') {
      expectKey = false
      out += ch
      continue
    }
    out += ch
  }

  return { text: out, count }
}

/**
 * Elimina comas finales antes de `}` o `]` fuera de literales string.
 */
function stripTrailingCommas(input: string): { text: string; count: number } {
  let out = ''
  let inStr = false
  let esc = false
  let count = 0

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inStr) {
      out += ch
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') {
      inStr = true
      out += ch
      continue
    }
    if (ch === ',') {
      let j = i + 1
      while (j < input.length && /\s/.test(input[j])) j++
      if (j < input.length && (input[j] === '}' || input[j] === ']')) {
        count++
        continue
      }
    }
    out += ch
  }

  return { text: out, count }
}

/**
 * Repara cierres de corchetes/llaves desbalanceados o truncados al final de un JSON.
 */
function repairBracketBalance(input: string): { text: string; changed: boolean } {
  const stack: Array<'[' | '{'> = []
  let out = ''
  let inStr = false
  let esc = false
  let changed = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inStr) {
      out += ch
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') {
      inStr = true
      out += ch
      continue
    }
    if (ch === '[' || ch === '{') {
      stack.push(ch)
      out += ch
      continue
    }
    if (ch === ']' || ch === '}') {
      if (stack.length === 0) {
        // Cierre sobrante con pila vacía -> descartar
        changed = true
        continue
      }
      const top = stack[stack.length - 1]
      const expected = top === '[' ? ']' : '}'
      if (ch === expected) {
        // Detectar cierre prematuro del contenedor raíz cuando siguen propiedades JSON (ej. `], "constraints":`)
        if (stack.length === 1) {
          let j = i + 1
          while (j < input.length && /\s/.test(input[j])) j++
          if (j < input.length && input[j] === ',') {
            // Hay más contenido después del supuesto cierre raíz -> omitir este cierre prematuro
            changed = true
            continue
          }
        }
        stack.pop()
        out += ch
      } else {
        // Desajuste de delimitador: si el penúltimo coincide con `ch`, cerrar `top` primero;
        // si no, sustituir por `expected`.
        if (stack.length >= 2 && ((stack[stack.length - 2] === '[' && ch === ']') || (stack[stack.length - 2] === '{' && ch === '}'))) {
          out += expected
          stack.pop()
          out += ch
          stack.pop()
        } else {
          out += expected
          stack.pop()
        }
        changed = true
      }
      continue
    }
    out += ch
  }

  if (inStr) {
    out += '"'
    changed = true
  }
  while (stack.length > 0) {
    const top = stack.pop()!
    out += top === '[' ? ']' : '}'
    changed = true
  }

  return { text: out, changed }
}

/**
 * Intenta parsear un string JSON y, si falla, aplica pasadas deterministas y seguras de reparación.
 */
export function repairJsonString(raw: string): JsonRepairResult {
  const cleaned = stripMarkdownJsonFence(raw)
  if (!cleaned) {
    return { ok: false, error: 'String JSON vacío.' }
  }

  try {
    return { ok: true, value: JSON.parse(cleaned), repaired: false, repairNotes: [] }
  } catch (initialErr) {
    const notes: string[] = []
    let candidate = cleaned

    const ctrl = escapeRawControlCharsInStrings(candidate)
    if (ctrl.changed) {
      candidate = ctrl.text
      notes.push('escapados caracteres de control en strings')
    }

    const innerQ = escapeUnescapedInnerQuotes(candidate)
    if (innerQ.count > 0) {
      candidate = innerQ.text
      notes.push(`escapadas ${innerQ.count} comilla(s) doble(s) interna(s) en strings`)
    }

    const bare = quoteBareIdentifierValues(candidate)
    if (bare.count > 0) {
      candidate = bare.text
      notes.push(`entrecomillados ${bare.count} valor(es) de tipo sin comillas`)
    }

    const commas = stripTrailingCommas(candidate)
    if (commas.count > 0) {
      candidate = commas.text
      notes.push(`eliminadas ${commas.count} coma(s) finales`)
    }

    if (notes.length > 0) {
      try {
        return { ok: true, value: JSON.parse(candidate), repaired: true, repairNotes: notes }
      } catch {
        // Continuar a reparación estructural
      }
    }

    const balanced = repairBracketBalance(candidate)
    if (balanced.changed) {
      const balancedCommas = stripTrailingCommas(balanced.text)
      try {
        return {
          ok: true,
          value: JSON.parse(balancedCommas.text),
          repaired: true,
          repairNotes: [...notes, 'reparado balance de corchetes/llaves'],
        }
      } catch (afterBalanceErr) {
        return buildSyntaxFailure(cleaned, afterBalanceErr)
      }
    }

    return buildSyntaxFailure(cleaned, initialErr)
  }
}

/**
 * Desempaqueta recursivamente propiedades JSON que llegaron doblemente serializadas como string
 * (por ejemplo `files: "[{...}]"` o `components: "[{...}]"`), aplicando reparación determinista
 * y devolviendo diagnósticos precisos cuando algún campo estructurado resulta irrecuperable.
 */
export function deepUnwrapStringifiedJson<T = unknown>(
  value: T,
  maxDepth = 10,
): DeepUnwrapResult<T> {
  const repairNotes: string[] = []
  const malformedFields: MalformedJsonFieldDiagnostic[] = []

  const walk = (node: unknown, path: string, keyName: string, depth: number): unknown => {
    if (depth > maxDepth || node === null || node === undefined) return node

    if (typeof node === 'string') {
      const trimmed = node.trim()
      const looksLikeJsonContainer =
        (trimmed.startsWith('[') && (trimmed.endsWith(']') || trimmed.length > 24)) ||
        (trimmed.startsWith('{') && (trimmed.endsWith('}') || trimmed.length > 24)) ||
        /^```(?:json)?\s*[\[{]/i.test(trimmed)

      const isKnownContainer = KNOWN_STRUCTURED_KEYS.has(keyName)
      if (looksLikeJsonContainer || (isKnownContainer && (trimmed.startsWith('[') || trimmed.startsWith('{')))) {
        const res = repairJsonString(trimmed)
        if (res.ok && res.value !== null && typeof res.value === 'object') {
          repairNotes.push(
            `${path || keyName || 'root'}: desempaquetado desde string JSON${res.repaired ? ` (${res.repairNotes.join('; ')})` : ''}`,
          )
          return walk(res.value, path, keyName, depth + 1)
        }
        if (!res.ok && isKnownContainer) {
          malformedFields.push({
            fieldPath: path || keyName,
            error: res.error,
            position: res.position,
            snippet: res.snippet,
          })
        }
      }
      return node
    }

    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, `${path}[${idx}]`, '', depth + 1))
    }

    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(rec)) {
        const nextPath = path ? `${path}.${k}` : k
        out[k] = walk(v, nextPath, k, depth + 1)
      }
      return out
    }

    return node
  }

  return {
    value: walk(value, '', '', 0) as T,
    repairNotes,
    malformedFields,
  }
}

export function formatMalformedJsonDiagnostics(diagnostics: MalformedJsonFieldDiagnostic[]): string[] {
  return diagnostics.map((d) => {
    const posStr = typeof d.position === 'number' ? ` cerca de la posición ${d.position}` : ''
    const snipStr = d.snippet ? ` | fragmento: "...${d.snippet}..."` : ''
    return `${d.fieldPath}: llegó como string JSON con error de sintaxis${posStr} (${d.error})${snipStr}. Corrige la sintaxis JSON o entrega ficheros de forma incremental.`
  })
}
