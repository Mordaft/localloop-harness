import type { ComponentNode, UniversalProjectScaffold } from '../../sdlc-state'

/**
 * Extrae ÚNICAMENTE una propuesta explícita de scaffolding (`propose_project_scaffold` o JSON
 * estructurado con `runtime`, `archetype` y `manifestFiles`) que el propio LLD haya emitido
 * en su respuesta textual (bloques JSON Markdown o `<tool_call>`), SIN inferir ni inventar
 * ninguna tecnología, dependencia, runtime o fichero desde código.
 */
export function extractExplicitScaffoldToolPayloadFromText(
  content: string,
): Partial<UniversalProjectScaffold> | null {
  if (!content || typeof content !== 'string') return null

  const validateExplicitProposal = (candidate: unknown): Partial<UniversalProjectScaffold> | null => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null
    const obj = candidate as Record<string, unknown>

    // Caso A: { name: 'propose_project_scaffold', args / arguments: { ... } }
    if (obj.name === 'propose_project_scaffold' || obj.tool === 'propose_project_scaffold') {
      const args = obj.args || obj.arguments || obj.parameters
      if (args && typeof args === 'object' && !Array.isArray(args)) {
        return args as Partial<UniversalProjectScaffold>
      }
    }

    // Caso B: { propose_project_scaffold: { ... } }
    if (
      obj.propose_project_scaffold &&
      typeof obj.propose_project_scaffold === 'object' &&
      !Array.isArray(obj.propose_project_scaffold)
    ) {
      return obj.propose_project_scaffold as Partial<UniversalProjectScaffold>
    }

    // Caso C: Objeto directo completo con runtime, archetype y manifestFiles explícitos
    if (
      typeof obj.runtime === 'string' &&
      obj.runtime.trim().length > 0 &&
      typeof obj.archetype === 'string' &&
      obj.archetype.trim().length > 0 &&
      Array.isArray(obj.manifestFiles) &&
      obj.manifestFiles.length > 0
    ) {
      return obj as Partial<UniversalProjectScaffold>
    }

    return null
  }

  // 1. Buscar bloques cercados ```json ... ``` o ``` ... ```
  const codeBlockRegex = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = codeBlockRegex.exec(content)) !== null) {
    const rawCode = match[1]?.trim()
    if (!rawCode || (!rawCode.startsWith('{') && !rawCode.startsWith('['))) continue
    try {
      const parsed = JSON.parse(rawCode)
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const valid = validateExplicitProposal(item)
          if (valid) return valid
        }
      } else {
        const valid = validateExplicitProposal(parsed)
        if (valid) return valid
      }
    } catch {
      // Ignorar bloques JSON inválidos
    }
  }

  // 2. Buscar bloques XML <tool_call><function=propose_project_scaffold>...</tool_call>
  const toolCallRegex =
    /<tool_call>[\s\S]*?<function=propose_project_scaffold>([\s\S]*?)(?:<\/tool_call>|$)/gi
  let tcMatch: RegExpExecArray | null
  while ((tcMatch = toolCallRegex.exec(content)) !== null) {
    const body = tcMatch[1] || ''
    const braceStart = body.indexOf('{')
    const braceEnd = body.lastIndexOf('}')
    if (braceStart !== -1 && braceEnd > braceStart) {
      try {
        const parsed = JSON.parse(body.slice(braceStart, braceEnd + 1))
        const valid = validateExplicitProposal(parsed)
        if (valid) return valid
      } catch {
        // Ignorar bloque XML no JSON
      }
    }
  }

  return null
}

/**
 * Patrón canónico para identificadores únicos de componentes en Fase 1:
 * `PascalCase` con separador `.` para espacios de nombres (ej. `Workboard.DomainCore`, `Workboard.Ui.Kanban`).
 */
export const NAMESPACED_COMPONENT_ID_REGEX = /^[A-Z][a-zA-Z0-9]*(?:\.[A-Z][a-zA-Z0-9]*)+$/

export function isNamespacedComponentId(id: string): boolean {
  return NAMESPACED_COMPONENT_ID_REGEX.test(id.trim())
}

const MERMAID_RESERVED_KEYWORDS = new Set([
  'graph',
  'flowchart',
  'subgraph',
  'end',
  'TD',
  'LR',
  'TB',
  'RL',
  'BT',
  'style',
  'classDef',
  'class',
  'click',
  'linkStyle',
])

/**
 * Registro de componentes que impide estructuralmente duplicados (exactos o por
 * capitalización) y aplica la regla estricta de no-inferencia al registrar aristas.
 */
export class UniqueComponentRegistry {
  private readonly nodes = new Map<string, ComponentNode>()
  private readonly canonicalKeys = new Map<string, string>()

  get size(): number {
    return this.nodes.size
  }

  has(id: string): boolean {
    const clean = id.trim()
    if (!clean) return false
    return this.canonicalKeys.has(clean.toLowerCase())
  }

  resolveExistingId(id: string): string | undefined {
    const clean = id.trim()
    if (!clean) return undefined
    return this.canonicalKeys.get(clean.toLowerCase())
  }

  add(node: ComponentNode): boolean {
    const cid = node.id.trim()
    if (!cid) return false
    const lower = cid.toLowerCase()
    const existingId = this.canonicalKeys.get(lower)
    if (existingId) {
      // No se admiten duplicados: solo enriquecemos nombre/descripción si el existente era vacío o igual al ID
      const existing = this.nodes.get(existingId)!
      const incomingName = (node.name || '').trim()
      const incomingDesc = (node.description || '').trim()
      if ((!existing.name || existing.name === existing.id) && incomingName && incomingName !== existing.id) {
        existing.name = incomingName
      }
      if ((!existing.description || existing.description === existing.id) && incomingDesc) {
        existing.description = incomingDesc
      }
      if (!existing.projectId && node.projectId) {
        existing.projectId = node.projectId
      }
      if (
        (!existing.functionalities || existing.functionalities.length === 0) &&
        node.functionalities &&
        node.functionalities.length > 0
      ) {
        existing.functionalities = node.functionalities
      }
      if (
        (!existing.dependencyJustifications || existing.dependencyJustifications.length === 0) &&
        node.dependencyJustifications &&
        node.dependencyJustifications.length > 0
      ) {
        existing.dependencyJustifications = node.dependencyJustifications
      }
      return false
    }

    this.canonicalKeys.set(lower, cid)
    this.nodes.set(cid, {
      ...node,
      id: cid,
      name: (node.name || cid).trim(),
      description: (node.description || '').trim(),
      ...(node.functionalities && node.functionalities.length > 0
        ? { functionalities: node.functionalities }
        : {}),
      ...(node.dependencyJustifications && node.dependencyJustifications.length > 0
        ? { dependencyJustifications: node.dependencyJustifications }
        : {}),
      dependsOn: Array.isArray(node.dependsOn)
        ? Array.from(new Set(node.dependsOn.map((d) => String(d).trim()).filter(Boolean)))
        : [],
      status: Array.isArray(node.dependsOn) && node.dependsOn.length > 0 ? 'BLOCKED' : 'READY',
    })
    return true
  }

  /**
   * Regla estricta de NO-INFERENCIA: solo registra la dependencia `sourceId -> targetId`
   * si ambos identificadores ya existen en el catálogo autoritativo.
   */
  addDependency(sourceId: string, targetId: string): boolean {
    const resolvedSource = this.resolveExistingId(sourceId)
    const resolvedTarget = this.resolveExistingId(targetId)
    if (!resolvedSource || !resolvedTarget || resolvedSource === resolvedTarget) {
      return false
    }
    const targetNode = this.nodes.get(resolvedTarget)!
    if (!targetNode.dependsOn.includes(resolvedSource)) {
      targetNode.dependsOn.push(resolvedSource)
      targetNode.status = 'BLOCKED'
    }
    return true
  }

  /**
   * Valida integridad referencial: elimina dependencias a IDs inexistentes, duplicadas
   * o auto-referencias y recalcula `status`.
   */
  toArray(): ComponentNode[] {
    const result: ComponentNode[] = []
    for (const node of this.nodes.values()) {
      const validDeps: string[] = []
      const seenDeps = new Set<string>()
      for (const rawDep of node.dependsOn) {
        const resolvedDep = this.resolveExistingId(rawDep)
        if (!resolvedDep || resolvedDep === node.id || seenDeps.has(resolvedDep)) continue
        seenDeps.add(resolvedDep)
        validDeps.push(resolvedDep)
      }
      const validDepSet = new Set(validDeps)
      const validJustifications = Array.isArray(node.dependencyJustifications)
        ? node.dependencyJustifications
            .map((j) => {
              const resolvedTarget = this.resolveExistingId(j.targetComponentId)
              if (!resolvedTarget || !validDepSet.has(resolvedTarget)) return null
              return { ...j, targetComponentId: resolvedTarget }
            })
            .filter((j): j is NonNullable<typeof j> => Boolean(j))
        : undefined
      result.push({
        ...node,
        dependsOn: validDeps,
        ...(validJustifications && validJustifications.length > 0
          ? { dependencyJustifications: validJustifications }
          : {}),
        status: validDeps.length > 0 ? 'BLOCKED' : 'READY',
      })
    }
    return result
  }
}

/**
 * Elimina bloques de código cercados (```...```) para analizar únicamente las secciones
 * declarativas en Markdown (encabezados, listas y tablas de componentes).
 */
function stripFencedCodeBlocks(content: string): string {
  return content.replace(/```[\s\S]*?```/g, '')
}

/**
 * Extrae bloques Mermaid que corresponden únicamente a diagramas de grafo/DAG
 * (`graph ...` o `flowchart ...`), descartando `sequenceDiagram`, `classDiagram`,
 * `erDiagram`, `stateDiagram`, etc.
 */
function extractMermaidGraphBlocks(content: string): string[] {
  const blocks: string[] = []
  const mermaidRegex = /```mermaid\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = mermaidRegex.exec(content)) !== null) {
    const body = (match[1] || '').trim()
    if (!body) continue
    const firstMeaningfulLine = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('%%'))
    if (firstMeaningfulLine && /^(?:graph|flowchart)\b/i.test(firstMeaningfulLine)) {
      blocks.push(body)
    }
  }
  return blocks
}

/**
 * Paso 1: Extrae el catálogo autoritativo de identificadores únicos `PascalCase` con
 * separador `.` desde las secciones declarativas de componentes del documento
 * (encabezados, listas y tablas Markdown), sin leer diagramas ni código.
 */
function extractNamespacedCatalogFromMarkdown(content: string): UniqueComponentRegistry {
  const registry = new UniqueComponentRegistry()
  const prose = stripFencedCodeBlocks(content)
  const lines = prose.split(/\r?\n/)

  const parseDepsFromText = (text: string): string[] => {
    const depMatch = text.match(/depende\s+de:\s*([^|;\n\r]+)/i)
    if (!depMatch) return []
    const deps: string[] = []
    const tokenRegex = /[`'"]?([A-Z][a-zA-Z0-9]*(?:\.[A-Z][a-zA-Z0-9]*)+)[`'"]?/g
    let m: RegExpExecArray | null
    while ((m = tokenRegex.exec(depMatch[1])) !== null) {
      deps.push(m[1].trim())
    }
    return deps
  }

  // 1A. Encabezados de componente: #### Workboard.DomainCore — Domain Core
  const headingRegex =
    /^[ \t]*#{2,6}\s+(?:[`'"*]*)\b([A-Z][a-zA-Z0-9]*(?:\.[A-Z][a-zA-Z0-9]*)+)\b(?:[`'"*]*)(?:\s*(?:[-—–:]|\(([^)\n\r]+)\))\s*([^\n\r]*))?$/
  // 1B. Listas de componentes: - **`Workboard.DomainCore`** (Domain Core): Descripción...
  const listRegex =
    /^[ \t]*[-*]\s*(?:\*\*|__)?[`'"]?([A-Z][a-zA-Z0-9]*(?:\.[A-Z][a-zA-Z0-9]*)+)[`'"]?(?:\*\*|__)?(?:\s*\(([^)\n\r]*)\))?(?:\s*(?:[-—–:])\s*([^\n\r]+))?$/

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue

    const hMatch = headingRegex.exec(line)
    if (hMatch) {
      const cid = hMatch[1].trim()
      const label = (hMatch[2] || hMatch[3] || cid)
        .replace(/\[WBS[^\]]*\]/gi, '')
        .replace(/[`*_]+/g, '')
        .trim()
      registry.add({
        id: cid,
        name: label || cid,
        description: label || cid,
        targetState: 'DESIRED',
        dependsOn: [],
        status: 'READY',
      })
      continue
    }

    const lMatch = listRegex.exec(line)
    if (lMatch) {
      const cid = lMatch[1].trim()
      const rawParen = (lMatch[2] || '').trim()
      const rawDesc = (lMatch[3] || '').trim()
      const name = rawParen || (rawDesc ? rawDesc.split(/[.;|]/)[0].trim() : cid)
      registry.add({
        id: cid,
        name: name || cid,
        description: rawDesc || name || cid,
        targetState: 'DESIRED',
        dependsOn: parseDepsFromText(rawDesc),
        status: 'READY',
      })
      continue
    }

    // 1C. Filas de tabla Markdown que declaren un identificador PascalCase con '.'
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && !/^\|[\s:|-]+\|$/.test(trimmed)) {
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
      for (let i = 0; i < cells.length; i++) {
        const cellClean = cells[i].replace(/[`*_]+/g, '').trim()
        if (isNamespacedComponentId(cellClean)) {
          // Intentar tomar nombre/descripción de celdas vecinas que no sean códigos WBS puros
          const neighborTexts = cells
            .filter((_, idx) => idx !== i)
            .map((c) => c.replace(/[`*_]+/g, '').trim())
            .filter((c) => c.length > 0 && !/^\d+(?:\.\d+)*$/.test(c) && !isNamespacedComponentId(c))
          const name = neighborTexts[0] || cellClean
          const desc = neighborTexts[1] || name
          registry.add({
            id: cellClean,
            name,
            description: desc,
            targetState: 'DESIRED',
            dependsOn: [],
            status: 'READY',
          })
          break
        }
      }
    }
  }

  return registry
}

/**
 * Extrae aristas Fin-Inicio (`source --> target`) de bloques Mermaid `graph`/`flowchart`.
 * Prioriza el bloque de dependencias/DAG que conecte nodos del catálogo.
 */
function applyDagEdgesFromMermaid(
  graphBlocks: string[],
  registry: UniqueComponentRegistry,
  allowNodeInference: boolean,
): void {
  if (graphBlocks.length === 0) return

  const nodeDefRegex =
    /\b([a-zA-Z0-9_.-]+)\s*(?:\[["']?([^\]"']+)["']?\]|\(["']?([^)"']+)["']?\))/g
  const edgeRegex =
    /\b([a-zA-Z0-9_.-]+)(?:\s*(?:\[[^\]]*\]|\([^)]*\)))?\s*(?:-->|-.->|==>|--\s*[^->\n]*?\s*-->)\s*(?:\|[^|]*\|\s*)?([a-zA-Z0-9_.-]+)\b/g

  // Si hay varios bloques graph/flowchart, elegir prioritariamente el que contiene aristas
  // que conectan nodos existentes (o el bloque con más aristas válidas).
  const scoredBlocks = graphBlocks.map((block) => {
    let validEdgeCount = 0
    let totalEdgeCount = 0
    edgeRegex.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = edgeRegex.exec(block)) !== null) {
      const s = m[1].trim()
      const t = m[2].trim()
      if (MERMAID_RESERVED_KEYWORDS.has(s) || MERMAID_RESERVED_KEYWORDS.has(t)) continue
      totalEdgeCount++
      if (registry.has(s) && registry.has(t)) validEdgeCount++
    }
    return { block, validEdgeCount, totalEdgeCount }
  })

  scoredBlocks.sort((a, b) => b.validEdgeCount - a.validEdgeCount || b.totalEdgeCount - a.totalEdgeCount)
  const targetBlock = scoredBlocks[0]?.block
  if (!targetBlock) return

  // 1. Etiquetas de nodos en el bloque DAG:
  //    - Si allowNodeInference=false (modo catálogo autoritativo), mapea alias cortos Mermaid
  //      como `Boards["WorkBoardApp.Boards"]` hacia su ID canónico del catálogo sin inferir nodos nuevos.
  //    - Si allowNodeInference=true (fallback legacy sin catálogo con '.'), registra nodos del bloque DAG.
  const aliasToCanonicalId = new Map<string, string>()
  const resolveMermaidNodeId = (rawToken: string): string => {
    const clean = rawToken.trim()
    return aliasToCanonicalId.get(clean.toLowerCase()) || clean
  }

  nodeDefRegex.lastIndex = 0
  let nodeMatch: RegExpExecArray | null
  while ((nodeMatch = nodeDefRegex.exec(targetBlock)) !== null) {
    const cid = nodeMatch[1].trim()
    const label = (nodeMatch[2] || nodeMatch[3] || cid).trim()
    if (MERMAID_RESERVED_KEYWORDS.has(cid)) continue
    if (!allowNodeInference) {
      const existingById = registry.resolveExistingId(cid)
      if (existingById) {
        aliasToCanonicalId.set(cid.toLowerCase(), existingById)
        registry.add({
          id: existingById,
          name: label,
          description: label,
          targetState: 'DESIRED',
          dependsOn: [],
          status: 'READY',
        })
        continue
      }
      const existingByLabel = registry.resolveExistingId(label)
      if (existingByLabel) {
        aliasToCanonicalId.set(cid.toLowerCase(), existingByLabel)
      }
      continue
    }
    registry.add({
      id: cid,
      name: label,
      description: label,
      targetState: 'DESIRED',
      dependsOn: [],
      status: 'READY',
    })
  }

  // 2. Aristas Fin-Inicio del bloque DAG
  edgeRegex.lastIndex = 0
  let edgeMatch: RegExpExecArray | null
  while ((edgeMatch = edgeRegex.exec(targetBlock)) !== null) {
    const source = resolveMermaidNodeId(edgeMatch[1].trim())
    const target = resolveMermaidNodeId(edgeMatch[2].trim())
    if (MERMAID_RESERVED_KEYWORDS.has(source) || MERMAID_RESERVED_KEYWORDS.has(target)) {
      continue
    }
    if (allowNodeInference) {
      registry.add({
        id: source,
        name: source,
        description: source,
        targetState: 'DESIRED',
        dependsOn: [],
        status: 'READY',
      })
      registry.add({
        id: target,
        name: target,
        description: target,
        targetState: 'DESIRED',
        dependsOn: [],
        status: 'READY',
      })
    }
    registry.addDependency(source, target)
  }
}

/**
 * Extrae componentes arquitectónicos y dependencias Fin-Inicio a partir de:
 * 0-1. Llamadas estructuradas `create_components_dag` (`<tool_call>` o JSON), sin duplicados.
 * 2. Documento de Arquitectura de Solución en dos pasos estrictos:
 *    - Paso A: Catálogo autoritativo de identificadores únicos `PascalCase` con separador `.`
 *      desde las secciones donde se listan los componentes.
 *    - Paso B: Secuencia lógica de construcción (dependencias Fin-Inicio) desde el bloque
 *      Mermaid `graph`/`flowchart` (ignorando `sequenceDiagram`) con regla estricta de
 *      no-inferencia (ningún token ausente en el catálogo puede crear componentes nuevos).
 * 3. Fallback controlado para formatos legacy si no existen identificadores con `.`.
 */
export function extractComponentsFromText(content: string): ComponentNode[] {
  if (!content || typeof content !== 'string') return []

  const registry = new UniqueComponentRegistry()

  // 0. Bloques <tool_call> o <function=create_components_dag>
  const toolCallTagRegex =
    /<tool_call>[\s\S]*?<\/tool_call>|<function=create_components_dag>[\s\S]*?(?:<\/tool_call>|$)/gi
  let tcMatch: RegExpExecArray | null
  while ((tcMatch = toolCallTagRegex.exec(content)) !== null) {
    const block = tcMatch[0]
    const paramMatch = block.match(/<parameter=components>/i)
    if (paramMatch && paramMatch.index !== undefined) {
      const rest = block.slice(paramMatch.index + paramMatch[0].length).trim()
      const startBracket = rest.indexOf('[')
      if (startBracket !== -1) {
        let depth = 0
        let endBracket = -1
        for (let i = startBracket; i < rest.length; i++) {
          if (rest[i] === '[') depth++
          else if (rest[i] === ']') {
            depth--
            if (depth === 0) {
              endBracket = i
              break
            }
          }
        }
        if (endBracket !== -1) {
          try {
            const jsonText = rest.slice(startBracket, endBracket + 1)
            const parsedList = JSON.parse(jsonText)
            if (Array.isArray(parsedList)) {
              for (const c of parsedList) {
                if (c?.id) {
                  const cid = String(c.id).trim()
                  registry.add({
                    id: cid,
                    name: String(c.name || c.id).trim(),
                    description: String(c.description || '').trim(),
                    targetState: c.targetState || 'DESIRED',
                    dependsOn: Array.isArray(c.dependsOn) ? c.dependsOn.map(String) : [],
                    status: Array.isArray(c.dependsOn) && c.dependsOn.length > 0 ? 'BLOCKED' : 'READY',
                  })
                }
              }
            }
          } catch {
            // Ignorar JSON no conforme
          }
        }
      }
    }
  }

  if (registry.size > 0) {
    return registry.toArray()
  }

  // 1. Bloques JSON que contengan create_components_dag o lista de components
  const codeBlockRegex = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null

  while ((match = codeBlockRegex.exec(content)) !== null) {
    const rawCode = match[1]?.trim()
    if (!rawCode || (!rawCode.startsWith('{') && !rawCode.startsWith('['))) continue
    try {
      const parsed = JSON.parse(rawCode)
      let compList: any[] = []
      if (parsed && typeof parsed === 'object') {
        if (parsed.name === 'create_components_dag' && Array.isArray(parsed.args?.components)) {
          compList = parsed.args.components
        } else if (Array.isArray(parsed.components)) {
          compList = parsed.components
        } else if (Array.isArray(parsed)) {
          const found = parsed.find((p) => p?.name === 'create_components_dag')
          if (Array.isArray(found?.args?.components)) compList = found.args.components
        }
      }
      for (const c of compList) {
        if (c?.id) {
          const cid = String(c.id).trim()
          registry.add({
            id: cid,
            name: String(c.name || c.id).trim(),
            description: String(c.description || '').trim(),
            targetState: c.targetState || 'DESIRED',
            dependsOn: Array.isArray(c.dependsOn) ? c.dependsOn.map(String) : [],
            status: Array.isArray(c.dependsOn) && c.dependsOn.length > 0 ? 'BLOCKED' : 'READY',
          })
        }
      }
    } catch {
      // Ignorar bloques JSON no conformes
    }
  }

  if (registry.size > 0) {
    return registry.toArray()
  }

  // 2. Documento de Arquitectura de Solución (Paso A: catálogo de IDs PascalCase con '.' -> Paso B: aristas DAG sin inferencia)
  const graphBlocks = extractMermaidGraphBlocks(content)
  const namespacedCatalog = extractNamespacedCatalogFromMarkdown(content)
  if (namespacedCatalog.size > 0) {
    applyDagEdgesFromMermaid(graphBlocks, namespacedCatalog, false)
    return namespacedCatalog.toArray()
  }

  // 3. Fallback controlado (formatos legacy sin identificadores PascalCase con '.'):
  //    Procesar únicamente el bloque Mermaid de grafo/DAG (nunca sequenceDiagram)
  if (graphBlocks.length > 0) {
    applyDagEdgesFromMermaid(graphBlocks, registry, true)
    if (registry.size > 0) {
      return registry.toArray()
    }
  }

  // 4. Fallback listas estructuradas Markdown legacy: * **`comp_id`** (Nombre): Descripción... Depende de: `x`, `y`
  const listRegex = /[-*]\s*\*\*[`'"]?([a-zA-Z0-9_.-]+)[`'"]?\*\*\s*(?:\((.*?)\))?:\s*([^\n\r]+)/g
  while ((match = listRegex.exec(stripFencedCodeBlocks(content))) !== null) {
    const cid = match[1].trim()
    const name = (match[2] || cid).trim()
    const desc = match[3].trim()
    if (['hito', 'fase', 'paso', 'nota', 'requisito'].includes(cid.toLowerCase())) continue
    const depMatch = desc.match(/depende\s+de:\s*([^|;\n\r]+)/i)
    const deps = depMatch
      ? Array.from(depMatch[1].matchAll(/[`'"]?([a-zA-Z0-9_.-]+)[`'"]?/g))
          .map((m) => m[1].trim())
          .filter((d) => d && !['ninguno', 'nada', 'ninguna', 'ningún'].includes(d.toLowerCase()))
      : []

    registry.add({
      id: cid,
      name,
      description: desc,
      targetState: 'DESIRED',
      dependsOn: deps,
      status: deps.length > 0 ? 'BLOCKED' : 'READY',
    })
  }

  return registry.toArray()
}
