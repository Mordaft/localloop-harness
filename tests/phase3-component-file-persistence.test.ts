import assert from 'node:assert'
import {
  clearVirtualFiles,
  getVirtualFile,
  sanitizeWorkspacePath,
  setActiveWorkspacePath,
  setWorkspaceDirectoryHandle,
  writeWorkspaceFileDirect,
} from '../src/fs/workspace-fs'
import {
  extractCodeFilesFromLlmTurn,
  node_phase3_implement_component,
} from '../src/agent/sdlc/nodes/phase3-construction'
import { buildGlobalPhase0Anchor } from '../src/agent/context/context-assembler'
import type { SDLCStateType } from '../src/agent/sdlc-state'

function createStrictChromiumMockHandle(writtenDiskFiles: Map<string, string>): FileSystemDirectoryHandle {
  const makeDir = (prefix: string): any => ({
    kind: 'directory',
    name: prefix || 'workspace-root',
    async getDirectoryHandle(name: string, _opts?: { create?: boolean }) {
      if (!name || name === '.' || name === '..' || /[<>:"|?*]/.test(name)) {
        throw new TypeError(`Failed to execute 'getDirectoryHandle' on 'FileSystemDirectoryHandle': Name is not allowed. (${name})`)
      }
      return makeDir(prefix ? `${prefix}/${name}` : name)
    },
    async getFileHandle(name: string, _opts?: { create?: boolean }) {
      if (!name || name === '.' || name === '..' || /[<>:"|?*]/.test(name) || /\.(cmd|sh|bat)$/i.test(name)) {
        throw new TypeError(`Failed to execute 'getFileHandle' on 'FileSystemDirectoryHandle': Name is not allowed. (${name})`)
      }
      const fullPath = prefix ? `${prefix}/${name}` : name
      return {
        kind: 'file',
        name,
        async createWritable() {
          let buf = ''
          return {
            async write(chunk: string) {
              buf += chunk
            },
            async close() {
              writtenDiskFiles.set(fullPath, buf)
            },
          }
        },
        async getFile() {
          if (!writtenDiskFiles.has(fullPath)) {
            throw new Error(`NotFoundError: ${fullPath}`)
          }
          return {
            async text() {
              return writtenDiskFiles.get(fullPath)!
            },
          }
        },
      }
    },
  })
  return makeDir('') as FileSystemDirectoryHandle
}

async function runPhase3PersistenceTests(): Promise<void> {
  console.log('=== Iniciando Pruebas de Persistencia de Ficheros en Fase 3 ===\n')

  clearVirtualFiles()
  const diskFiles = new Map<string, string>()
  const strictHandle = createStrictChromiumMockHandle(diskFiles)
  setActiveWorkspacePath('C:/Users/alvar/git/mi-app')
  setWorkspaceDirectoryHandle(strictHandle, 'C:/Users/alvar/git/mi-app')

  try {
    // Test 1: Normalización de rutas ./, .., comillas y rutas absolutas del anfitrión sobre handle estricto Chromium
    console.log('[Test 1] Verificando sanitizeWorkspacePath y escritura real a disco ante ./ y rutas absolutas...')
    assert.strictEqual(sanitizeWorkspacePath('./src/components/board.ts'), 'src/components/board.ts')
    assert.strictEqual(
      sanitizeWorkspacePath('C:/Users/alvar/git/mi-app/src/services/game.ts'),
      'src/services/game.ts',
    )
    assert.strictEqual(sanitizeWorkspacePath('`src/utils/math.ts`'), 'src/utils/math.ts')
    assert.strictEqual(sanitizeWorkspacePath('src/components/../models/piece.ts'), 'src/models/piece.ts')

    await writeWorkspaceFileDirect('./src/components/board.ts', 'export class Board {}')
    await writeWorkspaceFileDirect('C:/Users/alvar/git/mi-app/src/services/game.ts', 'export class Game {}')
    assert.strictEqual(
      diskFiles.get('src/components/board.ts'),
      'export class Board {}',
      'Una ruta con prefijo ./ DEBE persistirse físicamente en disco sin disparar Name is not allowed',
    )
    assert.strictEqual(
      diskFiles.get('src/services/game.ts'),
      'export class Game {}',
      'Una ruta absoluta bajo workspacePath DEBE convertirse a relativa y persistirse físicamente en disco',
    )
    console.log('✓ Normalización y escritura física a disco verificadas.')

    // Test 2: Extracción multi-formato de bloques Markdown y tool calls en Fase 3
    console.log('[Test 2] Verificando extractCodeFilesFromLlmTurn en todos los formatos de salida LLM...')
    const multiFormatContent = [
      '### `src/services/score.ts`',
      '```ts',
      'export function addScore(a: number, b: number): number { return a + b }',
      '```',
      '',
      '```typescript:src/components/hud.ts',
      'export class HudView { render() { return "HUD" } }',
      '```',
      '',
      '```ts',
      '// src/models/state.ts',
      'export interface GameState { score: number }',
      '```',
    ].join('\r\n')

    const extracted = extractCodeFilesFromLlmTurn({
      content: multiFormatContent,
      toolCalls: [
        {
          name: 'fs_write_file',
          args: {
            filePath: './src/utils/helpers.ts',
            content: 'export const clamp = (v: number) => Math.max(0, v)',
          },
        },
      ],
    })

    const extractedPaths = extracted.map((f) => f.path).sort()
    assert.deepStrictEqual(
      extractedPaths,
      ['src/components/hud.ts', 'src/models/state.ts', 'src/services/score.ts', 'src/utils/helpers.ts'],
      'Debe extraer archivos desde filePath, encabezado previo con CRLF, sintaxis lang:ruta y comentario inicial',
    )
    console.log('✓ Extracción multi-formato verificada.')

    // Test 3: Bucle secuencial multi-fichero con fs_write_file en node_phase3_implement_component
    console.log('[Test 3] Verificando persistencia real multi-fichero secuencial en node_phase3_implement_component...')
    diskFiles.clear()
    clearVirtualFiles()
    setActiveWorkspacePath('C:/tmp/ws-p3')
    setWorkspaceDirectoryHandle(strictHandle, 'C:/tmp/ws-p3')

    const originalFetch = globalThis.fetch
    let llmTurn = 0
    try {
      globalThis.fetch = (async () => {
        llmTurn++
        if (llmTurn === 1) {
          const sse = `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'tc_p3_1',
                      type: 'function',
                      function: {
                        name: 'fs_write_file',
                        arguments: JSON.stringify({
                          path: './src/types/tetris.ts',
                          content: 'export interface Tetromino { kind: string; x: number; y: number; }\n',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\ndata: [DONE]\n\n`
          return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        }
        if (llmTurn === 2) {
          const sse = `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'tc_p3_2',
                      type: 'function',
                      function: {
                        name: 'fs_write_file',
                        arguments: JSON.stringify({
                          path: 'C:/tmp/ws-p3/src/components/comp_board.ts',
                          content:
                            'import type { Tetromino } from "../types/tetris";\nexport class TetrisBoard {\n  private pieces: Tetromino[] = [];\n  spawn(p: Tetromino) { this.pieces.push(p); return this.pieces.length; }\n}\n',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\ndata: [DONE]\n\n`
          return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        }
        if (llmTurn === 3) {
          const sse = `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'tc_p3_3',
                      type: 'function',
                      function: {
                        name: 'fs_write_file',
                        arguments: JSON.stringify({
                          path: 'tests/comp_board.test.ts',
                          content:
                            'import { describe, it, expect } from "vitest";\nimport { TetrisBoard } from "../src/components/comp_board";\ndescribe("TetrisBoard", () => { it("spawns", () => { expect(new TetrisBoard().spawn({ kind: "I", x: 0, y: 0 })).toBe(1); }); });\n',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\ndata: [DONE]\n\n`
          return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        }
        // Turno 4: cierre sin tool_calls
        const sse = `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Todos los archivos del componente TetrisBoard han sido persistidos en el workspace.' } }],
        })}\n\ndata: [DONE]\n\n`
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }) as typeof fetch

      const p0Anchor = buildGlobalPhase0Anchor({
        phase0Data: {
          step1: {
            featureTitle: 'Tetris Web',
            rawBusinessLanguageText: 'Juego Tetris modular.',
            needsList: [{ id: 'N1', description: 'Tablero funcional', expectedImpact: 'Jugable' }],
          },
          step2: {
            marketStandard: 'CLEAN_ARCHITECTURE',
            currentSituation: { title: 'Ninguna', description: '', limitationsOrCapabilities: [] },
            desiredSituation: { title: 'Modular', description: '', limitationsOrCapabilities: [] },
          },
          step3: { featureComponentMappings: [] },
        },
        useCases: [],
        marketArchStandard: 'CLEAN_ARCHITECTURE',
      })

      const p3State = {
        sessionId: 912,
        threadId: 'thread-p3-persist-912',
        workspacePath: 'C:/tmp/ws-p3',
        currentPhase: '3_COMPONENT_CONSTRUCTION',
        activeSkill: 'Component_Implementer',
        activeComponentId: 'comp_board',
        discoveryInputValid: true,
        discoveryCompleted: true,
        useCases: [],
        marketArchStandard: 'CLEAN_ARCHITECTURE',
        mcpServerConfig: { connected: false },
        phase0Data: null,
        designDocument: null,
        componentsGraph: {
          comp_board: {
            id: 'comp_board',
            name: 'Tablero Tetris',
            description: 'Gestiona la cuadrícula y colisiones del tablero.',
            dependsOn: [],
            status: 'DESIGN_APPROVED',
            targetPath: './src/components/comp_board.ts',
          },
        },
        projectPlan: { milestones: [], backlog: [] },
        frameworkConfig: {
          framework: 'Vite + TypeScript',
          packageManager: 'pnpm',
          bundler: 'vite',
          testRunner: 'vitest',
          devCommand: 'pnpm dev',
          buildCommand: 'pnpm build',
          testCommand: 'pnpm test',
          projectStructureSummary: 'src/components',
          setupScriptsGenerated: true,
          setupInstructions: '',
          runtime: 'node',
          archetype: 'WEB_APP',
          hasUI: false,
        },
        projectScaffold: {
          runtime: 'node',
          archetype: 'WEB_APP',
          hasUI: false,
          frameworkTitle: 'Vite + TypeScript',
          packageManager: 'pnpm',
          componentDirectory: './src/components',
          serviceDirectory: './src/services',
          testDirectory: './tests',
          fileExtension: 'ts',
          manifestFiles: [{ path: 'package.json', content: '{"name":"tetris"}', purpose: 'manifest' }],
          configFiles: [],
          skeletonFiles: [],
          dependencies: { runtime: {}, devOrTest: {} },
          testing: { unitTestRunner: 'vitest', unitTestDir: 'tests', e2eTestRunner: 'vitest', e2eTestDir: 'tests' },
          lifecycle: {
            setupCmd: 'pnpm install',
            setupSh: 'pnpm install',
            startCmd: 'pnpm dev',
            startSh: 'pnpm dev',
            testCmd: 'pnpm test',
            testSh: 'pnpm test',
          },
        },
        declaredDependencies: {},
        declaredDevDependencies: {},
        phase1FrameworkAgreed: true,
        technicalDesigns: {},
        gatekeeperDecisions: {},
        technicalDebtList: [],
        unitEvidences: {},
        e2eEvidences: null,
        businessApproval: null,
        rcaDiagnosis: null,
        rcaHistory: [],
        initialGlobalLessons: [],
        globalPhase0Anchor: p0Anchor,
        phase1ProposalDraft: null,
        globalPhase1Anchor: null,
        componentInterfaceDigests: {},
        learnedGuardrails: [],
        phaseEphemeralContext: {},
        progressEvents: [],
        messages: [],
        pendingToolCalls: [],
        turnsUsed: 0,
        maxTurns: 20,
      } as unknown as SDLCStateType

      const p3Res = await node_phase3_implement_component(p3State)

      assert.strictEqual(llmTurn, 4, 'Debe permitir múltiples turnos secuenciales de fs_write_file hasta que el LLD cierre sin tool_calls')
      assert.ok(
        diskFiles.has('src/types/tetris.ts'),
        'src/types/tetris.ts (escrito en iteración 1 con ./) DEBE quedar persistido en disco',
      )
      assert.ok(
        diskFiles.has('src/components/comp_board.ts'),
        'src/components/comp_board.ts (escrito en iteración 2 con ruta absoluta) DEBE quedar persistido en disco',
      )
      assert.ok(
        diskFiles.has('tests/comp_board.test.ts'),
        'tests/comp_board.test.ts (escrito en iteración 3) DEBE quedar persistido en disco',
      )
      assert.ok(
        diskFiles.get('src/components/comp_board.ts')!.includes('class TetrisBoard'),
        'El contenido persistido debe ser el código real del LLD y no un stub genérico',
      )
      assert.ok(
        getVirtualFile('src/components/comp_board.ts')?.includes('class TetrisBoard'),
        'El sistema virtual también debe reflejar el archivo normalizado',
      )
      assert.strictEqual(
        p3Res.componentsGraph?.comp_board?.files?.length,
        3,
        'componentsGraph debe registrar los 3 archivos construidos para el componente',
      )
      console.log('✓ Persistencia multi-fichero secuencial en disco y estado verificada.')
    } finally {
      globalThis.fetch = originalFetch
    }
  } finally {
    setWorkspaceDirectoryHandle(undefined)
    setActiveWorkspacePath(undefined)
  }

  console.log('\n=== Todas las Pruebas de Persistencia de Fase 3 Pasaron con Éxito ===')
}

runPhase3PersistenceTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Error en pruebas de persistencia Fase 3:', err)
    process.exit(1)
  })
