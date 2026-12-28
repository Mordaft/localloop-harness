import assert from 'node:assert/strict'
import {
  FINALIZE_COMPONENT_SPEC_TOOL_NAME,
  PHASE1_PLAN_JSON_RELATIVE_PATH,
  SUBMIT_PHASE1_PLAN_TOOL_NAME,
  SUBMIT_COMPONENT_SPEC_TOOL_NAME,
  UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME,
  autoCompleteRedundantSpecFields,
  buildPhase1ComponentTaskSlice,
  deepUnwrapStringifiedJson,
  formatPhase1ComponentTaskSliceMarkdown,
  parseComponentTechnicalSpec,
  parsePhase1SolutionPlan,
  phase1PlanToComponentsAndProjects,
  renderPhase1PlanToMarkdown,
  repairJsonString,
  validateComponentSpecLevel1,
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
import { computeToolCallFingerprint } from '../src/agent/sdlc/execution/llm-phase-streamer'
import {
  clearVirtualFiles,
  readWorkspaceFile,
  writeWorkspaceFileDirect,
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
      // en el Intento 0 de diseño inicial, y las restringe a herramientas de contrato en los reintentos de ajuste (`attempt > 0`),
      // excluyendo siempre sub_agent/fs_write_file/propose_design_options e inyectando el slice JSON en [U3].
      assert.ok(liveCalls >= 3, `Debe haber ejecutado al menos los 3 intentos de validación (obtenidas: ${liveCalls})`)
      const nonTransitionToolLists = phase21PublishedToolLists.filter((tl) => tl.length > 1)
      assert.ok(nonTransitionToolLists.length >= 2, 'Debe registrar al menos el intento inicial y los reintentos de ajuste')
      const attempt0Tools = nonTransitionToolLists[0]
      assert.ok(attempt0Tools.includes(SUBMIT_COMPONENT_SPEC_TOOL_NAME), 'Fase 2.1 (Intento 0) debe exponer submit_component_spec')
      assert.ok(attempt0Tools.includes('fs_read_file'), 'Fase 2.1 (Intento 0) debe conservar fs_read_file para leer scaffold o diseños en disco')
      assert.ok(attempt0Tools.includes('engram_search'), 'Fase 2.1 (Intento 0) debe conservar engram_search')
      for (const toolList of nonTransitionToolLists) {
        assert.ok(toolList.includes(SUBMIT_COMPONENT_SPEC_TOOL_NAME), 'Fase 2.1 debe exponer submit_component_spec en todos los intentos')
        assert.ok(!toolList.includes('fs_write_file') && !toolList.includes('sub_agent') && !toolList.includes('propose_design_options'), 'Fase 2.1 no debe exponer escritura ni sub-agentes')
      }
      assert.ok(
        nonTransitionToolLists.slice(1).some((tl) => !tl.includes('fs_read_file') && !tl.includes('engram_search')),
        'En reintentos de ajuste (attempt > 0), Fase 2.1 debe restringir tools a contrato puro (sin fs_read_file ni engram_search)',
      )
      assert.ok(
        phase21UserPrompts[0]?.includes('Crear y renombrar tablero') &&
          phase21UserPrompts[0]?.includes('Mover y reordenar tarjetas') &&
          phase21UserPrompts[0]?.includes('.localloop/doc/fase-1-arquitectura/plan-solucion.json'),
        'El prompt [U3] de Fase 2.1 debe inyectar inline el contrato JSON completo de Fase 1 e indicar la ruta exacta precargada',
      )
      assert.ok(
        phase21UserPrompts.some((p) => p.includes('BORRADOR INCREMENTAL YA GUARDADO EN MEMORIA')),
        'En reintentos externos debe reutilizar el borrador incremental guardado (inventario compacto + ficheros afectados) en lugar de regenerar desde cero',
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
      assert.equal(callIdx, 5, 'Tras 4 rondas de consulta debe ejecutar la transición a entrega de contrato en la ronda 5')
      assert.deepEqual(
        [...seenToolsPerCall[4]].sort(),
        [
          FINALIZE_COMPONENT_SPEC_TOOL_NAME,
          SUBMIT_COMPONENT_SPEC_TOOL_NAME,
          UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME,
        ].sort(),
        'La ronda de transición tras exploración solo debe exponer herramientas de entrega de contrato (sin fs_read_file ni búsqueda)',
      )
      assert.equal(res.pendingPhase2GatekeeperHitl ?? null, null, 'Al entregar el contrato válido en la transición debe limpiar pendingPhase2GatekeeperHitl (null)')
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

  // 8. Auto-derivación determinista, superficie pública compacta de dependencias,
  //    validación unificada Zod+Nivel 1 in-loop y volcado de diagnóstico en disco (.debug.md + .attempt-N.json)
  {
    clearVirtualFiles()
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://primary.local:11434/v1',
      model: 'reasoning-model',
      maxTokens: 32768,
    })

    // 8a. Verificar autoCompleteRedundantSpecFields sobre un spec al que le faltan campos redundantes
    const rawMinimalSpec = parseComponentTechnicalSpec({
      componentId: 'WorkBoardApp.Boards',
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      archStandard: 'COMPONENT_DRIVEN_UI',
      dependsOnComponents: ['WorkBoardApp.Shared'],
      summary: {
        purpose: 'Reglas del tablero Kanban.',
        approachName: 'Kanban Rules',
        invariants: ['Nombres únicos de tableros.'],
      },
      files: [
        {
          path: 'work-board-app/src/boards/boardService.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'Alta y movimiento de tarjetas.',
          dependsOnFiles: [], // omitido a propósito: debe derivarse desde imports[]
          imports: [
            {
              from: 'work-board-app/src/shared/helpers.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'WorkBoardApp.Shared',
              symbols: [{ name: 'createUniqueId', typeOnly: false }],
            },
            {
              from: 'dexie',
              sourceType: 'external_package',
              symbols: [{ name: 'Dexie', typeOnly: false }],
            },
          ],
          exports: [
            {
              name: 'BoardResultDto',
              kind: 'interface',
              // dataRole omitido a propósito -> debe inferirse transport_dto
              signature: 'interface BoardResultDto { id: string; title: string }',
              fields: [
                { name: 'id', type: 'string', required: true },
                { name: 'title', type: 'string', required: true },
              ],
            },
            {
              name: 'createBoard',
              kind: 'function',
              signature: 'function createBoard(title: string): BoardResultDto',
              description: 'Crea un tablero validando nombre obligatorio.',
              functionBehavior: {
                implementsFeatures: ['F1', 'F2'],
                // purpose omitido -> hereda description
                behaviorSteps: ['1. Validar título', '2. Generar ID con createUniqueId', '3. Devolver DTO'],
                usedDataEntities: [{ entityName: 'BoardResultDto', role: 'transport_dto', usage: 'transform_out' }],
                validations: ['Título no vacío tras trim'],
                failureModes: [], // omitido -> deriva desde validations[0]
                sideEffects: [], // omitido -> deriva ["pure"]
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
          pairedTestPath: 'work-board-app/tests/boards/boardService.test.ts',
        },
        {
          path: 'work-board-app/tests/boards/boardService.test.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Tests de boardService.',
          dependsOnFiles: [], // omitido -> auto-enlaza sutPath
          imports: [], // omitido -> auto-enlaza sutPath + createBoard
          exports: [],
          sutPath: 'work-board-app/src/boards/boardService.ts',
          testCases: [
            {
              id: 'TC-1',
              targetSymbol: 'createBoard',
              scenario: 'Crea tablero válido',
              expectedOutcome: 'Devuelve BoardResultDto con id y title',
              category: 'nominal',
            },
          ],
        },
      ],
    })
    assert.equal(rawMinimalSpec.ok, true)
    if (!rawMinimalSpec.ok) throw new Error(rawMinimalSpec.errors.join('; '))

    const { spec: autoFixed, autoCompletions } = autoCompleteRedundantSpecFields(rawMinimalSpec.data, {
      sourceDir: 'work-board-app/src',
    })
    assert.ok(autoCompletions.length >= 6, `Debe registrar todas las auto-derivaciones (obtenidas: ${autoCompletions.length})`)
    const l1AfterAuto = validateComponentSpecLevel1(autoFixed, {
      projectRootDir: 'work-board-app',
      sourceDir: 'work-board-app/src',
      testDir: 'work-board-app/tests',
    }).filter((i) => i.severity === 'ERROR')
    assert.deepEqual(l1AfterAuto, [], `Tras autoCompleteRedundantSpecFields no deben quedar errores mecánicos L1: ${JSON.stringify(l1AfterAuto)}`)
    assert.equal(autoFixed.files[0].exports[0].dataRole, 'transport_dto')
    assert.ok(autoFixed.externalDependencies.some((d) => d.packageName === 'dexie'))

    // 8b. Verificar superficie pública compacta de dependencias + validación unificada in-loop + debug dump en disco
    const samplePlan = makeSampleWorkBoardPlan()
    const { componentsGraph, projects } = phase1PlanToComponentsAndProjects(samplePlan)
    componentsGraph['WorkBoardApp.Shared'].status = 'DESIGN_PENDING_APPROVAL'
    componentsGraph['WorkBoardApp.Boards'].status = 'IN_DESIGN'

    const sharedSpecWithInternalSecret = {
      schemaVersion: '2.0',
      componentId: 'WorkBoardApp.Shared',
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      archStandard: 'COMPONENT_DRIVEN_UI',
      dependsOnComponents: [],
      summary: { purpose: 'Utilidades', approachName: 'Helpers', invariants: ['ID único'] },
      externalDependencies: [],
      files: [
        {
          path: 'work-board-app/src/shared/helpers.ts',
          kind: 'source',
          layer: 'domain',
          responsibility: 'IDs y normalización.',
          dependsOnFiles: [],
          imports: [],
          exports: [
            {
              name: 'createUniqueId',
              kind: 'function',
              signature: 'function createUniqueId(prefix: string): string',
              description: 'Genera ID único.',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Genera ID',
                behaviorSteps: ['INTERNAL_SHARED_STEP_DO_NOT_LEAK_TO_CONSUMERS'],
                usedDataEntities: [],
                validations: ['INTERNAL_SHARED_VALIDATION_SECRET'],
                failureModes: [{ condition: 'INTERNAL_FAIL_SECRET', mechanism: 'throw', errorTypeOrCode: 'Error("X")' }],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
          businessConstants: [],
          pairedTestPath: 'work-board-app/tests/shared/helpers.test.ts',
        },
      ],
    }
    const sharedSpecPath = resolveLocalloopDocPath(
      'doc/fase-2-diseno-tecnico/WorkBoardApp.Shared.spec.json',
      'work-board-app',
    )
    await writeWorkspaceFileDirect(sharedSpecPath, JSON.stringify(sharedSpecWithInternalSecret, null, 2))
    componentsGraph['WorkBoardApp.Shared'].specFilePath = sharedSpecPath

    const boardsSpecMissingF2 = structuredClone(rawMinimalSpec.data)
    boardsSpecMissingF2.files[0].exports[1].functionBehavior!.implementsFeatures = ['F1'] // falta F2
    const boardsSpecComplete = structuredClone(rawMinimalSpec.data)

    const originalFetch = globalThis.fetch
    let unifiedCalls = 0
    let firstUserPrompt = ''
    let sawL1ErrorInLoop = false
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      unifiedCalls++
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ role: string; content: string }>
      }
      if (unifiedCalls === 1) {
        firstUserPrompt = String((body.messages || []).find((m) => m.role === 'user')?.content || '')
        return createSseToolCallResponse(SUBMIT_COMPONENT_SPEC_TOOL_NAME, boardsSpecMissingF2 as unknown as Record<string, unknown>)
      }
      const toolMsgs = (body.messages || []).filter((m) => m.role === 'tool')
      if (toolMsgs.some((m) => String(m.content || '').includes('UNCOVERED_PHASE1_FEATURE'))) {
        sawL1ErrorInLoop = true
      }
      return createSseToolCallResponse(SUBMIT_COMPONENT_SPEC_TOOL_NAME, boardsSpecComplete as unknown as Record<string, unknown>)
    }) as typeof fetch

    try {
      const state8 = {
        sessionId: undefined,
        threadId: 'test-phase21-debug-and-unified',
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

      const res8 = await node_phase2_design_component(state8)
      assert.equal(unifiedCalls, 2, 'Debe corregir UNCOVERED_PHASE1_FEATURE in-loop en la iteración 2 del intento 1 (sin relanzar intento 2)')
      assert.equal(sawL1ErrorInLoop, true, 'El tool result de iteración 1 debe entregar el error Nivel 1 UNCOVERED_PHASE1_FEATURE directamente in-loop')
      assert.equal(res8.componentsGraph?.['WorkBoardApp.Boards']?.status, 'DESIGN_PENDING_APPROVAL')

      // Verificar superficie pública compacta de dependencia (sin detalles internos ajenos)
      assert.ok(firstUserPrompt.includes('createUniqueId'), 'Debe exponer la firma pública de la dependencia WorkBoardApp.Shared')
      assert.ok(
        !firstUserPrompt.includes('INTERNAL_SHARED_STEP_DO_NOT_LEAK_TO_CONSUMERS') &&
          !firstUserPrompt.includes('INTERNAL_SHARED_VALIDATION_SECRET'),
        'depDiskSpecsMd NO debe filtrar behaviorSteps ni validations internos de las dependencias',
      )

      // Verificar volcado de diagnóstico en disco (JSON por intento + resumen Markdown)
      const debugJsonPath = resolveLocalloopDocPath(
        'doc/fase-2-diseno-tecnico/debug/WorkBoardApp.Boards.attempt-1.json',
        'work-board-app',
      )
      const debugMdPath = resolveLocalloopDocPath(
        'doc/fase-2-diseno-tecnico/debug/WorkBoardApp.Boards.debug.md',
        'work-board-app',
      )
      const debugJson = JSON.parse((await readWorkspaceFile(debugJsonPath)).content)
      assert.equal(debugJson.validation.verdict, 'ACCEPTED')
      assert.ok(debugJson.validation.autoCompletionsApplied.length >= 6, 'El volcado JSON debe registrar los auto-completados aplicados')
      assert.ok(debugJson.contextBudget.estimatedToolsTokens > 0, 'El volcado JSON debe incluir estimatedToolsTokens')
      assert.ok(debugJson.contextBudget.u3SubBreakdownChars.phase1Slice > 0, 'Debe desglosar los chars de phase1Slice en [U3]')
      const debugMd = (await readWorkspaceFile(debugMdPath)).content
      assert.ok(debugMd.includes('# Diagnóstico Fase 2.1 — `WorkBoardApp.Boards`') && debugMd.includes('ACCEPTED'))
      console.log('✓ Test 8: Auto-derivación, depSpecs compacto, validación unificada Zod+L1 in-loop y debug dumps verificados.')
    } finally {
      globalThis.fetch = originalFetch
      clearVirtualFiles()
    }
  }

  // 9. Reparación determinista de JSON stringificado (`files: "[...]"` con `"type": boolean`, comas sobrantes, `components: "[...]"`)
  {
    const samplePlan = makeSampleWorkBoardPlan()
    const stringifiedPlanPayload = {
      ...samplePlan,
      components: JSON.stringify(samplePlan.components),
      projects: JSON.stringify(samplePlan.projects),
    }
    const parsedDoubleEncodedPlan = parsePhase1SolutionPlan(stringifiedPlanPayload)
    assert.equal(
      parsedDoubleEncodedPlan.ok,
      true,
      `parsePhase1SolutionPlan debe desempaquetar components/projects stringificados: ${!parsedDoubleEncodedPlan.ok ? parsedDoubleEncodedPlan.errors.join('; ') : ''}`,
    )

    const repairedBareType = repairJsonString(
      '[{"name": "ok", "type": boolean, "required": true, "description": "Flag"},]',
    )
    assert.equal(repairedBareType.ok, true, 'repairJsonString debe reparar "type": boolean y comas finales')
    if (repairedBareType.ok) {
      const arr = repairedBareType.value as Array<{ name: string; type: string; required: boolean }>
      assert.equal(arr[0].type, 'boolean')
      assert.equal(arr[0].required, true, 'Los booleanos reales true/false NO deben convertirse en string')
    }

    const malformedUnwrap = deepUnwrapStringifiedJson({
      componentId: 'WorkBoardApp.Storage',
      files: '[{"path": "a.ts", "exports": [INVALID!!!',
    })
    assert.equal(malformedUnwrap.malformedFields.length, 1, 'Debe reportar diagnóstico exacto de JSON irrecuperable')
    assert.equal(malformedUnwrap.malformedFields[0].fieldPath, 'files')
    console.log('✓ Test 9: Desempaquetado y reparación determinista de JSON stringificado verificados.')
  }

  // 10. Nivel 1 sin falsos positivos: factoryFn.method en testCases[].targetSymbol + auto-reconciliación de barrels
  {
    const factoryAndBarrelRaw = {
      componentId: 'WorkBoardApp.Storage',
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      archStandard: 'COMPONENT_DRIVEN_UI',
      dependsOnComponents: [],
      summary: {
        purpose: 'Almacén local con factory function y barrel.',
        approachName: 'Factory + Barrel',
        invariants: ['Apertura única antes de operar'],
      },
      externalDependencies: [],
      files: [
        {
          path: 'work-board-app/src/storage/storage.types.ts',
          kind: 'types',
          layer: 'infrastructure',
          responsibility: 'Tipos públicos del almacén.',
          dependsOnFiles: [],
          imports: [],
          exports: [
            {
              name: 'StorageState',
              kind: 'interface',
              dataRole: 'transport_dto',
              signature: 'export interface StorageState { ready: boolean }',
              description: 'Estado del almacén.',
              fields: [{ name: 'ready', type: 'boolean', required: true, description: 'Listo' }],
            },
            {
              name: 'IStorageService',
              kind: 'interface',
              dataRole: 'service_or_logic',
              signature: 'export interface IStorageService { open(): Promise<void>; getState(): StorageState }',
              description: 'Contrato del servicio de almacén.',
              methods: [
                {
                  name: 'open',
                  params: [],
                  returnType: 'Promise<void>',
                  async: true,
                  implementsFeatures: ['F1'],
                  purpose: 'Abre el almacén local.',
                  behaviorSteps: ['Abrir IndexedDB', 'Actualizar estado a ready'],
                  usedDataEntities: [{ entityName: 'StorageState', role: 'transport_dto', usage: 'transform_out' }],
                  validations: ['Almacén disponible en navegador'],
                  failureModes: [{ condition: 'Bloqueado', mechanism: 'throw', errorTypeOrCode: 'Error("BLOCKED")' }],
                  sideEffects: ['IndexedDB open'],
                  mappingRules: [],
                  collaboratorCalls: [],
                },
                {
                  name: 'getState',
                  params: [],
                  returnType: 'StorageState',
                  implementsFeatures: ['F1'],
                  purpose: 'Devuelve el estado actual.',
                  behaviorSteps: ['Retornar snapshot de estado'],
                  usedDataEntities: [{ entityName: 'StorageState', role: 'transport_dto', usage: 'read' }],
                  validations: ['Siempre disponible'],
                  failureModes: [{ condition: 'Ninguno', mechanism: 'return_result', errorTypeOrCode: 'N/A' }],
                  sideEffects: ['pure'],
                  mappingRules: [],
                  collaboratorCalls: [],
                },
              ],
            },
          ],
          businessConstants: [],
        },
        {
          path: 'work-board-app/src/storage/storage.service.ts',
          kind: 'source',
          layer: 'infrastructure',
          responsibility: 'Factoría del servicio de almacén.',
          dependsOnFiles: ['work-board-app/src/storage/storage.types.ts'],
          imports: [
            {
              from: 'work-board-app/src/storage/storage.types.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'WorkBoardApp.Storage',
              symbols: [{ name: 'IStorageService', typeOnly: true }],
            },
          ],
          exports: [
            {
              name: 'createStorageService',
              kind: 'function',
              dataRole: 'service_or_logic',
              signature: 'export function createStorageService(): IStorageService',
              description: 'Crea una instancia de IStorageService.',
              functionBehavior: {
                implementsFeatures: ['F1'],
                purpose: 'Construye el adaptador de almacenamiento.',
                behaviorSteps: ['Inicializar estado cerrado', 'Devolver fachada IStorageService'],
                usedDataEntities: [{ entityName: 'IStorageService', role: 'service_or_logic', usage: 'transform_out' }],
                validations: ['Entorno soportado'],
                failureModes: [{ condition: 'Entorno inválido', mechanism: 'throw', errorTypeOrCode: 'Error("ENV")' }],
                sideEffects: ['pure'],
                mappingRules: [],
                collaboratorCalls: [],
              },
            },
          ],
          businessConstants: [],
          pairedTestPath: 'work-board-app/tests/storage/storage.service.spec.ts',
        },
        {
          path: 'work-board-app/src/storage/index.ts',
          kind: 'barrel',
          layer: 'application',
          responsibility: 'Barrel público.',
          dependsOnFiles: [
            'work-board-app/src/storage/storage.types.ts',
            'work-board-app/src/storage/storage.service.ts',
          ],
          imports: [
            {
              from: 'work-board-app/src/storage/storage.types.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'WorkBoardApp.Storage',
              symbols: [
                { name: 'StorageState', typeOnly: true },
                { name: 'IStorageService', typeOnly: true },
              ],
            },
            {
              from: 'work-board-app/src/storage/storage.service.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'WorkBoardApp.Storage',
              symbols: [{ name: 'createStorageService', typeOnly: false }],
            },
          ],
          exports: [
            {
              name: 'StorageTypesReexports',
              kind: 'type',
              signature: 'export type * from "./storage.types"',
              description: 'Re-exportación agrupada de tipos.',
            },
            {
              name: 'createStorageService',
              kind: 'function',
              signature: 'export { createStorageService } from "./storage.service"',
              description: 'Re-exporta la factoría.',
            },
          ],
          businessConstants: [],
        },
        {
          path: 'work-board-app/tests/storage/storage.service.spec.ts',
          kind: 'test',
          layer: 'test',
          responsibility: 'Pruebas de la factoría y sus métodos.',
          dependsOnFiles: ['work-board-app/src/storage/storage.service.ts'],
          imports: [
            {
              from: 'work-board-app/src/storage/storage.service.ts',
              sourceType: 'internal_file',
              ownerComponentId: 'WorkBoardApp.Storage',
              symbols: [{ name: 'createStorageService', typeOnly: false }],
            },
          ],
          exports: [],
          businessConstants: [],
          sutPath: 'work-board-app/src/storage/storage.service.ts',
          testCases: [
            {
              id: 'SVC-1',
              targetSymbol: 'createStorageService.open',
              scenario: 'Abre el almacén correctamente',
              expectedOutcome: 'Resuelve y deja estado ready=true',
              category: 'nominal',
            },
            {
              id: 'SVC-2',
              targetSymbol: 'createStorageService.getState',
              scenario: 'Consulta el estado tras apertura',
              expectedOutcome: 'Devuelve { ready: true }',
              category: 'nominal',
            },
          ],
        },
      ],
    }

    const parsed10 = parseComponentTechnicalSpec(factoryAndBarrelRaw)
    assert.equal(parsed10.ok, true)
    if (!parsed10.ok) throw new Error(parsed10.errors.join('; '))
    const ac10 = autoCompleteRedundantSpecFields(parsed10.data, { sourceDir: 'work-board-app/src' })
    assert.ok(
      ac10.autoCompletions.some((a) => a.includes('barrel.exports')),
      'Debe reconciliar automáticamente StorageTypesReexports en el barrel',
    )
    const l1_10 = validateComponentSpecLevel1(ac10.spec, {
      projectRootDir: 'work-board-app',
      sourceDir: 'work-board-app/src',
      testDir: 'work-board-app/tests',
    }).filter((i) => i.severity === 'ERROR')
    assert.equal(
      l1_10.length,
      0,
      `Factory function + barrel reconciliado deben pasar Nivel 1 con 0 errores, obtenidos: ${l1_10.map((e) => `${e.code}: ${e.message}`).join(' | ')}`,
    )

    // También debe seguir rechazando un método inexistente en la interfaz de retorno conocida
    const badMethodSpec = structuredClone(ac10.spec)
    badMethodSpec.files[3].testCases![0].targetSymbol = 'createStorageService.nonExistentMethod'
    const l1_bad = validateComponentSpecLevel1(badMethodSpec, {
      projectRootDir: 'work-board-app',
      sourceDir: 'work-board-app/src',
      testDir: 'work-board-app/tests',
    }).filter((i) => i.code === 'TEST_TARGET_SYMBOL_NOT_EXPORTED')
    assert.equal(l1_bad.length, 1, 'Debe seguir detectando métodos inventados cuando la interfaz de retorno es conocida')
    console.log('✓ Test 10: Factory functions en testCases[].targetSymbol y reconciliación de barrels verificados.')
  }

  // 11. Entrega incremental en Fase 2.1 (`upsert_component_file_spec` por lotes + compactación + parche + `finalize_component_spec`)
  {
    clearVirtualFiles()
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'test-incremental-model',
    })

    const samplePlan = makeSampleWorkBoardPlan()
    const { componentsGraph, projects } = phase1PlanToComponentsAndProjects(samplePlan)
    const boardSourceFile = {
      path: 'work-board-app/src/boards/board-service.ts',
      kind: 'source',
      layer: 'domain',
      responsibility: 'Servicio de tableros Kanban',
      dependsOnFiles: [],
      imports: [],
      exports: [
        {
          name: 'BoardModel',
          kind: 'interface',
          dataRole: 'domain_entity',
          signature: 'export interface BoardModel { id: string; name: string }',
          description: 'Tablero Kanban.',
          fields: [
            { name: 'id', type: 'string', required: true, description: 'ID único' },
            { name: 'name', type: 'string', required: true, description: 'Nombre del tablero' },
          ],
        },
        {
          name: 'createBoard',
          kind: 'function',
          dataRole: 'service_or_logic',
          signature: 'export function createBoard(name: string): BoardModel',
          description: 'Crea un tablero.',
          functionBehavior: {
            implementsFeatures: ['F1'], // Intencionalmente falta F2 en la primera pasada para probar parche incremental
            purpose: 'Crear tablero',
            behaviorSteps: ['Trim nombre', 'Crear entidad BoardModel'],
            usedDataEntities: [{ entityName: 'BoardModel', role: 'domain_entity', usage: 'transform_out' }],
            validations: ['Nombre no vacío'],
            failureModes: [{ condition: 'Vacío', mechanism: 'throw', errorTypeOrCode: 'Error("EMPTY")' }],
            sideEffects: ['pure'],
            mappingRules: [],
            collaboratorCalls: [],
          },
        },
      ],
      businessConstants: [],
      pairedTestPath: 'work-board-app/tests/boards/board-service.test.ts',
    }
    const boardSourceFileFixed = structuredClone(boardSourceFile)
    boardSourceFileFixed.exports[1].functionBehavior!.implementsFeatures = ['F1', 'F2']

    const boardTestFile = {
      path: 'work-board-app/tests/boards/board-service.test.ts',
      kind: 'test',
      layer: 'test',
      responsibility: 'Tests de tableros',
      dependsOnFiles: ['work-board-app/src/boards/board-service.ts'],
      imports: [
        {
          from: 'work-board-app/src/boards/board-service.ts',
          sourceType: 'internal_file',
          ownerComponentId: 'WorkBoardApp.Boards',
          symbols: [{ name: 'createBoard', typeOnly: false }],
        },
      ],
      exports: [],
      businessConstants: [],
      sutPath: 'work-board-app/src/boards/board-service.ts',
      testCases: [
        {
          id: 'B-1',
          targetSymbol: 'createBoard',
          scenario: 'Nombre válido',
          expectedOutcome: 'Devuelve BoardModel',
          category: 'nominal',
        },
      ],
    }

    const originalFetch = globalThis.fetch
    let incStep = 0
    let sawCompactedPrevStagedArgs = false
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      incStep++
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{
          role: string
          content?: string
          tool_calls?: Array<{ function: { name: string; arguments: string } }>
        }>
      }
      if (incStep >= 2) {
        const assistantMsgs = (body.messages || []).filter((m) => m.role === 'assistant')
        for (const am of assistantMsgs) {
          for (const tc of am.tool_calls || []) {
            if (tc.function.name === UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME && tc.function.arguments.includes('"_staged_persisted":true')) {
              sawCompactedPrevStagedArgs = true
            }
          }
        }
      }
      if (incStep === 1) {
        // Lote 1: source (con F2 faltante) + cabecera
        return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Boards',
          summary: {
            purpose: 'Gestión de tableros Kanban',
            approachName: 'Incremental',
            invariants: ['Nombre único'],
          },
          files: [boardSourceFile],
        })
      }
      if (incStep === 2) {
        // Lote 2: test file
        return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Boards',
          files: [boardTestFile],
        })
      }
      if (incStep === 3) {
        // Intento de cierre -> rechazado por UNCOVERED_PHASE1_FEATURE (F2) conservando los 2 ficheros en borrador
        return createSseToolCallResponse(FINALIZE_COMPONENT_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Boards',
        })
      }
      if (incStep === 4) {
        // Parche quirúrgico SOLO del fichero source (sin reenviar boardTestFile!)
        return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Boards',
          files: [boardSourceFileFixed],
        })
      }
      // Cierre definitivo -> ACCEPTED
      return createSseToolCallResponse(FINALIZE_COMPONENT_SPEC_TOOL_NAME, {
        componentId: 'WorkBoardApp.Boards',
      })
    }) as typeof fetch

    try {
      const state11 = {
        sessionId: undefined,
        threadId: 'test-phase21-incremental-delivery',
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

      const res11 = await node_phase2_design_component(state11)
      assert.equal(incStep, 5, 'Debe completar el flujo incremental (2 lotes + finalize con error + parche 1 fichero + finalize OK) en 1 solo intento')
      assert.equal(sawCompactedPrevStagedArgs, true, 'Los argumentos de upsert_component_file_spec ya persistidos deben compactarse en el historial')
      assert.equal(res11.componentsGraph?.['WorkBoardApp.Boards']?.status, 'DESIGN_PENDING_APPROVAL')

      const stagedPath = resolveLocalloopDocPath(
        'doc/fase-2-diseno-tecnico/debug/WorkBoardApp.Boards.staged-draft.json',
        'work-board-app',
      )
      const stagedSnapshot = JSON.parse((await readWorkspaceFile(stagedPath)).content)
      assert.equal(stagedSnapshot.stagedFilesCount, 2, 'El borrador incremental en disco debe conservar ambos ficheros tras parchear solo 1')
      console.log('✓ Test 11: Entrega incremental por lotes, compactación en vivo, parche de 1 fichero y finalize_component_spec verificados.')
    } finally {
      globalThis.fetch = originalFetch
      clearVirtualFiles()
    }
  }

  // 12. Regresiones Prueba 41: comillas internas sin escapar, pairedTestPath:"", validación temprana de functionBehavior en upsert y transición exploración -> incremental in-loop
  {
    // 12a. Comillas dobles internas sin escapar en JSON string
    const innerQuotesRepaired = repairJsonString(
      '{"purpose": "Lenguaje visual oscuro "Carbon Velvet": tokens cerrados", "approachName": "Tokens "Puros", sin E/S", "invariants": ["OK"]}',
    )
    assert.equal(innerQuotesRepaired.ok, true, 'repairJsonString debe escapar comillas internas sin escapar dentro de valores string')
    if (innerQuotesRepaired.ok) {
      const obj = innerQuotesRepaired.value as { purpose: string; approachName: string }
      assert.ok(obj.purpose.includes('"Carbon Velvet"'))
      assert.ok(obj.approachName.includes('"Puros"'))
    }

    // 12b. Strings opcionales vacíos (pairedTestPath: "", sutPath: "") normalizados antes de Zod
    const specWithEmptyOptionals = {
      componentId: 'WorkBoardApp.Theming',
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      archStandard: 'COMPONENT_DRIVEN_UI',
      dependsOnComponents: [],
      summary: { purpose: 'Tema visual', approachName: 'Tokens', invariants: ['Oscuro por defecto'] },
      externalDependencies: [],
      files: [
        {
          path: 'work-board-app/src/theming/types.ts',
          kind: 'types',
          layer: 'presentation',
          responsibility: 'Tipos de tema',
          pairedTestPath: '',
          sutPath: '',
          dependsOnFiles: [],
          imports: [],
          exports: [
            {
              name: 'ThemeMode',
              kind: 'type',
              dataRole: 'value_object',
              signature: "type ThemeMode = 'dark'",
              description: 'Modo de tema.',
            },
          ],
          businessConstants: [],
        },
      ],
    }
    const parsedEmptyOpt = parseComponentTechnicalSpec(specWithEmptyOptionals)
    assert.equal(
      parsedEmptyOpt.ok,
      true,
      `pairedTestPath:"" en fichero types NO debe fallar Zod: ${!parsedEmptyOpt.ok ? parsedEmptyOpt.errors.join('; ') : ''}`,
    )

    // 12c. Transición in-loop tras 4 rondas de exploración -> entrega incremental con rechazo temprano de functionBehavior faltante
    clearVirtualFiles()
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'test-prueba41-model',
    })
    const samplePlan = makeSampleWorkBoardPlan()
    const { componentsGraph, projects } = phase1PlanToComponentsAndProjects(samplePlan)

    const sourceMissingBehavior = {
      path: 'work-board-app/src/shared/helpers.ts',
      kind: 'source',
      layer: 'domain',
      responsibility: 'Utilidades',
      dependsOnFiles: [],
      imports: [],
      exports: [
        {
          name: 'createUniqueId',
          kind: 'function',
          dataRole: 'service_or_logic',
          signature: 'export function createUniqueId(prefix: string): string',
          description: 'Genera ID único.',
          // sin functionBehavior -> debe rechazarse ya en upsert_component_file_spec!
        },
      ],
      businessConstants: [],
      pairedTestPath: 'work-board-app/tests/shared/helpers.test.ts',
    }
    const sourceFixedBehavior = {
      ...sourceMissingBehavior,
      exports: [
        {
          ...sourceMissingBehavior.exports[0],
          functionBehavior: {
            implementsFeatures: ['F1', 'F2'],
            purpose: 'Generar ID único y normalizar texto',
            behaviorSteps: ['Limpiar prefijo', 'Generar sufijo aleatorio'],
            usedDataEntities: [],
            validations: ['Prefijo no vacío'],
            failureModes: [{ condition: 'Vacío', mechanism: 'throw', errorTypeOrCode: 'Error("EMPTY")' }],
            sideEffects: ['pure'],
            mappingRules: [],
            collaboratorCalls: [],
          },
        },
      ],
    }
    const helperTestFile = {
      path: 'work-board-app/tests/shared/helpers.test.ts',
      kind: 'test',
      layer: 'test',
      responsibility: 'Tests helpers',
      dependsOnFiles: ['work-board-app/src/shared/helpers.ts'],
      imports: [
        {
          from: 'work-board-app/src/shared/helpers.ts',
          sourceType: 'internal_file',
          ownerComponentId: 'WorkBoardApp.Shared',
          symbols: [{ name: 'createUniqueId', typeOnly: false }],
        },
      ],
      exports: [],
      businessConstants: [],
      sutPath: 'work-board-app/src/shared/helpers.ts',
      testCases: [
        {
          id: 'H-1',
          targetSymbol: 'createUniqueId',
          scenario: 'Prefijo válido',
          expectedOutcome: 'Devuelve ID con prefijo',
          category: 'nominal',
        },
      ],
    }

    const originalFetch = globalThis.fetch
    let step12 = 0
    let sawEarlyFunctionBehaviorRejection = false
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      step12++
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ role: string; content?: string }>
      }
      if ((body.messages || []).some((m) => m.role === 'tool' && String(m.content || '').includes('debe declarar functionBehavior completo'))) {
        sawEarlyFunctionBehaviorRejection = true
      }
      if (step12 <= 4) {
        return createSseToolCallResponse('fs_read_file', { path: 'work-board-app/tsconfig.json' })
      }
      if (step12 === 5) {
        // Tras agotar 4 rondas de exploración, el bucle continúa en modo incremental!
        // Enviamos test válido + source sin functionBehavior: test debe guardarse y source rechazarse temprano.
        return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
          summary: { purpose: 'Utilidades compartidas', approachName: 'Funciones puras', invariants: ['Determinista'] },
          files: [helperTestFile, sourceMissingBehavior],
        })
      }
      if (step12 === 6) {
        return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
          files: [sourceFixedBehavior],
        })
      }
      return createSseToolCallResponse(FINALIZE_COMPONENT_SPEC_TOOL_NAME, {
        componentId: 'WorkBoardApp.Shared',
      })
    }) as typeof fetch

    try {
      const state12 = {
        sessionId: undefined,
        threadId: 'test-phase21-prueba41-regressions',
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

      const res12 = await node_phase2_design_component(state12)
      assert.equal(step12, 7, 'Debe completar 4 exploraciones + 2 upserts incrementales + finalize en 1 solo intento')
      assert.equal(sawEarlyFunctionBehaviorRejection, true, 'Debe rechazar functionBehavior faltante ya en upsert_component_file_spec')
      assert.equal(res12.componentsGraph?.['WorkBoardApp.Shared']?.status, 'DESIGN_PENDING_APPROVAL')
      console.log('✓ Test 12: Regresiones Prueba 41 (comillas internas, strings vacíos, validación temprana y transición incremental in-loop) verificadas.')
    } finally {
      globalThis.fetch = originalFetch
      clearVirtualFiles()
    }
  }

  // 13. Mejora estructural Fase 2.1 (Prueba 42):
  //     (a) computeToolCallFingerprint canónico agnóstico
  //     (b) Scoping estricto de tools en attempt > 0 / borrador ya cargado (0 tools de exploración)
  //     (c) Corta-bucles determinista para lecturas idénticas y upserts fallidos repetidos
  //     (d) Compactación automática de previousDraftSpec grande en reanudación HITL
  {
    // 13a: Huella determinista independiente del orden de propiedades
    const fpA = computeToolCallFingerprint('fs_read_file', { b: 2, a: { y: 1, x: 0 } })
    const fpB = computeToolCallFingerprint('fs_read_file', { a: { x: 0, y: 1 }, b: 2 })
    assert.equal(fpA, fpB, 'computeToolCallFingerprint debe ser invariante al orden de claves')
    assert.notEqual(
      fpA,
      computeToolCallFingerprint('fs_read_file', { a: { x: 0, y: 2 }, b: 2 }),
      'computeToolCallFingerprint debe distinguir argumentos distintos',
    )

    // 13b + 13c: Attempt 0 con duplicados de fs_read_file y upsert vacío repetido -> falla L1 ->
    //            Attempt 1 publica ÚNICAMENTE las 3 tools de contrato (sin fs_read_file ni fs_list_dir)
    clearVirtualFiles()
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'test-prueba42-structural-model',
    })
    const samplePlan = makeSampleWorkBoardPlan()
    const { componentsGraph, projects } = phase1PlanToComponentsAndProjects(samplePlan)
    const testSourceValid = {
      path: 'work-board-app/src/shared/helpers.ts',
      kind: 'source',
      layer: 'domain',
      responsibility: 'Utilidades de dominio',
      dependsOnFiles: [],
      imports: [],
      exports: [
        {
          name: 'createUniqueId',
          kind: 'function',
          signature: 'export function createUniqueId(prefix: string): string',
          description: 'Genera ID determinista con prefijo',
          dataRole: 'service_or_logic',
          functionBehavior: {
            implementsFeatures: ['F1', 'F2'],
            purpose: 'Generar identificador único validado y normalizar texto',
            behaviorSteps: ['Validar prefijo no vacío', 'Construir ID con prefijo'],
            usedDataEntities: [],
            validations: ['prefix.trim().length > 0'],
            failureModes: [
              {
                condition: 'prefix vacío',
                mechanism: 'throw',
                errorTypeOrCode: 'Error("EMPTY")',
              },
            ],
            sideEffects: ['pure'],
            mappingRules: [],
            collaboratorCalls: [],
          },
        },
      ],
      businessConstants: [],
      pairedTestPath: 'work-board-app/tests/shared/helpers.test.ts',
    }
    const testUnitValid = {
      path: 'work-board-app/tests/shared/helpers.test.ts',
      kind: 'test',
      layer: 'test',
      responsibility: 'Tests helpers',
      dependsOnFiles: ['work-board-app/src/shared/helpers.ts'],
      imports: [
        {
          from: 'work-board-app/src/shared/helpers.ts',
          sourceType: 'internal_file',
          ownerComponentId: 'WorkBoardApp.Shared',
          symbols: [{ name: 'createUniqueId', typeOnly: false }],
        },
      ],
      exports: [],
      businessConstants: [],
      sutPath: 'work-board-app/src/shared/helpers.ts',
      testCases: [
        {
          id: 'H-1',
          targetSymbol: 'createUniqueId',
          scenario: 'Prefijo válido',
          expectedOutcome: 'Devuelve ID con prefijo',
          category: 'nominal',
        },
      ],
    }

    const originalFetch13 = globalThis.fetch
    let step13 = 0
    let sawDuplicateReadBlocked = false
    let sawEmptyUpsertRejected = false
    let sawDuplicateFailedContractBlocked = false
    let attempt0ToolNames: string[] = []
    let attempt1ToolNames: string[] = []
    let sawAttempt1RepairPrompt = false

    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      step13++
      const body = JSON.parse(String(init?.body || '{}')) as {
        tools?: Array<{ function: { name: string } }>
        messages?: Array<{ role: string; content?: string }>
      }
      const publishedNames = (body.tools || []).map((t) => t.function.name)
      const toolOutputs = (body.messages || [])
        .filter((m) => m.role === 'tool')
        .map((m) => String(m.content || ''))
      if (toolOutputs.some((o) => o.includes('"duplicate_call_blocked"'))) {
        sawDuplicateReadBlocked = true
      }
      if (toolOutputs.some((o) => o.includes('"file_validation_error"') && o.includes('no incluía ningún fichero'))) {
        sawEmptyUpsertRejected = true
      }
      if (toolOutputs.some((o) => o.includes('"duplicate_failed_call_blocked"'))) {
        sawDuplicateFailedContractBlocked = true
      }

      if (step13 === 1) {
        attempt0ToolNames = publishedNames
        return createSseToolCallResponse('fs_read_file', { path: 'work-board-app/tsconfig.json' })
      }
      if (step13 === 2) {
        // Repetición idéntica de lectura -> debe bloquearse con duplicate_call_blocked
        return createSseToolCallResponse('fs_read_file', { path: 'work-board-app/tsconfig.json' })
      }
      if (step13 === 3) {
        // Sube solo el source (falta el test -> L1 fallará)
        return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
          summary: { purpose: 'Utilidades compartidas', approachName: 'Funciones puras', invariants: ['Determinista'] },
          files: [testSourceValid],
        })
      }
      if (step13 === 4) {
        // Envía upsert vacío (sin files ni metadatos) -> file_validation_error
        return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
        })
      }
      if (step13 === 5) {
        // Repite exactamente el mismo upsert vacío -> duplicate_failed_call_blocked
        return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
        })
      }
      if (step13 === 6) {
        // 3er error consecutivo (idéntico) -> rompe intento 0 y pasa a intento 1
        return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
        })
      }
      if (step13 === 7) {
        // Transición final del intento 0 -> intenta finalize sin el fichero de test (L1 falla -> abre intento 1)
        return createSseToolCallResponse(FINALIZE_COMPONENT_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
        })
      }
      if (step13 === 8) {
        // Intento 1 (Ajuste #1): SOLO deben publicarse las tools de contrato (0 exploración)
        attempt1ToolNames = publishedNames
        sawAttempt1RepairPrompt = (body.messages || []).some(
          (m) => m.role === 'user' && String(m.content || '').includes('MODO AJUSTE DIRECTO (0 EXPLORACIÓN)'),
        )
        return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
          files: [testUnitValid],
        })
      }
      return createSseToolCallResponse(FINALIZE_COMPONENT_SPEC_TOOL_NAME, {
        componentId: 'WorkBoardApp.Shared',
      })
    }) as typeof fetch

    try {
      const state13 = {
        sessionId: undefined,
        threadId: 'test-phase21-structural-scoping',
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

      const res13 = await node_phase2_design_component(state13)
      assert.equal(res13.componentsGraph?.['WorkBoardApp.Shared']?.status, 'DESIGN_PENDING_APPROVAL')
      assert.equal(sawDuplicateReadBlocked, true, 'Debe bloquear fs_read_file idéntico repetido')
      assert.equal(sawEmptyUpsertRejected, true, 'Debe rechazar upsert_component_file_spec sin ficheros ni metadatos')
      assert.equal(sawDuplicateFailedContractBlocked, true, 'Debe bloquear repetición idéntica de upsert fallido')
      assert.equal(attempt0ToolNames.includes('fs_read_file'), true, 'Intento 0 fresco conserva fs_read_file')
      assert.equal(attempt1ToolNames.includes('fs_read_file'), false, 'Intento 1 de ajuste NO debe publicar fs_read_file')
      assert.equal(attempt1ToolNames.includes('fs_list_dir'), false, 'Intento 1 de ajuste NO debe publicar fs_list_dir')
      assert.equal(attempt1ToolNames.includes('engram_search'), false, 'Intento 1 de ajuste NO debe publicar engram_search')
      assert.deepEqual(
        [...attempt1ToolNames].sort(),
        [FINALIZE_COMPONENT_SPEC_TOOL_NAME, SUBMIT_COMPONENT_SPEC_TOOL_NAME, UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME].sort(),
        'Intento 1 de ajuste debe publicar exclusivamente las 3 herramientas de contrato',
      )
      assert.equal(sawAttempt1RepairPrompt, true, 'Intento 1 debe inyectar aviso de MODO AJUSTE DIRECTO (0 EXPLORACIÓN)')

      // 13d: Reanudación HITL con previousDraftSpec grande (>16 KB) -> compacta borrador y arranca ya sin tools de exploración
      clearVirtualFiles()
      const oversizedFillerFiles = Array.from({ length: 14 }, (_, idx) => ({
        ...testSourceValid,
        path: `work-board-app/src/shared/mod-${idx}.ts`,
        responsibility: `Módulo auxiliar ${idx} ${'x'.repeat(1100)}`,
        pairedTestPath: `work-board-app/tests/shared/mod-${idx}.test.ts`,
      }))
      const oversizedHitlDraft = {
        schemaVersion: '2.0',
        componentId: 'WorkBoardApp.Shared',
        projectId: 'work-board-app',
        projectRootDir: 'work-board-app',
        archStandard: 'COMPONENT_DRIVEN_UI',
        dependsOnComponents: [],
        summary: { purpose: 'Utilidades compartidas', approachName: 'Modular', invariants: ['Determinista'] },
        externalDependencies: [],
        files: [testSourceValid, ...oversizedFillerFiles],
      }
      assert.ok(JSON.stringify(oversizedHitlDraft).length > 16_000, 'El borrador HITL de prueba debe superar 16 KB')

      let hitlStep = 0
      let hitlAttempt0Tools: string[] = []
      let hitlUserPrompt = ''
      globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        hitlStep++
        const body = JSON.parse(String(init?.body || '{}')) as {
          tools?: Array<{ function: { name: string } }>
          messages?: Array<{ role: string; content?: string }>
        }
        if (hitlStep === 1) {
          hitlAttempt0Tools = (body.tools || []).map((t) => t.function.name)
          hitlUserPrompt = (body.messages || []).find((m) => m.role === 'user')?.content || ''
          // Reemplazamos los ficheros sobrantes y añadimos el test faltante
          return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
            componentId: 'WorkBoardApp.Shared',
            removeFilePaths: oversizedFillerFiles.map((f) => f.path),
            files: [testUnitValid],
          })
        }
        return createSseToolCallResponse(FINALIZE_COMPONENT_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
        })
      }) as typeof fetch

      const state13Hitl = {
        ...state13,
        phaseEphemeralContext: {
          phase2DesignHitlFeedback: {
            componentId: 'WorkBoardApp.Shared',
            previousErrors: ['[MISSING_TEST_FILE] (work-board-app/src/shared/helpers.ts) Falta test emparejado'],
            previousDraftSpec: oversizedHitlDraft,
          },
        },
      } as unknown as SDLCStateType

      const res13Hitl = await node_phase2_design_component(state13Hitl)
      assert.equal(res13Hitl.componentsGraph?.['WorkBoardApp.Shared']?.status, 'DESIGN_PENDING_APPROVAL')
      assert.deepEqual(
        [...hitlAttempt0Tools].sort(),
        [FINALIZE_COMPONENT_SPEC_TOOL_NAME, SUBMIT_COMPONENT_SPEC_TOOL_NAME, UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME].sort(),
        'Reanudación HITL con borrador cargado debe arrancar desde el intento 0 solo con tools de contrato',
      )
      assert.equal(
        hitlUserPrompt.includes('BORRADOR PREVIO PRE-CARGADO EN MEMORIA'),
        true,
        'Borrador HITL >16 KB debe compactarse a inventario + ficheros afectados',
      )
      assert.equal(
        hitlUserPrompt.includes('x'.repeat(500)),
        false,
        'Borrador HITL compactado NO debe volcar el texto masivo de ficheros sanos no afectados',
      )
      console.log('✓ Test 13: Scoping de tools en reintentos/HITL, compactación de borrador HITL >16 KB y corta-bucles determinista verificados.')

      // -----------------------------------------------------------------------
      // Test 14 (Regresión Prueba 43 end-to-end en node_phase2_design_component):
      //  - 14a: Lote [source >24 KB, test emparejado] rechaza atómicamente ambos (sin test huérfano),
      //         tolera 4 errores de validación DISTINTOS en el mismo intento (sin corte prematuro a 3),
      //         expone errorCodeCatalog en upsert y bloquea UNDECLARED_ERROR_CODE en caliente.
      //  - 14b: Bono de convergencia (+1 intento) cierra el componente en el intento 4 cuando
      //         el intento 3 cubrió F1..Fn y solo dejó 1 fichero con error.
      // -----------------------------------------------------------------------
      clearVirtualFiles()
      const typesWithErrors = {
        path: 'work-board-app/src/shared/shared.types.ts',
        kind: 'types',
        layer: 'domain',
        responsibility: 'Catálogo cerrado de códigos de error compartidos.',
        dependsOnFiles: [],
        imports: [],
        exports: [
          {
            name: 'SharedErrorCode',
            kind: 'type',
            dataRole: 'error_type',
            signature: "type SharedErrorCode = 'INVALID_INPUT' | 'LIMIT_EXCEEDED'",
            allowedValues: ['INVALID_INPUT', 'LIMIT_EXCEEDED'],
            description: 'Catálogo cerrado de errores.',
          },
          {
            name: 'SharedError',
            kind: 'class',
            dataRole: 'error_type',
            signature: 'class SharedError extends Error { code: SharedErrorCode }',
            fields: [{ name: 'code', type: 'SharedErrorCode', required: true, description: 'Código.' }],
            description: 'Excepción tipada.',
          },
        ],
      }
      const hugePadding = 'Validación exhaustiva determinista sin efectos colaterales. '.repeat(12)
      const oversizedSourceBatch = {
        ...testSourceValid,
        exports: Array.from({ length: 14 }, (_, i) => ({
          name: `computeItem${i}`,
          kind: 'function',
          dataRole: 'service_or_logic',
          signature: `computeItem${i}(value: string): string`,
          description: `Calcula el elemento ${i}.`,
          functionBehavior: {
            implementsFeatures: ['F1'],
            purpose: `Procesar elemento ${i}.`,
            behaviorSteps: [`1. ${hugePadding}`, `2. ${hugePadding}`, `3. ${hugePadding}`],
            usedDataEntities: [],
            validations: ['Valor no vacío'],
            failureModes: [{ condition: 'Vacío', mechanism: 'throw', errorTypeOrCode: "SharedError('INVALID_INPUT')" }],
            sideEffects: ['pure'],
            mappingRules: [],
            collaboratorCalls: [],
          },
        })),
      }
      const sourceWithBadErrorCode = {
        ...testSourceValid,
        dependsOnFiles: ['work-board-app/src/shared/shared.types.ts'],
        imports: [
          {
            from: 'work-board-app/src/shared/shared.types.ts',
            sourceType: 'internal_file',
            ownerComponentId: 'WorkBoardApp.Shared',
            symbols: [{ name: 'SharedError', typeOnly: false }],
          },
        ],
        exports: [
          {
            ...testSourceValid.exports[0],
            functionBehavior: {
              ...testSourceValid.exports[0].functionBehavior,
              failureModes: [
                {
                  condition: 'Modo inválido',
                  mechanism: 'throw',
                  errorTypeOrCode: "SharedError('INVENTED_CODE')",
                },
              ],
            },
          },
        ],
      }

      let step14a = 0
      let sawAtomicPairRejection = false
      let sawErrorCodeCatalogInUpsert = false
      let sawEarlyUndeclaredErrorCode = false
      let survived4DistinctValidationErrorsInSingleAttempt = false

      globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        step14a++
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role: string; content?: string }>
        }
        const toolOutputs = (body.messages || [])
          .filter((m) => m.role === 'tool')
          .map((m) => String(m.content || ''))
        if (toolOutputs.some((o) => o.includes('Atomicidad de par source+test') && !o.includes('"savedPaths":["work-board-app/tests/shared/helpers.test.ts"]'))) {
          sawAtomicPairRejection = true
        }
        if (toolOutputs.some((o) => o.includes('"errorCodeCatalog"') && o.includes('INVALID_INPUT'))) {
          sawErrorCodeCatalogInUpsert = true
        }
        if (toolOutputs.some((o) => o.includes('UNDECLARED_ERROR_CODE') && o.includes('INVENTED_CODE'))) {
          sawEarlyUndeclaredErrorCode = true
        }

        if (step14a === 1) {
          // Sube types con catálogo cerrado
          return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
            componentId: 'WorkBoardApp.Shared',
            summary: { purpose: 'Utilidades compartidas', approachName: 'Modular', invariants: ['Determinista'] },
            files: [typesWithErrors],
          })
        }
        if (step14a === 2) {
          // Error distinto #1: lote [source >24 KB, test] -> ambos deben rechazarse atómicamente (0 guardados)
          return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
            componentId: 'WorkBoardApp.Shared',
            files: [oversizedSourceBatch, testUnitValid],
          })
        }
        if (step14a === 3) {
          // Error distinto #2: source con código de error inventado -> rechazado al instante por UNDECLARED_ERROR_CODE
          return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
            componentId: 'WorkBoardApp.Shared',
            files: [sourceWithBadErrorCode],
          })
        }
        if (step14a === 4) {
          // Error distinto #3: source sin pairedTestPath
          const noPaired = { ...testSourceValid, pairedTestPath: undefined }
          return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
            componentId: 'WorkBoardApp.Shared',
            files: [noPaired],
          })
        }
        if (step14a === 5) {
          // Error distinto #4: test sin testCases (si el límite fuera 3, nunca llegaríamos aquí en el intento 0!)
          const emptyTests = { ...testUnitValid, testCases: [] }
          return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
            componentId: 'WorkBoardApp.Shared',
            files: [emptyTests],
          })
        }
        if (step14a === 6) {
          // Seguimos en intento 0 (la conversación aún contiene el tool output del paso 5)!
          if (toolOutputs.some((o) => o.includes('testCases[]'))) {
            survived4DistinctValidationErrorsInSingleAttempt = true
          }
          return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
            componentId: 'WorkBoardApp.Shared',
            files: [testSourceValid, testUnitValid],
          })
        }
        return createSseToolCallResponse(FINALIZE_COMPONENT_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
        })
      }) as typeof fetch

      const res14a = await node_phase2_design_component(state13)
      assert.equal(res14a.componentsGraph?.['WorkBoardApp.Shared']?.status, 'DESIGN_PENDING_APPROVAL')
      assert.equal(sawAtomicPairRejection, true, 'El lote [source >24 KB, test] debe rechazar el test huérfano atómicamente')
      assert.equal(sawErrorCodeCatalogInUpsert, true, 'upsert_component_file_spec debe devolver errorCodeCatalog en su salida')
      assert.equal(sawEarlyUndeclaredErrorCode, true, 'upsert_component_file_spec debe bloquear UNDECLARED_ERROR_CODE al instante')
      assert.equal(
        survived4DistinctValidationErrorsInSingleAttempt,
        true,
        '4 errores de validación distintos NO deben abortar el intento prematuramente en el 3º',
      )

      // 14b: Bono de convergencia (+1 intento) cuando el intento 3/3 cubre todas las features
      // y solo queda 1 fichero con error (evitando HITL innecesario)
      clearVirtualFiles()
      let outerAttemptsSeen = 0
      globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role: string; content?: string }>
        }
        const msgs = body.messages || []
        const isFirstCallOfAttempt = msgs.length === 2
        if (isFirstCallOfAttempt) outerAttemptsSeen++

        // Intentos 1, 2 y 3: submit_component_spec con F1 cubierta pero faltando el fichero test emparejado (1 solo fichero afectado)
        // Nota: usamos texto sin tool_calls tras recibir validation_error en el mismo intento para simular agotamiento de iteraciones
        const hasToolMsg = msgs.some((m) => m.role === 'tool')
        if (outerAttemptsSeen <= 3) {
          if (!hasToolMsg) {
            return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
              componentId: 'WorkBoardApp.Shared',
              summary: { purpose: 'Utilidades compartidas', approachName: 'Modular', invariants: ['Determinista'] },
              files: [testSourceValid],
            })
          }
          // Cierra el intento sin llamar a finalize -> el intento termina con 1 error (MISSING_PAIRED_TEST) y F1 cubierta
          return createSseTextResponse('Pendiente de completar el fichero de prueba.')
        }
        // Intento 4 (bono de convergencia): añade el test faltante y finaliza
        if (!hasToolMsg) {
          return createSseToolCallResponse(UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME, {
            componentId: 'WorkBoardApp.Shared',
            files: [testUnitValid],
          })
        }
        return createSseToolCallResponse(FINALIZE_COMPONENT_SPEC_TOOL_NAME, {
          componentId: 'WorkBoardApp.Shared',
        })
      }) as typeof fetch

      const res14b = await node_phase2_design_component(state13)
      assert.equal(outerAttemptsSeen, 4, 'Debe ejecutar el intento 4 de bono de convergencia cuando solo queda 1 fichero afectado con F1..Fn cubiertas')
      assert.equal(
        res14b.componentsGraph?.['WorkBoardApp.Shared']?.status,
        'DESIGN_PENDING_APPROVAL',
        'El intento 4 de convergencia debe cerrar Fase 2.1 sin disparar HITL',
      )
      console.log('✓ Test 14: Atomicidad source+test, detección temprana UNDECLARED_ERROR_CODE, tolerancia a errores distintos y bono de convergencia (+1) verificados.')
    } finally {
      globalThis.fetch = originalFetch13
      clearVirtualFiles()
    }
  }

  console.log('=== Todas las pruebas de Contrato JSON Fase 1, [S4]/[U3] y Anti-Fallback Fase 2.1 pasaron ===')
}

runTests().catch((err) => {
  console.error('❌ Fallo en tests/phase1-json-contract-and-phase2-slice.test.ts:', err)
  process.exit(1)
})
