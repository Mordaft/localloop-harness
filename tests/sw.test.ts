import assert from 'node:assert/strict'
import sw from '../public/sw.js'

const { isStaticRequest, CACHE_NAME, APP_SHELL } = sw

console.log('--- Iniciando pruebas de Service Worker y Caché Estática (LocalLoop) ---')

assert.ok(CACHE_NAME.startsWith('localloop-'))
assert.ok(Array.isArray(APP_SHELL) && APP_SHELL.length >= 4)

// 1. App Shell y bundles de Vite deben cachearse (incluyendo CDN de Mermaid)
for (const url of [
  'http://localhost:5173/',
  'http://localhost:5173/index.html',
  'http://localhost:5173/manifest.webmanifest',
  'http://localhost:5173/favicon.svg',
  'http://localhost:5173/assets/index-abc123.js',
  'http://localhost:5173/assets/style-abc123.css',
  'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs',
]) {
  assert.equal(
    isStaticRequest({ method: 'GET', url, headers: new Headers() }),
    true,
    `El recurso estático ${url} debe ser cacheable`,
  )
}

// 2. Endpoints de inferencia LLM (locales y cloud HTTPS) y servidores MCP NUNCA deben cachearse
for (const url of [
  'http://127.0.0.1:1234/v1/models',
  'http://127.0.0.1:1234/v1/chat/completions',
  'http://localhost:11434/api/chat',
  'http://localhost:3001/mcp/sse',
  'https://api.openai.com/v1/models',
  'https://openrouter.ai/api/v1/models',
  'https://generativelanguage.googleapis.com/v1beta/openai/models',
  'https://api.groq.com/openai/v1/chat/completions',
]) {
  assert.equal(
    isStaticRequest({ method: 'GET', url, headers: new Headers() }),
    false,
    `La petición dinámica ${url} NO debe cachearse`,
  )
}

// 3. Cualquier petición con cabecera Authorization NUNCA debe cachearse
assert.equal(
  isStaticRequest({
    method: 'GET',
    url: 'https://custom-llm.example.com/custom/endpoint',
    headers: new Headers({ Authorization: 'Bearer sk-secret' }),
  }),
  false,
  'Las peticiones autenticadas con Authorization NO deben cachearse',
)

console.log('✓ Todas las pruebas de Service Worker pasaron exitosamente.')
