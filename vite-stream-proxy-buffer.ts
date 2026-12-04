import type http from 'node:http'

export const STREAM_PROXY_FLUSH_INTERVAL_MS = 150

export function isStreamingProxyResponse(headers: http.IncomingHttpHeaders): boolean {
  const rawContentType = headers['content-type']
  const contentType = Array.isArray(rawContentType)
    ? rawContentType.join(' ').toLowerCase()
    : String(rawContentType ?? '').toLowerCase()
  return (
    contentType.includes('text/event-stream') ||
    contentType.includes('application/x-ndjson') ||
    contentType.includes('application/stream+json')
  )
}

/**
 * Acumula chunks de respuestas en streaming (SSE/NDJSON) y los envía en lotes
 * cada `flushIntervalMs` (150 ms por defecto) para aliviar la congestión de red.
 * Las respuestas no-streaming se reenvían de inmediato sin retardo.
 */
export function pipeProxyResponseWithCoalescing(
  proxyRes: NodeJS.ReadableStream & {
    statusCode?: number
    headers: http.IncomingHttpHeaders
    destroy?: () => void
  },
  res: http.ServerResponse,
  flushIntervalMs = STREAM_PROXY_FLUSH_INTERVAL_MS,
): void {
  if (!res.headersSent) {
    res.writeHead(proxyRes.statusCode || 200, proxyRes.headers)
  }

  if (!isStreamingProxyResponse(proxyRes.headers) || flushIntervalMs <= 0) {
    proxyRes.pipe(res)
    return
  }

  let pendingChunks: Buffer[] = []
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  let upstreamEnded = false

  const clearTimer = () => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer)
      flushTimer = undefined
    }
  }

  const flush = () => {
    clearTimer()
    if (pendingChunks.length === 0 || res.writableEnded || res.destroyed) {
      pendingChunks = []
      return
    }
    const batch = pendingChunks.length === 1 ? pendingChunks[0] : Buffer.concat(pendingChunks)
    pendingChunks = []
    res.write(batch)
    const flushable = res as http.ServerResponse & { flush?: () => void }
    flushable.flush?.()
  }

  proxyRes.on('data', (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    if (buf.length === 0) return
    pendingChunks.push(buf)
    if (flushTimer === undefined) {
      flushTimer = setTimeout(flush, flushIntervalMs)
    }
  })

  proxyRes.on('end', () => {
    upstreamEnded = true
    flush()
    if (!res.writableEnded) {
      res.end()
    }
  })

  proxyRes.on('error', () => {
    clearTimer()
    flush()
    if (!res.writableEnded) {
      res.end()
    }
  })

  res.on('close', () => {
    clearTimer()
    pendingChunks = []
    if (!upstreamEnded) {
      proxyRes.destroy?.()
    }
  })
}
