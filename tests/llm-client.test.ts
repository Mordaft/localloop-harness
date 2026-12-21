import assert from 'node:assert/strict'
import {
  SlmConcurrencyGate,
  enforceInputTokenLimit,
  safeParseJsonObject,
  streamChatCompletion,
} from '../src/llm/llm-client'
import { defaultLlmConfig, setWorkerLlmConfig } from '../src/llm/llm-config'

console.log('--- Iniciando pruebas de Cliente LLM OpenAI-Compatible Streaming ---')

async function runTests() {
  // Test 1: safeParseJsonObject resilience
  {
    const parsed = safeParseJsonObject('Texto previo {"path":"README.md","line":10} texto posterior')
    assert.deepEqual(parsed, { path: 'README.md', line: 10 })
  }

  // Test 2: SSE streaming, <think> extraction & tool_calls delta assembly
  {
    const ssePayload = [
      'data: {"choices":[{"delta":{"content":"<think>Pensando en el archivo...</think>Voy a leer el archivo."}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"fs_read_file","arguments":"{\\"path\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"README.md\\"}"}}]}}]}\n\n',
      'data: [DONE]\n\n',
    ].join('')

    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload))
        controller.close()
      },
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })) as typeof fetch

    try {
      const thoughts: string[] = []
      const res = await streamChatCompletion({
        scopeId: 'test_sse',
        messages: [{ role: 'user', content: 'Lee README.md' }],
        onThinking: (t) => {
          thoughts.push(t)
        },
      })

      assert.equal(res.thoughtBuffer, 'Pensando en el archivo...')
      assert.equal(res.contentBuffer, 'Voy a leer el archivo.')
      assert.ok(thoughts.length > 0)
      assert.equal(res.toolCalls.length, 1)
      assert.equal(res.toolCalls[0].name, 'fs_read_file')
      assert.deepEqual(res.toolCalls[0].args, { path: 'README.md' })
    } finally {
      globalThis.fetch = originalFetch
    }
  }

  // Test 3: SlmConcurrencyGate acquire/release
  {
    const gate = new SlmConcurrencyGate(2)
    let active = 0
    let maxObserved = 0

    await Promise.all(
      [1, 2, 3, 4].map(async () => {
        const release = await gate.acquire()
        try {
          active += 1
          maxObserved = Math.max(maxObserved, active)
          await new Promise((r) => setTimeout(r, 15))
          active -= 1
        } finally {
          release()
        }
      }),
    )

    assert.ok(maxObserved <= 2, 'La concurrencia no debe superar 2')
  }

  // Test 4: Mid-stream SSE error over HTTP 200 (e.g. LM Studio unified KV overflow) must throw
  {
    const sseErrPayload = [
      'data: {"choices":[{"delta":{"content":"<<<FILE:a.ts>>>"}}]}\n\n',
      'data: {"error":{"code":500,"message":"Context size has been exceeded.","type":"server_error"}}\n\n',
      'data: [DONE]\n\n',
    ].join('')
    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(sseErrPayload))
        controller.close()
      },
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })) as typeof fetch
    try {
      await assert.rejects(
        () =>
          streamChatCompletion({
            scopeId: 'test_sse_midstream_err',
            messages: [{ role: 'user', content: 'Hola' }],
          }),
        /Context size has been exceeded/i,
        'Un error SSE en medio de HTTP 200 debe lanzar excepción con el mensaje real del motor',
      )
    } finally {
      globalThis.fetch = originalFetch
    }
  }

  // Test 5: Output tokens are NEVER capped in request payload; token limit applies strictly to input messages
  {
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://llm.local:11434/v1',
      model: 'local-model',
      maxTokens: 512,
    })

    const shortMsgs = [
      { role: 'system' as const, content: 'Eres un asistente.' },
      { role: 'user' as const, content: 'Hola mundo' },
    ]
    const untouched = enforceInputTokenLimit(shortMsgs, 512)
    assert.equal(untouched.trimmed, false, 'Un prompt por debajo del límite de entrada no debe recortarse')

    const hugeUserContent = 'A'.repeat(6000)
    const trimmed = enforceInputTokenLimit(
      [
        { role: 'system' as const, content: 'Reglas del sistema.' },
        { role: 'user' as const, content: hugeUserContent },
      ],
      512,
    )
    assert.equal(trimmed.trimmed, true, 'Un prompt que supera el límite de entrada debe recortarse')
    assert.ok(
      trimmed.finalEstimatedTokens <= 550,
      `El prompt recortado debe ajustarse al límite de entrada (obtenido: ${trimmed.finalEstimatedTokens})`,
    )

    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode('data: {"choices":[{"delta":{"content":"respuesta completa"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
        )
        controller.close()
      },
    })
    let capturedBody: Record<string, unknown> = {}
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }) as typeof fetch

    try {
      await streamChatCompletion({
        scopeId: 'test_input_only_limit',
        messages: [
          { role: 'system', content: 'Reglas del sistema.' },
          { role: 'user', content: hugeUserContent },
        ],
      })
      assert.equal(
        capturedBody.max_tokens,
        -1,
        'El modelo principal/razonamiento local debe enviar max_tokens: -1 para usar el tamaño máximo de salida soportado',
      )
      assert.equal('max_completion_tokens' in capturedBody, false, 'No se debe enviar max_completion_tokens al LLM')
      const sentMsgs = capturedBody.messages as Array<{ role: string; content: string }>
      assert.ok(sentMsgs[1].content.length < hugeUserContent.length, 'La entrada debe haberse acotado al límite configurado')
    } finally {
      globalThis.fetch = originalFetch
      setWorkerLlmConfig({ ...defaultLlmConfig })
    }
  }

  // Test 6: enforceInputTokenLimit accounts for tools schema tokens + HTTP 400 context-overflow automatic retry
  {
    setWorkerLlmConfig({
      ...defaultLlmConfig,
      baseUrl: 'http://llm.local:11434/v1',
      model: 'local-model',
      maxTokens: 2048,
    })

    const largeTools = [
      {
        type: 'function' as const,
        function: {
          name: 'patch_component_spec',
          description: 'Actualiza el contrato JSON de un componente.',
          parameters: {
            type: 'object',
            properties: Object.fromEntries(
              Array.from({ length: 30 }, (_, i) => [
                `field_${i}`,
                { type: 'string', description: 'Descripción detallada del campo del esquema JSON.' },
              ]),
            ),
          },
        },
      },
    ]

    const denseJsonPayload = JSON.stringify(
      Array.from({ length: 40 }, (_, i) => ({
        id: `comp-${i}`,
        path: `src/comp-${i}.ts`,
        exports: [{ name: `Service${i}`, kind: 'class', signature: `class Service${i} {}` }],
      })),
      null,
      2,
    )

    const boundedWithTools = enforceInputTokenLimit(
      [
        { role: 'system', content: 'Eres un coordinador técnico.' },
        { role: 'user', content: denseJsonPayload },
      ],
      1200,
      { tools: largeTools },
    )
    assert.equal(boundedWithTools.trimmed, true, 'Debe recortar el prompt cuando mensajes + tools superan maxInputTokens')
    assert.ok(
      boundedWithTools.finalEstimatedTokens <= 1300,
      `El presupuesto combinado mensajes+tools debe ajustarse al límite (obtenido: ${boundedWithTools.finalEstimatedTokens})`,
    )

    // Simular HTTP 400 exceed_context_size_error en el primer intento y 200 en el reintento compactado
    let attemptCount = 0
    const sentPromptLens: number[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      attemptCount++
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages: Array<{ content: string }> }
      sentPromptLens.push(body.messages.reduce((acc, m) => acc + String(m.content || '').length, 0))
      if (attemptCount === 1) {
        return new Response(
          JSON.stringify({
            error: {
              code: 400,
              message: 'request (4096 tokens) exceeds the available context size (1024 tokens)',
              type: 'exceed_context_size_error',
              n_ctx: 1024,
            },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        )
      }
      const encoder = new TextEncoder()
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"content":"reintento exitoso"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
          )
          controller.close()
        },
      })
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch

    try {
      const res = await streamChatCompletion({
        scopeId: 'test_400_context_retry',
        messages: [
          { role: 'system', content: 'Eres un coordinador técnico.' },
          { role: 'user', content: denseJsonPayload },
        ],
        tools: largeTools,
      })
      assert.equal(attemptCount, 2, 'Debe reintentar automáticamente tras HTTP 400 por exceso de contexto')
      assert.ok(
        sentPromptLens[1] < sentPromptLens[0],
        `El reintento debe enviar un prompt más compacto (${sentPromptLens[1]} < ${sentPromptLens[0]})`,
      )
      assert.equal(res.contentBuffer, 'reintento exitoso')
    } finally {
      globalThis.fetch = originalFetch
      setWorkerLlmConfig({ ...defaultLlmConfig })
    }
  }

  // Test 7: Regresión "No user query found in messages" (HTTP 400 en iter_2 con tool_calls)
  // enforceInputTokenLimit NUNCA debe eliminar el mensaje user inicial ni dejar mensajes tool huérfanos
  {
    const iter2Messages = [
      { role: 'system' as const, content: 'Reglas del sistema.' },
      { role: 'user' as const, content: 'Coordina los 13 contratos:\n' + 'X'.repeat(8000) },
      {
        role: 'assistant' as const,
        content: '',
        tool_calls: [
          { id: 'call_1', type: 'function' as const, function: { name: 'fs_list_dir', arguments: '{"path":"."}' } },
          { id: 'call_2', type: 'function' as const, function: { name: 'fs_read_file', arguments: '{"path":"package.json"}' } },
        ],
      },
      { role: 'tool' as const, tool_call_id: 'call_1', name: 'fs_list_dir', content: '{"files":["a.json","b.json"]}' },
      { role: 'tool' as const, tool_call_id: 'call_2', name: 'fs_read_file', content: '{"name":"app","version":"1.0.0"}' },
    ]

    const trimmedIter2 = enforceInputTokenLimit(iter2Messages, 600)
    assert.equal(trimmedIter2.trimmed, true)
    assert.deepEqual(
      trimmedIter2.messages.map((m) => m.role),
      ['system', 'user', 'assistant', 'tool', 'tool'],
      'En iter_2 con un único turno de tools, debe conservar system, user y el bloque completo assistant+tools',
    )
    assert.ok(
      String(trimmedIter2.messages[1].content).length >= 128,
      'El mensaje user no debe quedar vacío tras el recorte',
    )

    // Con múltiples turnos de tools (iter_3), descarta el bloque assistant+tool más antiguo de forma atómica
    const iter3Messages = [
      { role: 'system' as const, content: 'Reglas del sistema.' },
      { role: 'user' as const, content: 'Audita los contratos.' },
      {
        role: 'assistant' as const,
        content: '',
        tool_calls: [{ id: 'c1', type: 'function' as const, function: { name: 'fs_read_file', arguments: '{"path":"old.json"}' } }],
      },
      { role: 'tool' as const, tool_call_id: 'c1', name: 'fs_read_file', content: 'Y'.repeat(5000) },
      {
        role: 'assistant' as const,
        content: '',
        tool_calls: [{ id: 'c2', type: 'function' as const, function: { name: 'fs_read_file', arguments: '{"path":"new.json"}' } }],
      },
      { role: 'tool' as const, tool_call_id: 'c2', name: 'fs_read_file', content: '{"ok":true}' },
    ]

    const trimmedIter3 = enforceInputTokenLimit(iter3Messages, 350)
    assert.equal(trimmedIter3.trimmed, true)
    assert.deepEqual(
      trimmedIter3.messages.map((m) => m.role),
      ['system', 'user', 'assistant', 'tool'],
      'Debe descartar assistant1+tool1 como unidad atómica sin huérfanos y conservar user',
    )
    assert.equal(trimmedIter3.messages[3].tool_call_id, 'c2')
  }

  // Test 8: Política de acumulación en memoria durante streaming SSE (stream: true):
  // Los chunks intermedios de reasoning_content y content solo se acumulan en memoria y
  // nunca disparan callbacks por token; onThinking / onContentDelta solo se invocan al finalizar el stream.
  {
    const encoder = new TextEncoder()
    let streamClosed = false
    let capturedRequestBody: Record<string, unknown> | null = null
    const thinkingEvents: Array<{ thought: string; afterClose: boolean }> = []
    const contentEvents: Array<{ content: string; delta: string; afterClose: boolean }> = []

    const multiChunkStream = new ReadableStream({
      async start(controller) {
        const sseLines = [
          'data: {"choices":[{"delta":{"reasoning_content":"Paso 1. "}}]}\n\n',
          'data: {"choices":[{"delta":{"reasoning_content":"Paso 2."}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"Hola "}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"mundo "}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"cloud!"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n',
        ]
        for (const chunk of sseLines) {
          controller.enqueue(encoder.encode(chunk))
          await new Promise((r) => setTimeout(r, 5))
        }
        streamClosed = true
        controller.close()
      },
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body === 'string') {
        capturedRequestBody = JSON.parse(init.body) as Record<string, unknown>
      }
      return new Response(multiChunkStream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }) as typeof fetch

    try {
      const res = await streamChatCompletion({
        scopeId: 'test_memory_only_stream',
        messages: [{ role: 'user', content: 'Saluda en streaming' }],
        onThinking: (thought) => {
          thinkingEvents.push({ thought, afterClose: streamClosed })
        },
        onContentDelta: (content, delta) => {
          contentEvents.push({ content, delta, afterClose: streamClosed })
        },
      })

      assert.equal(capturedRequestBody?.stream, true, 'Debe mantener stream: true en la petición HTTP')
      assert.equal(res.thoughtBuffer, 'Paso 1. Paso 2.')
      assert.equal(res.contentBuffer, 'Hola mundo cloud!')
      assert.equal(
        thinkingEvents.length,
        1,
        'onThinking solo debe invocarse UNA vez al concluir el stream (nunca por cada token intermedio)',
      )
      assert.equal(thinkingEvents[0].afterClose, true, 'onThinking debe ejecutarse solo tras cerrarse el stream')
      assert.equal(thinkingEvents[0].thought, 'Paso 1. Paso 2.')
      assert.equal(
        contentEvents.length,
        1,
        'onContentDelta solo debe invocarse UNA vez al concluir el stream (nunca por cada token intermedio)',
      )
      assert.equal(contentEvents[0].afterClose, true, 'onContentDelta debe ejecutarse solo tras cerrarse el stream')
      assert.equal(contentEvents[0].content, 'Hola mundo cloud!')
    } finally {
      globalThis.fetch = originalFetch
    }
  }

  console.log('✓ Todas las pruebas de Cliente LLM pasaron exitosamente.')
}

void runTests()
