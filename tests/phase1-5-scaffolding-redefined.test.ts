import assert from 'node:assert'
import { InMemoryEngramStore } from '../src/memory/engram-memory'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import {
  runPhase1_5Scaffolding,
  type Phase1_5Dependencies,
} from '../src/agent/sdlc/nodes/phase1-5-scaffolding'
import {
  analyzeCommandOutputWithLlm,
  buildCreateProjectDirCommand,
  normalizeProjectRootDir,
  planExtraDirsWithLlm,
  wrapCommandInProjectDir,
} from '../src/agent/sdlc/scaffold/phase1-5-runner'
import { resolveStalledSdlcRecovery } from '../src/worker/session-runner'
import {
  node_phase1_confirm_framework,
  PHASE1_DIRECT_APPROVAL_MARKER,
} from '../src/agent/sdlc/nodes/phase1-plan'
import {
  loadScaffoldingLessons,
  saveScaffoldingLesson,
} from '../src/agent/sdlc/scaffold/scaffolding-lessons'

function createBaseState(overrides?: Partial<SDLCStateType>): SDLCStateType {
  return {
    sessionId: 0,
    threadId: 'test-p15',
    workspacePath: '/tmp/test-ws',
    currentPhase: '1_5_PROJECT_SCAFFOLDING',
    activeSkill: 'Project_Scaffolder',
    messages: [],
    projects: [
      {
        projectId: 'web',
        name: 'Web Frontend',
        rootDir: 'apps/web',
        runtime: 'node',
        archetype: 'WEB_APP',
        frameworkTitle: 'React + Vite + TS',
        hasUI: true,
        suggestedStructure: 'src/domain\nsrc/application',
        componentIds: ['comp_ui'],
      },
      {
        projectId: 'api',
        name: 'Billing API',
        rootDir: 'services/api',
        runtime: 'go',
        archetype: 'API_SERVICE',
        frameworkTitle: 'Go + Gin',
        hasUI: false,
        componentIds: ['comp_api'],
      },
    ],
    componentsGraph: {
      comp_ui: {
        id: 'comp_ui',
        name: 'UI Shell',
        description: 'Frontend shell',
        projectId: 'web',
        dependsOn: [],
        status: 'READY',
      },
      comp_api: {
        id: 'comp_api',
        name: 'Billing Service',
        description: 'Backend API',
        projectId: 'api',
        dependsOn: [],
        status: 'READY',
      },
    },
    phase1FrameworkAgreed: true,
    phase1_5ScaffoldingCompleted: false,
    scaffoldingCursor: null,
    pendingAssistedExecution: null,
    assistedExecutionResponse: null,
    ...overrides,
  } as SDLCStateType
}

async function runTests() {
  console.log('--- Pruebas de Fase 1.5 Redefinida (100% Tether, Multi-Proyecto, HITL y Engram) ---')

  // 1. Verificar comandos por intérprete
  assert.ok(
    buildCreateProjectDirCommand('apps/web', 'powershell').includes('New-Item -ItemType Directory'),
    'PowerShell mkdir debe usar New-Item',
  )
  assert.ok(
    buildCreateProjectDirCommand('apps/web', 'bash').includes('mkdir -p "apps/web"'),
    'Bash mkdir debe usar mkdir -p',
  )
  assert.ok(
    wrapCommandInProjectDir('apps/web', 'pnpm create vite .', 'powershell').includes('Push-Location "apps\\web"'),
    'PowerShell debe acotar comandos con Push-Location/Pop-Location',
  )
  assert.ok(
    wrapCommandInProjectDir('apps/web', 'pnpm create vite .', 'bash').includes('cd "apps/web" &&'),
    'Bash debe acotar comandos con cd &&',
  )

  // 2. Paso 0: Sin Tether → pausa HITL obligatoria (sin excepción browser-only)
  const noTetherRes = await runPhase1_5Scaffolding(createBaseState(), {
    checkTether: async () => ({ available: false, interpreter: 'powershell' }),
  })
  assert.strictEqual(noTetherRes.phase1_5ScaffoldingCompleted, false)
  assert.ok(noTetherRes.pendingAssistedExecution, 'Debe pausar en HITL si Tether no está disponible')
  assert.strictEqual(noTetherRes.scaffoldingCursor?.step, 'tether_check')
  assert.strictEqual(noTetherRes.scaffoldingCursor?.hitlTrigger, 'tether_missing')
  console.log('✓ Test 1: Dependencia 100% de Tether verificada (sin excepción browser-only).')

  // 3. Flujo completo multi-proyecto (2 proyectos) con fallo Tether -> HITL -> Aprendizaje Engram -> Build HITL obligatorio
  const memStore = new InMemoryEngramStore()
  const executedCli: Array<{ cmd: string; shell?: string }> = []
  const lessonsSeenByLlm: string[] = []
  let baseAttemptCount = 0

  const deps: Phase1_5Dependencies = {
    engramStore: memStore,
    checkTether: async () => ({
      available: true,
      interpreter: 'powershell',
      executeCli: async (cmd: string, shell?: string) => {
        executedCli.push({ cmd, shell })
        // Simular fallo en el 1er intento del generador del proyecto 1 (por separador && en PowerShell)
        if (cmd.includes('pnpm create vite')) {
          baseAttemptCount++
          return { ok: false, output: "The token '&&' is not a valid statement separator in this version.", exitCode: 1 }
        }
        return { ok: true, output: 'OK', exitCode: 0 }
      },
    }),
    planBaseScaffold: async ({ project, scaffoldingLessonsMarkdown }) => {
      lessonsSeenByLlm.push(scaffoldingLessonsMarkdown)
      if (project.projectId === 'web') {
        return {
          mode: 'cli',
          interpreter: 'powershell',
          command: 'pnpm create vite . --template react-ts && pnpm install',
          generatorName: 'create-vite',
          userInstructions: 'Ejecuta create-vite en apps/web',
          reason: 'Generador oficial Vite',
          buildCommand: 'pnpm run build',
        }
      }
      return {
        mode: 'cli',
        interpreter: 'powershell',
        command: 'go mod init billing-api',
        generatorName: 'go mod init',
        userInstructions: 'Ejecuta go mod init en services/api',
        reason: 'Generador oficial Go',
        buildCommand: 'go build ./...',
      }
    },
    planExtraDirs: async ({ project }) => {
      if (project.projectId === 'web') {
        return {
          needed: true,
          interpreter: 'powershell',
          command: 'New-Item -ItemType Directory -Force -Path "src\\domain","src\\application" | Out-Null',
          userInstructions: 'Crea src/domain y src/application',
          reason: 'Estructura sugerida en Fase 1',
        }
      }
      return { needed: false, interpreter: 'powershell', userInstructions: '', reason: 'No aplica' }
    },
    planInitialBuild: async ({ project }) => ({
      interpreter: 'powershell',
      command: project.buildCmd || 'build',
      userInstructions: `Ejecuta el build inicial dentro de ${project.rootDir}`,
    }),
    analyzeOutput: async ({ output, exitCode }) => {
      const ok = (exitCode === undefined || exitCode === 0) && !/not a valid statement separator|FAIL/i.test(output)
      return { ok, summary: ok ? 'Salida válida' : 'Error detectado en consola' }
    },
    extractLesson: async ({ interpreter, project, failedCommand, workingCommand, store }) => {
      await saveScaffoldingLesson(
        {
          interpreter,
          stack: project.frameworkTitle,
          problem: 'Uso de && en PowerShell antiguo',
          fixRule: 'Usar ; en lugar de && para encadenar comandos en PowerShell',
          failedCommand,
          workingCommand,
        },
        { store },
      )
      return {
        id: 'lesson_ps_sep',
        scope: 'scaffolding',
        interpreter,
        stack: project.frameworkTitle,
        problem: 'Uso de && en PowerShell antiguo',
        fixRule: 'Usar ; en lugar de && para encadenar comandos en PowerShell',
        createdAt: new Date().toISOString(),
      }
    },
  }

  let state = createBaseState()

  // Turno 1: crea apps/web, intenta pnpm create vite (1 intento!) -> falla -> pausa HITL en base_scaffold
  let stepRes = await runPhase1_5Scaffolding(state, deps)
  assert.strictEqual(baseAttemptCount, 1, 'Solo debe hacer 1 intento automático en Tether antes de ir a HITL')
  assert.strictEqual(stepRes.scaffoldingCursor?.projectIndex, 0)
  assert.strictEqual(stepRes.scaffoldingCursor?.step, 'base_scaffold')
  assert.strictEqual(stepRes.scaffoldingCursor?.hitlTrigger, 'tether_failed')
  assert.ok(stepRes.pendingAssistedExecution, 'Debe pausar en HITL tras fallar el único intento Tether')
  state = { ...state, ...stepRes }

  // Turno 2: Usuario responde HITL con ejecución exitosa -> aprende lección en Engram, ejecuta extra_dirs, pausa en HITL obligatorio initial_build
  state = {
    ...state,
    pendingAssistedExecution: null,
    assistedExecutionResponse: {
      mode: 'manual_output',
      confirmed: true,
      command: 'pnpm create vite . --template react-ts; pnpm install',
      output: 'Scaffolding project in apps/web... Done.',
      exitCode: 0,
      respondedAt: new Date().toISOString(),
    },
  }
  stepRes = await runPhase1_5Scaffolding(state, deps)
  const savedLessons = await loadScaffoldingLessons({ store: memStore })
  assert.strictEqual(savedLessons.length, 1, 'Debe haber guardado la lección aprendida en Engram (scope: scaffolding)')
  assert.ok(savedLessons[0].fixRule.includes('Usar ; en lugar de &&'))
  assert.strictEqual(stepRes.scaffoldingCursor?.projectIndex, 0)
  assert.strictEqual(stepRes.scaffoldingCursor?.step, 'initial_build', 'Debe pausar en HITL obligatorio de build inicial')
  assert.strictEqual(stepRes.scaffoldingCursor?.hitlTrigger, 'mandatory_initial_build')
  state = { ...state, ...stepRes }

  // Turno 3: Usuario confirma build inicial del proyecto 1 -> avanza a proyecto 2 (api), inyecta lección Engram en su contexto y pausa en initial_build de proyecto 2
  state = {
    ...state,
    pendingAssistedExecution: null,
    assistedExecutionResponse: {
      mode: 'manual_output',
      confirmed: true,
      command: 'pnpm run build',
      output: 'vite v5 built in 420ms',
      exitCode: 0,
      respondedAt: new Date().toISOString(),
    },
  }
  stepRes = await runPhase1_5Scaffolding(state, deps)
  assert.strictEqual(stepRes.scaffoldingCursor?.projectIndex, 1, 'Debe avanzar al proyecto 2 (api)')
  assert.strictEqual(stepRes.scaffoldingCursor?.step, 'initial_build', 'Proyecto 2 debe llegar al HITL obligatorio de build inicial')
  assert.ok(
    lessonsSeenByLlm[1]?.includes('Usar ; en lugar de &&'),
    'El contexto variable del proyecto 2 debe recibir automáticamente la lección aprendida en Engram',
  )
  state = { ...state, ...stepRes }

  // Turno 4: Usuario confirma build inicial del proyecto 2 -> cierra Fase 1.5 y acota visibilidad de componentes por rootDir
  state = {
    ...state,
    pendingAssistedExecution: null,
    assistedExecutionResponse: {
      mode: 'manual_output',
      confirmed: true,
      command: 'go build ./...',
      output: 'Build succeeded',
      exitCode: 0,
      respondedAt: new Date().toISOString(),
    },
  }
  stepRes = await runPhase1_5Scaffolding(state, deps)
  assert.strictEqual(stepRes.phase1_5ScaffoldingCompleted, true, 'Debe completar Fase 1.5 tras validar todos los proyectos')
  assert.strictEqual(stepRes.currentPhase, '2_TECHNICAL_DESIGN_GATE', 'Debe pasar a Fase 2')
  assert.strictEqual(stepRes.scaffoldingCursor, null)
  assert.strictEqual(stepRes.componentsGraph?.comp_ui.projectRootDir, 'apps/web')
  assert.strictEqual(
    stepRes.componentsGraph?.comp_ui.targetPath,
    undefined,
    'Fase 1.5 no debe fabricar rutas sintéticas sin extensión antes de Fase 2',
  )
  assert.strictEqual(stepRes.componentsGraph?.comp_api.projectRootDir, 'services/api')
  assert.strictEqual(
    stepRes.componentsGraph?.comp_api.targetPath,
    undefined,
    'Fase 1.5 no debe fabricar rutas sintéticas sin extensión antes de Fase 2',
  )
  assert.ok(
    executedCli.length > 0 && executedCli.every((e) => e.shell === 'powershell'),
    'Cada comando enviado a Tether debe pasar explícitamente el shell/intérprete correspondiente',
  )

  console.log('✓ Test 2: Multi-proyecto, 1 intento Tether, HITL + aprendizaje Engram, build HITL obligatorio y visibilidad acotada verificados.')

  // 4. Regresión: normalización de rootDir nunca usa descripciones largas y el botón de aprobación directa de Fase 1 hace cortocircuito sin relanzar LLM
  const clampedRoot = normalizeProjectRootDir(
    'aplicacion-web-progresiva-pwa-spa-de-organizacion-personal-tablero-kanban-y-notas-tematicas-local-first',
    'app',
  )
  assert.ok(clampedRoot.length <= 40, `normalizeProjectRootDir debe evitar nombres de carpeta gigantes (obtenido: ${clampedRoot})`)

  const directApproveState = {
    sessionId: 0,
    threadId: 'test-p1-shortcircuit',
    currentPhase: '1_STRATEGY_AND_PLAN',
    activeSkill: 'GovernanceProject_Planner',
    phase0Data: {
      step1: {
        featureTitle: 'Aplicación Web Progresiva (PWA/SPA) de Organización Personal',
        rawBusinessLanguageText: 'Nombre del proyecto: `workboard-ai-app`. Tablero Kanban local-first.',
        needsList: [],
      },
      step2: {
        marketStandard: 'PWA',
        currentSituation: { title: 'As-Is', description: '', limitationsOrCapabilities: [] },
        desiredSituation: { title: 'To-Be', description: '', limitationsOrCapabilities: [] },
      },
      step3: { featureComponentMappings: [] },
    },
    componentsGraph: {
      comp_kanban: {
        id: 'comp_kanban',
        name: 'Kanban Board',
        description: 'Tablero',
        dependsOn: [],
        status: 'READY',
      },
    },
    projects: [],
    messages: [{ role: 'user', content: PHASE1_DIRECT_APPROVAL_MARKER }],
  } as unknown as SDLCStateType

  const confirmStart = Date.now()
  const confirmRes = await node_phase1_confirm_framework(directApproveState)
  const confirmElapsed = Date.now() - confirmStart
  assert.strictEqual(confirmRes.phase1FrameworkAgreed, true)
  assert.strictEqual(confirmRes.phase1_5ScaffoldingCompleted, false)
  assert.strictEqual(confirmRes.currentPhase, '1_5_PROJECT_SCAFFOLDING')
  assert.strictEqual(confirmRes.projects?.[0]?.rootDir, 'workboard-ai-app', 'Debe usar el slug corto real workboard-ai-app, nunca la descripción larga')
  assert.ok(confirmElapsed < 2000, `El cortocircuito de aprobación directa debe ser inmediato (tardó ${confirmElapsed}ms)`)
  console.log('✓ Test 3: Cortocircuito de aprobación directa Fase 1 y nombre corto de proyecto (workboard-ai-app) verificados.')

  // 5. Regresión: reanudación de HITL en Fase 1.5 nunca repite Fase 1 ni resetea `scaffoldingCursor`
  const stalledP15 = resolveStalledSdlcRecovery(
    {
      currentPhase: '1_5_PROJECT_SCAFFOLDING',
      discoveryCompleted: false, // incluso si faltara en checkpoint, no debe regresar a Fase 0/1
      phase1FrameworkAgreed: true,
      phase1_5ScaffoldingCompleted: false,
      scaffoldingCursor: { projectIndex: 0, step: 'base_scaffold', interpreter: 'powershell' },
      pendingAssistedExecution: {
        requestId: 'p15_hitl_1',
        phase: '1_5_PROJECT_SCAFFOLDING',
        command: 'pnpm create vite workboard-ai-app --template lit-ts',
        reason: 'HITL',
        requestedAt: new Date().toISOString(),
      },
    },
    '1_5_PROJECT_SCAFFOLDING',
    { sessionId: 1 },
  )
  assert.strictEqual(stalledP15.asNode, 'phase3_assisted_execution', 'Fase 1.5 debe reanudar sin volver a Fase 1')
  assert.strictEqual(stalledP15.patch.scaffoldingCursor?.step, 'base_scaffold', 'Debe preservar scaffoldingCursor exacto')

  const p1AlreadyApprovedRes = await node_phase1_confirm_framework({
    ...directApproveState,
    currentPhase: '1_5_PROJECT_SCAFFOLDING',
    phase1FrameworkAgreed: true,
    phase1_5ScaffoldingCompleted: false,
    scaffoldingCursor: { projectIndex: 0, step: 'extra_dirs', interpreter: 'powershell' },
  } as unknown as SDLCStateType)
  assert.strictEqual(p1AlreadyApprovedRes.currentPhase, '1_5_PROJECT_SCAFFOLDING')
  assert.strictEqual(p1AlreadyApprovedRes.scaffoldingCursor, undefined, 'No debe resetear scaffoldingCursor a null')

  // 6. Regresión: extra_dirs nunca intenta recrear la carpeta raíz del proyecto ni carpetas ya creadas por el generador
  const extraDirsPlan = await planExtraDirsWithLlm({
    state: {},
    project: {
      projectId: 'web',
      name: 'Workboard',
      rootDir: 'workboard-ai-app',
      runtime: 'node',
      archetype: 'WEB_APP',
      frameworkTitle: 'Vite + Lit',
      hasUI: true,
      wbsDirectories: ['workboard-ai-app', 'workboard-ai-app/src', 'workboard-ai-app/tests'],
    },
    interpreter: 'powershell',
    existingEntriesOutput: 'src\npublic\npackage.json\n',
    scaffoldingLessonsMarkdown: '',
  })
  assert.strictEqual(extraDirsPlan.needed, true)
  assert.ok(!extraDirsPlan.command?.includes('workboard-ai-app'), `No debe intentar crear workboard-ai-app otra vez (cmd: ${extraDirsPlan.command})`)
  assert.ok(!extraDirsPlan.command?.includes('"src"'), `No debe intentar recrear src si ya existe (cmd: ${extraDirsPlan.command})`)
  assert.ok(extraDirsPlan.command?.includes('tests'), `Debe crear únicamente las carpetas faltantes como tests (cmd: ${extraDirsPlan.command})`)

  // 7. Regresión: evaluación de salida de generador detecta éxito (0 errors) y `scaffoldCompleted: true`
  const genAnalysis = await analyzeCommandOutputWithLlm({
    purpose: 'Scaffolding base de workboard-ai-app',
    command: 'pnpm create vite workboard-ai-app --template lit-ts',
    output: 'Scaffolding project in C:\\ws\\workboard-ai-app...\nDone. Now run:\n  cd workboard-ai-app\n  pnpm install\n0 errors',
    exitCode: 0,
    project: {
      projectId: 'web',
      name: 'Workboard',
      rootDir: 'workboard-ai-app',
      runtime: 'node',
      archetype: 'WEB_APP',
      frameworkTitle: 'Vite + Lit',
      hasUI: true,
    },
  })
  assert.strictEqual(genAnalysis.ok, true, 'Salida exitosa del generador con 0 errors debe evaluarse como ok=true')
  assert.strictEqual(genAnalysis.scaffoldCompleted, true, 'Debe detectar que el generador ya completó el scaffolding base')
  console.log('✓ Test 4: Anti-regresión HITL Fase 1.5 (sin repetir Fase 1, sin recrear carpeta raíz y evaluación de salida de generador) verificada.')

  console.log('--- Todas las pruebas de Fase 1.5 redefinida pasaron con éxito ---')
}

runTests().catch((err) => {
  console.error('Error en pruebas de Fase 1.5 redefinida:', err)
  process.exit(1)
})
