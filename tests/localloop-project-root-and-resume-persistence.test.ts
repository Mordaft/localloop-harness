import assert from 'node:assert'
import {
  resolveLocalloopDocPath,
  node_phase2_technical_design,
  runPhase1_5Scaffolding,
} from '../src/agent/sdlc'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import {
  clearVirtualFiles,
  ensureWorkspaceDirectoryPermission,
  getVirtualFile,
  setActiveWorkspacePath,
  setTetherDiskWriteFallbackForTests,
  setWorkspaceDirectoryHandle,
  verifyActiveWorkspaceExistsOnDisk,
  writeWorkspaceFileDirect,
} from '../src/fs/workspace-fs'
import {
  clearMcpCapabilityCache,
  clearTetherActiveSessions,
  executeCliViaMcp,
  getCachedServerAuthToken,
  getTetherSessionForShell,
  type McpToolDefinition,
} from '../src/mcp/mcp-client'
import { addMcpServer, deleteMcpServer, listMcpServers } from '../src/memory/app-db'

async function runTests() {
  console.log('--- Pruebas de rutas .localloop/<projectRootDir> y persistencia en disco tras reanudar ---')

  // 1. resolveLocalloopDocPath debe usar la carpeta raíz del proyecto (projectRootDir) y soportar subrutas
  assert.strictEqual(
    resolveLocalloopDocPath('doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md'),
    '.localloop/doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md',
    'La arquitectura global debe permanecer un nivel por encima (.localloop/doc/...)',
  )
  assert.strictEqual(
    resolveLocalloopDocPath('doc/fase-2-diseno-tecnico/C18.spec.md', 'workboard-ai-app'),
    '.localloop/workboard-ai-app/doc/fase-2-diseno-tecnico/C18.spec.md',
  )
  assert.strictEqual(
    resolveLocalloopDocPath('doc/fase-2-diseno-tecnico/C01.spec.md', 'apps/web'),
    '.localloop/apps/web/doc/fase-2-diseno-tecnico/C01.spec.md',
  )
  assert.strictEqual(
    resolveLocalloopDocPath('doc/fase-2-diseno-tecnico/C01.spec.md', '.'),
    '.localloop/doc/fase-2-diseno-tecnico/C01.spec.md',
  )
  assert.strictEqual(
    resolveLocalloopDocPath('doc/fase-2-diseno-tecnico/C01.spec.md', 'default'),
    '.localloop/doc/fase-2-diseno-tecnico/C01.spec.md',
  )

  // 2. Fase 2.1 debe persistir el .spec.md usando `rootDir` ("workboard-ai-app"), NUNCA `projectId` ("web")
  clearVirtualFiles()
  setWorkspaceDirectoryHandle(undefined)
  setActiveWorkspacePath('C:/Users/alvar/Documents/Prueba 26')

  const tetherWrites: Array<{ path: string; content: string; workspacePath: string }> = []
  setTetherDiskWriteFallbackForTests(async (relativePath, content, workspacePath) => {
    tetherWrites.push({ path: relativePath, content, workspacePath })
    return { ok: true, method: 'tether_cli' }
  })

  try {
    const phase2State: SDLCStateType = {
      sessionId: 0,
      threadId: 'thread-test-rootdir',
      workspacePath: 'C:/Users/alvar/Documents/Prueba 26',
      currentPhase: '2_TECHNICAL_DESIGN_GATE',
      activeSkill: 'ComponentTechnical_Designer',
      discoveryInputValid: true,
      discoveryCompleted: true,
      useCases: [],
      marketArchStandard: 'C4 + Clean Architecture + DDD',
      mcpServerConfig: { connected: false },
      phase0Data: null,
      designDocument: null,
      projects: [
        {
          projectId: 'web',
          name: 'Workboard AI — PWA/SPA Local-First',
          rootDir: 'workboard-ai-app',
          sourceDirectory: 'src',
          testDirectory: 'tests',
          runtime: 'node',
          archetype: 'WEB_APP',
          frameworkTitle: 'Vanilla TypeScript + Vite 8',
          hasUI: true,
          componentIds: ['C18'],
        },
      ],
      componentsGraph: {
        C18: {
          id: 'C18',
          name: 'Runtime PWA',
          description: 'Manifest, Service Worker y flujo de actualización standalone',
          projectId: 'web',
          projectRootDir: 'workboard-ai-app',
          dependsOn: [],
          status: 'READY',
        },
      },
      projectPlan: { milestones: [], backlog: [] },
      frameworkConfig: null,
      projectScaffold: null,
      declaredDependencies: {},
      declaredDevDependencies: {},
      phase1FrameworkAgreed: true,
      hitlMode: 'full',
      phase2DesignApproved: false,
      phase1_5ScaffoldingCompleted: true,
      scaffoldingCursor: null,
      technicalSpecArtifacts: {},
      coverageWaivers: {},
      coverageEvaluations: {},
      activeComponentId: 'C18',
      technicalDesigns: {},
      gatekeeperDecisions: {},
      phase2RedesignCounts: {},
      pendingPhase2GatekeeperHitl: null,
      phase2GatekeeperHitlResponse: null,
      technicalDebtList: [],
      unitEvidences: {},
      componentRepairCounts: {},
      pendingAssistedExecution: null,
      assistedExecutionResponse: null,
      e2eEvidences: null,
      businessApproval: null,
      rcaDiagnosis: null,
      rcaHistory: [],
      initialGlobalLessons: [],
      globalPhase0Anchor: null,
      phase1ProposalDraft: null,
      globalPhase1Anchor: null,
      componentInterfaceDigests: {},
      learnedGuardrails: [],
      phaseEphemeralContext: {},
      progressEvents: [],
      iterationNumber: 1,
      activityTimeline: [],
      messages: [],
      pendingToolCalls: [],
      turnsUsed: 0,
      maxTurns: 20,
    }

    const phase2Result = await node_phase2_technical_design(phase2State)
    const expectedSpecPath = '.localloop/workboard-ai-app/doc/fase-2-diseno-tecnico/C18.spec.md'

    assert.strictEqual(
      phase2Result.technicalSpecArtifacts?.C18?.specFilePath,
      expectedSpecPath,
      'Fase 2.1 debe resolver specFilePath bajo .localloop/workboard-ai-app/, nunca .localloop/web/',
    )
    assert.strictEqual(
      phase2Result.componentsGraph?.C18?.specFilePath,
      expectedSpecPath,
      'ComponentNode.specFilePath debe coincidir con la ruta bajo rootDir',
    )
    assert.ok(
      getVirtualFile(expectedSpecPath),
      'La especificación debe quedar escrita en el sistema virtual',
    )
    assert.strictEqual(
      getVirtualFile('.localloop/web/doc/fase-2-diseno-tecnico/C18.spec.md'),
      undefined,
      'No debe crearse ningún fichero bajo .localloop/web/',
    )

    // 3. Sin FileSystemDirectoryHandle (simulando reanudación tras recargar navegador),
    //    writeWorkspaceFileDirect debe persistir en disco usando el fallback de Tether MCP
    assert.ok(
      tetherWrites.length >= 1,
      'Sin activeDirectoryHandle, writeWorkspaceFileDirect debe invocar el fallback de escritura vía Tether',
    )
    const specWrite = tetherWrites.find((w) => w.path === expectedSpecPath)
    assert.ok(specWrite, 'La especificación técnica debe persistirse vía fallback Tether en expectedSpecPath')
    assert.strictEqual(specWrite.workspacePath, 'C:/Users/alvar/Documents/Prueba 26')
    assert.ok(specWrite.content.includes('C18'))

    // 4. Fase 1.5 debe persistir EVIDENCIA_SCAFFOLDING.md bajo `project.rootDir` ("workboard-ai-app"), no `projectId` ("web")
    tetherWrites.length = 0
    const phase1_5State: SDLCStateType = {
      ...phase2State,
      currentPhase: '1_5_PROJECT_SCAFFOLDING',
      phase1_5ScaffoldingCompleted: false,
      activeComponentId: null,
      scaffoldingCursor: {
        projectIndex: 0,
        step: 'initial_build',
        interpreter: 'powershell',
      },
      assistedExecutionResponse: {
        mode: 'manual_output',
        confirmed: true,
        command: 'pnpm build',
        output: 'vite built in 100ms',
        exitCode: 0,
        respondedAt: new Date().toISOString(),
      },
    }

    await runPhase1_5Scaffolding(phase1_5State, {
      checkTether: async () => ({
        available: true,
        interpreter: 'powershell',
        executeCli: async () => ({ ok: true, output: 'OK', exitCode: 0 }),
      }),
      analyzeOutput: async () => ({
        ok: true,
        summary: 'Build limpio confirmado.',
      }),
    })

    const expectedEvidencePath = '.localloop/workboard-ai-app/doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md'
    assert.ok(
      getVirtualFile(expectedEvidencePath),
      'EVIDENCIA_SCAFFOLDING.md debe guardarse bajo .localloop/workboard-ai-app/',
    )
    assert.strictEqual(
      getVirtualFile('.localloop/web/doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md'),
      undefined,
      'No debe crearse EVIDENCIA_SCAFFOLDING.md bajo .localloop/web/',
    )
    assert.ok(
      tetherWrites.some((w) => w.path === expectedEvidencePath),
      'EVIDENCIA_SCAFFOLDING.md también debe persistirse vía fallback Tether si falta el handle',
    )

    // 5. ensureWorkspaceDirectoryPermission debe solicitar `requestPermission` si el handle activo está en estado `prompt`
    let requestedMode: string | undefined
    const mockHandle = {
      name: 'Prueba 26',
      kind: 'directory',
      queryPermission: async () => 'prompt' as PermissionState,
      requestPermission: async (opts: { mode: 'read' | 'readwrite' }) => {
        requestedMode = opts.mode
        return 'granted' as PermissionState
      },
    } as unknown as FileSystemDirectoryHandle

    setWorkspaceDirectoryHandle(mockHandle, 'C:/Users/alvar/Documents/Prueba 26')
    const restored = await ensureWorkspaceDirectoryPermission()
    assert.strictEqual(restored, mockHandle, 'Debe devolver el handle tras concederse el permiso')
    assert.strictEqual(requestedMode, 'readwrite', 'Debe solicitar permiso readwrite al reanudar')

    // 6. Prueba directa de writeWorkspaceFileDirect sin handle y sin workspacePath (solo virtual, sin lanzar error)
    setWorkspaceDirectoryHandle(undefined)
    setActiveWorkspacePath(undefined)
    tetherWrites.length = 0
    await writeWorkspaceFileDirect('.localloop/test-only-virtual.md', '# virtual')
    assert.strictEqual(tetherWrites.length, 0)
    assert.strictEqual(getVirtualFile('.localloop/test-only-virtual.md'), '# virtual')

    // 7. verifyActiveWorkspaceExistsOnDisk debe validar ruta absoluta + existencia real del handle en disco
    setWorkspaceDirectoryHandle(undefined)
    setActiveWorkspacePath(undefined)
    const checkNone = await verifyActiveWorkspaceExistsOnDisk()
    assert.strictEqual(checkNone.exists, false, 'Sin ruta ni handle debe devolver exists=false')

    setActiveWorkspacePath('C:/Users/alvar/Documents/Prueba 26')
    const checkNoHandle = await verifyActiveWorkspaceExistsOnDisk()
    assert.strictEqual(checkNoHandle.exists, false, 'Con ruta pero sin handle debe devolver exists=false')

    const missingDiskHandle = {
      name: 'Prueba 26',
      kind: 'directory',
      queryPermission: async () => 'granted' as PermissionState,
      values: () => ({
        next: async () => {
          const e = new Error('Directory not found')
          e.name = 'NotFoundError'
          throw e
        },
      }),
    } as unknown as FileSystemDirectoryHandle
    setWorkspaceDirectoryHandle(missingDiskHandle, 'C:/Users/alvar/Documents/Prueba 26')
    const checkDeleted = await verifyActiveWorkspaceExistsOnDisk()
    assert.strictEqual(checkDeleted.exists, false, 'Si el directorio fue borrado en disco debe devolver exists=false')

    const validDiskHandle = {
      name: 'Prueba 26',
      kind: 'directory',
      queryPermission: async () => 'granted' as PermissionState,
      values: () => ({
        next: async () => ({ done: true, value: undefined }),
      }),
    } as unknown as FileSystemDirectoryHandle
    setWorkspaceDirectoryHandle(validDiskHandle, 'C:/Users/alvar/Documents/Prueba 26')
    const checkValid = await verifyActiveWorkspaceExistsOnDisk()
    assert.strictEqual(checkValid.exists, true, 'Con ruta absoluta y handle accesible en disco debe devolver exists=true')
    assert.strictEqual(checkValid.path, 'C:/Users/alvar/Documents/Prueba 26')

    // 8. Cambio de sesión en Tether: tokens y sesiones PTY aislados por workspace de sesión (Sesión A ↔ Sesión B)
    clearMcpCapabilityCache(true)
    clearTetherActiveSessions()
    for (const s of await listMcpServers()) {
      if (s.id) await deleteMcpServer(s.id)
    }
    await addMcpServer({ name: 'tether', url: 'http://127.0.0.1:7432/mcp' })

    const wsA = 'C:/Users/alvar/Documents/Prueba 26'
    const wsB = 'C:/Users/alvar/Documents/Prueba 27'
    const authConnectWorkspaces: string[] = []
    const execCallsByAuthHeader: Array<{ auth: string; command: string; sessionId?: string }> = []

    const originalFetch = globalThis.fetch
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input.toString()
        const bodyObj = init?.body ? JSON.parse(String(init.body)) : {}
        const headers = (init?.headers || {}) as Record<string, string>
        const authHeader = headers.Authorization || headers.authorization || ''

        if (urlStr.includes('/auth/connect')) {
          const reqWs = String(bodyObj.workspace || '')
          authConnectWorkspaces.push(reqWs)
          const token = reqWs.includes('Prueba 26') ? 'tok-ws-A' : 'tok-ws-B'
          return new Response(
            JSON.stringify({
              token,
              workspace_root: reqWs,
              environment: { os: 'windows', default_shell: 'powershell.exe', available_shells: ['powershell.exe', 'cmd.exe'] },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        if (bodyObj.method === 'tools/list') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: bodyObj.id, result: { tools: [] } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }

        if (bodyObj.method === 'tools/call') {
          const toolName = bodyObj.params?.name
          const toolArgs = bodyObj.params?.arguments || {}
          if (toolName === 'session_exec') {
            const sid = authHeader.includes('tok-ws-A') ? 'pty-sess-A' : 'pty-sess-B'
            execCallsByAuthHeader.push({
              auth: authHeader,
              command: String(toolArgs.command || ''),
              sessionId: toolArgs.session_id,
            })
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: bodyObj.id,
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        session_id: sid,
                        shell: toolArgs.shell || 'powershell.exe',
                        output: `RAN_IN_${sid}`,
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

        return new Response(JSON.stringify({ jsonrpc: '2.0', id: bodyObj.id, result: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }) as typeof fetch

      const execTool: McpToolDefinition = {
        serverName: 'tether',
        serverUrl: 'http://127.0.0.1:7432/mcp',
        name: 'session_exec',
        qualifiedName: 'mcp_tether_session_exec',
        description: 'Run command in Tether',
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

      // Ejecutar en Sesión A -> debe autenticar para wsA y abrir pty-sess-A
      const resA1 = await executeCliViaMcp('Get-Location', { workspace: wsA, shell: 'powershell.exe' }, execTool)
      assert.strictEqual(resA1.ok, true)
      assert.ok(resA1.output.includes('RAN_IN_pty-sess-A'))

      // Cambiar a Sesión B -> debe autenticar para wsB (NO reutilizar tok-ws-A ni pty-sess-A)
      const resB1 = await executeCliViaMcp('Get-Location', { workspace: wsB, shell: 'powershell.exe' }, execTool)
      assert.strictEqual(resB1.ok, true)
      assert.ok(resB1.output.includes('RAN_IN_pty-sess-B'))

      // Volver a Sesión A -> debe reutilizar tok-ws-A y pty-sess-A SIN volver a llamar a /auth/connect
      const resA2 = await executeCliViaMcp('Get-ChildItem', { workspace: wsA, shell: 'powershell.exe' }, execTool)
      assert.strictEqual(resA2.ok, true)
      assert.ok(resA2.output.includes('RAN_IN_pty-sess-A'))

      assert.strictEqual(authConnectWorkspaces.length, 2, 'Debe haber exactamente 2 /auth/connect (uno por cada workspace)')
      assert.strictEqual(authConnectWorkspaces[0], wsA)
      assert.strictEqual(authConnectWorkspaces[1], wsB)

      assert.strictEqual(getCachedServerAuthToken('http://127.0.0.1:7432/mcp', undefined, wsA), 'tok-ws-A')
      assert.strictEqual(getCachedServerAuthToken('http://127.0.0.1:7432/mcp', undefined, wsB), 'tok-ws-B')
      assert.strictEqual(getTetherSessionForShell('http://127.0.0.1:7432/mcp', 'powershell.exe', false, wsA), 'pty-sess-A')
      assert.strictEqual(getTetherSessionForShell('http://127.0.0.1:7432/mcp', 'powershell.exe', false, wsB), 'pty-sess-B')
      assert.strictEqual(execCallsByAuthHeader[1].auth, 'Bearer tok-ws-B', 'Sesión B debe usar su propio token Bearer')
      assert.notStrictEqual(execCallsByAuthHeader[1].sessionId, 'pty-sess-A', 'Sesión B nunca debe recibir session_id de Sesión A')
      assert.strictEqual(execCallsByAuthHeader[2].auth, 'Bearer tok-ws-A', 'Al volver a Sesión A debe usar tok-ws-A')
      assert.strictEqual(execCallsByAuthHeader[2].sessionId, 'pty-sess-A', 'Al volver a Sesión A debe reutilizar pty-sess-A')
    } finally {
      globalThis.fetch = originalFetch
      clearMcpCapabilityCache(true)
      clearTetherActiveSessions()
      for (const s of await listMcpServers()) {
        if (s.id) await deleteMcpServer(s.id)
      }
    }

    console.log('✅ Todas las pruebas de projectRootDir, persistencia al reanudar y cambio de sesión Tether pasaron correctamente.')
  } finally {
    setTetherDiskWriteFallbackForTests(null)
    setWorkspaceDirectoryHandle(undefined)
    setActiveWorkspacePath(undefined)
    clearVirtualFiles()
  }
}

runTests().catch((err) => {
  console.error('❌ Fallo en localloop-project-root-and-resume-persistence.test.ts:', err)
  process.exit(1)
})
