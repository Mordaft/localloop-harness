import {
  analyzeAndAssignMcpCapabilities,
  buildRoleMcpPromptSupplementFromAssignment,
  callMcpTool,
  clearMcpCapabilityCache,
  closeTetherSession,
  executeCliViaMcp,
  extractAvailableTetherShells,
  getTetherEnvironment,
  getTetherSessionForShell,
  readTetherSessionScreen,
  resolveTetherShell,
  sendTetherSessionInput,
  sanitizeCommandForTether,
  sanitizePathForTetherSandbox,
  setTetherEnvironment,
  type McpToolDefinition,
} from '../src/mcp/mcp-client'

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`)
  }
}

async function runTetherIntegrationTests(): Promise<void> {
  console.log('=== Iniciando Pruebas de Integración y Saneamiento de Tether MCP ===\n')

  // [Test 1] Saneamiento de rutas relativas para el sandbox de Tether
  console.log('[Test 1] Verificando sanitizePathForTetherSandbox...')
  assert(sanitizePathForTetherSandbox('../src') === 'src', 'Debe extraer ruta relativa limpia')
  assert(sanitizePathForTetherSandbox('dist/assets') === 'dist/assets', 'Debe normalizar barras')
  assert(sanitizePathForTetherSandbox('../../../etc/passwd') === 'etc/passwd', 'Debe eliminar path traversal')
  assert(sanitizePathForTetherSandbox('') === '.', 'Ruta vacía debe ser punto')
  console.log('✓ sanitizePathForTetherSandbox superado con éxito.')

  // [Test 2] Saneamiento de comandos y Command Guard de Tether
  console.log('[Test 2] Verificando sanitizeCommandForTether...')
  const sanitized1 = sanitizeCommandForTether('cd "c:\\Users\\alvar\\git\\localloop" && npm test', 'c:/Users/alvar/git/localloop')
  assert(sanitized1 === 'npm test', `Debe eliminar cd inicial redundante hacia el workspace: "${sanitized1}"`)

  const sanitized2 = sanitizeCommandForTether('cd /d "c:/Users/alvar/git/localloop" && git status', 'c:/Users/alvar/git/localloop')
  assert(sanitized2 === 'git status', `Debe eliminar cd /d hacia workspace: "${sanitized2}"`)

  const sanitized3 = sanitizeCommandForTether('npm run build "c:\\Users\\alvar\\git\\localloop"', 'c:/Users/alvar/git/localloop')
  assert(sanitized3.includes('.'), `Debe sustituir ruta absoluta por relativa: "${sanitized3}"`)
  console.log('✓ sanitizeCommandForTether superado con éxito.')

  // [Test 3] Adaptación de herramientas Tether en callMcpTool
  console.log('[Test 3] Verificando adaptación automática de session_open, session_exec, session_input...')
  const originalFetch = globalThis.fetch
  let lastMcpCallBody: any = null

  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const urlStr = String(url)
    if (urlStr.includes('/auth/connect')) {
      return new Response(JSON.stringify({
        access_token: 'test-token',
        token_type: 'Bearer',
        workspace_root: 'c:\\Users\\alvar\\git\\localloop',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (urlStr.includes('/mcp')) {
      const body = JSON.parse(String(init?.body || '{}'))
      lastMcpCallBody = body
      if (body.params?.name === 'session_open') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({ session_id: 'tether-sess-100', state: 'IDLE' }),
            }],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (body.params?.name === 'session_exec') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({
                session_id: 'tether-sess-100',
                output: 'SUCCESS_OUT',
                exit_code: 0,
                state: 'IDLE',
              }),
            }],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (body.params?.name === 'session_screen') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({ screen: 'TERMINAL_SCREEN_BUFFER', lines: ['LINE 1', 'LINE 2'] }),
            }],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (body.params?.name === 'session_input') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({ output: 'INPUT_RECEIVED', state: 'IDLE' }),
            }],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (body.params?.name === 'session_close') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({ closed: true, state: 'CLOSED' }),
            }],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
    }
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
  }) as typeof fetch

  try {
    const sessionOpenTool: McpToolDefinition = {
      serverName: 'tether',
      serverUrl: 'http://127.0.0.1:7432/mcp',
      name: 'session_open',
      qualifiedName: 'mcp_tether_session_open',
      description: 'Open a PTY session',
      inputSchema: { type: 'object', properties: { name: { type: 'string' }, shell: { type: 'string' } } },
    }

    // Probar session_open eliminando carpetas no admitidas en esquema
    await callMcpTool(sessionOpenTool, {
      workspace: 'c:/Users/alvar/git/localloop',
      cwd: 'c:/Users/alvar/git/localloop',
      name: 'Test Terminal',
    }, {
      workspace: 'c:/Users/alvar/git/localloop',
    })

    assert(lastMcpCallBody.params.arguments.workspace === undefined, 'No debe pasar workspace a session_open')
    assert(lastMcpCallBody.params.arguments.cwd === undefined, 'No debe pasar cwd a session_open')
    assert(lastMcpCallBody.params.arguments.name === 'Test Terminal', 'Debe conservar name')
    assert(lastMcpCallBody.params.arguments.shell === 'cmd.exe', 'Debe auto-asignar shell cmd.exe')

    // Probar session_exec con inyección de session_id y saneamiento
    const sessionExecTool: McpToolDefinition = {
      serverName: 'tether',
      serverUrl: 'http://127.0.0.1:7432/mcp',
      name: 'session_exec',
      qualifiedName: 'mcp_tether_session_exec',
      description: 'Execute command in session',
      inputSchema: { type: 'object', properties: { command: { type: 'string' }, session_id: { type: 'string' } } },
    }

    await callMcpTool(sessionExecTool, {
      command: 'cd "c:\\Users\\alvar\\git\\localloop" && npm run build',
    }, {
      workspace: 'c:/Users/alvar/git/localloop',
    })

    assert(lastMcpCallBody.params.arguments.session_id === 'tether-sess-100', 'Debe auto-inyectar el session_id activo')
    assert(lastMcpCallBody.params.arguments.shell === 'cmd.exe', 'Debe incluir obligatoriamente el parámetro shell en session_exec')
    assert(lastMcpCallBody.params.arguments.command === 'npm run build', 'Debe sanitizar el comando')
    assert(lastMcpCallBody.params.arguments.timeout_ms === 60000, 'Debe auto-establecer timeout_ms')

    // Probar session_input (renombrando input a text)
    const sessionInputTool: McpToolDefinition = {
      serverName: 'tether',
      serverUrl: 'http://127.0.0.1:7432/mcp',
      name: 'session_input',
      qualifiedName: 'mcp_tether_session_input',
      description: 'Send input to session',
      inputSchema: { type: 'object', properties: { text: { type: 'string' }, session_id: { type: 'string' } } },
    }

    await callMcpTool(sessionInputTool, {
      input: 'dir /b\r\n',
    })

    assert(lastMcpCallBody.params.arguments.text === 'dir /b\r\n', 'Debe renombrar input a text')
    assert(lastMcpCallBody.params.arguments.press_enter === true, 'Debe asignar press_enter')
    assert(lastMcpCallBody.params.arguments.shell === undefined, 'session_input no debe inyectar shell')

    console.log('✓ Adaptación de herramientas de Tether en callMcpTool verificada.')
  } finally {
    globalThis.fetch = originalFetch
    clearMcpCapabilityCache(true)
  }

  // [Test 4] Contrato obligatorio `shell` con enum dinámico de Mordaft/tether, reglas PS 5.x y aislamiento multi-shell
  console.log('[Test 4] Verificando contrato obligatorio `shell`, enum dinámico, reglas PS 5.x y prevención de `shell mismatch`...')
  {
    const prevFetch = globalThis.fetch
    const recordedCalls: Array<{ name: string; args: Record<string, unknown> }> = []

    const winSessionOpenTool: McpToolDefinition = {
      serverName: 'tether',
      serverUrl: 'http://127.0.0.1:7432/mcp',
      name: 'session_open',
      qualifiedName: 'mcp_tether_session_open',
      description:
        '[MCP: tether] Open a new isolated PTY terminal tab in the agent\'s authorized workspace_root using a mandatory available CLI option and return its session_id.',
      inputSchema: {
        type: 'object',
        required: ['shell'],
        properties: {
          shell: {
            type: 'string',
            enum: ['powershell.exe', 'cmd.exe', 'git-bash'],
            description:
              'Mandatory CLI/shell interpreter for the new PTY session. Must be one of the detected host CLI options [powershell.exe, cmd.exe, git-bash].',
          },
          name: { type: 'string' },
        },
      },
    }

    const winSessionExecTool: McpToolDefinition = {
      serverName: 'tether',
      serverUrl: 'http://127.0.0.1:7432/mcp',
      name: 'session_exec',
      qualifiedName: 'mcp_tether_session_exec',
      description:
        '[MCP: tether] Validate command via Command Guard AST, execute in the PTY session using the mandatory selected CLI option, and return clean ANSI-stripped output + exit code.',
      inputSchema: {
        type: 'object',
        required: ['session_id', 'shell', 'command'],
        properties: {
          session_id: { type: 'string' },
          shell: {
            type: 'string',
            enum: ['powershell.exe', 'cmd.exe', 'git-bash'],
            description:
              'Mandatory CLI/shell interpreter that matches the command syntax and target session.',
          },
          command: { type: 'string' },
          timeout_ms: { type: 'number' },
        },
      },
    }

    try {
      const report = await analyzeAndAssignMcpCapabilities({
        preDiscoveredTools: [winSessionOpenTool, winSessionExecTool],
        forceRefresh: true,
      })

      const avail = extractAvailableTetherShells(winSessionExecTool)
      assert(
        avail.join(',') === 'powershell.exe,cmd.exe,git-bash',
        `Debe extraer el enum dinámico del host: ${avail.join(',')}`,
      )

      // Verificar reglas de selección de shell:
      // 1) Comando con && en host Windows sin pwsh -> NUNCA debe elegir powershell.exe (bloqueado en guard.go de Tether)
      const shellForChainedCmd = resolveTetherShell({
        command: 'npm run build && npm test',
        tool: winSessionExecTool,
      })
      assert(
        shellForChainedCmd === 'cmd.exe',
        `Para comando con && sin pwsh debe elegir cmd.exe en vez de powershell.exe: recibido "${shellForChainedCmd}"`,
      )

      // 2) Comando con cmdlets de PowerShell sin && -> elige powershell.exe
      const shellForPsCmdlet = resolveTetherShell({
        command: 'Get-ChildItem src; Select-String -Path src/main.ts -Pattern "export"',
        tool: winSessionExecTool,
      })
      assert(
        shellForPsCmdlet === 'powershell.exe',
        `Para cmdlets PowerShell con ';' debe elegir powershell.exe: recibido "${shellForPsCmdlet}"`,
      )

      // 3) Normalización de alias del LLM ("powershell" -> "powershell.exe", "bash" -> "git-bash")
      assert(
        resolveTetherShell({ requestedShell: 'powershell', command: 'Get-Location', tool: winSessionExecTool }) ===
        'powershell.exe',
        'Debe normalizar alias "powershell" al valor exacto del enum "powershell.exe"',
      )
      assert(
        resolveTetherShell({ requestedShell: 'bash', command: 'ls -la', tool: winSessionExecTool }) === 'git-bash',
        'Debe normalizar alias "bash" a "git-bash" cuando este es el bash detectado en Windows',
      )

      // 4) Host Linux/macOS donde cmd.exe NO existe (`enum: ['zsh', 'bash', 'sh']`)
      const unixExecTool: McpToolDefinition = {
        ...winSessionExecTool,
        serverUrl: 'http://127.0.0.1:7499/mcp',
        inputSchema: {
          type: 'object',
          required: ['session_id', 'shell', 'command'],
          properties: {
            session_id: { type: 'string' },
            shell: { type: 'string', enum: ['zsh', 'bash', 'sh'] },
            command: { type: 'string' },
          },
        },
      }
      const unixShell = resolveTetherShell({
        command: 'pnpm test',
        tool: unixExecTool,
      })
      assert(
        unixShell === 'bash',
        `En host Unix debe seleccionar un shell POSIX disponible (bash) y nunca cmd.exe: recibido "${unixShell}"`,
      )

      // 5) Verificar que el suplemento de prompt para el LLM incluye el mandato explícito de `shell` y el enum detectado
      //    en los roles autorizados a ejecutar CLI (UnitTest_Engineer / Project_Scaffolder) y NO se filtra a Component_Implementer (Paso 3.1)
      const unitTestSupplement = buildRoleMcpPromptSupplementFromAssignment(
        report.roleAssignments['UnitTest_Engineer'],
      )
      assert(
        unitTestSupplement.includes('PARÁMETRO OBLIGATORIO `shell` EN CADA EJECUCIÓN') &&
        unitTestSupplement.includes('`powershell.exe`, `cmd.exe`, `git-bash`'),
        'El suplemento MCP de UnitTest_Engineer debe instruir sobre el parámetro obligatorio `shell` y listar el enum del host',
      )
      const implSupplement = buildRoleMcpPromptSupplementFromAssignment(
        report.roleAssignments['Component_Implementer'],
      )
      assert(
        implSupplement === '',
        'Component_Implementer (Paso 3.1) no debe recibir el suplemento MCP de Tether CLI',
      )

      // 6) Simular servidor real Mordaft/tether que RECHAZA llamadas sin `shell` o con `shell mismatch`
      const activeServerSessions = new Map<string, string>()
      let seq = 0

      globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
        const urlStr = String(url)
        if (urlStr.includes('/auth/connect')) {
          return new Response(
            JSON.stringify({
              access_token: 'strict-tether-token',
              token_type: 'Bearer',
              workspace_root: 'c:\\Users\\alvar\\git\\localloop',
              environment: {
                os: 'windows',
                os_version: 'Microsoft Windows [Version 10.0.26100]',
                arch: 'amd64',
                default_shell: 'powershell.exe',
                available_shells: ['powershell.exe', 'cmd.exe', 'git-bash'],
                shells: [
                  {
                    name: 'powershell.exe',
                    version: 'Windows PowerShell 5.1',
                    syntax_hint: "use ';' to chain commands ('&&' and '||' are NOT supported in 5.x)",
                  },
                  {
                    name: 'cmd.exe',
                    version: 'Windows Command Prompt',
                    syntax_hint: "use '&' or '&&' to chain",
                  },
                  {
                    name: 'git-bash',
                    version: 'GNU bash 5.2',
                    syntax_hint: 'POSIX/Bash CLI',
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        if (urlStr.includes('7432/mcp')) {
          const body = JSON.parse(String(init?.body || '{}'))
          if (body.method === 'tools/call') {
            const name = String(body.params?.name || '')
            const args = (body.params?.arguments || {}) as Record<string, unknown>
            recordedCalls.push({ name, args: { ...args } })

            const allowed = ['powershell.exe', 'cmd.exe', 'git-bash']
            const sh = String(args.shell || '').trim()
            if (!sh || !allowed.includes(sh)) {
              return new Response(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: body.id,
                  result: {
                    isError: true,
                    content: [
                      {
                        type: 'text',
                        text: `missing required parameter "shell": you must explicitly choose one of the available CLI options [powershell.exe, cmd.exe, git-bash]`,
                      },
                    ],
                  },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              )
            }

            if (name === 'session_open') {
              seq++
              const sid = `sess-${seq}`
              activeServerSessions.set(sid, sh)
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
                          shell: sh,
                          shell_version: '1.0',
                          state: 'IDLE',
                        }),
                      },
                    ],
                  },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              )
            }

            if (name === 'session_exec') {
              let sid = String(args.session_id || '').trim()
              if (sid && activeServerSessions.has(sid)) {
                const sessShell = activeServerSessions.get(sid)!
                if (sessShell !== sh) {
                  return new Response(
                    JSON.stringify({
                      jsonrpc: '2.0',
                      id: body.id,
                      result: {
                        isError: true,
                        content: [
                          {
                            type: 'text',
                            text: `shell mismatch: session "${sid}" runs "${sessShell}", but shell "${sh}" was specified`,
                          },
                        ],
                      },
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } },
                  )
                }
              } else {
                // Auto-open o reutilización por shell en Tether (resolveOrOpenSessionForShell)
                const existingForShell = Array.from(activeServerSessions.entries()).find(([, s]) => s === sh)?.[0]
                if (existingForShell) {
                  sid = existingForShell
                } else {
                  seq++
                  sid = `sess-${seq}`
                  activeServerSessions.set(sid, sh)
                }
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
                          shell: sh,
                          output: `OK_ON_${sh}`,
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
          }
        }
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
      }) as typeof fetch

      // 6a. Ejecución programática con executeCliViaMcp -> debe abrir sesión con `shell: "cmd.exe"` y ejecutar `session_exec` con `shell: "cmd.exe"`
      const exec1 = await executeCliViaMcp(
        'npx vitest run tests/c7.test.ts',
        { workspace: 'c:/Users/alvar/git/localloop' },
        winSessionExecTool,
      )
      assert(exec1.ok && exec1.output.includes('OK_ON_cmd.exe'), `Ejecución en cmd.exe debe ser exitosa: ${exec1.output}`)
      assert(
        recordedCalls.some((c) => c.name === 'session_open' && c.args.shell === 'cmd.exe'),
        'Debe haber abierto sesión pasando shell="cmd.exe"',
      )
      assert(
        recordedCalls.some(
          (c) => c.name === 'session_exec' && c.args.shell === 'cmd.exe' && c.args.session_id === 'sess-1',
        ),
        'Debe haber ejecutado session_exec pasando shell="cmd.exe" y session_id="sess-1"',
      )

      // 6b. El LLM invoca directamente `session_exec` pidiendo `shell: "git-bash"` e incluso pasando por error `session_id: "sess-1"` (que era cmd.exe):
      // callMcpTool debe evitar `shell mismatch` redirigiendo a una sesión propia de `git-bash` (`sess-2`) y registrándola en caché!
      const rawBashOut = await callMcpTool(
        winSessionExecTool,
        {
          session_id: 'sess-1',
          shell: 'git-bash',
          command: 'ls -la src',
        },
        { workspace: 'c:/Users/alvar/git/localloop' },
      )
      assert(
        rawBashOut.includes('OK_ON_git-bash') && !rawBashOut.includes('shell mismatch'),
        `No debe producirse shell mismatch al cambiar a git-bash: ${rawBashOut}`,
      )
      assert(
        getTetherSessionForShell('http://127.0.0.1:7432/mcp', 'cmd.exe', false, 'c:/Users/alvar/git/localloop') === 'sess-1',
        'Debe mantener sess-1 asociada a cmd.exe en su workspace',
      )
      assert(
        getTetherSessionForShell('http://127.0.0.1:7432/mcp', 'git-bash', false, 'c:/Users/alvar/git/localloop') === 'sess-2',
        'Debe asociar sess-2 a git-bash tras la ejecución en su workspace',
      )
      assert(
        getTetherSessionForShell('http://127.0.0.1:7432/mcp', 'cmd.exe', false, 'c:/Users/alvar/git/otro-proyecto') === undefined,
        'No debe reutilizar sess-1 de un workspace al cambiar a otro workspace distinto',
      )

      // 6c. Verificar que /auth/connect pobló tetherEnvironmentCache con las shells y versiones del host
      const cachedEnv = getTetherEnvironment('http://127.0.0.1:7432/mcp')
      assert(
        Boolean(cachedEnv && cachedEnv.available_shells.includes('git-bash')),
        'Debe haber cacheado los metadatos de environment devueltos por /auth/connect',
      )

      setTetherEnvironment('http://127.0.0.1:7432/mcp', {
        os: 'windows',
        available_shells: ['pwsh', 'cmd.exe'],
      })
      assert(
        getTetherEnvironment('http://127.0.0.1:7432/mcp')?.available_shells.includes('pwsh') === true,
        'setTetherEnvironment debe actualizar las shells disponibles del servidor',
      )

      await closeTetherSession('http://127.0.0.1:7432/mcp', 'sess-1')
      assert(
        getTetherSessionForShell('http://127.0.0.1:7432/mcp', 'cmd.exe', true) === undefined,
        'closeTetherSession debe limpiar el mapeo por shell de la sesión cerrada',
      )

      console.log('✓ Contrato obligatorio `shell`, enum dinámico, reglas PS 5.x y aislamiento multi-shell verificados con éxito.')
    } finally {
      globalThis.fetch = prevFetch
      clearMcpCapabilityCache(true)
    }
  }

  // 5. Regresión 401 en Fase 3 / sub-agentes: callMcpTool sin authContext.workspace tras autorizar un workspace
  console.log('[Test 5] Verificando preservación de Bearer token Tether cuando authContext.workspace se omite...')
  {
    const prevFetch = globalThis.fetch
    clearMcpCapabilityCache(true)
    const authConnectWorkspaces: string[] = []
    const observedAuthHeaders: Array<string | null> = []

    try {
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const urlStr = String(url)
        const headers = (init?.headers || {}) as Record<string, string>
        const authHeader = headers.Authorization || headers.authorization || null

        if (urlStr.includes('/auth/connect')) {
          const body = JSON.parse(String(init?.body || '{}'))
          authConnectWorkspaces.push(String(body.workspace ?? ''))
          if (!body.workspace) {
            return new Response(JSON.stringify({ error: 'workspace required' }), { status: 400 })
          }
          return new Response(
            JSON.stringify({
              token: 'tether-ws-tok-phase3',
              workspace_root: body.workspace,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        if (urlStr.includes('7432/mcp')) {
          observedAuthHeaders.push(authHeader)
          if (authHeader !== 'Bearer tether-ws-tok-phase3') {
            return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
          }
          const body = JSON.parse(String(init?.body || '{}'))
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({ session_id: 'sess-p3', output: 'PHASE3_OK', exit_code: 0 }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        return new Response('Not found', { status: 404 })
      }) as typeof fetch

      const execTool: McpToolDefinition = {
        serverName: 'tether',
        serverUrl: 'http://127.0.0.1:7432/mcp',
        name: 'session_exec',
        qualifiedName: 'mcp_tether_session_exec',
        description: 'Execute shell command in Tether',
        inputSchema: {
          type: 'object',
          properties: {
            session_id: { type: 'string' },
            shell: { type: 'string', enum: ['powershell.exe', 'cmd.exe'] },
            command: { type: 'string' },
          },
          required: ['command', 'shell'],
        },
      }

      // Paso A: Fase 1.5 autentica con workspace explícito
      const firstOut = await callMcpTool(
        execTool,
        { command: 'npm run build', shell: 'powershell.exe' },
        { workspace: 'C:/Users/alvar/proyecto-demo', waitForApproval: false },
      )
      assert(firstOut.includes('PHASE3_OK'), 'La llamada inicial autenticada debe completarse')

      // Paso B: Llamada posterior en Fase 3 / sub-agente sin authContext (workspace omitido)
      const secondOut = await callMcpTool(execTool, { command: 'npm test', shell: 'powershell.exe' })
      assert(secondOut.includes('PHASE3_OK'), 'La llamada sin authContext.workspace debe reutilizar el token del workspace autorizado')
      assert(
        authConnectWorkspaces.length === 1,
        'No debe re-invocar /auth/connect con workspace vacío tras autorizar el workspace',
      )
      assert(
        observedAuthHeaders.every((h) => h === 'Bearer tether-ws-tok-phase3'),
        `Todas las llamadas a /mcp deben llevar el Bearer token del workspace autorizado (observados: ${JSON.stringify(observedAuthHeaders)})`,
      )
      console.log('✓ Regresión 401 resuelta: llamadas sin authContext.workspace conservan Bearer token sin re-autenticar con workspace vacío.')
    } finally {
      globalThis.fetch = prevFetch
      clearMcpCapabilityCache(true)
    }
  }

  console.log('\n=== ¡Todas las Pruebas de Integración y Saneamiento de Tether MCP pasaron exitosamente! ===')
}

runTetherIntegrationTests().catch((err) => {
  console.error('Error fatal en pruebas de integración de Tether:', err)
  process.exit(1)
})
