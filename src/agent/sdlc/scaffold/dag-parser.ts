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
 * Extrae componentes arquitectónicos y dependencias Fin-Inicio a partir de
 * llamadas a herramientas JSON, bloques `<tool_call>`, diagramas Mermaid (graph TD/flowchart TD)
 * o listas Markdown estructuradas generadas en la propuesta técnica por el LLM.
 * No toma ninguna decisión tecnológica: es un parser estructural neutro del DAG.
 */
export function extractComponentsFromText(content: string): ComponentNode[] {
  if (!content || typeof content !== 'string') return []

  const componentsMap = new Map<string, ComponentNode>()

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
                  componentsMap.set(cid, {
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

  if (componentsMap.size > 0) {
    return Array.from(componentsMap.values())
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
          componentsMap.set(cid, {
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

  if (componentsMap.size > 0) {
    return Array.from(componentsMap.values())
  }

  // 2. Bloques Mermaid (```mermaid ... ```)
  const mermaidRegex = /```mermaid\s*([\s\S]*?)```/gi
  while ((match = mermaidRegex.exec(content)) !== null) {
    const mermaidText = match[1] || ''
    const nodeDefRegex = /\b([a-zA-Z0-9_-]+)\s*(?:\[["']?([^\]"']+)["']?\]|\(["']?([^)"']+)["']?\))/g
    let nodeMatch: RegExpExecArray | null
    while ((nodeMatch = nodeDefRegex.exec(mermaidText)) !== null) {
      const cid = nodeMatch[1].trim()
      const label = (nodeMatch[2] || nodeMatch[3] || cid).trim()
      if (['graph', 'flowchart', 'subgraph', 'end', 'TD', 'LR', 'TB', 'RL', 'BT'].includes(cid)) continue
      if (!componentsMap.has(cid)) {
        componentsMap.set(cid, {
          id: cid,
          name: label,
          description: label,
          targetState: 'DESIRED',
          dependsOn: [],
          status: 'READY',
        })
      }
    }

    const edgeRegex =
      /\b([a-zA-Z0-9_-]+)(?:\s*(?:\[[^\]]*\]|\([^\)]*\)))?\s*(?:-->|-.->|==>|--\s*.*?\s*-->)\s*(?:\|[^|]*\|\s*)?([a-zA-Z0-9_-]+)\b/g
    let edgeMatch: RegExpExecArray | null
    while ((edgeMatch = edgeRegex.exec(mermaidText)) !== null) {
      const source = edgeMatch[1].trim()
      const target = edgeMatch[2].trim()
      if (
        ['graph', 'flowchart', 'subgraph', 'end', 'TD', 'LR', 'TB', 'RL', 'BT'].includes(source) ||
        ['graph', 'flowchart', 'subgraph', 'end', 'TD', 'LR', 'TB', 'RL', 'BT'].includes(target)
      ) {
        continue
      }

      if (!componentsMap.has(source)) {
        componentsMap.set(source, {
          id: source,
          name: source,
          description: source,
          targetState: 'DESIRED',
          dependsOn: [],
          status: 'READY',
        })
      }
      if (!componentsMap.has(target)) {
        componentsMap.set(target, {
          id: target,
          name: target,
          description: target,
          targetState: 'DESIRED',
          dependsOn: [],
          status: 'READY',
        })
      }

      const targetNode = componentsMap.get(target)!
      if (!targetNode.dependsOn.includes(source)) {
        targetNode.dependsOn.push(source)
        targetNode.status = 'BLOCKED'
      }
    }
  }

  // 3. Listas estructuradas Markdown: * **`comp_id`** (Nombre): Descripción... Depende de: `x`, `y`
  if (componentsMap.size === 0) {
    const listRegex = /[-*]\s*\*\*[`'"]?([a-zA-Z0-9_-]+)[`'"]?\*\*\s*(?:\((.*?)\))?:\s*([^\n\r]+)/g
    while ((match = listRegex.exec(content)) !== null) {
      const cid = match[1].trim()
      const name = (match[2] || cid).trim()
      const desc = match[3].trim()
      if (['hito', 'fase', 'paso', 'nota', 'requisito'].includes(cid.toLowerCase())) continue
      if (!componentsMap.has(cid)) {
        const depMatch = desc.match(/depende\s+de:\s*([^|;\n\r]+)/i)
        const deps = depMatch
          ? Array.from(depMatch[1].matchAll(/[`'"]?([a-zA-Z0-9_-]+)[`'"]?/g))
              .map((m) => m[1].trim())
              .filter((d) => d && !['ninguno', 'nada', 'ninguna', 'ningún'].includes(d.toLowerCase()))
          : []

        componentsMap.set(cid, {
          id: cid,
          name,
          description: desc,
          targetState: 'DESIRED',
          dependsOn: deps,
          status: deps.length > 0 ? 'BLOCKED' : 'READY',
        })
      }
    }
  }

  return Array.from(componentsMap.values())
}
