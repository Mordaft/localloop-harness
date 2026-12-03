import assert from 'node:assert'
import {
  hasExplicitFileExtension,
  isTestFilePath,
  resolveComponentProjectContext,
} from '../src/agent/sdlc/project-paths'
import { buildComponentScaffoldContract } from '../src/agent/context/context-assembler'
import { generateComponentCode } from '../src/agent/sdlc/codegen/component-codegen'
import { evaluateFileWritePolicy } from '../src/agent/sdlc/guardrails/role-policy'
import { resolveComponentUnitTestCommand } from '../src/agent/sdlc/verification/assisted-execution'
import { node_phase3_implement_component } from '../src/agent/sdlc/nodes/phase3-construction'
import type { ComponentNode, ProjectWorkspaceSpec, SDLCStateType } from '../src/agent/sdlc-state'

async function runTests() {
  console.log('--- Pruebas: Acotación Multi-Proyecto de Tests Unitarios y Extensiones por Fichero ---')

  const projects: ProjectWorkspaceSpec[] = [
    {
      projectId: 'web',
      name: 'Workboard AI Web',
      rootDir: 'workboard-ai-app',
      sourceDirectory: 'src',
      testDirectory: 'src/tests',
      runtime: 'node',
      archetype: 'WEB_APP',
      frameworkTitle: 'Vite + Lit + TypeScript',
      hasUI: true,
      packageManager: 'pnpm',
      interpreter: 'powershell',
      componentIds: ['create_card'],
      testCmd: 'pnpm exec vitest run',
    },
    {
      projectId: 'api',
      name: 'Billing API',
      rootDir: 'services/api',
      sourceDirectory: 'app',
      testDirectory: 'tests',
      runtime: 'python',
      archetype: 'API_SERVICE',
      frameworkTitle: 'FastAPI + Python',
      hasUI: false,
      interpreter: 'bash',
      componentIds: ['billing_engine'],
      testCmd: 'pytest',
    },
  ]

  const webComp: ComponentNode = {
    id: 'create_card',
    name: 'Create Card',
    description: 'Crea tarjetas en el tablero local-first',
    dependsOn: [],
    status: 'DESIGN_APPROVED',
    projectId: 'web',
    projectRootDir: 'workboard-ai-app',
  }

  const apiComp: ComponentNode = {
    id: 'billing_engine',
    name: 'Billing Engine',
    description: 'Calcula facturación en backend Python',
    dependsOn: [],
    status: 'DESIGN_APPROVED',
    projectId: 'api',
    projectRootDir: 'services/api',
  }

  const globalScaffold = {
    runtime: 'node' as const,
    archetype: 'WEB_APP' as const,
    frameworkTitle: 'Vite + Lit + TypeScript',
    hasUI: true,
    packageManager: 'pnpm',
    componentDirectory: 'workboard-ai-app/src',
    serviceDirectory: 'workboard-ai-app/src',
    testDirectory: 'workboard-ai-app/tests',
    fileExtension: '.ts',
    manifestFiles: [],
    configFiles: [],
    skeletonFiles: [],
    dependencies: { runtime: {}, devOrTest: { vitest: '^2.0.0' } },
    testing: {
      unitTestRunner: 'vitest',
      unitTestDir: 'workboard-ai-app/tests',
      e2eTestRunner: 'playwright',
      e2eTestDir: 'workboard-ai-app/tests',
    },
    lifecycle: {
      setupCmd: 'pnpm install',
      setupSh: 'pnpm install',
      startCmd: 'pnpm dev',
      startSh: 'pnpm dev',
      testCmd: 'pnpm exec vitest run',
      testSh: 'pnpm exec vitest run',
    },
  }

  // 1. Resolución independiente de carpetas de código fuente y tests por proyecto
  const webCtx = resolveComponentProjectContext(webComp, { projects, projectScaffold: globalScaffold })
  assert.strictEqual(webCtx.projectRootDir, 'workboard-ai-app')
  assert.strictEqual(webCtx.sourceDir, 'workboard-ai-app/src')
  assert.strictEqual(webCtx.testDir, 'workboard-ai-app/src/tests')

  const apiCtx = resolveComponentProjectContext(apiComp, { projects, projectScaffold: globalScaffold })
  assert.strictEqual(apiCtx.projectRootDir, 'services/api')
  assert.strictEqual(apiCtx.sourceDir, 'services/api/app')
  assert.strictEqual(apiCtx.testDir, 'services/api/tests')
  assert.ok(!apiCtx.testDir.includes('workboard-ai-app'), 'El proyecto API nunca debe heredar el testDir del proyecto Web')
  console.log('✓ Test 1: resolveComponentProjectContext aísla sourceDir y testDir por proyecto en soluciones multi-proyecto.')

  // 2. Contrato de scaffolding acotado por proyecto
  const webContract = buildComponentScaffoldContract({
    component: webComp,
    phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
    scaffold: globalScaffold,
    projects,
  })
  assert.strictEqual(webContract.directoryConstraints.baseDir, 'workboard-ai-app/src')
  assert.strictEqual(webContract.directoryConstraints.testDir, 'workboard-ai-app/src/tests')

  const apiContract = buildComponentScaffoldContract({
    component: apiComp,
    phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
    scaffold: globalScaffold,
    projects,
  })
  assert.strictEqual(apiContract.directoryConstraints.baseDir, 'services/api/app')
  assert.strictEqual(apiContract.directoryConstraints.testDir, 'services/api/tests')
  assert.strictEqual(apiContract.runtimeConstraints.runtime, 'python')
  console.log('✓ Test 2: buildComponentScaffoldContract acota baseDir, testDir y runtime al proyecto propietario.')

  // 3. generateComponentCode ubica tests dentro del proyecto y calcula imports relativos válidos
  const webGen = generateComponentCode(webComp, {
    projectScaffold: globalScaffold,
    targetPath: 'workboard-ai-app/src/components/create_card.ts',
    projectRootDir: webCtx.projectRootDir,
    testDir: webCtx.testDir,
  })
  const webTestFile = webGen.files.find((f) => isTestFilePath(f.path, webCtx.testDir))
  assert.ok(webTestFile, 'Debe generar archivo de test unitario')
  assert.strictEqual(webTestFile!.path, 'workboard-ai-app/src/tests/create_card.test.ts')
  assert.ok(
    webTestFile!.content.includes("from '../components/create_card'"),
    `El import relativo del test debe apuntar a ../components/create_card (obtenido: ${webTestFile!.content})`,
  )

  const pyGen = generateComponentCode(apiComp, {
    targetPath: 'services/api/app/billing_engine.py',
    projectRootDir: apiCtx.projectRootDir,
    testDir: apiCtx.testDir,
  })
  const pyTestFile = pyGen.files.find((f) => isTestFilePath(f.path, apiCtx.testDir))
  assert.ok(pyTestFile, 'Debe generar archivo de test Python')
  assert.strictEqual(pyTestFile!.path, 'services/api/tests/test_billing_engine.py')
  console.log('✓ Test 3: generateComponentCode genera tests dentro del testDir de cada proyecto con imports relativos válidos.')

  // 4. Guardrail de Fase 3: bloquea escrituras fuera de projectRootDir y ficheros sin extensión
  const outOfProjectTest = evaluateFileWritePolicy({
    roleId: 'Component_Implementer',
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    path: 'tests/create_card.test.ts',
    projectRootDir: 'workboard-ai-app',
  })
  assert.strictEqual(outOfProjectTest.allowed, false, 'Debe bloquear tests en la raíz del workspace fuera de workboard-ai-app/')

  const extensionlessSrc = evaluateFileWritePolicy({
    roleId: 'Component_Implementer',
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    path: 'workboard-ai-app/src/create_card',
    projectRootDir: 'workboard-ai-app',
  })
  assert.strictEqual(extensionlessSrc.allowed, false, 'Debe bloquear ficheros fuente sin extensión')

  for (const validPath of [
    'workboard-ai-app/src/tests/create_card.test.ts',
    'workboard-ai-app/src/components/card.tsx',
    'workboard-ai-app/src/styles/card.css',
    'workboard-ai-app/Dockerfile',
    'workboard-ai-app/.gitignore',
  ]) {
    const decision = evaluateFileWritePolicy({
      roleId: 'Component_Implementer',
      sdlcPhase: '3_COMPONENT_CONSTRUCTION',
      path: validPath,
      projectRootDir: 'workboard-ai-app',
    })
    assert.strictEqual(decision.allowed, true, `Debe permitir ${validPath} (rechazado por: ${decision.reason})`)
  }
  assert.strictEqual(hasExplicitFileExtension('workboard-ai-app/src/Dexie'), false)
  assert.strictEqual(hasExplicitFileExtension('workboard-ai-app/src/db/dexie.ts'), true)
  console.log('✓ Test 4: Guardrail Fase 3 bloquea rutas fuera de projectRootDir y ficheros sin extensión, permitiendo múltiples extensiones válidas.')

  // 5. resolveComponentUnitTestCommand acota la ejecución CLI al rootDir del proyecto propietario
  const webCmd = resolveComponentUnitTestCommand(
    'create_card',
    {
      ...webComp,
      files: [{ path: 'workboard-ai-app/src/tests/create_card.test.ts', content: "import { describe } from 'vitest'" }],
    },
    { projects, projectScaffold: globalScaffold },
  )
  assert.ok(
    webCmd.includes('Push-Location "workboard-ai-app"') && webCmd.includes('pnpm exec vitest run src/tests/create_card.test.ts'),
    `Comando web debe ejecutarse dentro de workboard-ai-app con ruta relativa (obtenido: ${webCmd})`,
  )

  const apiCmd = resolveComponentUnitTestCommand(
    'billing_engine',
    {
      ...apiComp,
      targetPath: 'services/api/app/billing_engine.py',
      files: [{ path: 'services/api/tests/test_billing_engine.py', content: 'def test_ok(): assert True' }],
    },
    { projects, projectScaffold: globalScaffold },
  )
  assert.ok(
    apiCmd.includes('cd "services/api"') && apiCmd.includes('pytest tests/test_billing_engine.py'),
    `Comando API debe ejecutarse dentro de services/api con pytest (obtenido: ${apiCmd})`,
  )
  console.log('✓ Test 5: resolveComponentUnitTestCommand acota el comando al rootDir, intérprete y runtime de cada proyecto.')

  // 6. node_phase3_implement_component en modo fallback: nunca escribe en tests/ raíz ni crea archivos sin extensión
  const mockState = {
    sessionId: 0,
    threadId: 'test-p3-multiproject',
    currentPhase: '3_COMPONENT_CONSTRUCTION',
    activeSkill: 'Component_Implementer',
    activeComponentId: 'create_card',
    projects,
    projectScaffold: globalScaffold,
    componentsGraph: {
      create_card: {
        ...webComp,
        // Simula el bug anterior donde comp.targetPath llegaba sin extensión
        targetPath: 'workboard-ai-app/src/create_card',
      },
    },
    technicalDesigns: {},
    unitEvidences: {},
    progressEvents: [],
    messages: [],
  } as unknown as SDLCStateType

  const p3Res = await node_phase3_implement_component(mockState)
  const generatedPaths = p3Res.componentsGraph?.create_card?.targetPaths || []
  assert.ok(generatedPaths.length >= 2, `Debe generar implementación y test (obtenido: ${JSON.stringify(generatedPaths)})`)
  for (const p of generatedPaths) {
    assert.ok(p.startsWith('workboard-ai-app/'), `Todos los ficheros deben permanecer dentro de workboard-ai-app/ (obtenido: ${p})`)
    assert.ok(!p.startsWith('tests/'), `Ningún test debe crearse en la raíz tests/ (obtenido: ${p})`)
    assert.ok(hasExplicitFileExtension(p), `Todos los ficheros deben tener extensión explícita (obtenido: ${p})`)
  }
  assert.ok(
    generatedPaths.some((p) => p === 'workboard-ai-app/src/tests/create_card.test.ts'),
    `El test unitario debe ubicarse en workboard-ai-app/src/tests/create_card.test.ts (obtenido: ${JSON.stringify(generatedPaths)})`,
  )
  console.log('✓ Test 6: node_phase3_implement_component genera código y tests exclusivamente dentro del proyecto y con extensión explícita.')

  console.log('--- Todas las pruebas de acotación multi-proyecto de Fase 3 pasaron con éxito ---')
}

runTests().catch((err) => {
  console.error('Error en pruebas de acotación multi-proyecto de Fase 3:', err)
  process.exit(1)
})
