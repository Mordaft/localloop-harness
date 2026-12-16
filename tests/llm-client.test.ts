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
      assert.equal('max_tokens' in capturedBody, false, 'No se debe enviar max_tokens al LLM')
      assert.equal('max_completion_tokens' in capturedBody, false, 'No se debe enviar max_completion_tokens al LLM')
      const sentMsgs = capturedBody.messages as Array<{ role: string; content: string }>
      assert.ok(sentMsgs[1].content.length < hugeUserContent.length, 'La entrada debe haberse acotado al límite configurado')
    } finally {
      globalThis.fetch = originalFetch
      setWorkerLlmConfig({ ...defaultLlmConfig })
    }
  }

  console.log('✓ Todas las pruebas de Cliente LLM pasaron exitosamente.')
}

void runTests()
