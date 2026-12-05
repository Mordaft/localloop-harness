import { trace } from '../../../diagnostics'
import { isIndependentCodingRuntimeConfigured } from '../../../llm/llm-config'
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
          // Ciclo detectado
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
 * NODO DESPACHADOR DE COMPONENTES (Scheduler Fin-Inicio)
 * Evalúa las dependencias Fin-Inicio y despacha el siguiente componente elegible.
 * Bloquea dependencias desconocidas o ciclos y respeta estrictamente el DAG sin rescate automático.
 */
export async function node_component_scheduler(state: SDLCStateType): Promise<Partial<SDLCStateType>> {
  trace('[SDLCGraph] Evaluando estado de dependencias Fin-Inicio en el grafo...')
  const graph: Record<string, ComponentNode> = {}
  for (const [k, v] of Object.entries(state.componentsGraph || {})) {
    graph[k] = { ...v, dependsOn: [...(v.dependsOn || [])] }
  }

  // Búsqueda flexible de dependencias (por ID exacto, ID insensible a mayúsculas o Nombre de componente)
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

  // Detección de ciclos en el grafo
  const cyclicNodes = findCycleComponents(graph, findComp)

  let nextDesignComponentId: string | null = null
  let nextBuildComponentId: string | null = null

  // 1. Evaluar dependencias, detectar ciclos/referencias inválidas y clasificar componentes
  //    en Oleada de Diseño (Fase 2, tras Fase 1.5 Scaffolding) vs Oleada de Construcción (Fase 3)
  for (const compId of Object.keys(graph)) {
    const comp = graph[compId]
    const cleanDeps = (comp.dependsOn || [])
      .map((d) => d.trim().replace(/^[`'"]+|[`'"]+$/g, ''))
      .filter(Boolean)

    // Si tiene dependencias desconocidas o inexistentes, bloquear inmediatamente
    const unknownDep = cleanDeps.find((depRef) => !findComp(depRef))
    if (unknownDep) {
      comp.status = 'BLOCKED'
      trace(
        `[SDLCGraph] Componente ${compId} BLOQUEADO: dependencia desconocida o inexistente '${unknownDep}' en el DAG.`,
      )
      continue
    }

    // Si está involucrado en un ciclo, bloquear y no permitir avance
    if (cyclicNodes.has(comp.id)) {
      comp.status = 'BLOCKED'
      trace(`[SDLCGraph] Componente ${compId} BLOQUEADO: ciclo detectado en sus dependencias.`)
      continue
    }

    // Oleada 1 (Diseño Técnico Fase 2): cualquier componente aún no diseñado (READY o BLOCKED)
    // cuyas dependencias ya hayan cerrado su Diseño Técnico (DESIGN_APPROVED o VERIFIED)
    if (comp.status === 'READY' || comp.status === 'BLOCKED') {
      const allDepsDesigned =
        cleanDeps.length === 0 ||
        cleanDeps.every((depRef) => {
          const depComp = findComp(depRef)
          return depComp ? depComp.status === 'DESIGN_APPROVED' || depComp.status === 'VERIFIED' : false
        })
      if (allDepsDesigned && !nextDesignComponentId) {
        nextDesignComponentId = comp.id
      }
    }

    // Oleada 3 (Construcción Fase 3): componente con Diseño Aprobado (DESIGN_APPROVED)
    // cuyas dependencias Fin-Inicio estén todas en estado VERIFIED
    if (comp.status === 'DESIGN_APPROVED') {
      const allDepsVerified =
        cleanDeps.length === 0 ||
        cleanDeps.every((depRef) => {
          const depComp = findComp(depRef)
          return depComp ? depComp.status === 'VERIFIED' : false
        })
      if (allDepsVerified && !nextBuildComponentId) {
        nextBuildComponentId = comp.id
      }
    }
  }

  // 2.0 PUERTA DE SCAFFOLDING (Fase 1.5): tras aprobar Fase 1 y ANTES de iniciar Diseños Técnicos (Fase 2),
  //     garantizar que la estructura esperada existe y que la construcción básica compila sin errores.
  if (state.phase1_5ScaffoldingCompleted === false && Object.keys(graph).length > 0) {
    const hasPendingWork = Object.values(graph).some((c) => c.status !== 'VERIFIED')
    if (hasPendingWork) {
      trace(
        '[SDLCGraph] Fase 1.5 pendiente. Despachando Fase 1.5 (Scaffolding por Proyecto, Estructura WBS y Build Base) antes de Fase 2...',
      )
      return {
        componentsGraph: graph,
        activeComponentId: null,
        activeSkill: 'Project_Scaffolder',
        currentPhase: '1_5_PROJECT_SCAFFOLDING',
      }
    }
  }

  // 2.1 PIPELINE DUAL (`primary` Fase 2 + `coding` Fase 3):
  // Si existe un runtime dedicado e independiente para programación y hay a la vez un componente listo
  // para Diseño Técnico (Fase 2, perfil `primary`) y otro distinto listo para Construcción (Fase 3, perfil `coding`),
  // despachamos ambos en paralelo manteniendo cachés K/V aisladas y calientes en cada servidor.
  if (
    nextDesignComponentId &&
    nextBuildComponentId &&
    nextDesignComponentId !== nextBuildComponentId &&
    isIndependentCodingRuntimeConfigured()
  ) {
    graph[nextDesignComponentId].status = 'IN_DESIGN'
    trace(
      `[SDLCGraph] Scheduler (Pipeline Dual primary+coding) solapando Diseño Fase 2 (${nextDesignComponentId} -> primary) y Construcción Fase 3 (${nextBuildComponentId} -> coding).`,
    )
    return {
      componentsGraph: graph,
      activeComponentId: nextBuildComponentId,
      parallelDesignComponentId: nextDesignComponentId,
      parallelBuildComponentId: nextBuildComponentId,
      activeSkill: 'Component_Implementer',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
    }
  }

  // 2A. OLEADA DE DISEÑO (Fase 2): cerrar todos los Diseños Técnicos y Gatekeeper antes de Fase 3
  if (nextDesignComponentId) {
    graph[nextDesignComponentId].status = 'IN_DESIGN'
    trace(
      `[SDLCGraph] Scheduler (Oleada Diseño Fase 2) despachando componente: ${nextDesignComponentId} (IN_DESIGN).`,
    )
    return {
      componentsGraph: graph,
      activeComponentId: nextDesignComponentId,
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  // 2B. OLEADA DE CONSTRUCCIÓN (Fase 3): tras cerrar todos los Diseños Técnicos, despachar componentes Fin-Inicio a desarrollo DDD
  if (nextBuildComponentId) {
    trace(
      `[SDLCGraph] Scheduler (Oleada Construcción Fase 3) despachando componente: ${nextBuildComponentId} (DESIGN_APPROVED -> IN_BUILD).`,
    )
    return {
      componentsGraph: graph,
      activeComponentId: nextBuildComponentId,
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
      activeSkill: 'Component_Implementer',
      currentPhase: '3_COMPONENT_CONSTRUCTION',
    }
  }

  // 3. Si todos los componentes están en estado VERIFIED, avanzamos a Fase 4 (E2E)
  const allVerified = Object.values(graph).every((c) => c.status === 'VERIFIED')
  if (allVerified && Object.keys(graph).length > 0) {
    trace('[SDLCGraph] Todos los componentes han alcanzado estado VERIFIED. Avanzando a Fase 4 (E2E y Aprobación Formal de Negocio)...')
    return {
      componentsGraph: graph,
      activeComponentId: null,
      currentPhase: '4_E2E_BUSINESS_AUDIT',
      activeSkill: 'E2EAutomation_Runner',
    }
  }

  // 4. Bloqueo estricto del DAG: no se salta el DAG con rescate automático
  if (!nextDesignComponentId && !nextBuildComponentId && !allVerified && Object.keys(graph).length > 0) {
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
  }
}
