import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type http from 'node:http'
import {
  DEFAULT_INSTRUCT_TEMPERATURE,
  DEFAULT_THINKING_TEMPERATURE,
  defaultLlmConfig,
  getLlmConfig,
  getRecommendedTemperatureForThinking,
  isCodingModelConfigured,
  isCodingOperation,
  resolveEffectiveLlmConfig,
  saveLlmConfig,
  setWorkerLlmConfig,
} from '../src/llm/llm-config'
import {
  getConcurrencyGateForProfile,
  resetProfileConcurrencyGates,
  streamChatCompletion,
} from '../src/llm/llm-client'
import { setLanguage, t } from '../src/i18n'
import {
  isStreamingProxyResponse,
  pipeProxyResponseWithCoalescing,
  STREAM_PROXY_FLUSH_INTERVAL_MS,
} from '../vite-stream-proxy-buffer'

console.log('--- Iniciando pruebas de Configuración de Modelo Dedicado de Programación y Pruebas Unitarias ---')

function createMockSseResponse(text: string): Response {
  const ssePayload = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
    'data: [DONE]\n\n',
  ].join('')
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
  // 1. Por defecto sin modelo de programación -> fallback completo al modelo principal
  {
    setWorkerLlmConfig({ ...defaultLlmConfig, maxConcurrency: 2, codingModel: undefined })
    resetProfileConcurrencyGates()

    assert.strictEqual(isCodingModelConfigured(), false, 'Sin codingModel, isCodingModelConfigured debe ser false')

    const primaryResolved = resolveEffectiveLlmConfig('primary')
    const codingFallback = resolveEffectiveLlmConfig('coding')

    assert.strictEqual(codingFallback.usesDedicatedCodingModel, false)
    assert.strictEqual(codingFallback.profile, 'primary')
    assert.strictEqual(codingFallback.baseUrl, primaryResolved.baseUrl)
    assert.strictEqual(codingFallback.model, primaryResolved.model)
    assert.strictEqual(codingFallback.maxConcurrency, primaryResolved.maxConcurrency)

    // Cuando no hay modelo dedicado, ambos perfiles comparten el mismo gate del modelo principal
    const gatePrimary = getConcurrencyGateForProfile('primary')
    const gateCoding = getConcurrencyGateForProfile('coding')
    assert.strictEqual(gatePrimary, gateCoding, 'Sin modelo dedicado, ambos perfiles deben usar el gate principal')
  }

  // 2. Clasificación de operaciones de programación (sub-agentes) vs roles del modelo principal (Fase 2, Fase 3 QA, Fase 4, Fase 5)
  {
    assert.strictEqual(isCodingOperation({ roleId: 'Component_Implementer' }), true)
    assert.strictEqual(isCodingOperation({ skill: 'skill_coder' }), true)

    assert.strictEqual(isCodingOperation({ roleId: 'QA_Tester_Builder', sdlcPhase: '3_COMPONENT_CONSTRUCTION' }), false)
    assert.strictEqual(isCodingOperation({ roleId: 'UnitTest_Engineer', sdlcPhase: '3_COMPONENT_CONSTRUCTION' }), false)
    assert.strictEqual(isCodingOperation({ roleId: 'GovernanceProject_Planner', sdlcPhase: '1_STRATEGY_AND_PLAN' }), false)
    assert.strictEqual(isCodingOperation({ roleId: 'ComponentTechnical_Designer', sdlcPhase: '2_TECHNICAL_DESIGN_GATE' }), false)
    assert.strictEqual(isCodingOperation({ roleId: 'E2EAutomation_Runner', sdlcPhase: '4_E2E_BUSINESS_AUDIT' }), false)
    assert.strictEqual(isCodingOperation({ roleId: 'RootCause_Analyzer', sdlcPhase: '5_STRATEGIC_RESILIENCE' }), false)
    assert.strictEqual(isCodingOperation({ skill: 'skill_architect' }), false)
  }

  // 3. Guardado con modelo dedicado habilitado y concurrencias independientes
  {
    const saved = saveLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen3-architect',
      maxConcurrency: 1,
      codingModel: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:1234/v1/',
        model: 'qwen2.5-coder-32b',
        maxConcurrency: 4,
        supportsVision: false,
      },
    })

    assert.strictEqual(isCodingModelConfigured(saved), true)
    assert.strictEqual(saved.maxConcurrency, 1)
    assert.strictEqual(saved.codingModel?.baseUrl, 'http://127.0.0.1:1234/v1')
    assert.strictEqual(saved.codingModel?.model, 'qwen2.5-coder-32b')
    assert.strictEqual(saved.codingModel?.maxConcurrency, 4)

    const primaryResolved = resolveEffectiveLlmConfig('primary')
    const codingResolved = resolveEffectiveLlmConfig('coding')

    assert.strictEqual(primaryResolved.model, 'qwen3-architect')
    assert.strictEqual(primaryResolved.baseUrl, 'http://localhost:11434/v1')
    assert.strictEqual(primaryResolved.maxConcurrency, 1)
    assert.strictEqual(primaryResolved.enableThinking, true)
    assert.strictEqual(primaryResolved.temperature, DEFAULT_THINKING_TEMPERATURE)
    assert.strictEqual(primaryResolved.usesDedicatedCodingModel, false)

    assert.strictEqual(codingResolved.model, 'qwen2.5-coder-32b')
    assert.strictEqual(codingResolved.baseUrl, 'http://127.0.0.1:1234/v1')
    assert.strictEqual(codingResolved.maxConcurrency, 4)
    assert.strictEqual(codingResolved.enableThinking, false, 'enableThinking debe ser false por defecto en modelo de programación')
    assert.strictEqual(codingResolved.temperature, DEFAULT_INSTRUCT_TEMPERATURE, 'La temperatura de coding debe alinearse a 0.2 cuando enableThinking es false')
    assert.strictEqual(codingResolved.usesDedicatedCodingModel, true)
  }

  // 4. Validación: habilitado sin modelo o con URL inválida debe lanzar error
  {
    assert.throws(
      () =>
        saveLlmConfig({
          ...defaultLlmConfig,
          codingModel: {
            enabled: true,
            baseUrl: 'http://127.0.0.1:1234/v1',
            model: '   ',
            maxConcurrency: 3,
          },
        }),
      /modelo LLM\/SLM para programación/i,
    )

    assert.throws(
      () =>
        saveLlmConfig({
          ...defaultLlmConfig,
          codingModel: {
            enabled: true,
            baseUrl: 'ftp://127.0.0.1:1234/v1',
            model: 'qwen2.5-coder',
            maxConcurrency: 3,
          },
        }),
      /HTTP o HTTPS/i,
    )

    // Clamping de maxConcurrency (1..6) y temperature (0..2) independientes por perfil
    const clamped = saveLlmConfig({
      ...defaultLlmConfig,
      maxConcurrency: 99,
      temperature: 5,
      codingModel: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:1234/v1',
        model: 'qwen2.5-coder',
        maxConcurrency: 0,
        temperature: -1,
      },
    })
    assert.strictEqual(clamped.maxConcurrency, 6)
    assert.strictEqual(clamped.temperature, 2)
    assert.strictEqual(clamped.codingModel?.maxConcurrency, 1)
    assert.strictEqual(clamped.codingModel?.temperature, 0)
  }

  // 5. Enrutamiento real en streamChatCompletion y gates HTTP independientes
  {
    saveLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://primary.local:11434/v1',
      model: 'primary-architect',
      temperature: 0.7,
      maxConcurrency: 1,
      codingModel: {
        enabled: true,
        baseUrl: 'http://coder.local:1234/v1',
        model: 'local-coder-slm',
        temperature: 0.15,
        maxConcurrency: 3,
      },
    })
    resetProfileConcurrencyGates()

    const primaryGate = getConcurrencyGateForProfile('primary')
    const codingGate = getConcurrencyGateForProfile('coding')
    assert.notStrictEqual(primaryGate, codingGate, 'Los gates de concurrencia deben ser independientes por configuración')
    assert.strictEqual(primaryGate.getLimit(), 1)
    assert.strictEqual(codingGate.getLimit(), 3)

    const recordedCalls: Array<{
      url: string
      model: string
      enableThinking?: boolean
      hasTemperature: boolean
      temperature?: number
      hasMaxTokens: boolean
      maxTokens?: number
    }> = []
    let activePrimary = 0
    let maxPrimary = 0
    let activeCoding = 0
    let maxCoding = 0

    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        model?: string
        temperature?: number
        max_tokens?: number
        chat_template_kwargs?: { enable_thinking?: boolean }
      }
      recordedCalls.push({
        url,
        model: body.model ?? '',
        enableThinking: body.chat_template_kwargs?.enable_thinking,
        hasTemperature: Object.prototype.hasOwnProperty.call(body, 'temperature'),
        temperature: body.temperature,
        hasMaxTokens: Object.prototype.hasOwnProperty.call(body, 'max_tokens'),
        maxTokens: body.max_tokens,
      })

      const isCoding = url.includes('coder.local')
      if (isCoding) {
        activeCoding += 1
        maxCoding = Math.max(maxCoding, activeCoding)
      } else {
        activePrimary += 1
        maxPrimary = Math.max(maxPrimary, activePrimary)
      }

      await new Promise((r) => setTimeout(r, 35))

      if (isCoding) {
        activeCoding -= 1
      } else {
        activePrimary -= 1
      }

      return createMockSseResponse(isCoding ? 'coding-ok' : 'primary-ok')
    }) as typeof fetch

    try {
      const [p1, p2, c1, c2, c3] = await Promise.all([
        streamChatCompletion({
          scopeId: 'primary_1',
          modelProfile: 'primary',
          messages: [{ role: 'user', content: 'Planifica arquitectura' }],
        }),
        streamChatCompletion({
          scopeId: 'primary_2',
          modelProfile: 'primary',
          messages: [{ role: 'user', content: 'Audita diseño' }],
        }),
        streamChatCompletion({
          scopeId: 'coding_1',
          modelProfile: 'coding',
          messages: [{ role: 'user', content: 'Implementa servicio' }],
        }),
        streamChatCompletion({
          scopeId: 'coding_2',
          modelProfile: 'coding',
          messages: [{ role: 'user', content: 'Escribe pruebas unitarias' }],
        }),
        streamChatCompletion({
          scopeId: 'coding_3',
          modelProfile: 'coding',
          messages: [{ role: 'user', content: 'Repara compilación' }],
        }),
      ])

      assert.strictEqual(p1.contentBuffer, 'primary-ok')
      assert.strictEqual(p2.contentBuffer, 'primary-ok')
      assert.strictEqual(c1.contentBuffer, 'coding-ok')
      assert.strictEqual(c2.contentBuffer, 'coding-ok')
      assert.strictEqual(c3.contentBuffer, 'coding-ok')

      assert.strictEqual(maxPrimary, 1, 'El modelo principal debe respetar maxConcurrency = 1')
      assert.strictEqual(maxCoding, 3, 'El modelo de programación debe alcanzar su propia maxConcurrency = 3 sin ser bloqueado por el principal')

      const primaryCalls = recordedCalls.filter((c) => c.url.includes('primary.local'))
      const codingCalls = recordedCalls.filter((c) => c.url.includes('coder.local'))
      assert.strictEqual(primaryCalls.length, 2)
      assert.strictEqual(codingCalls.length, 3)
      assert.ok(primaryCalls.every((c) => c.model === 'primary-architect'))
      assert.ok(primaryCalls.every((c) => c.enableThinking === true), 'El modelo principal debe enviar enable_thinking: true')
      assert.ok(primaryCalls.every((c) => c.temperature === 0.7), 'El modelo principal debe enviar su temperatura independiente (0.7)')
      assert.ok(primaryCalls.every((c) => c.maxTokens === -1), 'El modelo de razonamiento local debe enviar max_tokens: -1')
      assert.ok(codingCalls.every((c) => c.model === 'local-coder-slm'))
      assert.ok(codingCalls.every((c) => c.enableThinking === false), 'El modelo de programación debe enviar enable_thinking: false por defecto')
      assert.ok(codingCalls.every((c) => c.temperature === 0.15), 'El modelo de programación debe enviar su temperatura independiente (0.15)')
      assert.ok(codingCalls.every((c) => c.hasMaxTokens === false), 'El modelo dedicado de programación no debe enviar max_tokens')

      // Delegación al preset del runtime local (temperature: undefined -> omitir clave en el payload)
      saveLlmConfig({
        ...getLlmConfig(),
        temperature: undefined,
        codingModel: {
          ...getLlmConfig().codingModel!,
          enabled: true,
          temperature: undefined,
        },
      })
      recordedCalls.length = 0

      await Promise.all([
        streamChatCompletion({
          scopeId: 'primary_runtime_temp',
          modelProfile: 'primary',
          messages: [{ role: 'user', content: 'Usa preset del runtime' }],
        }),
        streamChatCompletion({
          scopeId: 'coding_runtime_temp',
          modelProfile: 'coding',
          messages: [{ role: 'user', content: 'Usa preset del runtime coding' }],
        }),
      ])
      assert.strictEqual(recordedCalls.length, 2)
      assert.ok(
        recordedCalls.every((c) => c.hasTemperature === false),
        'Cuando temperature es undefined, no debe enviarse en el payload para delegar al runtime local',
      )

      // Alineación automática por defecto con enableThinking cuando no se especifica temperature
      const alignedSaved = saveLlmConfig({
        baseUrl: 'http://primary.local:11434/v1',
        model: 'primary-instruct',
        maxTokens: defaultLlmConfig.maxTokens,
        maxTurns: defaultLlmConfig.maxTurns,
        maxTokenBudget: defaultLlmConfig.maxTokenBudget,
        maxDepth: defaultLlmConfig.maxDepth,
        maxConcurrency: 1,
        fsWriteMode: defaultLlmConfig.fsWriteMode,
        systemPrompt: defaultLlmConfig.systemPrompt,
        enableThinking: false,
        renderThinking: false,
        codingModel: {
          enabled: true,
          baseUrl: 'http://coder.local:1234/v1',
          model: 'thinking-coder',
          maxConcurrency: 2,
          enableThinking: true,
        },
      })
      assert.strictEqual(alignedSaved.temperature, getRecommendedTemperatureForThinking(false))
      assert.strictEqual(alignedSaved.codingModel?.temperature, getRecommendedTemperatureForThinking(true))

      const alignedPrimary = resolveEffectiveLlmConfig('primary', alignedSaved)
      const alignedCoding = resolveEffectiveLlmConfig('coding', alignedSaved)
      assert.strictEqual(alignedPrimary.enableThinking, false)
      assert.strictEqual(alignedPrimary.temperature, DEFAULT_INSTRUCT_TEMPERATURE)
      assert.strictEqual(alignedCoding.enableThinking, true)
      assert.strictEqual(alignedCoding.temperature, DEFAULT_THINKING_TEMPERATURE)

      // Restaurar primary-architect y deshabilitar modelo de programación -> fallback al modelo principal
      saveLlmConfig({
        ...defaultLlmConfig,
        baseUrl: 'http://primary.local:11434/v1',
        model: 'primary-architect',
        temperature: 0.7,
        maxConcurrency: 1,
        codingModel: {
          enabled: false,
          baseUrl: 'http://coder.local:1234/v1',
          model: 'local-coder-slm',
          temperature: 0.15,
          maxConcurrency: 3,
        },
      })
      recordedCalls.length = 0

      const fallbackRes = await streamChatCompletion({
        scopeId: 'coding_fallback',
        modelProfile: 'coding',
        messages: [{ role: 'user', content: 'Genera código con fallback al principal' }],
      })
      assert.strictEqual(fallbackRes.contentBuffer, 'primary-ok')
      assert.strictEqual(recordedCalls.length, 1)
      assert.ok(recordedCalls[0].url.includes('primary.local'))
      assert.strictEqual(recordedCalls[0].model, 'primary-architect')
      assert.strictEqual(recordedCalls[0].temperature, 0.7)
      assert.strictEqual(recordedCalls[0].maxTokens, -1)
    } finally {
      globalThis.fetch = originalFetch
    }
  }

  // 6. Claves i18n en español e inglés
  {
    setLanguage('es')
    const es = t()
    assert.ok(es.settings.enableThinkingLabel)
    assert.ok(es.settings.codingConnTitle)
    assert.ok(es.settings.codingEnabledLabel)
    assert.ok(es.settings.codingMaxConcurrencyLabel)
    assert.ok(es.settings.codingTempLabel)
    assert.ok(es.settings.tempAutoPlaceholder)
    assert.ok(es.settings.codingTestBtn)

    setLanguage('en')
    const en = t()
    assert.ok(en.settings.enableThinkingLabel)
    assert.ok(en.settings.codingConnTitle)
    assert.ok(en.settings.codingEnabledLabel)
    assert.ok(en.settings.codingMaxConcurrencyLabel)
    assert.ok(en.settings.codingEnableThinkingLabel)
    assert.ok(en.settings.codingTempLabel)
    assert.ok(en.settings.tempAutoPlaceholder)
    assert.ok(en.settings.codingTestBtn)
    setLanguage('es')
  }

  // 7. Acumulador de streaming del proxy de Vite (150 ms)
  {
    assert.strictEqual(STREAM_PROXY_FLUSH_INTERVAL_MS, 150)
    assert.strictEqual(isStreamingProxyResponse({ 'content-type': 'text/event-stream; charset=utf-8' }), true)
    assert.strictEqual(isStreamingProxyResponse({ 'content-type': 'application/json' }), false)

    const upstream = Object.assign(new PassThrough(), {
      statusCode: 200,
      headers: { 'content-type': 'text/event-stream' } as http.IncomingHttpHeaders,
    })

    const writtenBatches: string[] = []
    let ended = false
    const mockRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      writeHead(_status: number, _headers?: http.OutgoingHttpHeaders) {
        this.headersSent = true
        return this
      },
      write(chunk: Buffer | string) {
        writtenBatches.push(chunk.toString())
        return true
      },
      end() {
        this.writableEnded = true
        ended = true
        return this
      },
    }) as unknown as http.ServerResponse

    pipeProxyResponseWithCoalescing(upstream, mockRes, 150)

    // Emitir 4 chunks seguidos dentro de la primera ventana de 150 ms
    upstream.write('data: {"delta":"a"}\n\n')
    upstream.write('data: {"delta":"b"}\n\n')
    upstream.write('data: {"delta":"c"}\n\n')
    upstream.write('data: {"delta":"d"}\n\n')

    // A los 40 ms aún no debería haberse enviado ningún lote
    await new Promise((r) => setTimeout(r, 40))
    assert.strictEqual(writtenBatches.length, 0, 'Los chunks deben acumularse durante la ventana de 150 ms')

    // Pasados los 150 ms debe haberse enviado todo coalescido en un único lote
    await new Promise((r) => setTimeout(r, 150))
    assert.strictEqual(writtenBatches.length, 1, 'Los 4 chunks deben agruparse en un solo envío')
    assert.strictEqual(
      writtenBatches[0],
      'data: {"delta":"a"}\n\ndata: {"delta":"b"}\n\ndata: {"delta":"c"}\n\ndata: {"delta":"d"}\n\n',
    )

    // Un último chunk seguido inmediatamente de end() debe volcarse sin esperar 150 ms
    upstream.write('data: [DONE]\n\n')
    upstream.end()
    await new Promise((r) => setTimeout(r, 15))
    assert.strictEqual(ended, true)
    assert.strictEqual(writtenBatches.length, 2)
    assert.strictEqual(writtenBatches[1], 'data: [DONE]\n\n')
  }

  // 8. El modelo de programación NUNCA debe recibir bloques image_url
  {
    saveLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://primary.local:11434/v1',
      model: 'primary-vision',
      maxConcurrency: 1,
      codingModel: {
        enabled: true,
        baseUrl: 'http://coder.local:1234/v1',
        model: 'local-coder-text-only',
        maxConcurrency: 2,
      },
    })
    resetProfileConcurrencyGates()

    let sentMessages: Array<{ role: string; content: unknown }> = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: unknown }>
      }
      sentMessages = body.messages ?? []
      return createMockSseResponse('ok-no-images')
    }) as typeof fetch

    try {
      await streamChatCompletion({
        scopeId: 'coding_strip_images',
        modelProfile: 'coding',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Implementa el componente UI según el contrato.' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
            ],
          },
        ],
      })

      assert.strictEqual(sentMessages.length, 1)
      assert.strictEqual(
        typeof sentMessages[0].content,
        'string',
        'El contenido enviado al modelo de programación debe ser texto plano sin image_url',
      )
      assert.strictEqual(sentMessages[0].content, 'Implementa el componente UI según el contrato.')
    } finally {
      globalThis.fetch = originalFetch
    }
  }

  // 9. Persistencia de codingModel.maxTokens > 8192 (incluyendo valores no múltiplos de 512) en localStorage y resolución efectiva
  {
    const memStorage = new Map<string, string>()
    const originalLocalStorage = (globalThis as any).localStorage
    ;(globalThis as any).localStorage = {
      getItem: (k: string) => memStorage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memStorage.set(k, v)
      },
      removeItem: (k: string) => {
        memStorage.delete(k)
      },
    }
    try {
      const savedHigh = saveLlmConfig({
        ...defaultLlmConfig,
        baseUrl: 'http://primary.local:11434/v1',
        model: 'primary-architect',
        codingModel: {
          enabled: true,
          baseUrl: 'http://coder.local:1234/v1',
          model: 'qwen4-35b-a3b-balanced',
          maxConcurrency: 2,
          maxTokens: 16000,
          temperature: 0.1,
          enableThinking: false,
        },
      })
      assert.strictEqual(savedHigh.codingModel?.maxTokens, 16000, 'Debe guardar 16000 sin recortar a 8192 ni exigir múltiplos de 512')
      const rawStored = JSON.parse(memStorage.get('localloop-llm-config') || '{}')
      assert.strictEqual(rawStored.codingModel?.maxTokens, 16000, 'Debe persistirse codingModel.maxTokens=16000 en localStorage')
      const resolvedHigh = resolveEffectiveLlmConfig('coding')
      assert.strictEqual(resolvedHigh.maxTokens, 16000, 'resolveEffectiveLlmConfig(coding) debe devolver 16000')
    } finally {
      ;(globalThis as any).localStorage = originalLocalStorage
    }
  }

  console.log('✓ Todas las pruebas de Modelo Dedicado de Programación y Pruebas Unitarias pasaron exitosamente.')
}

runTests().catch((err) => {
  console.error('Error en pruebas de coding-model-config:', err)
  process.exit(1)
})
