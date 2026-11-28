import assert from 'node:assert'
import {
  buildUniversalScaffold,
  extractExplicitScaffoldToolPayloadFromText,
  registerScaffoldPresetProvider,
  ScaffoldViabilityError,
} from '../src/agent/sdlc/scaffold/scaffold-engine'
import {
  node_phase1_confirm_framework,
  node_phase1_strategy_and_plan,
} from '../src/agent/sdlc/nodes/phase1-plan'
import { buildGlobalPhase0Anchor } from '../src/agent/context/context-assembler'
import { clearVirtualFiles, getVirtualFile } from '../src/fs/workspace-fs'
import type { SDLCStateType } from '../src/agent/sdlc-state'

async function runPhase1LldDrivenScaffoldingTests(): Promise<void> {
  console.log('=== Iniciando Pruebas de Scaffolding 100% Gobernado por LLD (sin scaffold-inference) ===\n')

  clearVirtualFiles()
  registerScaffoldPresetProvider(null)

  // Test 1: Extracción estricta de JSON explícito emitido por el LLD (sin inferencia desde prosa)
  console.log('[Test 1] Extracción pura de propose_project_scaffold JSON vs rechazo de prosa sin estructura...')
  const llmContentWithToolJson = `
He analizado los requerimientos y propongo la siguiente solución técnica:

\`\`\`json
{
  "name": "propose_project_scaffold",
  "args": {
    "runtime": "deno",
    "archetype": "CLI_TOOL",
    "hasUI": false,
    "frameworkTitle": "Deno 2 + Oak",
    "componentDirectory": "src/commands",
    "serviceDirectory": "src/core",
    "testDirectory": "tests",
    "fileExtension": "ts",
    "manifestFiles": [
      {
        "path": "deno.json",
        "content": "{\\"tasks\\": {\\"test\\": \\"deno test\\"}}",
        "purpose": "Manifiesto Deno"
      }
    ],
    "lifecycle": {
      "setupCmd": "deno cache src/main.ts",
      "setupSh": "deno cache src/main.ts",
      "startCmd": "deno run src/main.ts",
      "startSh": "deno run src/main.ts",
      "testCmd": "deno test",
      "testSh": "deno test"
    }
  }
}
\`\`\`
`
  const extracted = extractExplicitScaffoldToolPayloadFromText(llmContentWithToolJson)
  assert.ok(extracted, 'Debe extraer la propuesta explícita emitida por el LLD')
  assert.strictEqual(extracted.runtime, 'deno')
  assert.strictEqual(extracted.archetype, 'CLI_TOOL')
  assert.strictEqual(extracted.frameworkTitle, 'Deno 2 + Oak')
  assert.strictEqual(extracted.manifestFiles?.[0]?.path, 'deno.json')

  assert.strictEqual(
    extractExplicitScaffoldToolPayloadFromText('Propongo usar Python con FastAPI y Pydantic para la API.'),
    null,
    'NO debe inferir ningún scaffold a partir de prosa sin propuesta estructurada del LLD',
  )
  console.log('✓ Extracción pura verificada sin inferencias hardcodeadas.')

  // Test 2: Rechazo estricto cuando faltan campos obligatorios en la propuesta (sin inventar node/WEB_APP/package.json)
  console.log('[Test 2] Verificando rechazo estricto ante propuestas incompletas sin inventar defaults Node/Web...')
  assert.throws(
    () => buildUniversalScaffold({ proposedScaffold: { runtime: 'python', archetype: 'API_SERVICE', manifestFiles: [] } }),
    (err: any) => err instanceof ScaffoldViabilityError,
    'Debe rechazar manifestFiles vacío sin fabricar pyproject.toml ni package.json',
  )
  assert.throws(
    () => buildUniversalScaffold({ proposedScaffold: { manifestFiles: [{ path: 'Cargo.toml', content: '[package]', purpose: 'm' }] } }),
    (err: any) => err instanceof ScaffoldViabilityError,
    'Debe rechazar propuesta sin runtime/archetype explícitos sin inventar node/WEB_APP',
  )
  console.log('✓ Validación estricta de completitud LLD verificada.')

  // Test 3: Flujo real en Fase 1 -> si el LLD omitió propose_project_scaffold en su primer turno,
  //         el harness solicita formalización al propio LLD (cache-first) y en HITL aplica cambios del usuario vía LLD
  console.log('[Test 3] Verificando formalización por LLD en Fase 1 y cambio de stack en HITL gobernado 100% por LLD...')
  const originalFetch = globalThis.fetch
  let llmCallNumber = 0
  const seenSystems: string[] = []

  try {
    globalThis.fetch = (async (_url: any, init: any) => {
      const body = JSON.parse(String(init?.body || '{}'))
      seenSystems.push(String(body.messages?.[0]?.content || ''))
      llmCallNumber++

      // Llamada 1 (Fase 1 strategy_and_plan): LLD redacta propuesta Markdown pero aún no invocó propose_project_scaffold
      if (llmCallNumber === 1) {
        const md =
          '### Propuesta de Solución Técnica\n\n#### 1. Arquitectura\nServicio en Elixir + Phoenix.\n\n#### 2. Componentes\n* **`comp_engine`** (Motor): Núcleo funcional. Depende de: ninguno\n\n#### 3. Aprobación\nConfirma si apruebas esta arquitectura.'
        const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: md } }] })}\n\ndata: [DONE]\n\n`
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }

      // Llamada 2 (Turno de formalización obligatorio al LLD con tool_choice: required): LLD devuelve propose_project_scaffold
      if (llmCallNumber === 2) {
        const sse = `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'tc_formalize_1',
                    type: 'function',
                    function: {
                      name: 'propose_project_scaffold',
                      arguments: JSON.stringify({
                        runtime: 'elixir',
                        archetype: 'API_SERVICE',
                        hasUI: false,
                        frameworkTitle: 'Elixir + Phoenix',
                        packageManager: 'mix',
                        componentDirectory: 'lib/app',
                        serviceDirectory: 'lib/app/services',
                        testDirectory: 'test',
                        fileExtension: 'ex',
                        manifestFiles: [{ path: 'mix.exs', content: 'defmodule App.MixProject do end', purpose: 'Mix manifest' }],
                        configFiles: [],
                        skeletonFiles: [{ path: 'lib/app/application.ex', content: 'defmodule App.Application do end', purpose: 'Entry' }],
                        lifecycle: {
                          setupCmd: 'mix deps.get',
                          setupSh: 'mix deps.get',
                          startCmd: 'mix phx.server',
                          startSh: 'mix phx.server',
                          testCmd: 'mix test',
                          testSh: 'mix test',
                        },
                      }),
                    },
                  },
                ],
              },
            },
          ],
        })}\n\ndata: [DONE]\n\n`
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }

      // Llamada 3 (Fase 1 confirm_framework tras HITL del usuario pidiendo cambiar a Zig CLI):
      // El LLD procesa la petición del usuario y emite propose_project_scaffold con Zig
      const sse = `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content: 'Confirmado el cambio solicitado a Zig CLI. Iniciando construcción autónoma.',
              tool_calls: [
                {
                  index: 0,
                  id: 'tc_confirm_zig',
                  type: 'function',
                  function: {
                    name: 'propose_project_scaffold',
                    arguments: JSON.stringify({
                      runtime: 'zig',
                      archetype: 'CLI_TOOL',
                      hasUI: false,
                      frameworkTitle: 'Zig 0.13 CLI',
                      componentDirectory: 'src',
                      serviceDirectory: 'src',
                      testDirectory: 'tests',
                      fileExtension: 'zig',
                      manifestFiles: [{ path: 'build.zig', content: 'const std = @import("std");', purpose: 'Zig build' }],
                      configFiles: [],
                      skeletonFiles: [{ path: 'src/main.zig', content: 'pub fn main() !void {}', purpose: 'Zig entry' }],
                      lifecycle: {
                        setupCmd: 'zig build',
                        setupSh: 'zig build',
                        startCmd: 'zig build run',
                        startSh: 'zig build run',
                        testCmd: 'zig build test',
                        testSh: 'zig build test',
                      },
                    }),
                  },
                },
              ],
            },
          },
        ],
      })}\n\ndata: [DONE]\n\n`
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch

    const p0Anchor = buildGlobalPhase0Anchor({
      phase0Data: {
        step1: {
          featureTitle: 'Motor de Mensajería',
          rawBusinessLanguageText: 'Procesar colas de eventos de alta concurrencia.',
          needsList: [{ id: 'N1', description: 'Procesar eventos', expectedImpact: 'Baja latencia' }],
        },
        step2: {
          marketStandard: 'CLEAN_ARCHITECTURE',
          currentSituation: { title: 'Legado', description: 'Lento', limitationsOrCapabilities: [] },
          desiredSituation: { title: 'Concurrente', description: 'Rápido', limitationsOrCapabilities: [] },
        },
        step3: { featureComponentMappings: [] },
      },
      useCases: [],
      marketArchStandard: 'CLEAN_ARCHITECTURE',
    })

    const baseState = {
      sessionId: 888,
      threadId: 'thread-lld-scaffold-888',
      workspacePath: 'C:/tmp/mock-lld-ws',
      currentPhase: '1_STRATEGY_AND_PLAN',
      activeSkill: 'GovernanceProject_Planner',
      discoveryInputValid: true,
      discoveryCompleted: true,
      useCases: [],
      marketArchStandard: 'CLEAN_ARCHITECTURE',
      mcpServerConfig: { connected: false },
      phase0Data: null,
      designDocument: null,
      componentsGraph: {
        comp_engine: {
          id: 'comp_engine',
          name: 'Motor',
          description: 'Núcleo funcional',
          dependsOn: [],
          status: 'READY',
        },
      },
      projectPlan: { milestones: [], backlog: [] },
      frameworkConfig: null,
      projectScaffold: null,
      declaredDependencies: {},
      declaredDevDependencies: {},
      phase1FrameworkAgreed: false,
      activeComponentId: null,
      technicalDesigns: {},
      gatekeeperDecisions: {},
      technicalDebtList: [],
      unitEvidences: {},
      e2eEvidences: null,
      businessApproval: null,
      rcaDiagnosis: null,
      rcaHistory: [],
      initialGlobalLessons: [],
      globalPhase0Anchor: p0Anchor,
      phase1ProposalDraft: null,
      globalPhase1Anchor: null,
      componentInterfaceDigests: {},
      learnedGuardrails: [],
      phaseEphemeralContext: {},
      progressEvents: [],
      messages: [],
      pendingToolCalls: [],
      turnsUsed: 0,
      maxTurns: 20,
    } as unknown as SDLCStateType

    const planRes = await node_phase1_strategy_and_plan(baseState)
    assert.strictEqual(planRes.projectScaffold?.runtime, 'elixir', 'El turno de formalización del LLD debe producir runtime=elixir sin inferencia')
    assert.strictEqual(planRes.projectScaffold?.manifestFiles[0].path, 'mix.exs')
    assert.strictEqual(seenSystems[0], seenSystems[1], 'El turno de formalización debe reutilizar el mismo MESSAGE 0 cacheado')

    // Simular respuesta HITL del usuario pidiendo cambiar a Zig CLI
    const confirmState = {
      ...baseState,
      ...planRes,
      messages: [
        ...(planRes.messages || []),
        { role: 'user' as const, content: 'Cambiemos a Zig 0.13 como CLI nativa en lugar de Elixir.' },
      ],
    } as SDLCStateType

    const confirmRes = await node_phase1_confirm_framework(confirmState)
    assert.strictEqual(confirmRes.phase1FrameworkAgreed, true)
    assert.strictEqual(confirmRes.projectScaffold?.runtime, 'zig', 'El LLD debe haber cambiado el scaffold a Zig tras el HITL')
    assert.strictEqual(confirmRes.frameworkConfig?.bundler, 'none', 'No debe imponer bundler vite para Zig CLI')
    assert.strictEqual(confirmRes.componentsGraph?.comp_engine?.targetPath, 'src/comp_engine.zig', 'Debe asignar extensión .zig definida por el LLD')
    assert.ok(getVirtualFile('build.zig'), 'build.zig debe haberse materializado en el workspace')
    assert.strictEqual(getVirtualFile('package.json'), undefined, 'NO debe contaminarse con package.json')
    assert.strictEqual(confirmRes.globalPhase1Anchor?.stackAndConventions.runtime, 'zig', 'Ancla global Fase 1 debe congelar Zig')
  } finally {
    globalThis.fetch = originalFetch
  }

  console.log('✓ Formalización LLD en Fase 1 y cambio de stack en HITL gobernado 100% por LLD verificados.')
  console.log('\n=== Todas las Pruebas de Scaffolding Gobernado por LLD Pasaron con Éxito ===')
}

runPhase1LldDrivenScaffoldingTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Error en pruebas:', err)
    process.exit(1)
  })
