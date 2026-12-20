import assert from 'node:assert/strict'
import { clearVirtualFiles, getVirtualFile, setVirtualFile } from '../src/fs/workspace-fs'
import { InMemoryEngramStore } from '../src/memory/engram-memory'
import type { ProjectWorkspaceSpec, SDLCStateType } from '../src/agent/sdlc-state'
import {
  assemblePhaseContext,
  buildGlobalPhase0Anchor,
  buildGlobalPhase1Anchor,
  buildScopedPhase1ComponentTestContext,
  formatPlatformScaffoldingRequirementsMarkdown,
} from '../src/agent/context/context-assembler'
import {
  classifyProjectConfigPriority,
  collectProjectConfigFiles,
  extractProjectCodingRulesDeterministic,
  extractProjectCodingRulesWithLlm,
  mergeProjectCodingRulesProfiles,
  parseJsoncObject,
  renderProjectCodingRulesMarkdown,
} from '../src/agent/sdlc/scaffold/project-coding-rules-extractor'
import { runPhase1_5Scaffolding } from '../src/agent/sdlc/nodes/phase1-5-scaffolding'

const WORKBOARD_TSCONFIG = `{
  "compilerOptions": {
    "target": "es2023",
    "module": "esnext",
    "lib": ["ES2023", "DOM"],
    "types": ["vite/client", "vitest/globals"],
    "allowArbitraryExtensions": true,
    "skipLibCheck": true,

    /* Bundler mode */
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "moduleDetection": "force",
    "noEmit": true,

    /* Linting */
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "erasableSyntaxOnly": true,
    "noFallthroughCasesInSwitch": true
  },
  "include": ["src", "tests"]
}`

const WORKBOARD_PACKAGE_JSON = `{
  "name": "workboard-app",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "test": "vitest run"
  },
  "dependencies": {
    "react": "^19.0.0"
  },
  "devDependencies": {
    "typescript": "~5.8.0",
    "vite": "^6.2.0",
    "vitest": "^3.0.0"
  }
}`

async function runTests(): Promise<void> {
  console.log('=== Pruebas de Extracción de Reglas de Codificación Fase 1.5 y Bloque Fijo [S5] en Fase 3 ===\n')

  // 1. Parseo JSONC tolerante a comentarios y clasificación prioritaria de ficheros
  {
    const parsed = parseJsoncObject(WORKBOARD_TSCONFIG)
    assert.ok(parsed, 'Debe parsear tsconfig.json con comentarios /* ... */')
    assert.strictEqual((parsed.compilerOptions as Record<string, unknown>).verbatimModuleSyntax, true)
    assert.strictEqual((parsed.compilerOptions as Record<string, unknown>).erasableSyntaxOnly, true)

    assert.strictEqual(classifyProjectConfigPriority('tsconfig.json'), 1)
    assert.strictEqual(classifyProjectConfigPriority('tsconfig.app.json'), 1)
    assert.strictEqual(classifyProjectConfigPriority('package.json'), 1)
    assert.strictEqual(classifyProjectConfigPriority('eslint.config.js'), 2)
    assert.strictEqual(classifyProjectConfigPriority('src/main.ts'), 3)
    assert.strictEqual(classifyProjectConfigPriority('node_modules/vite/package.json'), 0)
    assert.strictEqual(classifyProjectConfigPriority('pnpm-lock.yaml'), 0)
    console.log('✓ Test 1: Parseo JSONC y clasificación prioritaria de ficheros verificados.')
  }

  // 2. Recolección desde workspace FS (incluyendo seguimiento de tsconfig references) y extracción determinista
  {
    clearVirtualFiles()
    setVirtualFile('workboard-app/tsconfig.json', `{
      "files": [],
      "references": [{ "path": "./tsconfig.app.json" }]
    }`)
    setVirtualFile('workboard-app/tsconfig.app.json', WORKBOARD_TSCONFIG)
    setVirtualFile('workboard-app/package.json', WORKBOARD_PACKAGE_JSON)
    setVirtualFile('workboard-app/pnpm-lock.yaml', 'lockfileVersion: 9.0')

    const project: ProjectWorkspaceSpec = {
      projectId: 'workboard-app',
      name: 'Workboard App',
      rootDir: 'workboard-app',
      runtime: 'node',
      archetype: 'WEB_APP',
      frameworkTitle: 'Vite + TypeScript',
      hasUI: true,
    }

    const snapshot = await collectProjectConfigFiles({
      project,
      interpreter: 'powershell',
    })
    assert.strictEqual(snapshot.source, 'workspace_fs')
    const collectedPaths = snapshot.files.map((f) => f.path)
    assert.ok(collectedPaths.includes('tsconfig.json'), 'Debe recolectar tsconfig.json')
    assert.ok(collectedPaths.includes('tsconfig.app.json'), 'Debe recolectar tsconfig.app.json referenciado')
    assert.ok(collectedPaths.includes('package.json'), 'Debe recolectar package.json')
    assert.ok(!collectedPaths.includes('pnpm-lock.yaml'), 'No debe incluir lockfiles')

    const profile = extractProjectCodingRulesDeterministic(project, snapshot)
    assert.strictEqual(profile.applicable, true)
    assert.ok(
      profile.compilerAndLanguageRules.some((r) => r.includes('verbatimModuleSyntax')),
      'Debe detectar verbatimModuleSyntax',
    )
    assert.ok(
      profile.forbiddenPatterns.some((r) => r.includes('erasableSyntaxOnly')),
      'Debe prohibir enum/namespace/parameter properties por erasableSyntaxOnly',
    )
    assert.ok(
      profile.lintAndQualityRules.some((r) => r.includes('noUnusedLocals') && r.includes('noUnusedParameters')),
      'Debe detectar noUnusedLocals y noUnusedParameters',
    )
    assert.ok(
      profile.lintAndQualityRules.some((r) => r.includes('noFallthroughCasesInSwitch')),
      'Debe detectar noFallthroughCasesInSwitch',
    )
    assert.ok(
      profile.testingRules.some((r) => r.includes('vitest/globals')),
      'Debe detectar vitest/globals en testingRules',
    )
    assert.ok(
      profile.testingRules.some((r) => r.includes('tests')),
      'Debe detectar que tests/ está incluido en tsconfig',
    )

    const md = renderProjectCodingRulesMarkdown(profile)
    assert.ok(md.includes('REGLAS') || md.includes('Reglas de Codificación'))
    assert.ok(md.includes('verbatimModuleSyntax'))
    console.log('✓ Test 2: Recolección de configs (con references) y extracción determinista de tsconfig estricto verificadas.')
  }

  // 3. Caso donde NO aplican reglas en la tecnología (proyecto sin ficheros restrictivos -> applicable: false)
  {
    clearVirtualFiles()
    const simpleProject: ProjectWorkspaceSpec = {
      projectId: 'static-site',
      name: 'Landing Estática',
      rootDir: 'static-site',
      runtime: 'browser',
      archetype: 'STATIC_WEB',
      frameworkTitle: 'HTML/CSS Vanilla',
      hasUI: true,
    }
    const emptySnapshot = await collectProjectConfigFiles({
      project: simpleProject,
      interpreter: 'bash',
    })
    assert.strictEqual(emptySnapshot.files.length, 0)

    const profile = await extractProjectCodingRulesWithLlm({
      project: simpleProject,
      snapshot: emptySnapshot,
    })
    assert.strictEqual(profile.applicable, false, 'Si no hay ficheros de configuración restrictivos, applicable debe ser false')
    assert.strictEqual(profile.compilerAndLanguageRules.length, 0)
    assert.strictEqual(profile.forbiddenPatterns.length, 0)
    console.log('✓ Test 3: Tecnología sin reglas estrictas resuelta como applicable: false sin inventar restricciones.')
  }

  // 4. Flujo end-to-end de Fase 1.5: paso automático `coding_rules_analysis` (sin HITL),
  //    persistencia de REGLAS_CODIFICACION.md + EVIDENCIA_SCAFFOLDING.md, preservación de comandos e inyección exclusiva en Fase 3 [S5]
  {
    clearVirtualFiles()
    setVirtualFile('workboard-app/tsconfig.json', WORKBOARD_TSCONFIG)
    setVirtualFile('workboard-app/package.json', WORKBOARD_PACKAGE_JSON)

    const memStore = new InMemoryEngramStore()
    const initialState: SDLCStateType = {
      sessionId: 0,
      threadId: 'test-p15-rules',
      workspacePath: '/tmp/ws-rules',
      currentPhase: '1_5_PROJECT_SCAFFOLDING',
      activeSkill: 'Project_Scaffolder',
      messages: [],
      projects: [
        {
          projectId: 'workboard-app',
          name: 'Workboard App',
          rootDir: 'workboard-app',
          runtime: 'node',
          archetype: 'WEB_APP',
          frameworkTitle: 'Vite + TypeScript',
          hasUI: true,
          buildCmd: 'pnpm run build',
          testCmd: 'pnpm test',
          componentIds: ['WorkboardApp.Domain'],
        },
        {
          projectId: 'docs-static',
          name: 'Docs Static',
          rootDir: 'docs-static',
          runtime: 'browser',
          archetype: 'STATIC',
          frameworkTitle: 'Plain HTML',
          hasUI: true,
          buildCmd: 'echo ok',
          testCmd: 'echo test-ok',
          componentIds: ['DocsStatic.Pages'],
        },
      ],
      componentsGraph: {
        'WorkboardApp.Domain': {
          id: 'WorkboardApp.Domain',
          name: 'Domain',
          description: 'Entidades de dominio',
          projectId: 'workboard-app',
          dependsOn: [],
          status: 'READY',
        },
        'DocsStatic.Pages': {
          id: 'DocsStatic.Pages',
          name: 'Pages',
          description: 'Páginas estáticas',
          projectId: 'docs-static',
          dependsOn: [],
          status: 'READY',
        },
      },
      phase1FrameworkAgreed: true,
      phase1_5ScaffoldingCompleted: false,
      scaffoldingCursor: null,
      pendingAssistedExecution: null,
      assistedExecutionResponse: null,
    } as unknown as SDLCStateType

    const deps = {
      engramStore: memStore,
      checkTether: async () => ({
        available: true,
        interpreter: 'powershell' as const,
        executeCli: async () => ({ ok: true, output: 'tsconfig.json\npackage.json\nsrc', exitCode: 0 }),
      }),
      planBaseScaffold: async () => ({
        mode: 'cli' as const,
        interpreter: 'powershell' as const,
        command: 'pnpm create vite . --template vanilla-ts',
        userInstructions: 'Manual fallback',
        reason: 'Official generator',
      }),
      planExtraDirs: async () => ({
        needed: false,
        interpreter: 'powershell' as const,
        userInstructions: '',
        reason: 'Estructura ya lista',
      }),
      planInitialBuild: async ({ project }: { project: ProjectWorkspaceSpec }) => ({
        interpreter: 'powershell' as const,
        command: project.buildCmd || 'pnpm run build',
        userInstructions: 'Ejecuta el build inicial.',
      }),
      analyzeOutput: async () => ({
        ok: true,
        scaffoldCompleted: true,
        summary: 'Build OK',
      }),
      extractProjectCodingRules: async ({
        project,
        snapshot,
      }: {
        project: ProjectWorkspaceSpec
        snapshot: Awaited<ReturnType<typeof collectProjectConfigFiles>>
      }) => extractProjectCodingRulesDeterministic(project, snapshot),
    }

    // Turno 1: Proyecto 1 llega al HITL obligatorio de initial_build
    const step1 = await runPhase1_5Scaffolding(initialState, deps)
    assert.strictEqual(step1.phase1_5ScaffoldingCompleted, false)
    assert.strictEqual(step1.scaffoldingCursor?.step, 'initial_build')
    assert.strictEqual(step1.scaffoldingCursor?.projectIndex, 0)

    // Turno 2: Confirmamos HITL de initial_build del Proyecto 1 -> debe ejecutar coding_rules_analysis SIN HITL
    // y pasar directamente al HITL de initial_build del Proyecto 2
    const step2 = await runPhase1_5Scaffolding(
      {
        ...initialState,
        ...step1,
        assistedExecutionResponse: {
          mode: 'manual_output',
          confirmed: true,
          command: 'pnpm run build',
          output: 'vite v6.2.0 building for production...\nbuilt in 420ms',
          exitCode: 0,
          respondedAt: new Date().toISOString(),
        },
      } as SDLCStateType,
      deps,
    )
    assert.strictEqual(step2.phase1_5ScaffoldingCompleted, false)
    assert.strictEqual(step2.scaffoldingCursor?.step, 'initial_build', 'No debe pausar en HITL durante coding_rules_analysis')
    assert.strictEqual(step2.scaffoldingCursor?.projectIndex, 1)

    // Turno 3: Confirmamos HITL de initial_build del Proyecto 2 -> ejecuta coding_rules_analysis (applicable: false) y cierra Fase 1.5
    const step3 = await runPhase1_5Scaffolding(
      {
        ...initialState,
        ...step2,
        assistedExecutionResponse: {
          mode: 'manual_output',
          confirmed: true,
          command: 'echo ok',
          output: 'build succeeded',
          exitCode: 0,
          respondedAt: new Date().toISOString(),
        },
      } as SDLCStateType,
      deps,
    )
    assert.strictEqual(step3.phase1_5ScaffoldingCompleted, true)
    assert.strictEqual(step3.currentPhase, '2_TECHNICAL_DESIGN_GATE')

    const rulesByProj = step3.projectCodingRules || {}
    assert.ok(rulesByProj['workboard-app']?.applicable === true, 'Proyecto 1 debe tener reglas aplicables extraídas')
    assert.ok(rulesByProj['docs-static']?.applicable === false, 'Proyecto 2 sin configs debe quedar como applicable: false')

    // Verificar que los comandos establecidos en Fase 1.5 NO se sobrescribieron
    const p1Final = step3.projects?.find((p) => p.projectId === 'workboard-app')
    assert.strictEqual(p1Final?.buildCmd, 'pnpm run build')
    assert.strictEqual(p1Final?.testCmd, 'pnpm test')

    // Verificar artefactos persistidos en disco
    const rulesMdOnDisk = getVirtualFile('.localloop/workboard-app/doc/fase-1-5-scaffolding/REGLAS_CODIFICACION.md')
    assert.ok(rulesMdOnDisk && rulesMdOnDisk.includes('verbatimModuleSyntax'), 'Debe persistir REGLAS_CODIFICACION.md en disco')
    const evidenceOnDisk = getVirtualFile('.localloop/workboard-app/doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md')
    assert.ok(
      evidenceOnDisk && evidenceOnDisk.includes('4. Análisis Automático de Reglas de Codificación y Pruebas'),
      'EVIDENCIA_SCAFFOLDING.md debe incluir la sección 4',
    )

    // Verificar ContextAssembler: [S4] solo fuera de Fase 3, [S5] solo en Fase 3 (y [S1]+[S2]+[S3] en ambos)
    const p0 = buildGlobalPhase0Anchor({
      phase0Data: {
        step1: {
          featureTitle: 'Workboard',
          rawBusinessLanguageText: 'Tablero Kanban.',
          needsList: [{ id: 'N1', description: 'Gestionar tareas', expectedImpact: 'Productividad' }],
        },
        step2: {
          marketStandard: 'CLEAN_ARCHITECTURE',
          currentSituation: { title: 'Manual', description: 'Notas', limitationsOrCapabilities: [] },
          desiredSituation: { title: 'Digital', description: 'App', limitationsOrCapabilities: [] },
        },
        step3: { featureComponentMappings: [] },
      },
      useCases: [],
      marketArchStandard: 'CLEAN_ARCHITECTURE',
    })
    const p1 = buildGlobalPhase1Anchor({
      proposalDraft: 'Diseño alto nivel Fase 1.',
      userHitlDirectives: 'Aprobado.',
      frameworkConfig: {
        framework: 'Vite + TypeScript',
        projectStructureSummary: 'workboard-app/',
        setupScriptsGenerated: false,
      },
      scaffold: {
        runtime: 'node',
        archetype: 'WEB_APP',
        frameworkTitle: 'Vite + TypeScript',
        hasUI: true,
        componentDirectory: 'src',
        serviceDirectory: 'src/services',
        testDirectory: 'tests',
        fileExtension: 'ts',
        manifestFiles: [],
        configFiles: [],
        skeletonFiles: [],
        dependencies: { runtime: {}, devOrTest: {} },
        testing: { unitTestRunner: 'vitest', unitTestDir: 'tests', e2eTestRunner: 'playwright', e2eTestDir: 'e2e' },
        lifecycle: { setupCmd: 'pnpm install', setupSh: '', startCmd: 'pnpm dev', startSh: '', testCmd: 'pnpm test', testSh: '' },
      },
      componentsGraph: step3.componentsGraph || initialState.componentsGraph,
    })

    const postP15State: Partial<SDLCStateType> = {
      ...initialState,
      ...step3,
      globalPhase0Anchor: p0,
      globalPhase1Anchor: p1,
    }

    const ctxP2 = assemblePhaseContext({
      state: postP15State,
      sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
      roleId: 'ComponentTechnical_Designer',
      rolePrologue: 'Diseña componente.',
      ephemeralTaskPrompt: 'Tarea Fase 2.',
    })
    const ctxP3 = assemblePhaseContext({
      state: postP15State,
      sdlcPhase: '3_COMPONENT_CONSTRUCTION',
      roleId: 'Component_Implementer',
      rolePrologue: 'Programa componente.',
      ephemeralTaskPrompt: 'Tarea Fase 3.',
    })
    const ctxP4 = assemblePhaseContext({
      state: postP15State,
      sdlcPhase: '4_E2E_BUSINESS_AUDIT',
      roleId: 'E2EAutomation_Runner',
      rolePrologue: 'Audita E2E.',
      ephemeralTaskPrompt: 'Tarea Fase 4.',
    })

    // Fase 2 y 4: [S1]+[S2]+[S3]+[S4], SIN [S5]
    assert.strictEqual(ctxP2.systemPrompt, ctxP4.systemPrompt)
    assert.ok(ctxP2.systemPrompt.includes('[S3: BASE GLOBAL FASE 0'))
    assert.ok(ctxP2.systemPrompt.includes('[S4: DISEÑO DETALLADO DE ALTO NIVEL APROBADO (FASE 1)]'))
    assert.ok(!ctxP2.systemPrompt.includes('[S5: REGLAS DE CODIFICACIÓN'))

    // Fase 3: [S1]+[S2]+[S3]+[S5], SIN [S4]
    assert.ok(ctxP3.systemPrompt.includes('[S3: BASE GLOBAL FASE 0'))
    assert.ok(!ctxP3.systemPrompt.includes('[S4: DISEÑO DETALLADO DE ALTO NIVEL APROBADO (FASE 1)]'))
    assert.ok(ctxP3.systemPrompt.includes('[S5: REGLAS DE CODIFICACIÓN, COMPILACIÓN Y PRUEBAS DEL PROYECTO (FASE 1.5)]'))
    assert.ok(ctxP3.systemPrompt.includes('erasableSyntaxOnly'))
    assert.ok(ctxP3.systemPrompt.includes('vitest/globals'))

    // Fase 3.2 (buildScopedPhase1ComponentTestContext): incluye reglas de pruebas/compilación del proyecto propietario
    const scopedTestCtx = buildScopedPhase1ComponentTestContext({
      state: postP15State,
      compId: 'WorkboardApp.Domain',
      comp: postP15State.componentsGraph!['WorkboardApp.Domain'],
    })
    assert.ok(
      scopedTestCtx.contextMarkdown.includes('[REGLAS DE PRUEBAS Y COMPILACIÓN DEL PROYECTO (FASE 1.5'),
      'Paso 3.2 debe recibir las reglas de pruebas y compilación del proyecto propietario',
    )
    assert.ok(scopedTestCtx.contextMarkdown.includes('vitest/globals'))
    assert.strictEqual(scopedTestCtx.declaredBuildCmd, 'pnpm run build')
    assert.strictEqual(scopedTestCtx.declaredTestCmd, 'pnpm test')

    console.log('✓ Test 4: Flujo completo Fase 1.5 (paso automático sin HITL) + [S5] exclusivo Fase 3 + Paso 3.2 verificados.')
  }

  // 5. Fusión LLM + determinista y preservación de lintAndQualityRules en fallback de formatPlatformScaffoldingRequirementsMarkdown
  {
    const baseMeta = {
      projectId: 'workboard-app',
      projectName: 'Workboard App',
      projectRootDir: 'workboard-app',
      stackTitle: 'Vite + TypeScript',
      analyzedAt: '2026-12-18T00:00:00.000Z',
      sourceConfigFiles: ['tsconfig.json'],
    }
    const llmPartial = {
      ...baseMeta,
      applicable: true,
      summary: 'Resumen LLM',
      compilerAndLanguageRules: ['Usa strict: true'],
      forbiddenPatterns: ['No usar enum'],
      moduleAndImportConventions: [],
      lintAndQualityRules: [],
      testingRules: ['Usa vitest'],
    }
    const deterministic = {
      ...baseMeta,
      applicable: true,
      summary: 'Resumen determinista',
      compilerAndLanguageRules: ['Usa strict: true'],
      forbiddenPatterns: ['PROHIBIDO declarar imports, variables o parámetros sin usar (tsconfig.json: noUnusedLocals).'],
      moduleAndImportConventions: ['ESM nativo'],
      lintAndQualityRules: ['No dejes imports, variables locales ni parámetros sin usar (tsconfig.json: noUnusedLocals).'],
      testingRules: [],
    }
    const merged = mergeProjectCodingRulesProfiles(llmPartial, deterministic)
    assert.strictEqual(merged.applicable, true)
    assert.strictEqual(merged.summary, 'Resumen LLM')
    assert.strictEqual(merged.compilerAndLanguageRules.length, 1, 'Debe deduplicar reglas idénticas')
    assert.ok(merged.lintAndQualityRules.some((r) => r.includes('noUnusedLocals')))
    assert.ok(merged.forbiddenPatterns.some((r) => r.includes('noUnusedLocals')))
    assert.ok(merged.testingRules.includes('Usa vitest'))

    // Si el LLM devuelve erróneamente applicable: false pero el determinista detecta reglas reales, prevalece applicable: true
    const llmFalse = {
      ...baseMeta,
      applicable: false,
      summary: 'Sin reglas',
      compilerAndLanguageRules: [],
      forbiddenPatterns: [],
      moduleAndImportConventions: [],
      lintAndQualityRules: [],
      testingRules: [],
    }
    const rescued = mergeProjectCodingRulesProfiles(llmFalse, deterministic)
    assert.strictEqual(rescued.applicable, true)
    assert.strictEqual(rescued.summary, 'Resumen determinista')
    assert.ok(rescued.lintAndQualityRules.some((r) => r.includes('noUnusedLocals')))

    // Si el LLM devuelve 10 reglas prolijas, las reglas deterministas reales de configuración no deben truncarse
    const llmVerbose = {
      ...baseMeta,
      applicable: true,
      summary: 'Resumen verbose',
      compilerAndLanguageRules: Array.from({ length: 12 }, (_, i) => `LLM compiler rule ${i + 1}`),
      forbiddenPatterns: Array.from({ length: 10 }, (_, i) => `LLM forbidden rule ${i + 1}`),
      moduleAndImportConventions: [],
      lintAndQualityRules: Array.from({ length: 10 }, (_, i) => `LLM lint rule ${i + 1}`),
      testingRules: [],
    }
    const mergedVerbose = mergeProjectCodingRulesProfiles(llmVerbose, deterministic)
    assert.ok(
      mergedVerbose.forbiddenPatterns[0]?.includes('noUnusedLocals'),
      'Las reglas deterministas de configuración deben priorizarse antes que las del LLM para evitar truncado',
    )
    assert.ok(
      mergedVerbose.lintAndQualityRules[0]?.includes('noUnusedLocals'),
      'Las reglas deterministas de lint/calidad no deben quedar truncadas tras 10 reglas del LLM',
    )

    // Stack sin reglas en ninguno de los dos -> applicable: false
    const emptyBoth = mergeProjectCodingRulesProfiles(llmFalse, { ...llmFalse })
    assert.strictEqual(emptyBoth.applicable, false)

    // Bucle fallback de formatPlatformScaffoldingRequirementsMarkdown (proyecto en projectCodingRules pero ausente en state.projects)
    const fallbackMd = formatPlatformScaffoldingRequirementsMarkdown({
      projects: [],
      projectCodingRules: { 'workboard-app': merged },
    })
    assert.ok(
      fallbackMd.includes('Reglas de linting y calidad') && fallbackMd.includes('noUnusedLocals'),
      'El fallback de formatPlatformScaffoldingRequirementsMarkdown debe incluir lintAndQualityRules',
    )
    console.log('✓ Test 5: Fusión LLM+determinista y preservación de lintAndQualityRules en fallback verificadas.')
  }

  // 6. Extracción agnóstica de `allowedExternalPackages`, `checkCommand` y `requiresExplicitTypeOnlyImports`
  //    para múltiples ecosistemas (TS, Rust, Go, C#, Python)
  {
    const tsProf = extractProjectCodingRulesDeterministic(
      {
        projectId: 'ts-app',
        name: 'TS App',
        rootDir: 'ts-app',
        runtime: 'node',
        archetype: 'WEB_APP',
        frameworkTitle: 'Vite + TS',
        hasUI: true,
        packageManager: 'pnpm',
      },
      {
        directoryTree: 'package.json\ntsconfig.json',
        source: 'workspace_fs',
        files: [
          { path: 'package.json', content: WORKBOARD_PACKAGE_JSON },
          { path: 'tsconfig.json', content: WORKBOARD_TSCONFIG },
        ],
      },
    )
    assert.deepStrictEqual(
      [...(tsProf.allowedExternalPackages || [])].sort(),
      ['react', 'typescript', 'vite', 'vitest'],
    )
    assert.strictEqual(tsProf.checkCommand, 'pnpm exec tsc --noEmit')
    assert.strictEqual(tsProf.requiresExplicitTypeOnlyImports, true)

    const rustProf = extractProjectCodingRulesDeterministic(
      {
        projectId: 'rust-svc',
        name: 'Rust Svc',
        rootDir: 'rust-svc',
        runtime: 'rust',
        archetype: 'API_SERVICE',
        frameworkTitle: 'Rust',
        hasUI: false,
      },
      {
        directoryTree: 'Cargo.toml',
        source: 'workspace_fs',
        files: [
          {
            path: 'Cargo.toml',
            content: `[package]\nname = "svc"\nedition = "2021"\n\n[dependencies]\nserde = "1.0"\ntokio = { version = "1", features = ["full"] }\n\n[dev-dependencies]\npretty_assertions = "1"\n`,
          },
        ],
      },
    )
    assert.deepStrictEqual(
      [...(rustProf.allowedExternalPackages || [])].sort(),
      ['pretty_assertions', 'serde', 'tokio'],
    )
    assert.strictEqual(rustProf.checkCommand, 'cargo check')
    assert.strictEqual(rustProf.requiresExplicitTypeOnlyImports, false)

    const goProf = extractProjectCodingRulesDeterministic(
      {
        projectId: 'go-svc',
        name: 'Go Svc',
        rootDir: 'go-svc',
        runtime: 'go',
        archetype: 'API_SERVICE',
        frameworkTitle: 'Go',
        hasUI: false,
      },
      {
        directoryTree: 'go.mod',
        source: 'workspace_fs',
        files: [
          {
            path: 'go.mod',
            content: `module example.com/svc\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n\tgithub.com/stretchr/testify v1.9.0\n)\n`,
          },
        ],
      },
    )
    assert.deepStrictEqual(
      [...(goProf.allowedExternalPackages || [])].sort(),
      ['github.com/gin-gonic/gin', 'github.com/stretchr/testify'],
    )
    assert.strictEqual(goProf.checkCommand, 'go vet ./...')
    assert.strictEqual(goProf.requiresExplicitTypeOnlyImports, false)

    const csProf = extractProjectCodingRulesDeterministic(
      {
        projectId: 'cs-svc',
        name: 'CS Svc',
        rootDir: 'cs-svc',
        runtime: 'dotnet',
        archetype: 'API_SERVICE',
        frameworkTitle: '.NET 8',
        hasUI: false,
      },
      {
        directoryTree: 'App.csproj',
        source: 'workspace_fs',
        files: [
          {
            path: 'App.csproj',
            content: `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><Nullable>enable</Nullable></PropertyGroup><ItemGroup><PackageReference Include="FluentValidation" Version="11.9.0" /><PackageReference Include="xunit" Version="2.7.0" /></ItemGroup></Project>`,
          },
        ],
      },
    )
    assert.deepStrictEqual(
      [...(csProf.allowedExternalPackages || [])].sort(),
      ['FluentValidation', 'xunit'],
    )
    assert.strictEqual(csProf.checkCommand, 'dotnet build --no-restore')
    assert.strictEqual(csProf.requiresExplicitTypeOnlyImports, false)

    const pyProf = extractProjectCodingRulesDeterministic(
      {
        projectId: 'py-svc',
        name: 'Py Svc',
        rootDir: 'py-svc',
        runtime: 'python',
        archetype: 'API_SERVICE',
        frameworkTitle: 'Python',
        hasUI: false,
      },
      {
        directoryTree: 'pyproject.toml',
        source: 'workspace_fs',
        files: [
          {
            path: 'pyproject.toml',
            content: `[project]\nname = "svc"\ndependencies = ["fastapi>=0.110", "pydantic>=2.0"]\n\n[tool.mypy]\nstrict = true\n\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n`,
          },
        ],
      },
    )
    assert.deepStrictEqual(
      [...(pyProf.allowedExternalPackages || [])].sort(),
      ['fastapi', 'pydantic', 'pytest'],
    )
    assert.strictEqual(pyProf.checkCommand, 'mypy .')
    assert.strictEqual(pyProf.requiresExplicitTypeOnlyImports, false)
    console.log('✓ Test 6: Extracción de allowedExternalPackages, checkCommand y requiresExplicitTypeOnlyImports en TS/Rust/Go/C#/Python verificada.')
  }

  clearVirtualFiles()
  console.log('\n=== ¡Todas las pruebas de Reglas de Codificación Fase 1.5 y Fase 3 [S5] pasaron! ===')
}

void runTests().catch((err) => {
  console.error('Error fatal en pruebas de Fase 1.5 coding rules / [S5]:', err)
  process.exit(1)
})
