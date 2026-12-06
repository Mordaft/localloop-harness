import assert from 'node:assert'
import { InMemoryEngramStore } from '../src/memory/engram-memory'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import {
  runPhase1_5Scaffolding,
  type Phase1_5Dependencies,
} from '../src/agent/sdlc/nodes/phase1-5-scaffolding'
import {
  alignProjectsWithComponentNamespaces,
  analyzeCommandOutputWithLlm,
  buildCreateProjectDirCommand,
  isInstallOnlyWithoutBuild,
  normalizeProjectRootDir,
  pascalCaseToKebabCase,
  planExtraDirsWithLlm,
  wrapCommandInProjectDir,
} from '../src/agent/sdlc/scaffold/phase1-5-runner'
import { getVirtualFile } from '../src/fs/workspace-fs'
import { resolveStalledSdlcRecovery } from '../src/worker/session-runner'
import {
  node_phase1_confirm_framework,
  node_phase1_strategy_and_plan,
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

  // 8. Regresión: Alcance estricto de Fase 1 (solo planificación: proyectos+tecnología, módulos/componentes justificados, relaciones, orden lógico DAG y aprobación formal sin contratos/datos/carpetas/código/ejecuciones)
  {
    const phase1PlanRes = await node_phase1_strategy_and_plan({
      ...directApproveState,
      phase1FrameworkAgreed: false,
      phase1_5ScaffoldingCompleted: false,
      technicalDesigns: {},
      gatekeeperDecisions: {},
      messages: [],
    } as unknown as SDLCStateType)

    const proposal = phase1PlanRes.phase1ProposalDraft || ''
    assert.ok(proposal.includes('Proyectos de la Solución') || proposal.includes('Resumen de Proyectos Planificados'), 'Fase 1 debe listar proyectos planificados')
    assert.ok(proposal.includes('Para qué se define'), 'Fase 1 debe justificar para qué se define cada módulo/componente')
    assert.ok(proposal.includes('```mermaid'), 'Fase 1 debe incluir el orden lógico de implementación en diagrama Mermaid DAG')
    assert.ok(/coherente y completa/i.test(proposal), 'Fase 1 debe solicitar aprobación formal de coherencia y completitud')
    assert.ok(!proposal.includes('Contratos Técnicos Base'), 'Fase 1 NO debe incluir sección de contratos técnicos')
    assert.ok(!proposal.includes('```yaml'), 'Fase 1 NO debe incluir contratos YAML')
    assert.ok(!proposal.includes('setup.cmd'), 'Fase 1 NO debe proponer scripts de ejecución/scaffolding')
    assert.deepStrictEqual(
      Object.keys(phase1PlanRes.technicalDesigns || {}),
      [],
      'Fase 1 NO debe pre-generar diseños técnicos ni contratos prematuros (corresponden a Fase 2)',
    )

    const confirmText = confirmRes.messages?.[confirmRes.messages.length - 1]?.content
    assert.ok(
      typeof confirmText === 'string' && /coherente y completa/i.test(confirmText),
      'La salida de aprobación de Fase 1 debe confirmar formalmente que la solución es coherente y completa',
    )
    assert.ok(
      typeof confirmText === 'string' && !confirmText.includes('→ carpeta'),
      'La salida de aprobación de Fase 1 no debe anunciar creación de carpetas dentro de Fase 1',
    )
    console.log('✓ Test 5: Alcance estricto de Fase 1 (sin contratos/datos/carpetas/código y aprobación exclusivamente formal) verificado.')
  }

  // 9. Regresión: derivación de nombre/carpeta de proyecto desde el namespace raíz PascalCase de los componentes en kebab-case
  {
    assert.strictEqual(pascalCaseToKebabCase('PersonalWorkboard'), 'personal-workboard')
    assert.strictEqual(pascalCaseToKebabCase('Workboard'), 'workboard')
    assert.strictEqual(pascalCaseToKebabCase('BillingERP'), 'billing-erp')
    assert.strictEqual(pascalCaseToKebabCase('HTTPServer'), 'http-server')
    assert.strictEqual(normalizeProjectRootDir('PersonalWorkboard', 'web'), 'personal-workboard')

    // Caso exacto de captura: proyecto declarado como "web" pero componentes bajo namespace "Workboard.*"
    const workboardGraph: Record<string, any> = {
      'Workboard.Domain.Core': { id: 'Workboard.Domain.Core', name: 'Core', description: '', dependsOn: [], status: 'READY', projectId: 'web' },
      'Workboard.Domain.Policies': { id: 'Workboard.Domain.Policies', name: 'Policies', description: '', dependsOn: ['Workboard.Domain.Core'], status: 'BLOCKED', projectId: 'web' },
      'Workboard.Application.UseCases': { id: 'Workboard.Application.UseCases', name: 'UseCases', description: '', dependsOn: ['Workboard.Domain.Core'], status: 'BLOCKED', projectId: 'web' },
    }
    const workboardConfirm = await node_phase1_confirm_framework({
      ...directApproveState,
      componentsGraph: workboardGraph,
      projects: [
        {
          projectId: 'web',
          name: 'Workboard — PWA/SPA Local-First',
          rootDir: 'web',
          runtime: 'node',
          archetype: 'WEB_APP',
          frameworkTitle: 'Vanilla TypeScript + Vite',
          hasUI: true,
          componentIds: Object.keys(workboardGraph),
        },
      ],
      messages: [{ role: 'user', content: PHASE1_DIRECT_APPROVAL_MARKER }],
    } as unknown as SDLCStateType)

    assert.strictEqual(workboardConfirm.projects?.[0]?.projectId, 'workboard', 'Debe derivar projectId "workboard" desde Workboard.*')
    assert.strictEqual(workboardConfirm.projects?.[0]?.rootDir, 'workboard', 'Debe derivar rootDir "workboard" desde Workboard.* en vez de "web"')
    assert.strictEqual(workboardConfirm.componentsGraph?.['Workboard.Domain.Core']?.projectId, 'workboard')
    assert.strictEqual(workboardConfirm.componentsGraph?.['Workboard.Domain.Core']?.projectRootDir, 'workboard')

    // Caso PascalCase compuesto: PersonalWorkboard.* -> personal-workboard
    const personalGraph: Record<string, any> = {
      'PersonalWorkboard.Domain.Core': { id: 'PersonalWorkboard.Domain.Core', projectId: 'web' },
      'PersonalWorkboard.Ui.Kanban': { id: 'PersonalWorkboard.Ui.Kanban', projectId: 'web' },
    }
    const alignedPersonal = alignProjectsWithComponentNamespaces(
      [
        {
          projectId: 'web',
          name: 'web',
          rootDir: 'web',
          runtime: 'node',
          archetype: 'WEB_APP',
          frameworkTitle: 'Vite + TS',
          hasUI: true,
          componentIds: Object.keys(personalGraph),
        },
      ],
      personalGraph,
    )
    assert.strictEqual(alignedPersonal[0].projectId, 'personal-workboard')
    assert.strictEqual(alignedPersonal[0].rootDir, 'personal-workboard')
    assert.strictEqual(alignedPersonal[0].name, 'PersonalWorkboard')
    assert.strictEqual(personalGraph['PersonalWorkboard.Domain.Core'].projectRootDir, 'personal-workboard')

    // Caso multi-proyecto compartiendo raíz: Workboard.Web.* y Workboard.Api.* -> workboard-web y workboard-api
    const multiSharedGraph: Record<string, any> = {
      'Workboard.Web.Kanban': { id: 'Workboard.Web.Kanban', projectId: 'p1' },
      'Workboard.Api.Sync': { id: 'Workboard.Api.Sync', projectId: 'p2' },
    }
    const alignedMulti = alignProjectsWithComponentNamespaces(
      [
        { projectId: 'p1', name: 'Web', rootDir: 'p1', runtime: 'node', archetype: 'WEB_APP', frameworkTitle: 'Vite', hasUI: true, componentIds: ['Workboard.Web.Kanban'] },
        { projectId: 'p2', name: 'Api', rootDir: 'p2', runtime: 'go', archetype: 'API_SERVICE', frameworkTitle: 'Go', hasUI: false, componentIds: ['Workboard.Api.Sync'] },
      ],
      multiSharedGraph,
    )
    assert.strictEqual(alignedMulti[0].rootDir, 'workboard-web')
    assert.strictEqual(alignedMulti[1].rootDir, 'workboard-api')
    console.log('✓ Test 6: Derivación de projectId/rootDir desde namespace PascalCase de componentes (kebab-case) verificada.')
  }

  // 10. Regresión: Evidencias completas de los 3 pasos en EVIDENCIA_SCAFFOLDING.md + rechazo de `pnpm install` sin build real en Paso 3
  {
    const webEvidenceMd = getVirtualFile('.localloop/apps/web/doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md') || ''
    assert.ok(
      webEvidenceMd.includes('## 1. Creación del Proyecto con Generador (Scaffolding Base)'),
      'EVIDENCIA_SCAFFOLDING.md (web) debe incluir la evidencia del Paso 1 (Generador)',
    )
    assert.ok(
      webEvidenceMd.includes('Intento realizado (A):') &&
        webEvidenceMd.includes('pnpm create vite . --template react-ts && pnpm install'),
      'La evidencia del Paso 1 (web) debe documentar el intento automático previo (A)',
    )
    assert.ok(
      webEvidenceMd.includes('Resultado del intento previo (B):') &&
        webEvidenceMd.includes("The token '&&' is not a valid statement separator"),
      'La evidencia del Paso 1 (web) debe documentar el resultado de fallo previo (B)',
    )
    assert.ok(
      webEvidenceMd.includes('Justificación de acceso a HITL:') &&
        webEvidenceMd.includes('se accedió al flujo HITL'),
      'La evidencia del Paso 1 (web) debe incluir la justificación explícita de acceso a HITL',
    )
    assert.ok(
      webEvidenceMd.includes('Ejecución confirmada (C):') &&
        webEvidenceMd.includes('pnpm create vite . --template react-ts; pnpm install'),
      'La evidencia del Paso 1 (web) debe conservar el comando ejecutado en HITL (C)',
    )
    assert.ok(
      webEvidenceMd.includes('Resultado confirmado (D):') &&
        webEvidenceMd.includes('Scaffolding project in apps/web... Done.'),
      'La evidencia del Paso 1 (web) debe conservar el resultado confirmado OK en HITL (D)',
    )
    assert.ok(
      webEvidenceMd.includes('### Lecciones aprendidas (E)') &&
        webEvidenceMd.includes('Usar ; en lugar de && para encadenar comandos en PowerShell'),
      'La evidencia del Paso 1 (web) debe registrar la lección aprendida anotada en Engram (E)',
    )
    assert.ok(
      webEvidenceMd.includes('## 2. Evaluación y Creación de Carpetas Adicionales'),
      'EVIDENCIA_SCAFFOLDING.md (web) debe incluir la evidencia del Paso 2 (Carpetas adicionales)',
    )
    assert.ok(
      webEvidenceMd.includes('New-Item -ItemType Directory -Force -Path "src\\domain","src\\application"') &&
        webEvidenceMd.includes('Acceso a HITL:** No requerido'),
      'La evidencia del Paso 2 (web) debe conservar el comando automático y confirmar que no requirió HITL',
    )
    assert.ok(
      webEvidenceMd.includes('## 3. Primer Build de la Estructura Inicial (HITL)'),
      'EVIDENCIA_SCAFFOLDING.md (web) debe incluir la evidencia del Paso 3 (Primer build)',
    )
    assert.ok(
      webEvidenceMd.includes('HITL obligatorio por política de Fase 1.5') &&
        webEvidenceMd.includes('vite v5 built in 420ms'),
      'La evidencia del Paso 3 (web) debe justificar el HITL obligatorio e incluir la salida del build inicial',
    )

    const apiEvidenceMd = getVirtualFile('.localloop/services/api/doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md') || ''
    assert.ok(
      apiEvidenceMd.includes('## 1. Creación del Proyecto con Generador (Scaffolding Base)') &&
        apiEvidenceMd.includes('go mod init billing-api'),
      'EVIDENCIA_SCAFFOLDING.md (api) debe incluir la evidencia del Paso 1 ejecutado por Tether',
    )
    assert.ok(
      apiEvidenceMd.includes('## 2. Evaluación y Creación de Carpetas Adicionales') &&
        apiEvidenceMd.includes('no fue necesario crear carpetas adicionales'),
      'EVIDENCIA_SCAFFOLDING.md (api) debe documentar explícitamente la evaluación del Paso 2 incluso cuando no se requieren carpetas',
    )
    assert.ok(
      apiEvidenceMd.includes('## 3. Primer Build de la Estructura Inicial (HITL)') &&
        apiEvidenceMd.includes('go build ./...'),
      'EVIDENCIA_SCAFFOLDING.md (api) debe incluir la evidencia del Paso 3',
    )

    // Guardrail Paso 3: rechazar salida de solo `pnpm install` (caso real Prueba 29)
    const installOnlyOut =
      'Packages: +18\n++++++++++++++++++\ndevDependencies:\n+ typescript 7.0.2\n+ vite 8.4.1\nDone in 710ms using pnpm v12.16.1'
    assert.strictEqual(
      isInstallOnlyWithoutBuild('cd personal-workboard/ && pnpm install', installOnlyOut),
      true,
      'Debe detectar que `pnpm install` sin compilación NO es un build real',
    )
    assert.strictEqual(
      isInstallOnlyWithoutBuild('pnpm run build', 'vite v8.4.1 building for production...\ndist/index.html\nbuilt in 520ms'),
      false,
      'Debe aceptar una salida de build real de Vite',
    )

    const installRejectedAnalysis = await analyzeCommandOutputWithLlm({
      purpose: 'Build básico inicial',
      command: 'cd personal-workboard/ && pnpm install',
      output: installOnlyOut,
      exitCode: 0,
      requireBuildVerification: true,
      project: {
        projectId: 'personal-workboard',
        name: 'PersonalWorkboard',
        rootDir: 'personal-workboard',
        runtime: 'node',
        archetype: 'WEB_APP',
        frameworkTitle: 'Vanilla TypeScript + Vite',
        hasUI: true,
        packageManager: 'pnpm',
        buildCmd: 'pnpm run build',
      },
    })
    assert.strictEqual(
      installRejectedAnalysis.ok,
      false,
      'analyzeCommandOutputWithLlm con requireBuildVerification=true debe rechazar una salida de solo pnpm install',
    )

    // También en runPhase1_5Scaffolding: enviar solo `pnpm install` en initial_build debe re-pausar en HITL (no marcar completado)
    const buildState = createBaseState({
      projects: [
        {
          projectId: 'personal-workboard',
          name: 'PersonalWorkboard',
          rootDir: 'personal-workboard',
          runtime: 'node',
          archetype: 'WEB_APP',
          frameworkTitle: 'Vanilla TypeScript + Vite',
          hasUI: true,
          packageManager: 'pnpm',
          buildCmd: 'pnpm run build',
          baseScaffoldValidated: true,
          extraDirsValidated: true,
        },
      ],
      scaffoldingCursor: {
        projectIndex: 0,
        step: 'initial_build',
        interpreter: 'powershell',
        hitlTrigger: 'mandatory_initial_build',
      },
      assistedExecutionResponse: {
        mode: 'manual_output',
        confirmed: true,
        command: 'cd personal-workboard/ && pnpm install',
        output: installOnlyOut,
        exitCode: 0,
        respondedAt: new Date().toISOString(),
      },
    })
    const rejectedBuildRes = await runPhase1_5Scaffolding(buildState, {
      ...deps,
      // Incluso si el analizador LLM devolviera ok:true, la salvaguarda determinista lo bloquea
      analyzeOutput: async () => ({ ok: true, summary: 'Install ok' }),
    })
    assert.strictEqual(
      rejectedBuildRes.phase1_5ScaffoldingCompleted,
      false,
      'No debe completar Fase 1.5 si el usuario solo ejecutó pnpm install sin build',
    )
    assert.strictEqual(
      rejectedBuildRes.scaffoldingCursor?.step,
      'initial_build',
      'Debe permanecer en initial_build solicitando el build real',
    )
    console.log('✓ Test 7: Evidencia completa de los 3 pasos en EVIDENCIA_SCAFFOLDING.md y rechazo de install-only en Paso 3 verificados.')
  }

  console.log('--- Todas las pruebas de Fase 1.5 redefinida pasaron con éxito ---')
}

runTests().catch((err) => {
  console.error('Error en pruebas de Fase 1.5 redefinida:', err)
  process.exit(1)
})
