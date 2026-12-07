import assert from 'node:assert/strict'
import {
  analyzeAndAssignMcpCapabilities,
  clearMcpCapabilityCache,
  closeAllTetherSessions,
  closeTetherSession,
  ensureTetherSession,
  executeCliViaMcp,
  getTrackedTetherSessions,
  isTetherMaxSessionsError,
  isTetherSessionUnusableSignal,
  listTetherSessions,
  MAX_TRACKED_TETHER_SESSIONS_PER_ORIGIN,
  type McpToolDefinition,
} from '../src/mcp/mcp-client'

interface MockRemoteSession {
  session_id: string
  shell: string
  state: string
  workspace: string
}

async function runTetherSessionLifecycleTests(): Promise<void> {
  console.log('--- Iniciando pruebas de Control Estricto del Ciclo de Vida de Sesiones Tether ---')

  // 0. Verificar helpers de detección de límite máximo y sesiones degradadas
  assert.equal(isTetherMaxSessionsError('Error: maximum number of open sessions reached (5)'), true)
  assert.equal(isTetherMaxSessionsError('too many open sessions for workspace'), true)
  assert.equal(isTetherMaxSessionsError('session limit exceeded'), true)
  assert.equal(isTetherMaxSessionsError('syntax error TS2322'), false)

  assert.equal(isTetherSessionUnusableSignal({ state: 'BUSY' }), true)
  assert.equal(isTetherSessionUnusableSignal({ state: 'EXITED' }), true)
  assert.equal(isTetherSessionUnusableSignal({ state: 'IDLE', exitCode: 0, text: 'OK' }), false)
  assert.equal(isTetherSessionUnusableSignal({ text: 'command timed out waiting for prompt' }), true)
  assert.equal(isTetherSessionUnusableSignal({ text: 'session is busy running previous process' }), true)
  assert.equal(isTetherSessionUnusableSignal({ threwError: true }), true)
  console.log('✓ Detección de errores de límite máximo y estados no usables verificada.')

  const SERVER_URL = 'http://127.0.0.1:7432/mcp'
  const WS = 'C:/Users/demo/proyecto-tether'

  const sessionOpenTool: McpToolDefinition = {
    serverName: 'tether',
    serverUrl: SERVER_URL,
    name: 'session_open',
    qualifiedName: 'mcp_tether_session_open',
    description: 'Open PTY session in Tether',
    inputSchema: {
      type: 'object',
      properties: {
        shell: { type: 'string', enum: ['cmd.exe', 'powershell.exe', 'git-bash'] },
        name: { type: 'string' },
      },
      required: ['shell'],
    },
  }

  const sessionExecTool: McpToolDefinition = {
    serverName: 'tether',
    serverUrl: SERVER_URL,
    name: 'session_exec',
    qualifiedName: 'mcp_tether_session_exec',
    description: 'Execute CLI command in Tether PTY session',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: { type: 'string' },
        shell: { type: 'string', enum: ['cmd.exe', 'powershell.exe', 'git-bash'] },
        command: { type: 'string' },
      },
      required: ['shell', 'command'],
    },
  }

  const sessionCloseTool: McpToolDefinition = {
    serverName: 'tether',
    serverUrl: SERVER_URL,
    name: 'session_close',
    qualifiedName: 'mcp_tether_session_close',
    description: 'Close PTY session in Tether',
    inputSchema: {
      type: 'object',
      properties: { session_id: { type: 'string' } },
      required: ['session_id'],
    },
  }

  const sessionListTool: McpToolDefinition = {
    serverName: 'tether',
    serverUrl: SERVER_URL,
    name: 'session_list',
    qualifiedName: 'mcp_tether_session_list',
    description: 'List active PTY sessions in Tether',
    inputSchema: { type: 'object', properties: {} },
  }

  const allTetherTools = [sessionOpenTool, sessionExecTool, sessionCloseTool, sessionListTool]

  const remoteSessions = new Map<string, MockRemoteSession>()
  let nextSeq = 0
  const closedLog: string[] = []
  const openedLog: Array<{ sid: string; shell: string }> = []
  let execBehavior: ((args: Record<string, unknown>, callNum: number) => Response | Promise<Response>) | null = null
  let execCallCounter = 0
  const MAX_SERVER_SESSIONS = 2

  const originalFetch = globalThis.fetch

  const installMockServer = () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input)
      if (urlStr.includes('/auth/connect')) {
        return new Response(
          JSON.stringify({
            access_token: 'tok-lifecycle-test',
            workspace_root: WS,
            environment: {
              os: 'windows',
              default_shell: 'cmd.exe',
              available_shells: ['cmd.exe', 'powershell.exe', 'git-bash'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (urlStr.includes('7432/mcp')) {
        const body = JSON.parse(String(init?.body || '{}'))
        const name = String(body.params?.name || '')
        const args = (body.params?.arguments || {}) as Record<string, unknown>

        if (name === 'session_list') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({ sessions: Array.from(remoteSessions.values()) }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        if (name === 'session_close') {
          const sid = String(args.session_id || '')
          remoteSessions.delete(sid)
          closedLog.push(sid)
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: { content: [{ type: 'text', text: JSON.stringify({ closed: true, session_id: sid }) }] },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        if (name === 'session_open') {
          if (remoteSessions.size >= MAX_SERVER_SESSIONS) {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: {
                  isError: true,
                  content: [
                    {
                      type: 'text',
                      text: `maximum number of open sessions reached (${MAX_SERVER_SESSIONS})`,
                    },
                  ],
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
          nextSeq++
          const sid = `pty-${nextSeq}`
          const sh = String(args.shell || 'cmd.exe')
          remoteSessions.set(sid, { session_id: sid, shell: sh, state: 'IDLE', workspace: WS })
          openedLog.push({ sid, shell: sh })
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({ session_id: sid, shell: sh, state: 'IDLE' }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        if (name === 'session_exec') {
          execCallCounter++
          if (execBehavior) {
            return await execBehavior(args, execCallCounter)
          }
          const sid = String(args.session_id || '')
          const sess = remoteSessions.get(sid)
          if (!sess) {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: `session "${sid}" not found` }],
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      session_id: sid,
                      shell: sess.shell,
                      output: `EXEC_OK_${sid}`,
                      exit_code: 0,
                      state: 'IDLE',
                      rel_cwd: '.',
                    }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
      }

      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as typeof fetch
  }

  try {
    installMockServer()
    clearMcpCapabilityCache(true)
    await analyzeAndAssignMcpCapabilities({
      preDiscoveredTools: allTetherTools,
      forceRefresh: true,
    })

    // Test 1: Servidor lleno con 2 sesiones zombis (BUSY + EXITED) -> reconciliación purga zombis y abre sesión limpia
    remoteSessions.set('zombie-busy', { session_id: 'zombie-busy', shell: 'cmd.exe', state: 'BUSY', workspace: WS })
    remoteSessions.set('zombie-dead', { session_id: 'zombie-dead', shell: 'powershell.exe', state: 'EXITED', workspace: WS })

    const res1 = await executeCliViaMcp(
      'pnpm test',
      { workspace: WS, sessionId: '42' }, // '42' (ID numérico LocalLoop) NO debe usarse como session_id PTY
      sessionExecTool,
    )
    assert.equal(res1.ok, true, `Debe recuperarse de sesiones zombis y ejecutar con éxito: ${res1.output}`)
    assert.ok(closedLog.includes('zombie-busy') && closedLog.includes('zombie-dead'), 'Debe haber cerrado ambas sesiones zombis vía session_close')
    assert.equal(remoteSessions.size, 1, 'Debe quedar exactamente 1 sesión abierta limpia en Tether')
    console.log('✓ Test 1: Purga automática de sesiones zombis (BUSY/EXITED) vía session_list + session_close verificada.')

    // Test 2: Reconciliación tras perder caché local (simular recarga de worker) -> reutiliza sesión IDLE en vez de abrir otra
    const existingSid = Array.from(remoteSessions.keys())[0]
    const opensBeforeReload = openedLog.length
    clearMcpCapabilityCache(false, false)
    await analyzeAndAssignMcpCapabilities({
      preDiscoveredTools: allTetherTools,
      forceRefresh: true,
    })
    const reusedSid = await ensureTetherSession(SERVER_URL, { workspace: WS, shell: 'cmd.exe' })
    assert.equal(reusedSid, existingSid, 'Tras recarga de caché, debe reutilizar la sesión IDLE compatible existente en el servidor')
    assert.equal(openedLog.length, opensBeforeReload, 'No debe llamar a session_open cuando existe una sesión IDLE compatible')
    console.log('✓ Test 2: Reutilización de sesión IDLE remota tras pérdida de caché local verificada.')

    // Test 3: Deduplicación de aperturas concurrentes (sin condición de carrera)
    await closeAllTetherSessions({ serverUrl: SERVER_URL, includeRemoteList: true, authContext: { workspace: WS } })
    assert.equal(remoteSessions.size, 0, 'closeAllTetherSessions debe dejar 0 sesiones remotas')
    const opensBeforeConcurrent = openedLog.length
    const [sA, sB] = await Promise.all([
      ensureTetherSession(SERVER_URL, { workspace: WS, shell: 'cmd.exe' }),
      ensureTetherSession(SERVER_URL, { workspace: WS, shell: 'cmd.exe' }),
    ])
    assert.equal(sA, sB, 'Dos aperturas concurrentes deben devolver la misma sesión sin duplicar')
    assert.equal(openedLog.length, opensBeforeConcurrent + 1, 'Solo debe ejecutarse 1 session_open para llamadas concurrentes')
    console.log('✓ Test 3: Deduplicación de aperturas concurrentes verificada.')

    // Test 4: Evicción LRU al rotar 3 shells distintos (nunca supera MAX_TRACKED_TETHER_SESSIONS_PER_ORIGIN = 2)
    await ensureTetherSession(SERVER_URL, { workspace: WS, shell: 'powershell.exe' })
    assert.equal(remoteSessions.size, MAX_TRACKED_TETHER_SESSIONS_PER_ORIGIN)
    await ensureTetherSession(SERVER_URL, { workspace: WS, shell: 'git-bash' })
    assert.ok(
      remoteSessions.size <= MAX_TRACKED_TETHER_SESSIONS_PER_ORIGIN,
      `Al abrir un 3er shell, debe evictar LRU y nunca superar ${MAX_TRACKED_TETHER_SESSIONS_PER_ORIGIN} sesiones (actual: ${remoteSessions.size})`,
    )
    console.log('✓ Test 4: Evicción LRU estricta al rotar múltiples shells verificada.')

    // Test 5: Sesión queda no usable (state: BUSY / timed out) durante session_exec -> cierra sesión degradada y reintenta en sesión limpia
    await closeAllTetherSessions({ serverUrl: SERVER_URL, includeRemoteList: true, authContext: { workspace: WS } })
    const cleanSid = await ensureTetherSession(SERVER_URL, { workspace: WS, shell: 'cmd.exe' })
    execCallCounter = 0
    execBehavior = (args, callNum) => {
      const sid = String(args.session_id || '')
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 'e1',
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    session_id: sid,
                    output: 'command timed out waiting for prompt',
                    exit_code: 1,
                    state: 'BUSY',
                  }),
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 'e2',
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  session_id: sid,
                  output: 'RECOVERED_AFTER_BUSY',
                  exit_code: 0,
                  state: 'IDLE',
                }),
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const busyRecovery = await executeCliViaMcp('pnpm run build', { workspace: WS, shell: 'cmd.exe' }, sessionExecTool)
    execBehavior = null
    assert.equal(busyRecovery.ok, true, `Debe recuperarse tras sesión BUSY/timeout: ${busyRecovery.output}`)
    assert.ok(closedLog.includes(cleanSid), 'Debe haber cerrado explícitamente la sesión degradada (BUSY/timeout) antes de reabrir')
    assert.equal(remoteSessions.has(cleanSid), false, 'La sesión degradada no puede permanecer abierta en Tether')
    console.log('✓ Test 5: Cierre obligatorio ante sesión degradada (BUSY / command timed out) verificado.')

    // Test 6: Excepción de transporte / AbortError en session_exec -> el catch cierra obligatoriamente el PTY
    const sidBeforeThrow = Array.from(remoteSessions.keys())[0]
    execBehavior = () => {
      throw new Error('AbortError: network timeout')
    }
    const throwRes = await executeCliViaMcp('pnpm test', { workspace: WS, shell: 'cmd.exe' }, sessionExecTool)
    execBehavior = null
    assert.equal(throwRes.ok, false)
    assert.ok(closedLog.includes(sidBeforeThrow), 'Ante excepción/AbortError en session_exec, el catch debe cerrar la sesión activa')
    assert.equal(remoteSessions.has(sidBeforeThrow), false, 'La sesión abortada debe quedar cerrada en Tether')
    console.log('✓ Test 6: Cierre obligatorio en catch tras AbortError / excepción de red verificado.')

    // Test 7: Recuperación directa ante `maximum number of open sessions` en session_open (p. ej. sesiones de otro proceso)
    remoteSessions.clear()
    clearMcpCapabilityCache(false, false)
    await analyzeAndAssignMcpCapabilities({
      preDiscoveredTools: allTetherTools,
      forceRefresh: true,
    })
    // Simular 2 sesiones IDLE de otros shells/workspaces ocupando todo el cupo
    remoteSessions.set('other-1', { session_id: 'other-1', shell: 'powershell.exe', state: 'IDLE', workspace: 'C:/otro-ws' })
    remoteSessions.set('other-2', { session_id: 'other-2', shell: 'git-bash', state: 'IDLE', workspace: 'C:/otro-ws-2' })

    const recoveredSid = await ensureTetherSession(SERVER_URL, { workspace: WS, shell: 'cmd.exe' }, null, {
      forceNew: true,
    })
    assert.ok(recoveredSid && remoteSessions.has(recoveredSid), 'Debe liberar cupo purgando sesiones previas y abrir una nueva')
    assert.ok(closedLog.includes('other-1') && closedLog.includes('other-2'), 'Debe haber cerrado las sesiones que ocupaban el límite máximo')
    console.log('✓ Test 7: Auto-recuperación ante error "maximum number of open sessions" verificada.')

    // Test 8: closeTetherSession sin sessionId explícito (usando workspace -> scopeKey) + preserveTetherSessions al refrescar Context7
    const trackedBeforeCtx7 = getTrackedTetherSessions(SERVER_URL)
    assert.equal(trackedBeforeCtx7.length, 1)
    clearMcpCapabilityCache(false, true)
    assert.equal(
      getTrackedTetherSessions(SERVER_URL).length,
      1,
      'clearMcpCapabilityCache(false, true) (ej. Context7) NO debe borrar las sesiones Tether activas',
    )
    await analyzeAndAssignMcpCapabilities({
      preDiscoveredTools: allTetherTools,
      forceRefresh: true,
    })
    await closeTetherSession(SERVER_URL, undefined, { workspace: WS })
    assert.equal(remoteSessions.size, 0, 'closeTetherSession sin sessionId explícito debe resolver scopeKey y cerrar la sesión')
    const listedAfterClose = await listTetherSessions(SERVER_URL, { workspace: WS })
    assert.equal(listedAfterClose.length, 0, 'session_list debe confirmar 0 sesiones abiertas tras el cierre')
    console.log('✓ Test 8: closeTetherSession por scopeKey y preservación de sesiones ante Context7 verificados.')

    console.log('=== Todas las pruebas de Control Estricto de Sesiones Tether pasaron exitosamente ===')
  } finally {
    globalThis.fetch = originalFetch
    clearMcpCapabilityCache(true)
  }
}

runTetherSessionLifecycleTests().catch((err) => {
  console.error('❌ Fallo en tests/tether-session-lifecycle.test.ts:', err)
  process.exit(1)
})
