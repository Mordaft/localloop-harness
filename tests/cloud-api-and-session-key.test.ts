import assert from 'node:assert/strict'
import {
  clearSessionPrimaryApiKey,
  defaultLlmConfig,
  getLlmConfig,
  getSessionPrimaryApiKey,
  hasSessionPrimaryApiKey,
  isCloudLlmUrl,
  isLocalOrPrivateHostname,
  resetInMemoryLlmSessionState,
  resolveEffectiveLlmConfig,
  saveLlmConfig,
  setWorkerLlmConfig,
  testLlmConnection,
  validateLlmBaseUrl,
} from '../src/llm/llm-config'
import { resetProfileConcurrencyGates, streamChatCompletion } from '../src/llm/llm-client'
import { clearDiagnostics, getTraceEntries } from '../src/diagnostics'
import { setLanguage, t } from '../src/i18n'

console.log('--- Iniciando pruebas de APIs Cloud HTTPS y API Key en Memoria de Sesión ---')

function createMockSseResponse(text: string): Response {
  const ssePayload = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\n`,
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
  const originalLocalStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage
  const originalFetch = globalThis.fetch
  const memStorage = new Map<string, string>()

  ;(globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return memStorage.size
    },
    clear: () => memStorage.clear(),
    getItem: (key: string) => memStorage.get(key) ?? null,
    key: (index: number) => Array.from(memStorage.keys())[index] ?? null,
    removeItem: (key: string) => {
      memStorage.delete(key)
    },
    setItem: (key: string, value: string) => {
      memStorage.set(key, value)
    },
  }

  try {
    // 1. Detección de host local/LAN vs internet y validación HTTPS obligatoria para cloud
    {
      assert.strictEqual(isLocalOrPrivateHostname('localhost'), true)
      assert.strictEqual(isLocalOrPrivateHostname('127.0.0.1'), true)
      assert.strictEqual(isLocalOrPrivateHostname('192.168.1.33'), true)
      assert.strictEqual(isLocalOrPrivateHostname('10.0.0.5'), true)
      assert.strictEqual(isLocalOrPrivateHostname('172.16.4.2'), true)
      assert.strictEqual(isLocalOrPrivateHostname('primary.local'), true)
      assert.strictEqual(isLocalOrPrivateHostname('api.openai.com'), false)
      assert.strictEqual(isLocalOrPrivateHostname('openrouter.ai'), false)
      assert.strictEqual(isLocalOrPrivateHostname('generativelanguage.googleapis.com'), false)

      assert.strictEqual(isCloudLlmUrl('https://api.openai.com/v1'), true)
      assert.strictEqual(isCloudLlmUrl('https://openrouter.ai/api/v1'), true)
      assert.strictEqual(isCloudLlmUrl('https://generativelanguage.googleapis.com/v1beta/openai'), true)
      assert.strictEqual(isCloudLlmUrl('http://localhost:11434/v1'), false)
      assert.strictEqual(isCloudLlmUrl('https://localhost:8443/v1'), false)
      assert.strictEqual(isCloudLlmUrl('http://192.168.1.33:8731/v1'), false)

      assert.strictEqual(validateLlmBaseUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1')
      assert.strictEqual(validateLlmBaseUrl('http://localhost:11434/v1/'), 'http://localhost:11434/v1')
      assert.strictEqual(validateLlmBaseUrl('http://192.168.1.33:8731/v1/'), 'http://192.168.1.33:8731/v1')

      // Rechazar direcciones de internet por HTTP sin cifrar
      assert.throws(
        () => validateLlmBaseUrl('http://api.openai.com/v1'),
        /HTTPS/i,
        'Debe exigir protocolo HTTPS para direcciones de internet / APIs cloud',
      )
      assert.throws(
        () =>
          saveLlmConfig({
            ...defaultLlmConfig,
            baseUrl: 'http://api.openai.com/v1',
            model: 'gpt-4.1',
          }),
        /HTTPS/i,
      )
    }

    // 2. API Key en memoria: NUNCA se persiste en localStorage y desaparece tras recarga/nuevo acceso
    {
      memStorage.clear()
      resetInMemoryLlmSessionState()

      const secretKey = 'sk-test-super-secret-cloud-key-987654'
      const saved = saveLlmConfig({
        ...defaultLlmConfig,
        baseUrl: 'https://api.openai.com/v1/',
        model: 'gpt-4.1',
        useApiKey: true,
        apiKey: `  ${secretKey}  `,
      })

      assert.strictEqual(saved.baseUrl, 'https://api.openai.com/v1')
      assert.strictEqual(saved.useApiKey, true)
      assert.strictEqual(saved.apiKey, secretKey)
      assert.strictEqual(hasSessionPrimaryApiKey(), true)
      assert.strictEqual(getSessionPrimaryApiKey(), secretKey)

      const rawStored = memStorage.get('localloop-llm-config') ?? ''
      assert.ok(rawStored.length > 0, 'La configuración no confidencial debe guardarse en localStorage')
      assert.strictEqual(
        rawStored.includes(secretKey),
        false,
        'La API Key NUNCA debe aparecer en localStorage',
      )
      const parsedStored = JSON.parse(rawStored) as Record<string, unknown>
      assert.strictEqual('apiKey' in parsedStored, false, 'La propiedad apiKey no debe persistirse en localStorage')
      assert.strictEqual(parsedStored.useApiKey, true, 'El indicador booleano useApiKey sí debe persistirse')
      assert.strictEqual(parsedStored.baseUrl, 'https://api.openai.com/v1')

      // Simular nuevo acceso / recarga de página: la memoria RAM se vacía
      resetInMemoryLlmSessionState()
      assert.strictEqual(hasSessionPrimaryApiKey(), false)
      assert.strictEqual(getSessionPrimaryApiKey(), undefined)

      const reloaded = getLlmConfig()
      assert.strictEqual(reloaded.baseUrl, 'https://api.openai.com/v1')
      assert.strictEqual(reloaded.model, 'gpt-4.1')
      assert.strictEqual(reloaded.useApiKey, true)
      assert.strictEqual(
        reloaded.apiKey,
        undefined,
        'Al volver a acceder, la API Key debe estar vacía hasta que el usuario la introduzca de nuevo',
      )

      // Incluso si localStorage es manipulado manualmente añadiendo apiKey, getLlmConfig debe ignorarla
      memStorage.set(
        'localloop-llm-config',
        JSON.stringify({ ...parsedStored, apiKey: 'sk-tampered-persisted-key' }),
      )
      const afterTamper = getLlmConfig()
      assert.strictEqual(
        afterTamper.apiKey,
        undefined,
        'getLlmConfig nunca debe cargar apiKey desde localStorage',
      )
    }

    // 3. Activar useApiKey sin clave en saveLlmConfig debe rechazar; desactivar useApiKey limpia la memoria
    {
      assert.throws(
        () =>
          saveLlmConfig({
            ...defaultLlmConfig,
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4.1',
            useApiKey: true,
            apiKey: '   ',
          }),
        /API Key/i,
      )

      saveLlmConfig({
        ...defaultLlmConfig,
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1',
        useApiKey: true,
        apiKey: 'sk-temporary-session-key',
      })
      assert.strictEqual(hasSessionPrimaryApiKey(), true)

      const disabled = saveLlmConfig({
        ...defaultLlmConfig,
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1',
        useApiKey: false,
      })
      assert.strictEqual(disabled.useApiKey, false)
      assert.strictEqual(disabled.apiKey, undefined)
      assert.strictEqual(hasSessionPrimaryApiKey(), false)
    }

    // 4. streamChatCompletion en API Cloud HTTPS: envía Bearer, omite campos locales no estándar,
    //    nunca filtra la clave en trazas y nunca la envía al codingModel dedicado
    {
      clearDiagnostics()
      const cloudSecret = 'sk-cloud-live-session-secret-xyz'
      saveLlmConfig({
        ...defaultLlmConfig,
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1',
        useApiKey: true,
        apiKey: cloudSecret,
        codingModel: {
          enabled: true,
          baseUrl: 'http://coder.local:1234/v1',
          model: 'qwen2.5-coder',
          maxConcurrency: 2,
        },
      })
      resetProfileConcurrencyGates()

      const primaryResolved = resolveEffectiveLlmConfig('primary')
      const codingResolved = resolveEffectiveLlmConfig('coding')
      assert.strictEqual(primaryResolved.isCloudApi, true)
      assert.strictEqual(primaryResolved.useApiKey, true)
      assert.strictEqual(primaryResolved.apiKey, cloudSecret)
      assert.strictEqual(codingResolved.usesDedicatedCodingModel, true)
      assert.strictEqual(codingResolved.useApiKey, false)
      assert.strictEqual(
        codingResolved.apiKey,
        undefined,
        'La API Key del modelo principal NUNCA debe propagarse a un codingModel dedicado',
      )

      const capturedRequests: Array<{
        url: string
        headers: Record<string, string>
        body: Record<string, unknown>
      }> = []

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const rawHeaders = new Headers(init?.headers)
        const headers: Record<string, string> = {}
        rawHeaders.forEach((v, k) => {
          headers[k.toLowerCase()] = v
        })
        capturedRequests.push({
          url: String(input),
          headers,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        })
        return createMockSseResponse('cloud-ok')
      }) as typeof fetch

      const cloudRes = await streamChatCompletion({
        scopeId: 'cloud_primary_call',
        modelProfile: 'primary',
        promptCacheKey: 'pfx_cloud_1',
        messages: [{ role: 'user', content: 'Diseña arquitectura' }],
      })
      assert.strictEqual(cloudRes.contentBuffer, 'cloud-ok')

      const codingRes = await streamChatCompletion({
        scopeId: 'local_coding_call',
        modelProfile: 'coding',
        messages: [{ role: 'user', content: 'Implementa función' }],
      })
      assert.strictEqual(codingRes.contentBuffer, 'cloud-ok')

      assert.strictEqual(capturedRequests.length, 2)
      const [cloudReq, codingReq] = capturedRequests

      assert.strictEqual(cloudReq.url, 'https://api.openai.com/v1/chat/completions')
      assert.strictEqual(cloudReq.headers['authorization'], `Bearer ${cloudSecret}`)
      assert.strictEqual(
        'cache_prompt' in cloudReq.body,
        false,
        'Las APIs cloud HTTPS no deben recibir cache_prompt (extensión llama.cpp)',
      )
      assert.strictEqual(
        'chat_template_kwargs' in cloudReq.body,
        false,
        'Las APIs cloud HTTPS no deben recibir chat_template_kwargs (extensión vLLM/llama.cpp)',
      )
      assert.strictEqual(
        'prompt_cache_key' in cloudReq.body,
        false,
        'Las APIs cloud HTTPS no deben recibir prompt_cache_key no estándar',
      )
      assert.strictEqual(
        'max_tokens' in cloudReq.body,
        false,
        'Las APIs cloud HTTPS no deben recibir max_tokens: -1 (extensión local no estándar)',
      )

      assert.strictEqual(codingReq.url, 'http://coder.local:1234/v1/chat/completions')
      assert.strictEqual(
        'max_tokens' in codingReq.body,
        false,
        'El modelo dedicado de programación no debe enviar max_tokens',
      )
      assert.strictEqual(
        codingReq.headers['authorization'],
        undefined,
        'El modelo dedicado local NO debe recibir el header Authorization del modelo principal',
      )

      const tracesJson = JSON.stringify(getTraceEntries())
      assert.strictEqual(
        tracesJson.includes(cloudSecret),
        false,
        'Las trazas de diagnóstico NUNCA deben contener la API Key',
      )
    }

    // 5. Si useApiKey está activo pero la clave ya no está en memoria (tras recarga), streamChatCompletion falla rápido
    {
      resetInMemoryLlmSessionState()
      let fetchCalled = false
      globalThis.fetch = (async () => {
        fetchCalled = true
        return createMockSseResponse('should-not-run')
      }) as typeof fetch

      await assert.rejects(
        () =>
          streamChatCompletion({
            scopeId: 'missing_session_key',
            modelProfile: 'primary',
            messages: [{ role: 'user', content: 'Hola' }],
          }),
        /API Key/i,
      )
      assert.strictEqual(fetchCalled, false, 'No debe enviar peticiones sin API Key cuando useApiKey está habilitado')
    }

    // 6. testLlmConnection: envía Authorization Bearer cuando se habilita API Key y rechaza HTTP público
    {
      let capturedAuthHeader: string | null = null
      let capturedUrl = ''
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedAuthHeader = new Headers(init?.headers).get('authorization')
        return new Response(JSON.stringify({ data: [{ id: 'gpt-4.1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }) as typeof fetch

      const res = await testLlmConnection({
        baseUrl: 'https://api.openai.com/v1/',
        useApiKey: true,
        apiKey: 'sk-test-models-key',
      })
      assert.strictEqual(capturedUrl, 'https://api.openai.com/v1/models')
      assert.strictEqual(capturedAuthHeader, 'Bearer sk-test-models-key')
      assert.deepEqual(res.data, [{ id: 'gpt-4.1' }])

      await assert.rejects(
        () => testLlmConnection({ baseUrl: 'http://api.openai.com/v1', useApiKey: true, apiKey: 'sk-x' }),
        /HTTPS/i,
      )
      await assert.rejects(
        () => testLlmConnection({ baseUrl: 'https://api.openai.com/v1', useApiKey: true, apiKey: '' }),
        /API Key/i,
      )
    }

    // 7. Claves i18n en ES y EN para soporte cloud HTTPS y API Key
    {
      for (const lang of ['es', 'en'] as const) {
        setLanguage(lang)
        const dict = t()
        assert.ok(dict.settings.runtimeUrlPlaceholder)
        assert.ok(dict.settings.endpointBadgeCloud)
        assert.ok(dict.settings.endpointBadgeLocal)
        assert.ok(dict.settings.useApiKeyLabel)
        assert.ok(dict.settings.apiKeyLabel)
        assert.ok(dict.settings.apiKeyHint)
        assert.ok(dict.settings.apiKeyShowLabel)
        assert.ok(dict.settings.apiKeyHideLabel)
        assert.ok(dict.settings.apiKeyRevealWarning)
        assert.ok(dict.settings.apiKeyBannerTitle)
      }
      setLanguage('es')
    }

    console.log('✓ Todas las pruebas de APIs Cloud HTTPS y API Key en Memoria de Sesión pasaron exitosamente.')
  } finally {
    clearSessionPrimaryApiKey()
    setWorkerLlmConfig({ ...defaultLlmConfig })
    globalThis.fetch = originalFetch
    ;(globalThis as unknown as { localStorage?: Storage }).localStorage = originalLocalStorage
  }
}

runTests().catch((err) => {
  console.error('Error en pruebas de cloud-api-and-session-key:', err)
  process.exit(1)
})
