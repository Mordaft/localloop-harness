import { trace } from '../../../diagnostics'
import type { ComponentNode, SDLCStateType } from '../../sdlc-state'

/**
 * Detecta componentes involucrados en ciclos directos o indirectos en el grafo.
 */
function findCycleComponents(
  nodes: Record<string, ComponentNode>,
  resolver: (ref: string) => ComponentNode | undefined,
): Set<string> {
  const cyclicNodes = new Set<string>()
  const visited = new Set<string>()
  const recStack = new Set<string>()

  function dfs(compId: string, path: string[]): boolean {
    visited.add(compId)
    recStack.add(compId)

    const node = nodes[compId]
    if (node) {
      for (const depRef of node.dependsOn || []) {
        const depComp = resolver(depRef)
        if (!depComp) continue

        if (recStack.has(depComp.id)) {
          const cycleStart = path.indexOf(depComp.id)
          const members = cycleStart !== -1 ? path.slice(cycleStart) : [depComp.id, compId]
          for (const m of members) cyclicNodes.add(m)
          cyclicNodes.add(depComp.id)
          cyclicNodes.add(compId)
          return true
        }

        if (!visited.has(depComp.id)) {
          if (dfs(depComp.id, [...path, depComp.id])) {
            cyclicNodes.add(compId)
          }
        } else if (cyclicNodes.has(depComp.id)) {
          cyclicNodes.add(compId)
        }
      }
    }

    recStack.delete(compId)
    return cyclicNodes.has(compId)
  }

  for (const compId of Object.keys(nodes)) {
    if (!visited.has(compId)) {
      dfs(compId, [compId])
    }
  }

  return cyclicNodes
}

/**
 * NODO DESPACHADOR DE COMPONENTES (Scheduler Fin-Inicio Unificado)
 * 1. Verifica Fase 1.5 (Scaffolding).
 * 2. Despacha cada componente elegible (dependencias Fin-Inicio ya en VERIFIED) hacia
 *    Fase 2 Implementación (diseño + sub-agentes asíncronos por fichero).
 * 3. Cuando TODOS los componentes del DAG están implementados, transiciona a la nueva
 *    Fase 3 global: QA Tester & Builder (dependencias en manifiestos vía Tether, build limpio y pruebas unitarias).
 */
export async function node_component_scheduler(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  trace('[SDLCGraph] Evaluando estado de dependencias Fin-Inicio en el grafo...')
  const graph: Record<string, ComponentNode> = {}
  for (const [k, v] of Object.entries(state.componentsGraph || {})) {
    graph[k] = { ...v, dependsOn: [...(v.dependsOn || [])] }
  }

  const findComp = (depRef: string): ComponentNode | undefined => {
    const clean = depRef.trim().replace(/^[`'"]+|[`'"]+$/g, '')
    if (!clean) return undefined
    if (graph[clean]) return graph[clean]
    const lower = clean.toLowerCase()
    const byLowerId = Object.values(graph).find((c) => c.id.toLowerCase() === lower)
    if (byLowerId) return byLowerId
    const byName = Object.values(graph).find(
      (c) => c.name.toLowerCase() === lower || c.name.toLowerCase().includes(lower),
    )
    if (byName) return byName
    return undefined
  }

  const cyclicNodes = findCycleComponents(graph, findComp)
  let nextImplementComponentId: string | null = null

  for (const compId of Object.keys(graph)) {
    const comp = graph[compId]
    const cleanDeps = (comp.dependsOn || [])
      .map((d) => d.trim().replace(/^[`'"]+|[`'"]+$/g, ''))
      .filter(Boolean)

    const unknownDep = cleanDeps.find((depRef) => !findComp(depRef))
    if (unknownDep) {
      comp.status = 'BLOCKED'
      trace(
        `[SDLCGraph] Componente ${compId} BLOQUEADO: dependencia desconocida o inexistente '${unknownDep}' en el DAG.`,
      )
      continue
    }

    if (cyclicNodes.has(comp.id)) {
      comp.status = 'BLOCKED'
      trace(`[SDLCGraph] Componente ${compId} BLOQUEADO: ciclo detectado en sus dependencias.`)
      continue
    }

    if (
      comp.status === 'READY' ||
      comp.status === 'BLOCKED' ||
      comp.status === 'IN_DESIGN' ||
      comp.status === 'DESIGN_APPROVED' ||
      ((comp.status === 'IN_BUILD' || comp.status === 'UNIT_TESTING') &&
        state.activeComponentId !== comp.id)
    ) {
      const allDepsCompleted =
        cleanDeps.length === 0 ||
        cleanDeps.every((depRef) => {
          const depComp = findComp(depRef)
          return depComp ? depComp.status === 'VERIFIED' : false
        })
      if (allDepsCompleted && !nextImplementComponentId) {
        nextImplementComponentId = comp.id
      }
    }
  }

  // 1. Puerta de Fase 1.5 (Scaffolding) antes de iniciar Fase 2 Implementación
  if (state.phase1_5ScaffoldingCompleted === false && Object.keys(graph).length > 0) {
    const hasPendingWork = Object.values(graph).some((c) => c.status !== 'VERIFIED')
    if (hasPendingWork) {
      trace(
        '[SDLCGraph] Fase 1.5 pendiente. Despachando Fase 1.5 (Scaffolding por Proyecto, Estructura WBS y Build Base) antes de Fase 2...',
      )
      return {
        componentsGraph: graph,
        activeComponentId: null,
        parallelDesignComponentId: null,
        parallelBuildComponentId: null,
        activeSkill: 'Project_Scaffolder',
        currentPhase: '1_5_PROJECT_SCAFFOLDING',
      }
    }
  }

  // 2. Oleada única de Fase 2 (Implementación por componente vía Diseño + Sub-Agentes)
  if (nextImplementComponentId) {
    graph[nextImplementComponentId].status = 'IN_BUILD'
    trace(
      `[SDLCGraph] Scheduler despachando componente ${nextImplementComponentId} a Fase 2 (Implementación con sub-agentes).`,
    )
    return {
      componentsGraph: graph,
      activeComponentId: nextImplementComponentId,
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  // 3. Cuando todos los componentes han completado Fase 2 -> pasar a Fase 3 QA Tester & Builder global
  const allImplemented = Object.values(graph).every((c) => c.status === 'VERIFIED')
  if (allImplemented && Object.keys(graph).length > 0) {
    if (state.qaBuildReport?.passed) {
      trace(
        '[SDLCGraph] Todos los componentes implementados y QA Build Report aprobado. Avanzando a Fase 4 (Evaluación & E2E)...',
      )
      return {
        componentsGraph: graph,
        activeComponentId: null,
        parallelDesignComponentId: null,
        parallelBuildComponentId: null,
        currentPhase: '4_E2E_BUSINESS_AUDIT',
        activeSkill: 'E2EAutomation_Runner',
      }
    }
    trace(
      '[SDLCGraph] Todos los componentes de Fase 2 están implementados. Avanzando a Fase 3 (QA Tester & Builder global)...',
    )
    return {
      componentsGraph: graph,
      activeComponentId: null,
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      activeSkill: 'QA_Tester_Builder',
    }
  }

  // 4. Bloqueo estricto del DAG sin rescate automático
  if (!nextImplementComponentId && !allImplemented && Object.keys(graph).length > 0) {
    trace(
      '[SDLCGraph] Scheduler: Grafo sin componentes elegibles para despachar. Se respeta la topología estricta del DAG sin rescate automático.',
      {
        statuses: Object.fromEntries(Object.entries(graph).map(([k, v]) => [k, v.status])),
        cycles: Array.from(cyclicNodes),
      },
    )
  }

  return {
    componentsGraph: graph,
    activeComponentId: null,
    parallelDesignComponentId: null,
    parallelBuildComponentId: null,
    ...(!allImplemented && Object.keys(graph).length > 0
      ? {
          currentPhase: '2_TECHNICAL_DESIGN_GATE' as const,
          activeSkill: 'ComponentTechnical_Designer',
        }
      : {}),
  }
}
