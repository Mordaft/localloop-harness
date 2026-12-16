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
 * NODO DESPACHADOR DE COMPONENTES (Scheduler Fin-Inicio en 3 Etapas de Fase 2)
 * 1. Verifica Fase 1.5 (Scaffolding).
 * 2. Oleada 1 — Fase 2.1 (Diseño Técnico): despacha en orden DAG Fin-Inicio cada componente
 *    elegible (`READY`/`BLOCKED`/`IN_DESIGN`) para generar y persistir su `.spec.md` (o `.fix.spec.md`
 *    en remediación Fase 5) dejándolo en `DESIGN_PENDING_APPROVAL` sin invocar sub-agentes todavía.
 * 3. Barrera — Fase 2.2 (Nodo de Coordinación de Diseños): cuando todos los componentes pendientes
 *    han generado su especificación (`DESIGN_PENDING_APPROVAL`), activa el nodo de coordinación global
 *    (o acotada en Fase 5) que revisa/actualiza los ficheros `.spec.md` y los aprueba (`DESIGN_APPROVED`).
 * 4. Oleada 2 — Fase 2.3 (Construcción desde `.spec.md`): planifica en el mismo orden DAG Fin-Inicio
 *    cada componente `DESIGN_APPROVED` (cuyas dependencias ya están `VERIFIED`) para construir desde
 *    disco mediante `[file].partial.spec.md` y N sub-agentes.
 * 5. Cuando TODOS los componentes del DAG están `VERIFIED`, transiciona a Fase 3 QA Tester & Builder.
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
  let nextDesignComponentId: string | null = null
  let nextImplementComponentId: string | null = null

  const isDesignedOrBeyond = (status: ComponentNode['status']): boolean =>
    status === 'DESIGN_PENDING_APPROVAL' ||
    status === 'DESIGN_APPROVED' ||
    status === 'IN_BUILD' ||
    status === 'UNIT_TESTING' ||
    status === 'VERIFIED'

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

    // Oleada 1 (Fase 2.1): componentes que aún requieren generar/persistir su .spec.md (o .fix.spec.md)
    if (comp.status === 'READY' || comp.status === 'BLOCKED' || comp.status === 'IN_DESIGN') {
      const allDepsDesigned =
        cleanDeps.length === 0 ||
        cleanDeps.every((depRef) => {
          const depComp = findComp(depRef)
          return depComp ? isDesignedOrBeyond(depComp.status) : false
        })
      if (allDepsDesigned && !nextDesignComponentId) {
        nextDesignComponentId = comp.id
      }
    }

    // Oleada 2 (Fase 2.3): componentes con diseño coordinado/aprobado (o huérfanos en IN_BUILD/UNIT_TESTING)
    if (
      comp.status === 'DESIGN_APPROVED' ||
      ((comp.status === 'IN_BUILD' || comp.status === 'UNIT_TESTING') &&
        state.activeComponentId !== comp.id)
    ) {
      const allDepsVerified =
        cleanDeps.length === 0 ||
        cleanDeps.every((depRef) => {
          const depComp = findComp(depRef)
          return depComp ? depComp.status === 'VERIFIED' : false
        })
      if (allDepsVerified && !nextImplementComponentId) {
        nextImplementComponentId = comp.id
      }
    }
  }

  // 1. Puerta de Fase 1.5 (Scaffolding) antes de iniciar Fase 2
  if (state.phase1_5ScaffoldingCompleted === false && Object.keys(graph).length > 0) {
    const hasPendingWork = Object.values(graph).some((c) => c.status !== 'VERIFIED')
    if (hasPendingWork) {
      trace(
        '[SDLCGraph] Fase 1.5 pendiente. Despachando Fase 1.5 (Scaffolding por Proyecto, Estructura WBS y Build Base) antes de Fase 2...',
      )
      return {
        componentsGraph: graph,
        activeComponentId: null,
        phase2CoordinationPending: false,
        parallelDesignComponentId: null,
        parallelBuildComponentId: null,
        activeSkill: 'Project_Scaffolder',
        currentPhase: '1_5_PROJECT_SCAFFOLDING',
      }
    }
  }

  // 2. Oleada 1 — Fase 2.1: Generar y persistir especificación (.spec.md / .fix.spec.md) en orden DAG
  if (nextDesignComponentId) {
    graph[nextDesignComponentId].status = 'IN_DESIGN'
    trace(
      `[SDLCGraph] Scheduler despachando componente ${nextDesignComponentId} a Fase 2.1 (Generación de Especificación Técnica).`,
    )
    return {
      componentsGraph: graph,
      activeComponentId: nextDesignComponentId,
      phase2CoordinationPending: false,
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  // 3. Barrera — Fase 2.2: Todos los componentes de la oleada tienen su especificación -> Coordinación Global
  const hasDesignsPendingApproval = Object.values(graph).some(
    (c) => c.status === 'DESIGN_PENDING_APPROVAL',
  )
  if (hasDesignsPendingApproval) {
    trace(
      '[SDLCGraph] Scheduler: Todas las especificaciones de Fase 2.1 están persistidas. Activando Fase 2.2 (Nodo de Coordinación de Diseños)...',
    )
    return {
      componentsGraph: graph,
      activeComponentId: null,
      phase2CoordinationPending: true,
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
      activeSkill: 'Design_Coordinator',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  // 4. Oleada 2 — Fase 2.3: Construcción desde `.spec.md` aprobado vía N sub-agentes en el mismo orden DAG
  if (nextImplementComponentId) {
    graph[nextImplementComponentId].status = 'IN_BUILD'
    trace(
      `[SDLCGraph] Scheduler despachando componente ${nextImplementComponentId} a Fase 2.3 (Construcción desde .spec.md con sub-agentes).`,
    )
    return {
      componentsGraph: graph,
      activeComponentId: nextImplementComponentId,
      phase2CoordinationPending: false,
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
      activeSkill: 'ComponentTechnical_Designer',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
    }
  }

  // 5. Cuando todos los componentes han completado Fase 2 -> pasar a Fase 3 QA Tester & Builder global
  const allImplemented = Object.values(graph).every((c) => c.status === 'VERIFIED')
  if (allImplemented && Object.keys(graph).length > 0) {
    if (state.qaBuildReport?.passed) {
      trace(
        '[SDLCGraph] Todos los componentes implementados y QA Build Report aprobado. Avanzando a Fase 4 (Evaluación & E2E)...',
      )
      return {
        componentsGraph: graph,
        activeComponentId: null,
        phase2CoordinationPending: false,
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
      phase2CoordinationPending: false,
      parallelDesignComponentId: null,
      parallelBuildComponentId: null,
      currentPhase: '3_COMPONENT_CONSTRUCTION',
      activeSkill: 'QA_Tester_Builder',
    }
  }

  // 6. Bloqueo estricto del DAG sin rescate automático
  if (!nextDesignComponentId && !nextImplementComponentId && !allImplemented && Object.keys(graph).length > 0) {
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
    phase2CoordinationPending: false,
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
