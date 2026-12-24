import assert from 'node:assert/strict'
import {
  PHASE1_PLAN_JSON_RELATIVE_PATH,
  SUBMIT_PHASE1_PLAN_TOOL_NAME,
  SUBMIT_COMPONENT_SPEC_TOOL_NAME,
  buildPhase1ComponentTaskSlice,
  formatPhase1ComponentTaskSliceMarkdown,
  parsePhase1SolutionPlan,
  phase1PlanToComponentsAndProjects,
  renderPhase1PlanToMarkdown,
  validatePhase1SolutionPlan,
  type Phase1SolutionPlan,
} from '../src/agent/sdlc/contracts'
import {
  assemblePhaseContext,
  buildGlobalPhase0Anchor,
  buildGlobalPhase1Anchor,
} from '../src/agent/context/context-assembler'
import { extractComponentsFromText } from '../src/agent/sdlc/scaffold/dag-parser'
import {
  node_phase1_confirm_framework,
  node_phase1_strategy_and_plan,
  PHASE1_DIRECT_APPROVAL_MARKER,
} from '../src/agent/sdlc/nodes/phase1-plan'
import {
  formatPhase2GatekeeperHitlSubmission,
  node_phase2_coordination_hitl,
  node_phase2_design_component,
} from '../src/agent/sdlc/nodes/phase2-design'
import { resolveLocalloopDocPath } from '../src/agent/sdlc/guardrails'
import {
  clearVirtualFiles,
  readWorkspaceFile,
} from '../src/fs/workspace-fs'
import { defaultLlmConfig, setWorkerLlmConfig } from '../src/llm/llm-config'
import type { SDLCStateType } from '../src/agent/sdlc-state'

function createSseToolCallResponse(toolName: string, args: Record<string, unknown>, text = ''): Response {
  const chunks = [
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call_${toolName}_${Math.random().toString(36).slice(2, 7)}`,
                type: 'function',
                function: {
                  name: toolName,
                  arguments: JSON.stringify(args),
                },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
    })}\n\n`,
    ...(text
      ? [
          `data: ${JSON.stringify({
            choices: [{ delta: { content: text }, finish_reason: 'stop' }],
          })}\n\n`,
        ]
      : []),
    'data: [DONE]\n\n',
  ]
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(chunks.join('')))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

function createSseTextResponse(text: string): Response {
  const payload = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\n`,
    'data: [DONE]\n\n',
  ].join('')
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

function makeSampleWorkBoardPlan(): Phase1SolutionPlan {
  return {
    schemaVersion: '1.0',
    initiativeTitle: 'WorkBoardApp',
    archStandard: 'COMPONENT_DRIVEN_UI',
    architectureSummary:
      'Aplicación PWA local-first en Vanilla TypeScript + Vite + Dexie.js con separación limpia entre utilidades, almacenamiento, estado y reglas Kanban.',
    projects: [
      {
        projectId: 'work-board-app',
        name: 'WorkBoardApp',
        rootDir: 'work-board-app',
        purpose: 'PWA local-first autocontenida en navegador para tableros Kanban y notas.',
        frameworkTitle: 'Vanilla TypeScript + Vite + Dexie.js + Vitest',
        runtime: 'browser',
        archetype: 'web-pwa',
        hasUI: true,
        componentIds: ['WorkBoardApp.Shared', 'WorkBoardApp.Boards'],
      },
    ],
    components: [
      {
        id: 'WorkBoardApp.Shared',
        name: 'Utilidades Compartidas',
        module: 'Módulo A · Núcleo',
        projectId: 'work-board-app',
        purpose: 'Kit transversal de identificadores únicos, fechas y normalización de texto.',
        targetState: 'DESIRED',
        dependsOn: [],
        functionalities: [
          {
            id: 'F1',
            name: 'Identificador único de elementos',
            description: 'Genera referencias irrepetibles para tableros, columnas y tarjetas.',
            validations: ['Nunca reutilizar un ID emitido'],
            dataUsage: [
              {
                info: 'Tipo de elemento y catálogo de IDs',
                howUsed: 'Combina prefijo con instante para generar ID sin colisiones.',
                whyRequired: 'Evita duplicados en tableros e importaciones.',
              },
            ],
          },
          {
            id: 'F2',
            name: 'Normalización de texto',
            description: 'Normaliza cadenas recortando espacios y removiendo acentos.',
            validations: ['Texto vacío tras limpiar se considera inválido si es obligatorio'],
            dataUsage: [
              {
                info: 'Texto original',
                howUsed: 'Recorta espacios y convierte a minúsculas sin diacríticos.',
                whyRequired: 'Permite búsquedas y detección de duplicados consistentes.',
              },
            ],
          },
        ],
        dependencyJustifications: [],
      },
      {
        id: 'WorkBoardApp.Boards',
        name: 'Reglas de Tableros Kanban',
        module: 'Módulo B · Organización',
        projectId: 'work-board-app',
        purpose: 'Gestiona tableros Kanban, columnas de flujo y movimiento ordenado de tarjetas.',
        targetState: 'DESIRED',
        dependsOn: ['WorkBoardApp.Shared'],
        functionalities: [
          {
            id: 'F1',
            name: 'Crear y renombrar tablero',
            description: 'Da de alta un tablero único y permite renombrarlo.',
            validations: ['Nombre obligatorio tras limpiar y no repetido entre tableros visibles'],
            dataUsage: [
              {
                info: 'Nombre del tablero y tema asociado',
                howUsed: 'Se normaliza para validar unicidad antes de alta.',
                whyRequired: 'Es el contenedor principal del flujo Kanban.',
              },
            ],
          },
          {
            id: 'F2',
            name: 'Mover y reordenar tarjetas',
            description: 'Cambia una tarjeta de columna o posición sin duplicarla.',
            validations: ['Origen y destino deben existir', 'No se duplica la tarjeta'],
            dataUsage: [
              {
                info: 'Tarjeta movida, columna destino y vecinas',
                howUsed: 'Recalcula posición ordenada en destino y actualiza columna.',
                whyRequired: 'Garantiza consistencia al arrastrar y soltar.',
              },
            ],
          },
        ],
        dependencyJustifications: [
          {
            targetComponentId: 'WorkBoardApp.Shared',
            whyUsed: 'Reutiliza generación de IDs únicos y normalización de nombres.',
            whenUsedCases: ['F1 al crear/renombrar tablero', 'F2 al asignar orden e IDs'],
          },
        ],
      },
    ],
  }
}

async function runTests(): Promise<void> {
  console.log('=== Pruebas de Contrato JSON Fase 1, Contexto [S4]/[U3] y Anti-Fallback Fase 2.1 ===')

  // 1. Validación Zod + Nivel 1 del contrato JSON de Fase 1 y proyección determinista a Markdown
  {
    const sample = makeSampleWorkBoardPlan()
    const parsed = parsePhase1SolutionPlan(sample)
    assert.equal(parsed.ok, true, 'Un Phase1SolutionPlan completo debe pasar Zod')
    if (!parsed.ok) throw new Error(parsed.errors.join('; '))

    const issues = validatePhase1SolutionPlan(parsed.data).filter((i) => i.severity === 'ERROR')
    assert.deepEqual(issues, [], 'Un Phase1SolutionPlan válido no debe tener errores de validación')

    const renderedMd = renderPhase1PlanToMarkdown(parsed.data, {
      planJsonPath: '.localloop/doc/fase-1-arquitectura/plan-solucion.json',
    })
    assert.ok(renderedMd.includes('WorkBoardApp.Boards'), 'El Markdown proyectado debe incluir WorkBoardApp.Boards')
    assert.ok(renderedMd.includes('F1 · Crear y renombrar tablero'), 'Debe proyectar las funcionalidades F1..Fn')
    assert.ok(renderedMd.includes('F2 · Mover y reordenar tarjetas'), 'Debe proyectar F2')
    assert.ok(renderedMd.includes('```mermaid'), 'Debe generar el diagrama Mermaid determinista')

    // Detectar errores deterministas: falta dependencyJustification + ciclo + código prohibido
    const broken = makeSampleWorkBoardPlan()
    broken.components[0].dependsOn = ['WorkBoardApp.Boards'] // ciclo + sin justificación
    broken.components[1].dependencyJustifications = [] // falta justificación
    const brokenIssues = validatePhase1SolutionPlan(broken)
    const codes = new Set(brokenIssues.map((i) => i.code))
    assert.ok(codes.has('DAG_CYCLE_DETECTED'), 'Debe detectar ciclos en el DAG de Fase 1')
    assert.ok(codes.has('MISSING_DEPENDENCY_JUSTIFICATION'), 'Debe detectar dependencias sin justificar')
    console.log('✓ Test 1: Contrato JSON Fase 1 (Zod, validador DAG/completitud y proyector Markdown) verificado.')
  }

  // 2. Regresión Prueba 38: dag-parser resuelve alias cortos de Mermaid como Boards["WorkBoardApp.Boards"]
  {
    const prueba38Md = `
#### \`WorkBoardApp.Shared\`
**Propósito:** Utilidades base.

#### \`WorkBoardApp.Storage\`
**Propósito:** Persistencia IndexedDB.

#### \`WorkBoardApp.State\`
**Propósito:** Estado en memoria.

#### \`WorkBoardApp.Boards\`
**Propósito:** Reglas Kanban.

\`\`\`mermaid
graph TD
  Shared["WorkBoardApp.Shared"]
  Storage["WorkBoardApp.Storage"]
  State["WorkBoardApp.State"]
  Boards["WorkBoardApp.Boards"]

  Shared --> Storage
  Shared --> State
  State --> Boards
  Storage --> Boards
  Shared --> Boards
\`\`\`
`
    const extracted = extractComponentsFromText(prueba38Md)
    const byId = Object.fromEntries(extracted.map((c) => [c.id, c]))
    assert.deepEqual(
      (byId['WorkBoardApp.Boards']?.dependsOn || []).sort(),
      ['WorkBoardApp.Shared', 'WorkBoardApp.State', 'WorkBoardApp.Storage'],
      'applyDagEdgesFromMermaid debe mapear alias cortos Mermaid (Boards["WorkBoardApp.Boards"]) sin perder aristas',
    )
    assert.deepEqual(byId['WorkBoardApp.Storage']?.dependsOn, ['WorkBoardApp.Shared'])
    console.log('✓ Test 2: Resolución de alias cortos Mermaid en dag-parser verificada (regresión Prueba 38).')
  }

  // 3. node_phase1_strategy_and_plan: reintento automático obligatorio cuando el LLM solo emite prosa (caso Prueba 38)
  {
    clearVirtualFiles()
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://primary.local:11434/v1',
      model: 'reasoning-model',
    })

    const samplePlan = makeSampleWorkBoardPlan()
    const originalFetch = globalThis.fetch
    let callCount = 0
    const seenToolLists: string[][] = []

    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      callCount++
      const body = JSON.parse(String(init?.body || '{}')) as {
        tools?: Array<{ function: { name: string } }>
      }
      seenToolLists.push((body.tools || []).map((t) => t.function.name))

      // Intento 1: reproduce exactamente Prueba 38 (el LLM devuelve solo Markdown sin invocar submit_phase1_plan ni create_components_dag)
      if (callCount === 1) {
        return createSseTextResponse(
          '# Planificación WorkBoardApp\n\n#### `WorkBoardApp.Shared`\nUtilidades.\n\n#### `WorkBoardApp.Boards`\nTableros Kanban.\n\n```mermaid\ngraph TD\n  Shared["WorkBoardApp.Shared"]\n  Boards["WorkBoardApp.Boards"]\n  Shared --> Boards\n```',
        )
      }
      // Intento 2 (reintento correctivo automático): invoca submit_phase1_plan
      if (callCount === 2) {
        return createSseToolCallResponse(SUBMIT_PHASE1_PLAN_TOOL_NAME, samplePlan as unknown as Record<string, unknown>)
      }
      // Respuesta final tras aceptar la tool
      return createSseTextResponse('Planificación formalizada mediante contrato JSON. Solicito tu aprobación formal.')
    }) as typeof fetch

    try {
      const basePhase0 = {
        step1: {
          featureTitle: 'WorkBoardApp',
          rawBusinessLanguageText: 'PWA Kanban local-first.',
          needsList: [{ id: 'NEED-1', description: 'Persistencia local-first', expectedImpact: 'Offline total' }],
        },
        step2: {
          marketStandard: 'COMPONENT_DRIVEN_UI',
          currentSituation: { title: 'Manual', description: 'Manual', limitationsOrCapabilities: [] },
          desiredSituation: { title: 'PWA', description: 'PWA', limitationsOrCapabilities: [] },
        },
        step3: { featureComponentMappings: [] },
      }

      const initialState = {
        sessionId: undefined,
        threadId: 'test-phase1-contract',
        currentPhase: '1_STRATEGY_AND_PLAN',
        activeSkill: 'GovernanceProject_Planner',
        activeComponentId: null,
        discoveryInputValid: true,
        phase1FrameworkAgreed: false,
        phase0Data: basePhase0,
        useCases: [],
        marketArchStandard: 'COMPONENT_DRIVEN_UI',
        mcpServerConfig: { connected: false },
        componentsGraph: {},
        projectPlan: { milestones: [], backlog: [] },
        technicalDesigns: {},
        gatekeeperDecisions: {},
        technicalDebtList: [],
        unitEvidences: {},
        e2eEvidences: null,
        businessApproval: null,
        rcaDiagnosis: null,
        progressEvents: [],
        discoveryCompleted: true,
        messages: [],
        pendingToolCalls: [],
        turnsUsed: 0,
        maxTurns: 20,
      } as unknown as SDLCStateType

      const p1Res = await node_phase1_strategy_and_plan(initialState)
      assert.ok(callCount >= 2, `Debe disparar reintento automático de formalización cuando el turno 1 omitió submit_phase1_plan (llamadas: ${callCount})`)
      assert.ok(
        seenToolLists[1].includes(SUBMIT_PHASE1_PLAN_TOOL_NAME),
        'El reintento de formalización debe exponer submit_phase1_plan',
      )
      assert.ok(
        !seenToolLists[1].includes('engram_search'),
        'El reintento de formalización no debe distraer con herramientas de consulta/investigación',
      )

      const boards = p1Res.componentsGraph?.['WorkBoardApp.Boards']
      assert.ok(boards, 'Debe registrar WorkBoardApp.Boards en componentsGraph')
      assert.equal(boards.functionalities?.length, 2, 'Debe preservar todas las funcionalidades F1..F2')
      assert.deepEqual(boards.dependsOn, ['WorkBoardApp.Shared'], 'Debe preservar las dependencias exactas')
      assert.equal(boards.dependencyJustifications?.length, 1, 'Debe preservar dependencyJustifications')

      const persistedJson = await readWorkspaceFile(resolveLocalloopDocPath(PHASE1_PLAN_JSON_RELATIVE_PATH))
      const persistedPlan = parsePhase1SolutionPlan(persistedJson.content)
      assert.equal(persistedPlan.ok, true, 'plan-solucion.json persistido en disco debe ser válido con Zod')

      // Confirmar Fase 1 con aprobación directa -> congela phase1PlanJson en globalPhase1Anchor
      const confirmed = await node_phase1_confirm_framework({
        ...initialState,
        ...p1Res,
        messages: [
          ...(p1Res.messages || []),
          { role: 'user', content: PHASE1_DIRECT_APPROVAL_MARKER },
        ],
      } as SDLCStateType)

      assert.ok(confirmed.globalPhase1Anchor?.phase1PlanJson, 'globalPhase1Anchor debe congelar phase1PlanJson')
      console.log('✓ Test 3: Formalización obligatoria con reintento automático en Fase 1 y persistencia JSON verificadas.')
    } finally {
      globalThis.fetch = originalFetch
      clearVirtualFiles()
    }
  }

  // 4. Adelgazamiento de [S4] (cache-first sin 39 KB de prosa) + Slice JSON quirúrgico en [U3] por componente
  {
    const samplePlan = makeSampleWorkBoardPlan()
    const { componentsGraph } = phase1PlanToComponentsAndProjects(samplePlan)
    const giantProseMarker = 'GIANT_PROSE_FROM_ALL_OTHER_12_COMPONENTS_DO_NOT_INJECT_IN_S4'
    const giantDraft = `${giantProseMarker}\n${'Detalle extenso de otros componentes. '.repeat(600)}`

    const phase0Anchor = buildGlobalPhase0Anchor({
      phase0Data: {
        step1: { featureTitle: 'WorkBoardApp', rawBusinessLanguageText: 'Kanban local-first.', needsList: [] },
        step2: {
          marketStandard: 'COMPONENT_DRIVEN_UI',
          currentSituation: { title: 'Manual', description: 'Manual', limitationsOrCapabilities: [] },
          desiredSituation: { title: 'PWA', description: 'PWA', limitationsOrCapabilities: [] },
        },
        step3: { featureComponentMappings: [] },
      },
      useCases: [],
      marketArchStandard: 'COMPONENT_DRIVEN_UI',
    })

    const phase1Anchor = buildGlobalPhase1Anchor({
      proposalDraft: giantDraft,
      phase1PlanJson: samplePlan,
      userHitlDirectives: 'Aprobado.',
      frameworkConfig: {
        framework: 'Vanilla TypeScript + Vite',
        packageManager: 'pnpm',
        bundler: 'vite',
        testRunner: 'vitest',
        projectStructureSummary: 'work-board-app',
        setupScriptsGenerated: true,
        runtime: 'browser',
        archetype: 'web-pwa',
        hasUI: true,
      },
      scaffold: {
        runtime: 'browser',
        archetype: 'web-pwa',
        frameworkTitle: 'Vanilla TypeScript + Vite',
        hasUI: true,
        packageManager: 'pnpm',
        componentDirectory: 'work-board-app/src',
        serviceDirectory: 'work-board-app/src',
        testDirectory: 'work-board-app/tests',
        fileExtension: 'ts',
        manifestFiles: [],
        configFiles: [],
        skeletonFiles: [],
        dependencies: { runtime: { dexie: '^4.0.0' }, devOrTest: { vitest: '^2.0.0' } },
        testing: { unitTestRunner: 'vitest', unitTestDir: 'work-board-app/tests', e2eTestRunner: 'playwright', e2eTestDir: 'e2e' },
        lifecycle: { setupCmd: 'pnpm i', setupSh: 'pnpm i', startCmd: 'pnpm dev', startSh: 'pnpm dev', testCmd: 'pnpm test', testSh: 'pnpm test' },
      },
      componentsGraph,
    })

    const sharedState: Partial<SDLCStateType> = {
      globalPhase0Anchor: phase0Anchor,
      globalPhase1Anchor: phase1Anchor,
      componentsGraph,
      initialGlobalLessons: [],
      learnedGuardrails: [],
    }

    const boardsSlice = buildPhase1ComponentTaskSlice({
      comp: componentsGraph['WorkBoardApp.Boards'],
      allComponents: componentsGraph,
      phase1Plan: phase1Anchor.phase1PlanJson,
    })
    assert.ok(boardsSlice, 'Debe generar slice JSON para WorkBoardApp.Boards')
    assert.equal(boardsSlice.functionalities.length, 2)
    assert.equal(boardsSlice.dependencyJustifications.length, 1)
    assert.equal(boardsSlice.directDependencySummaries.length, 1)
    assert.equal(boardsSlice.directDependencySummaries[0].componentId, 'WorkBoardApp.Shared')

    const boardsSliceMd = formatPhase1ComponentTaskSliceMarkdown(boardsSlice)
    const sharedSliceMd = formatPhase1ComponentTaskSliceMarkdown(
      buildPhase1ComponentTaskSlice({
        comp: componentsGraph['WorkBoardApp.Shared'],
        allComponents: componentsGraph,
        phase1Plan: phase1Anchor.phase1PlanJson,
      }),
    )

    const ctxBoards = assemblePhaseContext({
      state: sharedState,
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      roleId: 'ComponentTechnical_Designer',
      rolePrologue: 'Prologue Boards',
      componentId: 'WorkBoardApp.Boards',
      engramSliceMarkdown: boardsSliceMd,
      ephemeralTaskPrompt: 'Diseña WorkBoardApp.Boards',
    })
    const ctxShared = assemblePhaseContext({
      state: sharedState,
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      roleId: 'ComponentTechnical_Designer',
      rolePrologue: 'Prologue Shared',
      componentId: 'WorkBoardApp.Shared',
      engramSliceMarkdown: sharedSliceMd,
      ephemeralTaskPrompt: 'Diseña WorkBoardApp.Shared',
    })

    assert.equal(
      ctxBoards.systemPrompt,
      ctxShared.systemPrompt,
      'MESSAGE 0 ([S1..S4]) debe seguir siendo 100% idéntico byte a byte entre componentes (KV Cache intacto)',
    )
    assert.ok(
      !ctxBoards.systemPrompt.includes(giantProseMarker),
      '[S4] NO debe volcar el Markdown kilométrico completo de Fase 1',
    )
    assert.ok(
      !ctxBoards.systemPrompt.includes('Nunca reutilizar un ID emitido'),
      '[S4] NO debe duplicar validaciones detalladas de todos los componentes',
    )
    assert.ok(
      ctxBoards.systemPrompt.includes('Mapa Global Compacto del DAG Fin-Inicio') &&
        ctxBoards.systemPrompt.includes('WorkBoardApp.Boards'),
      '[S4] debe conservar el mapa global compacto del DAG',
    )
    assert.ok(
      ctxBoards.userPrompt.includes('Crear y renombrar tablero') &&
        ctxBoards.userPrompt.includes('Mover y reordenar tarjetas'),
      '[U3] de Boards debe contener el slice JSON completo de sus funcionalidades F1..F2',
    )
    assert.ok(
      !ctxBoards.userPrompt.includes('Normalización de texto'),
      '[U3] de Boards NO debe mezclar funcionalidades detalladas de WorkBoardApp.Shared',
    )
    console.log('✓ Test 4: [S4] compacto cache-first y slice JSON quirúrgico por componente en [U3] verificados.')
  }

  // 5. Anti-fallback silencioso en Fase 2.1 modo LLM en vivo + recuperación HITL
  {
    clearVirtualFiles()
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://primary.local:11434/v1',
      model: 'reasoning-model',
    })

    const samplePlan = makeSampleWorkBoardPlan()
    const { componentsGraph, projects } = phase1PlanToComponentsAndProjects(samplePlan)
    componentsGraph['WorkBoardApp.Boards'].status = 'IN_DESIGN'

    // Borrador real del LLM que pasa Zod pero omite F2 (falla Nivel 1: UNCOVERED_PHASE1_FEATURE)
    const partialRealLlmSpec = {
      schemaVersion: '2.0',
      componentId: 'WorkBoardApp.Boards',
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      archStandard: 'COMPONENT_DRIVEN_UI',
      dependsOnComponents: ['WorkBoardApp.Shared'],
      summary: {
        purpose: 'Gestiona tableros Kanban y columnas.',
        approachName: 'Kanban Board Manager',
        invariants: ['Todo tablero visible tiene nombre único normalizado.'],
      },
      externalDependencies: [],
      files: [
        {
          path: 'work-board-app/src/boards/boardManager.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Operaciones de alta y renombrado de tableros Kanban.',
          dependsOnFiles: [],
          imports: [],
          exports: [
            {
              name: 'BoardRecord',
              kind: 'interface',
              dataRole: 'domain_entity',
              signature: 'interface BoardRecord { id: string; title: string }',
              description: 'Entidad de tablero Kanban.',
              fields: [
                { name: 'id', type: 'string', required: true, description: 'ID único' },
                { name: 'title', type: 'string', required: true, description: 'Título visible' },
              ],
            },
            {
              name: 'createBoard',
              kind: 'function',
              signature: 'function createBoard(title: string): BoardRecord',
              description: 'Crea un nuevo tablero validando nombre obligatorio.',
              functionBehavior: {
                implementsFeatures: ['F1'], // F2 omitida a propósito -> ERROR UNCOVERED_PHASE1_FEATURE
                purpose: 'Crea un tablero Kanban validando nombre único.',
                behaviorSteps: ['1. Limpiar título', '2. Verificar que no esté vacío', '3. Devolver BoardRecord'],
                usedDataEntities: [{ entityName: 'BoardRecord', role: 'domain_entity', usage: 'transform_out' }],
                validations: ['Título no vacío tras trim'],
                failureModes: [{ condition: 'Título vacío', mechanism: 'throw', errorTypeOrCode: 'Error("EMPTY_TITLE")' }],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
          businessConstants: [],
          pairedTestPath: 'work-board-app/tests/boards/boardManager.test.ts',
        },
        {
          path: 'work-board-app/tests/boards/boardManager.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas unitarias para boardManager.',
          dependsOnFiles: ['work-board-app/src/boards/boardManager.ts'],
          imports: [
            {
              from: 'work-board-app/src/boards/boardManager.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'WorkBoardApp.Boards',
              symbols: [{ name: 'createBoard', typeOnly: false }],
            },
          ],
          exports: [],
          businessConstants: [],
          sutPath: 'work-board-app/src/boards/boardManager.ts',
          testCases: [
            {
              id: 'TC-1',
              targetSymbol: 'createBoard',
              scenario: 'Crea tablero con título válido',
              expectedOutcome: 'Devuelve BoardRecord con título limpio',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const originalFetch = globalThis.fetch
    let liveCalls = 0
    const phase21PublishedToolLists: string[][] = []
    const phase21UserPrompts: string[] = []
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      liveCalls++
      const body = JSON.parse(String(init?.body || '{}')) as {
        tools?: Array<{ function: { name: string } }>
        messages?: Array<{ role: string; content: string }>
      }
      phase21PublishedToolLists.push((body.tools || []).map((t) => t.function.name))
      const userMsg = (body.messages || []).find((m) => m.role === 'user')
      if (userMsg) phase21UserPrompts.push(String(userMsg.content || ''))
      return createSseToolCallResponse(SUBMIT_COMPONENT_SPEC_TOOL_NAME, partialRealLlmSpec)
    }) as typeof fetch

    try {
      const phase2State = {
        sessionId: undefined,
        threadId: 'test-phase21-no-stub',
        currentPhase: '2_TECHNICAL_DESIGN_GATE',
        activeSkill: 'ComponentTechnical_Designer',
        activeComponentId: 'WorkBoardApp.Boards',
        discoveryInputValid: true,
        phase1FrameworkAgreed: true,
        phase1_5ScaffoldingCompleted: true,
        projects,
        globalPhase1Anchor: buildGlobalPhase1Anchor({
          phase1PlanJson: samplePlan,
          userHitlDirectives: 'Aprobado',
          frameworkConfig: {
            framework: 'Vanilla TypeScript + Vite',
            projectStructureSummary: 'work-board-app',
            setupScriptsGenerated: true,
            runtime: 'browser',
            archetype: 'web-pwa',
            hasUI: true,
          },
          scaffold: {
            runtime: 'browser',
            archetype: 'web-pwa',
            frameworkTitle: 'Vanilla TypeScript + Vite',
            hasUI: true,
            componentDirectory: 'work-board-app/src',
            serviceDirectory: 'work-board-app/src',
            testDirectory: 'work-board-app/tests',
            fileExtension: 'ts',
            manifestFiles: [],
            configFiles: [],
            skeletonFiles: [],
            dependencies: { runtime: {}, devOrTest: {} },
            testing: { unitTestRunner: 'vitest', unitTestDir: 'work-board-app/tests', e2eTestRunner: 'playwright', e2eTestDir: 'e2e' },
            lifecycle: { setupCmd: '', setupSh: '', startCmd: '', startSh: '', testCmd: '', testSh: '' },
          },
          componentsGraph,
        }),
        useCases: [],
        marketArchStandard: 'COMPONENT_DRIVEN_UI',
        mcpServerConfig: { connected: false },
        componentsGraph,
        projectPlan: { milestones: [], backlog: [] },
        technicalDesigns: {},
        gatekeeperDecisions: {},
        technicalDebtList: [],
        unitEvidences: {},
        e2eEvidences: null,
        businessApproval: null,
        rcaDiagnosis: null,
        progressEvents: [],
        discoveryCompleted: true,
        messages: [],
        pendingToolCalls: [],
        turnsUsed: 0,
        maxTurns: 20,
      } as unknown as SDLCStateType

      const res = await node_phase2_design_component(phase2State)

      // Verificar que Fase 2.1 conserva herramientas de apoyo (fs_read_file, fs_list_dir, engram_search, web_guidance)
      // junto a submit_component_spec, excluyendo sub_agent/fs_write_file/propose_design_options, e inyecta el slice JSON en [U3]
      assert.equal(liveCalls, 3, `Cada intento con submit_component_spec directo debe ejecutar 1 sola llamada sin _final_synth (obtenidas: ${liveCalls})`)
      for (const toolList of phase21PublishedToolLists) {
        assert.ok(toolList.includes(SUBMIT_COMPONENT_SPEC_TOOL_NAME), 'Fase 2.1 debe exponer submit_component_spec')
        assert.ok(toolList.includes('fs_read_file'), 'Fase 2.1 debe conservar fs_read_file para leer scaffold o diseños en disco')
        assert.ok(toolList.includes('engram_search'), 'Fase 2.1 debe conservar engram_search')
        assert.ok(!toolList.includes('fs_write_file') && !toolList.includes('sub_agent') && !toolList.includes('propose_design_options'), 'Fase 2.1 no debe exponer escritura ni sub-agentes')
      }
      assert.ok(
        phase21UserPrompts[0]?.includes('Crear y renombrar tablero') &&
          phase21UserPrompts[0]?.includes('Mover y reordenar tarjetas') &&
          phase21UserPrompts[0]?.includes('.localloop/doc/fase-1-arquitectura/plan-solucion.json'),
        'El prompt [U3] de Fase 2.1 debe inyectar inline el contrato JSON completo de Fase 1 e indicar la ruta exacta precargada',
      )

      assert.ok(res.pendingPhase2GatekeeperHitl, 'Debe pausar en HITL en lugar de sustituir silenciosamente por defaultSpecJson')
      assert.equal(
        res.componentsGraph?.['WorkBoardApp.Boards']?.status,
        'IN_DESIGN',
        'El componente debe mantenerse en IN_DESIGN (no pasar a DESIGN_PENDING_APPROVAL con un stub)',
      )
      assert.ok(
        res.pendingPhase2GatekeeperHitl.conflicts.some((c) => c.point.includes('UNCOVERED_PHASE1_FEATURE')),
        'Los conflictos HITL deben exponer el error real de Nivel 1 (UNCOVERED_PHASE1_FEATURE para F2)',
      )

      const specPath = resolveLocalloopDocPath(
        'doc/fase-2-diseno-tecnico/WorkBoardApp.Boards.spec.json',
        'work-board-app',
      )
      await assert.rejects(
        () => readWorkspaceFile(specPath),
        'NO debe haber escrito ningún stub genérico WorkBoardApp.Boards.spec.json en disco',
      )

      // Camino HITL A: proveer instrucciones -> relanza Fase 2.1 con previousDraftSpec y feedback humano
      const instrRes = await node_phase2_coordination_hitl({
        ...phase2State,
        ...res,
        messages: [
          ...(res.messages || []),
          {
            role: 'user',
            content: formatPhase2GatekeeperHitlSubmission({
              decision: 'provide_instructions',
              generalNotes: 'Añade moveCard cubriendo F2.',
            }),
          },
        ],
      } as SDLCStateType)

      assert.equal(instrRes.pendingPhase2GatekeeperHitl, null)
      assert.equal(instrRes.activeComponentId, 'WorkBoardApp.Boards')
      assert.equal(instrRes.componentsGraph?.['WorkBoardApp.Boards']?.status, 'IN_DESIGN')
      assert.ok(
        (instrRes.phaseEphemeralContext as Record<string, any>)?.phase2DesignHitlFeedback?.previousDraftSpec,
        'Debe pasar el borrador real previo del LLM al reintento de Fase 2.1',
      )

      // Camino HITL B: aceptar con deuda técnica -> persiste el borrador REAL del LLM (createBoard), NUNCA el stub execute(input: string)
      const debtRes = await node_phase2_coordination_hitl({
        ...phase2State,
        ...res,
        messages: [
          ...(res.messages || []),
          {
            role: 'user',
            content: formatPhase2GatekeeperHitlSubmission({
              decision: 'accept_with_debt',
              generalNotes: 'Acepto borrador real y completaré F2 en Fase 2.2.',
            }),
          },
        ],
      } as SDLCStateType)

      assert.equal(debtRes.componentsGraph?.['WorkBoardApp.Boards']?.status, 'DESIGN_PENDING_APPROVAL')
      assert.equal(debtRes.technicalDebtList?.length, 1, 'Debe registrar deuda técnica explícita')
      const savedDraft = await readWorkspaceFile(specPath)
      assert.ok(savedDraft.content.includes('createBoard'), 'Debe persistir el borrador REAL del LLM (createBoard)')
      assert.ok(!savedDraft.content.includes('WorkBoardAppBoardsService'), 'NUNCA debe persistir el stub genérico')

      console.log('✓ Test 5: Anti-fallback silencioso en Fase 2.1 modo LLM en vivo y recuperación HITL verificados.')
    } finally {
      globalThis.fetch = originalFetch
      clearVirtualFiles()
    }
  }

  // 6. Transición determinista exploración -> entrega de contrato JSON tras agotar rondas de lectura (regresión captura fs_read_file 6/6)
  {
    clearVirtualFiles()
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://primary.local:11434/v1',
      model: 'reasoning-model',
    })

    const samplePlan = makeSampleWorkBoardPlan()
    const { componentsGraph, projects } = phase1PlanToComponentsAndProjects(samplePlan)
    componentsGraph['WorkBoardApp.Shared'].status = 'IN_DESIGN'

    const validSharedSpec = {
      schemaVersion: '2.0',
      componentId: 'WorkBoardApp.Shared',
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      archStandard: 'COMPONENT_DRIVEN_UI',
      dependsOnComponents: [],
      summary: {
        purpose: 'Utilidades de IDs únicos y normalización de texto.',
        approachName: 'Shared Helpers',
        invariants: ['Nunca se reutiliza un ID emitido.'],
      },
      externalDependencies: [],
      files: [
        {
          path: 'work-board-app/src/shared/helpers.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Generación de IDs únicos y normalización de texto.',
          dependsOnFiles: [],
          imports: [],
          exports: [
            {
              name: 'createUniqueId',
              kind: 'function',
              signature: 'function createUniqueId(prefix: string, knownIds: Set<string>): string',
              description: 'Genera un identificador único evitando colisiones.',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Genera ID irrepetible para cualquier entidad.',
                behaviorSteps: ['1. Validar prefijo', '2. Generar candidato único', '3. Verificar ausencia en knownIds'],
                usedDataEntities: [],
                validations: ['El prefijo no puede estar vacío'],
                failureModes: [{ condition: 'Prefijo vacío', mechanism: 'throw', errorTypeOrCode: 'Error("EMPTY_PREFIX")' }],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
            {
              name: 'normalizeText',
              kind: 'function',
              signature: 'function normalizeText(raw: string): string',
              description: 'Recorta espacios y elimina acentos para búsquedas.',
              functionBehavior: {
                implementsFeatures: ['F2'],
                purpose: 'Normaliza texto para comparaciones sin distinción de acentos/mayúsculas.',
                behaviorSteps: ['1. Recortar espacios', '2. Colapsar espacios internos', '3. Eliminar diacríticos y pasar a minúsculas'],
                usedDataEntities: [],
                validations: ['Texto obligatorio tras limpiar'],
                failureModes: [{ condition: 'Texto vacío tras limpiar', mechanism: 'throw', errorTypeOrCode: 'Error("EMPTY_TEXT")' }],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
          businessConstants: [],
          pairedTestPath: 'work-board-app/tests/shared/helpers.test.ts',
        },
        {
          path: 'work-board-app/tests/shared/helpers.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas unitarias para helpers compartidos.',
          dependsOnFiles: ['work-board-app/src/shared/helpers.ts'],
          imports: [
            {
              from: 'work-board-app/src/shared/helpers.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'WorkBoardApp.Shared',
              symbols: [
                { name: 'createUniqueId', typeOnly: false },
                { name: 'normalizeText', typeOnly: false },
              ],
            },
          ],
          exports: [],
          businessConstants: [],
          sutPath: 'work-board-app/src/shared/helpers.ts',
          testCases: [
            {
              id: 'TC-1',
              targetSymbol: 'createUniqueId',
              scenario: 'Genera ID único sin colisionar',
              expectedOutcome: 'Devuelve ID con prefijo y no presente en knownIds',
              category: 'nominal',
            },
            {
              id: 'TC-2',
              targetSymbol: 'normalizeText',
              scenario: 'Normaliza acentos y mayúsculas',
              expectedOutcome: 'Devuelve texto en minúsculas sin acentos',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const originalFetch = globalThis.fetch
    let callIdx = 0
    const seenToolsPerCall: string[][] = []
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      callIdx++
      const body = JSON.parse(String(init?.body || '{}')) as {
        tools?: Array<{ function: { name: string } }>
      }
      seenToolsPerCall.push((body.tools || []).map((t) => t.function.name))
      // Rondas 1..4: el modelo agota todas las iteraciones de consulta leyendo ficheros/memoria
      if (callIdx <= 4) {
        return createSseToolCallResponse('fs_read_file', { path: 'work-board-app/tsconfig.json' })
      }
      // Ronda 5 (transición forzada a entrega de contrato): solo recibe submit_component_spec y lo invoca
      return createSseToolCallResponse(SUBMIT_COMPONENT_SPEC_TOOL_NAME, validSharedSpec)
    }) as typeof fetch

    try {
      const state = {
        sessionId: undefined,
        threadId: 'test-phase21-transition',
        currentPhase: '2_TECHNICAL_DESIGN_GATE',
        activeSkill: 'ComponentTechnical_Designer',
        activeComponentId: 'WorkBoardApp.Shared',
        discoveryInputValid: true,
        phase1FrameworkAgreed: true,
        phase1_5ScaffoldingCompleted: true,
        projects,
        globalPhase1Anchor: buildGlobalPhase1Anchor({
          phase1PlanJson: samplePlan,
          userHitlDirectives: 'Aprobado',
          frameworkConfig: {
            framework: 'Vanilla TypeScript + Vite',
            projectStructureSummary: 'work-board-app',
            setupScriptsGenerated: true,
            runtime: 'browser',
            archetype: 'web-pwa',
            hasUI: true,
          },
          scaffold: {
            runtime: 'browser',
            archetype: 'web-pwa',
            frameworkTitle: 'Vanilla TypeScript + Vite',
            hasUI: true,
            componentDirectory: 'work-board-app/src',
            serviceDirectory: 'work-board-app/src',
            testDirectory: 'work-board-app/tests',
            fileExtension: 'ts',
            manifestFiles: [],
            configFiles: [],
            skeletonFiles: [],
            dependencies: { runtime: {}, devOrTest: {} },
            testing: { unitTestRunner: 'vitest', unitTestDir: 'work-board-app/tests', e2eTestRunner: 'playwright', e2eTestDir: 'e2e' },
            lifecycle: { setupCmd: '', setupSh: '', startCmd: '', startSh: '', testCmd: '', testSh: '' },
          },
          componentsGraph,
        }),
        useCases: [],
        marketArchStandard: 'COMPONENT_DRIVEN_UI',
        mcpServerConfig: { connected: false },
        componentsGraph,
        projectPlan: { milestones: [], backlog: [] },
        technicalDesigns: {},
        gatekeeperDecisions: {},
        technicalDebtList: [],
        unitEvidences: {},
        e2eEvidences: null,
        businessApproval: null,
        rcaDiagnosis: null,
        progressEvents: [],
        discoveryCompleted: true,
        messages: [],
        pendingToolCalls: [],
        turnsUsed: 0,
        maxTurns: 20,
      } as unknown as SDLCStateType

      const res = await node_phase2_design_component(state)
      assert.equal(callIdx, 5, 'Tras 4 rondas de consulta debe ejecutar exactamente 1 ronda final de entrega de contrato')
      assert.deepEqual(
        seenToolsPerCall[4],
        [SUBMIT_COMPONENT_SPEC_TOOL_NAME],
        'La ronda de transición final solo debe exponer submit_component_spec (sin más fs_read_file ni _final_synth Markdown)',
      )
      assert.equal(res.pendingPhase2GatekeeperHitl, undefined, 'Al entregar el contrato válido en la transición no debe pausar en HITL')
      assert.equal(res.componentsGraph?.['WorkBoardApp.Shared']?.status, 'DESIGN_PENDING_APPROVAL')
      const specPath = resolveLocalloopDocPath(
        'doc/fase-2-diseno-tecnico/WorkBoardApp.Shared.spec.json',
        'work-board-app',
      )
      const persisted = await readWorkspaceFile(specPath)
      assert.ok(persisted.content.includes('createUniqueId') && persisted.content.includes('normalizeText'))
      console.log('✓ Test 6: Transición determinista exploración -> submit_component_spec verificada.')
    } finally {
      globalThis.fetch = originalFetch
      clearVirtualFiles()
    }
  }

  // 7. Regresión Prueba 39: validation_error en submit_phase1_plan debe permitir corrección in-loop
  //    y nunca colapsar al componente semilla de Fase 0 ni a un preámbulo "Voy a recongelar..."
  {
    clearVirtualFiles()
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://primary.local:11434/v1',
      model: 'reasoning-model',
    })

    const incompletePlan = makeSampleWorkBoardPlan()
    incompletePlan.components[1].dependencyJustifications = [] // falta justificación de WorkBoardApp.Shared
    const fixedPlan = makeSampleWorkBoardPlan()

    // 7a: Corrección exitosa dentro del mismo turno (iteración 2 lee validation_error y corrige)
    const originalFetch = globalThis.fetch
    let p39Calls = 0
    const receivedToolErrors: string[] = []
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      p39Calls++
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ role: string; content: string }>
      }
      const toolMsgs = (body.messages || []).filter((m) => m.role === 'tool')
      for (const tm of toolMsgs) {
        if (String(tm.content || '').includes('validation_error')) {
          receivedToolErrors.push(String(tm.content))
        }
      }
      if (p39Calls === 1) {
        return createSseToolCallResponse(
          SUBMIT_PHASE1_PLAN_TOOL_NAME,
          incompletePlan as unknown as Record<string, unknown>,
        )
      }
      return createSseToolCallResponse(
        SUBMIT_PHASE1_PLAN_TOOL_NAME,
        fixedPlan as unknown as Record<string, unknown>,
      )
    }) as typeof fetch

    try {
      const seedState = {
        sessionId: undefined,
        threadId: 'test-p39-inloop',
        currentPhase: '1_STRATEGY_AND_PLAN',
        activeSkill: 'GovernanceProject_Planner',
        activeComponentId: null,
        discoveryInputValid: true,
        phase1FrameworkAgreed: false,
        phase0Data: {
          step1: {
            featureTitle: 'WorkBoardApp',
            rawBusinessLanguageText: 'PWA Kanban local-first.',
            needsList: [{ id: 'NEED-1', description: 'Offline', expectedImpact: 'Privacidad' }],
          },
          step2: {
            marketStandard: 'COMPONENT_DRIVEN_UI',
            currentSituation: { title: 'Manual', description: 'Manual', limitationsOrCapabilities: [] },
            desiredSituation: { title: 'PWA', description: 'PWA', limitationsOrCapabilities: [] },
          },
          step3: {
            featureComponentMappings: [
              {
                componentId: 'WorkBoardApp',
                name: 'WebApp SPA+PWA',
                action: 'CREATE' as const,
                targetState: 'DESIRED' as const,
                description: 'Semilla Fase 0',
                dependsOn: [],
              },
            ],
          },
        },
        useCases: [],
        marketArchStandard: 'COMPONENT_DRIVEN_UI',
        mcpServerConfig: { connected: false },
        componentsGraph: {},
        projectPlan: { milestones: [], backlog: [] },
        technicalDesigns: {},
        gatekeeperDecisions: {},
        technicalDebtList: [],
        unitEvidences: {},
        e2eEvidences: null,
        businessApproval: null,
        rcaDiagnosis: null,
        progressEvents: [],
        discoveryCompleted: true,
        messages: [],
        pendingToolCalls: [],
        turnsUsed: 0,
        maxTurns: 20,
      } as unknown as SDLCStateType

      const res7a = await node_phase1_strategy_and_plan(seedState)
      assert.equal(p39Calls, 2, 'Debe permitir al LLM leer validation_error y corregir en la iteración 2 del mismo turno')
      assert.ok(receivedToolErrors.length > 0, 'La iteración 2 debe recibir el mensaje tool con validation_error')
      assert.ok(res7a.componentsGraph?.['WorkBoardApp.Boards'], 'Debe contener los componentes reales del plan')
      assert.ok(!res7a.componentsGraph?.['WorkBoardApp'], 'No debe quedar el componente semilla de Fase 0')
      const md7a = (await readWorkspaceFile(resolveLocalloopDocPath('doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md'))).content
      assert.ok(md7a.includes('F1 · Crear y renombrar tablero'), 'ARQUITECTURA_SOLUCION.md debe proyectar el plan completo')

      // 7b: Incluso si el LLM nunca añade la justificación y responde con una frase "Voy a recongelar...",
      //     se recupera `lastParsedPhase1Plan` completo en lugar de colapsar a la semilla `WorkBoardApp`.
      clearVirtualFiles()
      globalThis.fetch = (async () =>
        createSseToolCallResponse(
          SUBMIT_PHASE1_PLAN_TOOL_NAME,
          incompletePlan as unknown as Record<string, unknown>,
          'Voy a recongelar el contrato completo corrigiendo todas las dependencyJustifications ausentes y eliminando WorkBoardApp.',
        )) as typeof fetch

      const res7b = await node_phase1_strategy_and_plan(seedState)
      assert.ok(res7b.componentsGraph?.['WorkBoardApp.Shared'] && res7b.componentsGraph?.['WorkBoardApp.Boards'], 'Debe recuperar el plan real completo')
      assert.ok(!res7b.componentsGraph?.['WorkBoardApp'], 'NUNCA debe colapsar al componente semilla WorkBoardApp')
      assert.equal(
        res7b.componentsGraph?.['WorkBoardApp.Boards']?.dependencyJustifications?.length,
        1,
        'Debe autocompletar la justificación faltante sin perder el plan',
      )
      const md7b = (await readWorkspaceFile(resolveLocalloopDocPath('doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md'))).content
      assert.ok(
        md7b.includes('F1 · Crear y renombrar tablero') && !md7b.startsWith('Voy a recongelar'),
        'ARQUITECTURA_SOLUCION.md debe proyectar el documento completo y NUNCA quedar reducido a un preámbulo',
      )
      console.log('✓ Test 7: Regresión Prueba 39 (corrección in-loop de validation_error y recuperación no destructiva de Fase 1) verificada.')
    } finally {
      globalThis.fetch = originalFetch
      clearVirtualFiles()
    }
  }

  console.log('=== Todas las pruebas de Contrato JSON Fase 1, [S4]/[U3] y Anti-Fallback Fase 2.1 pasaron ===')
}

runTests().catch((err) => {
  console.error('❌ Fallo en tests/phase1-json-contract-and-phase2-slice.test.ts:', err)
  process.exit(1)
})
