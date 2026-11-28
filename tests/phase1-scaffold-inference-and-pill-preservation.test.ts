import assert from 'node:assert'
import {
  buildUniversalScaffold,
  extractExplicitScaffoldToolPayloadFromText,
  registerScaffoldPresetProvider,
  ScaffoldAssistanceRequiredError,
  ScaffoldViabilityError,
  syncScaffoldFromWorkspaceDisk,
} from '../src/agent/sdlc/scaffold/scaffold-engine'
import {
  node_phase1_confirm_framework,
  node_phase1_strategy_and_plan,
} from '../src/agent/sdlc/nodes/phase1-plan'
import { buildGlobalPhase0Anchor } from '../src/agent/context/context-assembler'
import { streamLlmPhase } from '../src/agent/sdlc/execution/llm-phase-streamer'
import { clearVirtualFiles, getVirtualFile, setVirtualFile } from '../src/fs/workspace-fs'
import { listSessionMessages } from '../src/memory/app-db'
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

      // Llamada 1 (Fase 1 strategy_and_plan): LLD redacta propuesta Markdown usando encabezados ## (sin ###) y sin invocar aún propose_project_scaffold
      if (llmCallNumber === 1) {
        const md =
          '## Propuesta de Solución Técnica\n\n## 1. Arquitectura\nServicio en Elixir + Phoenix orientado a colas concurrentes de baja latencia.\n\n## 2. Componentes\n* **`comp_engine`** (Motor): Núcleo funcional de procesamiento de eventos. Depende de: ninguno\n\n## 3. Aprobación\nConfirma si apruebas esta arquitectura.'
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

    // Verificar que los archivos de scaffolding YA fueron consolidados en el workspace ANTES de la pantalla HITL
    assert.ok(getVirtualFile('mix.exs'), 'mix.exs DEBE consolidarse en el workspace antes del HITL de Fase 1')
    assert.ok(
      getVirtualFile('lib/app/application.ex'),
      'lib/app/application.ex DEBE consolidarse en el workspace antes del HITL de Fase 1',
    )
    assert.ok(getVirtualFile('setup.cmd'), 'setup.cmd DEBE consolidarse en el workspace antes del HITL de Fase 1')
    assert.ok(getVirtualFile('setup.sh'), 'setup.sh DEBE consolidarse en el workspace antes del HITL de Fase 1')

    // Verificar que la pastilla/mensaje persistido en Dexie preserva la propuesta real del LLM (aunque use ##)
    // e incluye el resumen verificable del scaffolding consolidado para revisión en HITL
    const persistedMsgs = await listSessionMessages(888)
    const phase1AssistantMsg = [...persistedMsgs].reverse().find((m) => m.role === 'assistant')
    assert.ok(phase1AssistantMsg, 'Debe persistirse el mensaje del asistente de Fase 1 en el historial')
    assert.ok(
      phase1AssistantMsg.content.includes('Servicio en Elixir + Phoenix'),
      'La pastilla persistida debe preservar íntegra la propuesta redactada por el LLM (incluso con encabezados ##)',
    )
    assert.ok(
      phase1AssistantMsg.content.includes('Scaffolding Consolidado en el Workspace'),
      'La pastilla persistida debe incluir el resumen de archivos de scaffolding consolidados',
    )
    assert.ok(
      phase1AssistantMsg.content.includes('`mix.exs`') && phase1AssistantMsg.content.includes('`setup.cmd`'),
      'El resumen de scaffolding debe listar explícitamente los manifiestos y scripts consolidados',
    )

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
    assert.strictEqual(
      getVirtualFile('mix.exs'),
      undefined,
      'Los archivos obsoletos del stack anterior (mix.exs) deben limpiarse al cambiar de stack en HITL',
    )
    assert.strictEqual(getVirtualFile('package.json'), undefined, 'NO debe contaminarse con package.json')
    assert.strictEqual(confirmRes.globalPhase1Anchor?.stackAndConventions.runtime, 'zig', 'Ancla global Fase 1 debe congelar Zig')

    // Test 4: Preservación de contenido en streamLlmPhase entre múltiples iteraciones de tools
    console.log('[Test 4] Verificando preservación de contenido multi-iteración en streamLlmPhase...')
    let multiIterCall = 0
    globalThis.fetch = (async () => {
      multiIterCall++
      if (multiIterCall === 1) {
        const sse = `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: '## Arquitectura Propuesta\n\nDiseño detallado del motor distribuido en Rust con tokio y hyper.',
                tool_calls: [
                  {
                    index: 0,
                    id: 'tc_iter1',
                    type: 'function',
                    function: { name: 'engram_search', arguments: JSON.stringify({ query: 'rust' }) },
                  },
                ],
              },
            },
          ],
        })}\n\ndata: [DONE]\n\n`
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }
      // Iteración 2 emite solo saltos de línea (patrón típico de Qwen antes de tool_call) + tool call
      const sse = `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content: '\n\n',
              tool_calls: [
                {
                  index: 0,
                  id: 'tc_iter2',
                  type: 'function',
                  function: { name: 'create_components_dag', arguments: JSON.stringify({ components: [] }) },
                },
              ],
            },
          },
        ],
      })}\n\ndata: [DONE]\n\n`
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch

    const multiRes = await streamLlmPhase({
      sessionId: undefined,
      phaseName: 'Fase 1: Multi-Iteración',
      sdlcPhase: '1_STRATEGY_AND_PLAN',
      roleId: 'GovernanceProject_Planner',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      maxToolIterations: 3,
      defaultFallback: () => ({ content: 'fallback' }),
    })
    assert.ok(
      multiRes.content.includes('Diseño detallado del motor distribuido en Rust'),
      'Iteración 2 con saltos de línea NO debe sobrescribir ni borrar el contenido acumulado de Iteración 1',
    )
    assert.strictEqual(multiRes.toolCalls.length, 2, 'Debe registrar las tool calls de ambas iteraciones')
    console.log('✓ Preservación multi-iteración de streamLlmPhase verificada.')

    // Test 5: Asistencia manual del usuario en scaffolding (ej. `pnpm approve-builds`) sin perder definición ni sobrescribir cambios locales
    console.log('[Test 5] Verificando preservación de scaffold ante ScaffoldAssistanceRequiredError y reanudación tras solución manual (pnpm approve-builds)...')
    clearVirtualFiles()

    const pnpmProposal = {
      runtime: 'node' as const,
      archetype: 'WEB_APP' as const,
      hasUI: true,
      frameworkTitle: 'Vite + TypeScript (pnpm)',
      packageManager: 'pnpm',
      componentDirectory: 'src/components',
      serviceDirectory: 'src/services',
      testDirectory: 'tests',
      fileExtension: 'ts',
      manifestFiles: [
        {
          path: 'package.json',
          content: JSON.stringify(
            {
              name: 'pnpm-demo',
              version: '0.1.0',
              dependencies: { esbuild: '^0.24.0' },
            },
            null,
            2,
          ),
          purpose: 'Manifiesto pnpm',
        },
      ],
      configFiles: [],
      skeletonFiles: [{ path: 'src/main.ts', content: 'console.log("init")', purpose: 'Entry' }],
      lifecycle: {
        setupCmd: 'pnpm install',
        setupSh: 'pnpm install',
        startCmd: 'pnpm dev',
        startSh: 'pnpm dev',
        testCmd: 'pnpm test',
        testSh: 'pnpm test',
      },
    }

    // Paso 5.1: Simular fallo de validación por `pnpm approve-builds` tras 3 intentos -> debe preservar `err.scaffold`
    let capturedAssistanceErr: ScaffoldAssistanceRequiredError | null = null
    try {
      await buildUniversalScaffold({
        proposedScaffold: pnpmProposal,
        initiativeTitle: 'PNPM Demo',
        maxIterations: 2,
        executeCommand: async () => ({
          ok: false,
          exitCode: 1,
          output: 'Warning: Ignored build scripts: esbuild. Run "pnpm approve-builds" to pick which dependencies should be allowed to run scripts.',
        }),
        validateWithLld: async () => ({
          isValid: false,
          reason: 'pnpm requiere aprobación manual mediante pnpm approve-builds',
          validatedBy: 'custom_validator',
        }),
      })
    } catch (err) {
      if (err instanceof ScaffoldAssistanceRequiredError) {
        capturedAssistanceErr = err
      }
    }

    assert.ok(capturedAssistanceErr, 'Debe lanzar ScaffoldAssistanceRequiredError al agotar intentos')
    assert.ok(capturedAssistanceErr.scaffold, 'ScaffoldAssistanceRequiredError DEBE preservar el objeto scaffold completo')
    assert.strictEqual(capturedAssistanceErr.scaffold?.frameworkTitle, 'Vite + TypeScript (pnpm)')
    assert.strictEqual(capturedAssistanceErr.scaffold?.validationResult?.requiresUserAssistance, true)
    assert.strictEqual(capturedAssistanceErr.scaffold?.validationResult?.ok, false)

    // Paso 5.2: El usuario ejecuta `pnpm approve-builds` en su terminal, lo que modifica `package.json` en el workspace
    const userApprovedPkgJson = JSON.stringify(
      {
        name: 'pnpm-demo',
        version: '0.1.0',
        dependencies: { esbuild: '^0.24.0' },
        pnpm: { onlyBuiltDependencies: ['esbuild'] },
      },
      null,
      2,
    )
    setVirtualFile('package.json', userApprovedPkgJson)

    // Verificar syncScaffoldFromWorkspaceDisk absorbe los cambios de disco
    const diskSyncCheck = await syncScaffoldFromWorkspaceDisk(capturedAssistanceErr.scaffold!)
    assert.ok(
      diskSyncCheck.syncedFiles.includes('package.json'),
      'syncScaffoldFromWorkspaceDisk debe detectar y absorber package.json modificado por pnpm approve-builds',
    )
    assert.ok(
      diskSyncCheck.scaffold.manifestFiles[0].content.includes('onlyBuiltDependencies'),
      'El contenido del manifiesto en el scaffold debe reflejar el cambio manual del usuario en disco',
    )

    // Paso 5.3: El usuario responde en chat "Ya he ejecutado pnpm approve-builds, puedes continuar"
    // El LLD confirma en prosa SIN re-invocar propose_project_scaffold y NO debe reiniciar Fase 1 ni perder el scaffold
    let capturedRecoveryUserPrompt = ''
    globalThis.fetch = (async (_url: any, init: any) => {
      const body = JSON.parse(String(init?.body || '{}'))
      capturedRecoveryUserPrompt = String(body.messages?.[1]?.content || '')
      const sse = `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content:
                'Perfecto, recibida la confirmación de `pnpm approve-builds`. Revalidando el scaffolding existente y continuando con la construcción.',
            },
          },
        ],
      })}\n\ndata: [DONE]\n\n`
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch

    const recoveryState = {
      ...baseState,
      projectScaffold: capturedAssistanceErr.scaffold,
      phase1ProposalDraft: '## Propuesta Técnica\nAplicación Vite + TypeScript con pnpm.',
      messages: [
        { role: 'user' as const, content: 'Ya he ejecutado pnpm approve-builds en la terminal, puedes continuar.' },
      ],
    } as SDLCStateType

    const recoveryRes = await node_phase1_confirm_framework(recoveryState)
    assert.strictEqual(recoveryRes.phase1FrameworkAgreed, true, 'Tras resolver la asistencia y revalidar, debe aprobar Fase 1')
    assert.strictEqual(recoveryRes.currentPhase, '2_TECHNICAL_DESIGN_GATE', 'Debe avanzar limpiamente a Fase 2')
    assert.strictEqual(
      recoveryRes.projectScaffold?.frameworkTitle,
      'Vite + TypeScript (pnpm)',
      'Debe preservar íntegro el scaffolding definido por el LLD',
    )
    assert.strictEqual(recoveryRes.projectScaffold?.validationResult?.ok, true, 'La revalidación del scaffolding debe quedar marcada como exitosa')
    assert.ok(
      capturedRecoveryUserPrompt.includes('Reanudación tras Asistencia del Usuario'),
      'El prompt al LLD debe indicar explícitamente reanudación tras asistencia y no reiniciar Fase 1',
    )
    assert.ok(
      !capturedRecoveryUserPrompt.includes('Ningún scaffolding previo definido'),
      'NUNCA debe decir al LLD que no existe scaffolding previo cuando se recupera de asistencia',
    )
    const finalPkgOnDisk = getVirtualFile('package.json') || ''
    assert.ok(
      finalPkgOnDisk.includes('onlyBuiltDependencies'),
      'NO debe sobrescribir ni borrar los cambios manuales del usuario (`onlyBuiltDependencies`) en package.json',
    )
    console.log('✓ Reanudación tras asistencia del usuario (pnpm approve-builds) verificada sin pérdida de definición ni sobrescritura.')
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
