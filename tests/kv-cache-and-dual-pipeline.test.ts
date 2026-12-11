import assert from 'node:assert/strict'
import {
  defaultLlmConfig,
  isIndependentCodingRuntimeConfigured,
  saveLlmConfig,
  setWorkerLlmConfig,
} from '../src/llm/llm-config'
import {
  procesarNodoScope,
  resetProfileConcurrencyGates,
  SlmConcurrencyGate,
  streamChatCompletion,
  type OpenAiToolSpec,
} from '../src/llm/llm-client'
import { AgentScopeStorage, getPersistentEngram } from '../src/memory/engram-memory'
import { streamLlmPhase } from '../src/agent/sdlc/execution/llm-phase-streamer'
import { assemblePhaseContext } from '../src/agent/context/context-assembler'
import { node_component_scheduler } from '../src/agent/sdlc/scheduler/component-scheduler'
import type { SDLCStateType } from '../src/agent/sdlc-state'

console.log('--- Iniciando pruebas de KV Cache, Telemetría, Sub-agentes y Pipeline Dual primary+coding ---')

function createMockSseResponse(chunks: Array<Record<string, unknown>>): Response {
  const ssePayload = [...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`), 'data: [DONE]\n\n'].join('')
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(ssePayload))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

async function runTests() {
  const originalFetch = globalThis.fetch

  try {
    // 1. Telemetría de cached_tokens (OpenAI/vLLM y llama.cpp timings.cache_n) + cache_prompt / prompt_cache_key
    {
      setWorkerLlmConfig({ ...defaultLlmConfig, baseUrl: 'http://primary.local:11434/v1', model: 'qwen3-next' })
      resetProfileConcurrencyGates()

      const sentBodies: Array<Record<string, unknown>> = []
      let callIdx = 0
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        callIdx += 1
        sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
        if (callIdx === 1) {
          return createMockSseResponse([
            { choices: [{ delta: { content: 'Respuesta vLLM' } }] },
            {
              choices: [{ delta: {}, finish_reason: 'stop' }],
              usage: {
                prompt_tokens: 1000,
                completion_tokens: 50,
                total_tokens: 1050,
                prompt_tokens_details: { cached_tokens: 800 },
              },
            },
          ])
        }
        return createMockSseResponse([
          { choices: [{ delta: { content: 'Respuesta llama.cpp' } }] },
          {
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 500, completion_tokens: 20, total_tokens: 520 },
            timings: { cache_n: 450, prompt_n: 50, predicted_n: 20 },
          },
        ])
      }) as typeof fetch

      const r1 = await streamChatCompletion({
        scopeId: 'kv_test_vllm',
        promptCacheKey: 'pfx_demo_1',
        messages: [
          { role: 'system', content: 'MESSAGE 0 INMUTABLE' },
          { role: 'user', content: 'Hola' },
        ],
      })
      assert.strictEqual(sentBodies[0].cache_prompt, true, 'Debe enviar cache_prompt: true')
      assert.strictEqual(sentBodies[0].prompt_cache_key, 'pfx_demo_1', 'Debe enviar prompt_cache_key')
      assert.strictEqual(r1.cachedPromptTokens, 800)
      assert.strictEqual(r1.cacheHitRatio, 0.8)

      const r2 = await streamChatCompletion({
        scopeId: 'kv_test_llamacpp',
        promptCacheKey: 'pfx_demo_1',
        messages: [
          { role: 'system', content: 'MESSAGE 0 INMUTABLE' },
          { role: 'user', content: 'Hola 2' },
        ],
      })
      assert.strictEqual(r2.cachedPromptTokens, 450)
      assert.strictEqual(r2.cacheHitRatio, 0.9)
      console.log('✓ Test 1: Telemetría cached_tokens (OpenAI + llama.cpp) y prompt_cache_key verificados.')
    }

    // 2. final_synth mantiene publishedTools con toolChoice: 'none' cuando stableToolCatalog = true
    {
      setWorkerLlmConfig({
        ...defaultLlmConfig,
        baseUrl: 'http://primary.local:11434/v1',
        model: 'qwen3-next',
        stableToolCatalog: true,
      })
      resetProfileConcurrencyGates()

      const requests: Array<{
        tools?: OpenAiToolSpec[]
        tool_choice?: string
        prompt_cache_key?: string
        messages?: Array<{ role: string; content: string }>
      }> = []
      let step = 0

      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        step += 1
        const body = JSON.parse(String(init?.body ?? '{}'))
        requests.push(body)
        if (step === 1) {
          return createMockSseResponse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_synth_1',
                        type: 'function',
                        function: { name: 'engram_search', arguments: '{"query":"arquitectura"}' },
                      },
                    ],
                  },
                },
              ],
            },
          ])
        }
        return createMockSseResponse([
          {
            choices: [
              {
                delta: {
                  content: '# Especificación Completa\n\nDocumento final redactado preservando el prefijo K/V.',
                },
              },
            ],
          },
        ])
      }) as typeof fetch

      const assembled = assemblePhaseContext({
        state: {},
        sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
        roleId: 'ComponentTechnical_Designer',
        rolePrologue: 'Diseña el componente.',
        ephemeralTaskPrompt: 'Redacta la especificación.',
      })

      const res = await streamLlmPhase({
        sessionId: undefined,
        phaseName: 'Fase 2: Test final_synth stable tools',
        sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
        roleId: 'ComponentTechnical_Designer',
        assembledContext: assembled,
        systemPrompt: assembled.systemPrompt,
        userPrompt: assembled.userPrompt,
        stableToolCatalog: true,
        maxToolIterations: 1,
        requireLiveLlm: true,
        defaultFallback: () => ({ content: 'fallback' }),
      })

      assert.strictEqual(requests.length, 2, 'Debe ejecutarse iter_1 + final_synth')
      assert.strictEqual(requests[1].tool_choice, 'none', 'final_synth debe usar tool_choice: none')
      assert.deepStrictEqual(
        requests[1].tools?.map((t) => t.function.name),
        requests[0].tools?.map((t) => t.function.name),
        'final_synth debe conservar exactamente el mismo catálogo de herramientas publicado cuando stableToolCatalog=true',
      )
      assert.strictEqual(
        requests[0].prompt_cache_key,
        requests[1].prompt_cache_key,
        'prompt_cache_key debe coincidir entre iter_1 y final_synth',
      )
      assert(res.content.includes('Especificación Completa'))
      console.log('✓ Test 2: final_synth preserva catálogo estable y prompt_cache_key con tool_choice=none.')
    }

    // 3. Sub-agentes (procesarNodoScope) preservan MESSAGE 0 (system) 100% inmutable
    {
      setWorkerLlmConfig({ ...defaultLlmConfig, baseUrl: 'http://coder.local:1234/v1', model: 'qwen-coder' })
      resetProfileConcurrencyGates()

      const capturedSystems: string[] = []
      const capturedUsers: string[] = []
      const capturedCacheKeys: Array<string | undefined> = []

      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: string }>
          prompt_cache_key?: string
        }
        capturedSystems.push(body.messages[0]?.content ?? '')
        capturedUsers.push(body.messages[1]?.content ?? '')
        capturedCacheKeys.push(body.prompt_cache_key)
        return createMockSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_sub_${capturedSystems.length}`,
                      type: 'function',
                      function: {
                        name: 'ejecutar_tarea_atomica',
                        arguments: JSON.stringify({
                          tarea_realizada: 'export const ok = true',
                          prueba_automatizada: 'return true;',
                          evidencia_prueba: 'PASS',
                          sumario_ejecutivo: 'Listo',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        ])
      }) as typeof fetch

      const engram = getPersistentEngram()
      const storage = new AgentScopeStorage({
        engram,
        project: 'kv-subagent-test',
        filePath: 'src/index.ts',
        scopeId: `kv_root_${Date.now()}`,
      })
      const immutableMessage0 = '[S1: REGLAS GLOBALES]\n[S3: FASE 0]\n[S4: FASE 1]'
      const gate = new SlmConcurrencyGate(2)

      await Promise.all([
        procesarNodoScope(
          {
            id_subtarea: 'sub_a',
            descripcion: 'Implementar archivo A',
            prueba_aceptacion: 'A exporta ok',
            targetPath: 'src/a.ts',
            skill_requerida: 'skill_coder',
            requiere_sub_planificacion: false,
          },
          storage,
          {
            targetPath: 'src/a.ts',
            codeContent: '',
            baseInstructions: immutableMessage0,
            subagentDirective: 'Archivo objetivo estricto: src/a.ts',
            promptCacheKey: 'pfx_shared_session',
            maxDepth: 2,
            maxConcurrency: 2,
            concurrencyGate: gate,
          },
          false,
        ),
        procesarNodoScope(
          {
            id_subtarea: 'sub_b',
            descripcion: 'Implementar archivo B',
            prueba_aceptacion: 'B exporta ok',
            targetPath: 'src/b.ts',
            skill_requerida: 'skill_coder',
            requiere_sub_planificacion: false,
          },
          storage,
          {
            targetPath: 'src/b.ts',
            codeContent: '',
            baseInstructions: immutableMessage0,
            subagentDirective: 'Archivo objetivo estricto: src/b.ts',
            promptCacheKey: 'pfx_shared_session',
            maxDepth: 2,
            maxConcurrency: 2,
            concurrencyGate: gate,
          },
          false,
        ),
      ])

      assert.strictEqual(capturedSystems.length, 2)
      assert.strictEqual(capturedSystems[0], immutableMessage0, 'Sub-agente 1 debe conservar MESSAGE 0 intacto')
      assert.strictEqual(capturedSystems[1], immutableMessage0, 'Sub-agente 2 debe conservar MESSAGE 0 intacto')
      assert.strictEqual(capturedSystems[0], capturedSystems[1], 'Ambos sub-agentes deben compartir el mismo system prompt byte a byte')
      assert(capturedUsers.some((u) => u.includes('src/a.ts')), 'Directiva de archivo A debe vivir en user')
      assert(capturedUsers.some((u) => u.includes('src/b.ts')), 'Directiva de archivo B debe vivir en user')
      assert.deepStrictEqual(capturedCacheKeys, ['pfx_shared_session', 'pfx_shared_session'])
      console.log('✓ Test 3: Sub-agentes paralelos conservan MESSAGE 0 inmutable y prompt_cache_key compartido.')
    }

    // 4. Detección de runtime coding independiente y despacho Pipeline Dual en component_scheduler
    {
      // Caso 4A: Mismo baseUrl -> NO independiente -> scheduler secuencial
      const sameUrlCfg = saveLlmConfig({
        ...defaultLlmConfig,
        baseUrl: 'http://localhost:11434/v1',
        model: 'qwen3-architect',
        codingModel: {
          enabled: true,
          baseUrl: 'http://localhost:11434/v1',
          model: 'qwen2.5-coder',
          maxConcurrency: 2,
        },
      })
      assert.strictEqual(
        isIndependentCodingRuntimeConfigured(sameUrlCfg),
        false,
        'Mismo baseUrl no debe activar pipeline dual para evitar model swapping en un único servidor',
      )

      const baseSchedulerState = {
        phase1_5ScaffoldingCompleted: true,
        componentsGraph: {
          comp_a: {
            id: 'comp_a',
            name: 'Componente A',
            description: 'Base pendiente de implementar',
            dependsOn: [],
            status: 'READY' as const,
          },
          comp_b: {
            id: 'comp_b',
            name: 'Componente B',
            description: 'Depende de comp_a',
            dependsOn: ['comp_a'],
            status: 'BLOCKED' as const,
          },
        },
      } as unknown as SDLCStateType

      const step1Res = await node_component_scheduler(baseSchedulerState)
      assert.strictEqual(step1Res.parallelDesignComponentId, null)
      assert.strictEqual(step1Res.parallelBuildComponentId, null)
      assert.strictEqual(step1Res.activeComponentId, 'comp_a', 'Fase 2 unificada despacha comp_a (raíz) primero')
      assert.strictEqual(step1Res.currentPhase, '2_TECHNICAL_DESIGN_GATE')

      // Una vez comp_a está VERIFIED, despacha comp_b a Fase 2 Implementación
      const step2Res = await node_component_scheduler({
        phase1_5ScaffoldingCompleted: true,
        componentsGraph: {
          comp_a: {
            id: 'comp_a',
            name: 'Componente A',
            description: 'Implementado en Fase 2',
            dependsOn: [],
            status: 'VERIFIED' as const,
          },
          comp_b: {
            id: 'comp_b',
            name: 'Componente B',
            description: 'Desbloqueado por comp_a',
            dependsOn: ['comp_a'],
            status: 'BLOCKED' as const,
          },
        },
      } as unknown as SDLCStateType)
      assert.strictEqual(step2Res.activeComponentId, 'comp_b', 'Despacha comp_b a Fase 2 cuando comp_a ya está VERIFIED')
      assert.strictEqual(step2Res.currentPhase, '2_TECHNICAL_DESIGN_GATE')

      // Cuando ambos están VERIFIED -> pasa a Fase 3 global QA Tester & Builder
      const step3Res = await node_component_scheduler({
        phase1_5ScaffoldingCompleted: true,
        componentsGraph: {
          comp_a: { id: 'comp_a', name: 'Componente A', description: 'OK', dependsOn: [], status: 'VERIFIED' as const },
          comp_b: { id: 'comp_b', name: 'Componente B', description: 'OK', dependsOn: ['comp_a'], status: 'VERIFIED' as const },
        },
      } as unknown as SDLCStateType)
      assert.strictEqual(step3Res.currentPhase, '3_COMPONENT_CONSTRUCTION')
      assert.strictEqual(step3Res.activeSkill, 'QA_Tester_Builder')
      assert.strictEqual(step3Res.activeComponentId, null)

      const dualCfg = saveLlmConfig({
        ...defaultLlmConfig,
        baseUrl: 'http://primary.local:11434/v1',
        model: 'qwen3-architect',
        codingModel: {
          enabled: true,
          baseUrl: 'http://coder.local:1234/v1',
          model: 'qwen2.5-coder-32b',
          maxConcurrency: 2,
        },
      })
      assert.strictEqual(isIndependentCodingRuntimeConfigured(dualCfg), true)
      console.log('✓ Test 4: component_scheduler unificado (Fase 2 por componente -> Fase 3 QA global) verificado.')
    }

    console.log('✓ Todas las pruebas de KV Cache y Pipeline Dual pasaron exitosamente.')
  } finally {
    globalThis.fetch = originalFetch
    setWorkerLlmConfig({ ...defaultLlmConfig })
    resetProfileConcurrencyGates()
  }
}

runTests().catch((err) => {
  console.error('Error en pruebas de KV Cache y Pipeline Dual:', err)
  process.exit(1)
})
