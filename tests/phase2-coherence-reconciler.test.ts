import assert from 'node:assert/strict'
import {
  autoRelocateMovedExportImports,
  buildDefaultComponentTechnicalSpec,
  buildReconcilerPromptForComponent,
  formatAvailableExportsPreview,
  formatPhase2GatekeeperHitlSubmission,
  node_phase2_coordinate_designs,
  parseComponentTechnicalSpec,
  reconcileCoherenceIssuesWithSubagent,
  REMAP_CONTRACT_IMPORT_TOOL_NAME,
  setPhase2ReconcilerRunnerOverride,
  UPSERT_CONTRACT_EXPORT_TOOL_NAME,
  validateComponentSpecLevel1,
  validateGlobalSpecsCoherence,
  type ComponentTechnicalSpec,
} from '../src/agent/sdlc'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { applyReconcilerToolOperation } from '../src/agent/sdlc/contracts/phase2-reconciler'
import { setRequireLiveLlm } from '../src/agent/sdlc/execution/llm-phase-streamer'
import { clearVirtualFiles, getVirtualFile, writeWorkspaceFileDirect } from '../src/fs/workspace-fs'
import { defaultLlmConfig, setWorkerLlmConfig } from '../src/llm/llm-config'
import { resetProfileConcurrencyGates } from '../src/llm/llm-client'

function makeTestState(): SDLCStateType {
  return {
    sessionId: 909,
    threadId: `thread-reconciler-${Date.now()}`,
    workspacePath: '/tmp/ws-reconciler',
    currentPhase: '2_TECHNICAL_DESIGN_GATE',
    activeSkill: 'Design_Coordinator',
    discoveryCompleted: true,
    discoveryInputValid: true,
    useCases: [],
    marketArchStandard: 'COMPONENT_DRIVEN_UI',
    phase0Data: null,
    designDocument: null,
    mcpServerConfig: { connected: false },
    componentsGraph: {
      'WorkBoardApp.DesignSystem': {
        id: 'WorkBoardApp.DesignSystem',
        name: 'Sistema de Diseño',
        description: 'Tokens visuales Carbon Velvet',
        dependsOn: [],
        status: 'DESIGN_PENDING_APPROVAL',
        projectId: 'work-board-app',
        projectRootDir: 'work-board-app',
        targetPath: 'work-board-app/src/design-system/tokens/colors.ts',
      },
      'WorkBoardApp.Feedback': {
        id: 'WorkBoardApp.Feedback',
        name: 'Feedback Visual',
        description: 'Avisos y toasts',
        dependsOn: [],
        status: 'DESIGN_PENDING_APPROVAL',
        projectId: 'work-board-app',
        projectRootDir: 'work-board-app',
        targetPath: 'work-board-app/src/feedback/fb-types.ts',
      },
      'WorkBoardApp.Tags': {
        id: 'WorkBoardApp.Tags',
        name: 'Etiquetas',
        description: 'Catálogo de etiquetas',
        dependsOn: [],
        status: 'DESIGN_PENDING_APPROVAL',
        projectId: 'work-board-app',
        projectRootDir: 'work-board-app',
        targetPath: 'work-board-app/src/tags/types.ts',
      },
      'WorkBoardApp.Portability': {
        id: 'WorkBoardApp.Portability',
        name: 'Portabilidad',
        description: 'Exportación e importación',
        dependsOn: ['WorkBoardApp.Tags'],
        status: 'DESIGN_PENDING_APPROVAL',
        projectId: 'work-board-app',
        projectRootDir: 'work-board-app',
        targetPath: 'work-board-app/src/portability/portabilityService.ts',
      },
      'WorkBoardApp.Shell': {
        id: 'WorkBoardApp.Shell',
        name: 'Marco de la Aplicación',
        description: 'Shell principal',
        dependsOn: ['WorkBoardApp.DesignSystem', 'WorkBoardApp.Feedback'],
        status: 'DESIGN_PENDING_APPROVAL',
        projectId: 'work-board-app',
        projectRootDir: 'work-board-app',
        targetPath: 'work-board-app/src/shell/shellService.ts',
      },
    },
    projectPlan: { milestones: [], backlog: [] },
    frameworkConfig: {
      framework: 'TypeScript + Vite',
      runtime: 'browser',
      projectStructureSummary: 'work-board-app/src/',
      setupScriptsGenerated: true,
    },
    projectScaffold: null,
    declaredDependencies: {},
    declaredDevDependencies: {},
    phase1FrameworkAgreed: true,
    hitlMode: 'critical_only',
    projects: [
      {
        projectId: 'work-board-app',
        name: 'WorkBoardApp',
        rootDir: 'work-board-app',
        sourceDirectory: 'src',
        testDirectory: 'tests',
        runtime: 'browser',
        archetype: 'WEB_APP',
        frameworkTitle: 'TypeScript + Vite',
        hasUI: true,
        packageManager: 'pnpm',
        componentIds: [
          'WorkBoardApp.DesignSystem',
          'WorkBoardApp.Feedback',
          'WorkBoardApp.Tags',
          'WorkBoardApp.Portability',
          'WorkBoardApp.Shell',
        ],
        buildCmd: 'pnpm build',
        testCmd: 'pnpm test',
      },
    ],
    phase2DesignApproved: false,
    phase2CoordinationPending: true,
    phase2CoordinationReportPath: null,
    phase1_5ScaffoldingCompleted: true,
    scaffoldingCursor: null,
    technicalSpecArtifacts: {},
    coverageWaivers: {},
    coverageEvaluations: {},
    activeComponentId: null,
    parallelDesignComponentId: null,
    parallelBuildComponentId: null,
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
    qaBuildReport: null,
    phase5RcaCycles: 0,
    pendingManualResolutionHitl: null,
    manualResolutionHitlResponse: null,
    e2eEvidences: null,
    businessApproval: null,
    rcaDiagnosis: null,
    phase5RemediationPlan: null,
    rcaHistory: [],
    initialGlobalLessons: [],
    globalPhase0Anchor: null,
    phase1ProposalDraft: null,
    globalPhase1Anchor: null,
    projectCodingRules: {},
    componentInterfaceDigests: {},
    fileTaskSpecsByPath: {},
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
}

function makeRichSpecsFixture(): Record<string, ComponentTechnicalSpec> {
  const dsSpec: ComponentTechnicalSpec = {
    schemaVersion: '2.0',
    componentId: 'WorkBoardApp.DesignSystem',
    projectId: 'work-board-app',
    projectRootDir: 'work-board-app',
    archStandard: 'COMPONENT_DRIVEN_UI',
    dependsOnComponents: [],
    summary: {
      purpose: 'Catálogo Carbon Velvet',
      approachName: 'Tokens puros',
      invariants: ['Todos los colores salen del catálogo'],
    },
    externalDependencies: [],
    files: [
      {
        path: 'work-board-app/src/design-system/tokens/colors.ts',
        kind: 'source',
        layer: 'presentation',
        responsibility: 'Colores base y de acento',
        dependsOnFiles: [],
        imports: [],
        exports: [
          {
            name: 'COLOR_TOKENS',
            kind: 'const',
            signature: 'const COLOR_TOKENS: readonly string[]',
            dataRole: 'config_or_constant',
            description: 'Catálogo de tokens de color',
          },
        ],
        businessConstants: [],
        pairedTestPath: 'work-board-app/tests/design-system/colors.test.ts',
        constraints: [],
      },
      {
        path: 'work-board-app/tests/design-system/colors.test.ts',
        kind: 'test',
        layer: 'test',
        responsibility: 'Tests de colores',
        dependsOnFiles: ['work-board-app/src/design-system/tokens/colors.ts'],
        imports: [
          {
            from: 'work-board-app/src/design-system/tokens/colors.ts',
            sourceType: 'internal_file',
            ownerComponentId: 'WorkBoardApp.DesignSystem',
            symbols: [{ name: 'COLOR_TOKENS', typeOnly: false }],
          },
        ],
        exports: [],
        businessConstants: [],
        sutPath: 'work-board-app/src/design-system/tokens/colors.ts',
        testCases: [
          {
            id: 'DS-1',
            targetSymbol: 'COLOR_TOKENS',
            scenario: 'Catálogo no vacío',
            expectedOutcome: 'Contiene colores',
            category: 'nominal',
          },
        ],
        constraints: [],
      },
    ],
  }

  const fbSpec: ComponentTechnicalSpec = {
    schemaVersion: '2.0',
    componentId: 'WorkBoardApp.Feedback',
    projectId: 'work-board-app',
    projectRootDir: 'work-board-app',
    archStandard: 'COMPONENT_DRIVEN_UI',
    dependsOnComponents: [],
    summary: {
      purpose: 'Avisos y toasts',
      approachName: 'Tipos de feedback',
      invariants: ['Todo aviso declara tono'],
    },
    externalDependencies: [],
    files: [
      {
        path: 'work-board-app/src/feedback/fb-types.ts',
        kind: 'types',
        layer: 'presentation',
        responsibility: 'Tipos públicos de feedback',
        dependsOnFiles: [],
        imports: [],
        exports: [
          {
            name: 'FeedbackTone',
            kind: 'type',
            signature: "type FeedbackTone = 'info' | 'success' | 'warning' | 'error'",
            dataRole: 'value_object',
            description: 'Tono visual y semántico de un toast o aviso de feedback',
          },
          {
            name: 'ToastRequest',
            kind: 'interface',
            signature: 'interface ToastRequest',
            dataRole: 'transport_dto',
            fields: [{ name: 'message', type: 'string', required: true }],
            methods: [],
            description: 'Solicitud para emitir un toast',
          },
        ],
        businessConstants: [],
        constraints: [],
      },
    ],
  }

  const tagsSpec: ComponentTechnicalSpec = {
    schemaVersion: '2.0',
    componentId: 'WorkBoardApp.Tags',
    projectId: 'work-board-app',
    projectRootDir: 'work-board-app',
    archStandard: 'COMPONENT_DRIVEN_UI',
    dependsOnComponents: [],
    summary: {
      purpose: 'Catálogo de etiquetas',
      approachName: 'Tipos y puertos',
      invariants: ['Etiqueta única'],
    },
    externalDependencies: [],
    files: [
      {
        path: 'work-board-app/src/tags/types.ts',
        kind: 'types',
        layer: 'domain',
        responsibility: 'Tipos del dominio de etiquetas',
        dependsOnFiles: [],
        imports: [],
        exports: [
          {
            name: 'TagDescriptor',
            kind: 'interface',
            signature: 'interface TagDescriptor',
            dataRole: 'domain_entity',
            fields: [{ name: 'id', type: 'string', required: true }],
            methods: [],
            description: 'Descriptor de una etiqueta',
          },
        ],
        businessConstants: [],
        constraints: [],
      },
      {
        path: 'work-board-app/src/tags/ports.ts',
        kind: 'types',
        layer: 'domain',
        responsibility: 'Puertos de etiquetas',
        dependsOnFiles: [],
        imports: [],
        exports: [
          {
            name: 'TagsStatePort',
            kind: 'interface',
            signature: 'interface TagsStatePort',
            dataRole: 'service_or_logic',
            fields: [{ name: 'ready', type: 'boolean', required: true }],
            methods: [],
            description: 'Puerto de estado',
          },
        ],
        businessConstants: [],
        constraints: [],
      },
    ],
  }

  // Portability pide TagDescriptor desde tags/ports.ts (pero existe exactamente en tags/types.ts)
  const portabilitySpec: ComponentTechnicalSpec = {
    schemaVersion: '2.0',
    componentId: 'WorkBoardApp.Portability',
    projectId: 'work-board-app',
    projectRootDir: 'work-board-app',
    archStandard: 'COMPONENT_DRIVEN_UI',
    dependsOnComponents: ['WorkBoardApp.Tags'],
    summary: {
      purpose: 'Exportar/importar copias',
      approachName: 'Servicio de portabilidad',
      invariants: ['Copia versionada'],
    },
    externalDependencies: [],
    files: [
      {
        path: 'work-board-app/src/portability/portabilityService.ts',
        kind: 'source',
        layer: 'application',
        responsibility: 'Servicio de portabilidad',
        dependsOnFiles: ['work-board-app/src/tags/ports.ts'],
        imports: [
          {
            from: 'work-board-app/src/tags/ports.ts',
            sourceType: 'internal_file',
            ownerComponentId: 'WorkBoardApp.Tags',
            symbols: [{ name: 'TagDescriptor', typeOnly: true }],
          },
        ],
        exports: [
          {
            name: 'exportTags',
            kind: 'function',
            signature: 'function exportTags(tags: TagDescriptor[]): string',
            dataRole: 'service_or_logic',
            functionBehavior: {
              implementsFeatures: ['F1'],
              purpose: 'Serializa etiquetas',
              behaviorSteps: ['Serializar etiquetas a JSON'],
              validations: ['tags debe ser array'],
              failureModes: [{ condition: 'Entrada inválida', mechanism: 'throw', errorTypeOrCode: 'Error' }],
              sideEffects: ['pure'],
            },
            description: 'Serializa etiquetas',
          },
        ],
        businessConstants: [],
        pairedTestPath: 'work-board-app/tests/portability/portabilityService.test.ts',
        constraints: [],
      },
      {
        path: 'work-board-app/tests/portability/portabilityService.test.ts',
        kind: 'test',
        layer: 'test',
        responsibility: 'Tests de portabilidad',
        dependsOnFiles: ['work-board-app/src/portability/portabilityService.ts'],
        imports: [
          {
            from: 'work-board-app/src/portability/portabilityService.ts',
            sourceType: 'internal_file',
            ownerComponentId: 'WorkBoardApp.Portability',
            symbols: [{ name: 'exportTags', typeOnly: false }],
          },
        ],
        exports: [],
        businessConstants: [],
        sutPath: 'work-board-app/src/portability/portabilityService.ts',
        testCases: [
          {
            id: 'PORT-1',
            targetSymbol: 'exportTags',
            scenario: 'Serializa lista de etiquetas',
            expectedOutcome: 'JSON válido',
            category: 'nominal',
          },
        ],
        constraints: [],
      },
    ],
  }

  // Shell tiene 2 problemas reales de Prueba 41:
  //  1) ToastTone vs FeedbackTone en Feedback/fb-types.ts (sinónimo funcional equivalente)
  //  2) getCssCustomProperties pedido en design-system/tokens/tokens.ts (fichero/función ausente en proveedor DesignSystem)
  const shellSpec: ComponentTechnicalSpec = {
    schemaVersion: '2.0',
    componentId: 'WorkBoardApp.Shell',
    projectId: 'work-board-app',
    projectRootDir: 'work-board-app',
    archStandard: 'COMPONENT_DRIVEN_UI',
    dependsOnComponents: ['WorkBoardApp.DesignSystem', 'WorkBoardApp.Feedback'],
    summary: {
      purpose: 'Marco visual de la aplicación',
      approachName: 'Shell modular',
      invariants: ['Usa tokens del DesignSystem'],
    },
    externalDependencies: [],
    files: [
      {
        path: 'work-board-app/src/shell/shellService.ts',
        kind: 'source',
        layer: 'presentation',
        responsibility: 'Servicio de shell',
        dependsOnFiles: [
          'work-board-app/src/feedback/fb-types.ts',
          'work-board-app/src/design-system/tokens/tokens.ts',
        ],
        imports: [
          {
            from: 'work-board-app/src/feedback/fb-types.ts',
            sourceType: 'internal_file',
            ownerComponentId: 'WorkBoardApp.Feedback',
            symbols: [
              { name: 'ToastRequest', typeOnly: true },
              { name: 'ToastTone', typeOnly: true },
            ],
          },
          {
            from: 'work-board-app/src/design-system/tokens/tokens.ts',
            sourceType: 'internal_file',
            ownerComponentId: 'WorkBoardApp.DesignSystem',
            symbols: [{ name: 'getCssCustomProperties', typeOnly: false }],
          },
        ],
        exports: [
          {
            name: 'mountShell',
            kind: 'function',
            signature: 'function mountShell(): void',
            dataRole: 'service_or_logic',
            functionBehavior: {
              implementsFeatures: ['F1'],
              purpose: 'Monta el marco visual',
              behaviorSteps: ['Aplicar tokens CSS y preparar notificaciones'],
              validations: ['Contenedor disponible'],
              failureModes: [{ condition: 'Sin contenedor', mechanism: 'throw', errorTypeOrCode: 'Error' }],
              sideEffects: ['dom_mutation'],
            },
            description: 'Monta el marco visual',
          },
        ],
        businessConstants: [],
        pairedTestPath: 'work-board-app/tests/shell/shellService.test.ts',
        constraints: [],
      },
      {
        path: 'work-board-app/tests/shell/shellService.test.ts',
        kind: 'test',
        layer: 'test',
        responsibility: 'Tests del shell',
        dependsOnFiles: ['work-board-app/src/shell/shellService.ts'],
        imports: [
          {
            from: 'work-board-app/src/shell/shellService.ts',
            sourceType: 'internal_file',
            ownerComponentId: 'WorkBoardApp.Shell',
            symbols: [{ name: 'mountShell', typeOnly: false }],
          },
        ],
        exports: [],
        businessConstants: [],
        sutPath: 'work-board-app/src/shell/shellService.ts',
        testCases: [
          {
            id: 'SH-1',
            targetSymbol: 'mountShell',
            scenario: 'Monta el marco',
            expectedOutcome: 'Sin errores',
            category: 'nominal',
          },
        ],
        constraints: [],
      },
    ],
  }

  return {
    'WorkBoardApp.DesignSystem': dsSpec,
    'WorkBoardApp.Feedback': fbSpec,
    'WorkBoardApp.Tags': tagsSpec,
    'WorkBoardApp.Portability': portabilitySpec,
    'WorkBoardApp.Shell': shellSpec,
  }
}

async function runTests() {
  console.log('=== Tests: Coherencia en 3 Capas (Nivel 1 Intra, Reubicación Determinista, Reconciliador JSON y HITL 2.1) ===')

  // ---------------------------------------------------------------------------
  // 1. Capa 0: Nivel 1 detecta MISSING_EXPORTED_SYMBOL intra-componente y compacta preview
  // ---------------------------------------------------------------------------
  {
    const manyExports = Array.from({ length: 45 }, (_, i) => `EXPORT_ITEM_${i}`)
    manyExports.push('CARD_MILESTONE_TYPES', 'CARD_LIMITS')
    const preview = formatAvailableExportsPreview(manyExports, 'CARD_MILESTONE_KINDS', 10)
    assert.ok(preview.includes('CARD_MILESTONE_TYPES'), 'Debe priorizar símbolos léxicamente parecidos')
    assert.ok(preview.includes('(+37 más)'), `Debe compactar listados largos; obtenido: ${preview}`)

    const state = makeTestState()
    const baseSpec = buildDefaultComponentTechnicalSpec({
      comp: state.componentsGraph['WorkBoardApp.Tags'],
      projectId: 'work-board-app',
      projectRootDir: 'work-board-app',
      sourceDir: 'work-board-app/src',
      testDir: 'work-board-app/tests',
      fileExtension: '.ts',
      archStandard: 'COMPONENT_DRIVEN_UI',
    })
    baseSpec.files.push({
      path: 'work-board-app/src/tags/rules.ts',
      kind: 'source',
      layer: 'domain',
      responsibility: 'Reglas de etiquetas',
      dependsOnFiles: [baseSpec.files[0].path],
      imports: [
        {
          from: baseSpec.files[0].path,
          sourceType: 'internal_file',
          ownerComponentId: 'WorkBoardApp.Tags',
          symbols: [{ name: 'NON_EXISTENT_LOCAL_CONST', typeOnly: false }],
        },
      ],
      exports: [
        {
          name: 'evaluateTag',
          kind: 'function',
          signature: 'function evaluateTag(): boolean',
          dataRole: 'service_or_logic',
          functionBehavior: {
            implementsFeatures: ['F1'],
            purpose: 'Evalúa etiqueta',
            behaviorSteps: ['Validar'],
            validations: ['Válida'],
            failureModes: [{ condition: 'Inválida', mechanism: 'throw', errorTypeOrCode: 'Error' }],
            sideEffects: ['pure'],
          },
        },
      ],
      businessConstants: [],
      pairedTestPath: 'work-board-app/tests/tags/rules.test.ts',
      constraints: [],
    })
    baseSpec.files.push({
      path: 'work-board-app/tests/tags/rules.test.ts',
      kind: 'test',
      layer: 'test',
      responsibility: 'Tests reglas',
      dependsOnFiles: ['work-board-app/src/tags/rules.ts'],
      imports: [
        {
          from: 'work-board-app/src/tags/rules.ts',
          sourceType: 'internal_file',
          ownerComponentId: 'WorkBoardApp.Tags',
          symbols: [{ name: 'evaluateTag', typeOnly: false }],
        },
      ],
      exports: [],
      businessConstants: [],
      sutPath: 'work-board-app/src/tags/rules.ts',
      testCases: [
        {
          id: 'R-1',
          targetSymbol: 'evaluateTag',
          scenario: 'Nominal',
          expectedOutcome: 'true',
          category: 'nominal',
        },
      ],
      constraints: [],
    })

    const l1Issues = validateComponentSpecLevel1(baseSpec, { projectRootDir: 'work-board-app' })
    assert.ok(
      l1Issues.some(
        (i) => i.code === 'MISSING_EXPORTED_SYMBOL' && i.symbolName === 'NON_EXISTENT_LOCAL_CONST',
      ),
      'Nivel 1 debe detectar MISSING_EXPORTED_SYMBOL intra-componente ya en Fase 2.1',
    )
    console.log('✓ 1. Capa 0: Nivel 1 detecta MISSING_EXPORTED_SYMBOL intra-componente y compacta previews largos.')
  }

  // ---------------------------------------------------------------------------
  // 2. Normalización anti-ciclo `src -> pairedTestPath` (caso WorkBoardApp.UndoRedo)
  // ---------------------------------------------------------------------------
  {
    const rawWithSelfCycle = makeRichSpecsFixture()['WorkBoardApp.DesignSystem']
    rawWithSelfCycle.files[0].dependsOnFiles = [
      'work-board-app/src/design-system/tokens/colors.ts',
      'work-board-app/tests/design-system/colors.test.ts',
    ]
    const parsed = parseComponentTechnicalSpec(rawWithSelfCycle)
    assert.ok(parsed.ok, 'Debe parsear correctamente el spec con auto-referencia en dependsOnFiles')
    assert.deepEqual(
      parsed.data.files[0].dependsOnFiles,
      [],
      'normalizeSpecPaths debe eliminar auto-referencia y pairedTestPath de dependsOnFiles en ficheros source',
    )
    const l1 = validateComponentSpecLevel1(parsed.data, { projectRootDir: 'work-board-app' })
    assert.equal(
      l1.filter((i) => i.code === 'INTRA_COMPONENT_CYCLE').length,
      0,
      'No debe producir INTRA_COMPONENT_CYCLE',
    )
    console.log('✓ 2. Normalización elimina auto-ciclos `src -> pairedTestPath` en dependsOnFiles.')
  }

  // ---------------------------------------------------------------------------
  // 3. Capa 1 (0 LLM): autoRelocateMovedExportImports reubica TagDescriptor de tags/ports.ts a tags/types.ts
  // ---------------------------------------------------------------------------
  {
    const state = makeTestState()
    const specs = makeRichSpecsFixture()
    const reloc = autoRelocateMovedExportImports({
      specsByComponent: specs,
      componentsGraph: state.componentsGraph,
      projects: state.projects,
    })
    assert.ok(
      reloc.correctedComponentIds.includes('WorkBoardApp.Portability'),
      'Debe detectar y corregir automáticamente WorkBoardApp.Portability',
    )
    assert.equal(reloc.relocations.length, 1)
    assert.equal(reloc.relocations[0].symbolName, 'TagDescriptor')
    assert.equal(reloc.relocations[0].toFile, 'work-board-app/src/tags/types.ts')

    const updatedPortabilityFile = reloc.updatedSpecsByComponent['WorkBoardApp.Portability'].files[0]
    assert.equal(updatedPortabilityFile.imports[0].from, 'work-board-app/src/tags/types.ts')
    assert.ok(updatedPortabilityFile.dependsOnFiles.includes('work-board-app/src/tags/types.ts'))
    assert.ok(!updatedPortabilityFile.dependsOnFiles.includes('work-board-app/src/tags/ports.ts'))

    // Verificar agnosticismo: en un stack sin `import type` (ej. Python/Go/Rust, `requiresExplicitTypeOnlyImports: false`),
    // autoRelocateMovedExportImports NO debe forzar `typeOnly: true` al reubicar una interface/protocol.
    const specsNonTs = structuredClone(specs)
    specsNonTs['WorkBoardApp.Portability'].files[0].imports[0].symbols[0].typeOnly = false
    const relocNonTs = autoRelocateMovedExportImports({
      specsByComponent: specsNonTs,
      componentsGraph: state.componentsGraph,
      projects: state.projects,
      projectCodingRules: {
        'work-board-app': {
          projectId: 'work-board-app',
          projectName: 'Python Service',
          projectRootDir: 'work-board-app',
          stackTitle: 'Python + FastAPI',
          analyzedAt: new Date().toISOString(),
          applicable: true,
          summary: 'Python 3.12',
          sourceConfigFiles: ['pyproject.toml'],
          compilerAndLanguageRules: [],
          forbiddenPatterns: [],
          moduleAndImportConventions: [],
          lintAndQualityRules: [],
          testingRules: [],
          requiresExplicitTypeOnlyImports: false,
        },
      },
    })
    assert.equal(
      relocNonTs.updatedSpecsByComponent['WorkBoardApp.Portability'].files[0].imports[0].symbols[0].typeOnly,
      false,
      'En stacks con requiresExplicitTypeOnlyImports=false no debe forzarse typeOnly=true',
    )
    console.log('✓ 3. Capa 1 (0 LLM): autoRelocateMovedExportImports reubica imports con símbolo exacto en otro fichero (agnóstico a stack).')
  }

  // ---------------------------------------------------------------------------
  // 4. Capa 2: Reconciliador JSON bidireccional (sinónimo FeedbackTone + añadir export en proveedor DesignSystem)
  //    y guardrail anti-regresión (rollback si empeora o rompe un componente sano)
  // ---------------------------------------------------------------------------
  {
    const state = makeTestState()
    const specs = makeRichSpecsFixture()
    // Primero aplicamos Capa 1 para dejar solo los errores reales de Shell
    const afterL1 = autoRelocateMovedExportImports({
      specsByComponent: specs,
      componentsGraph: state.componentsGraph,
      projects: state.projects,
    }).updatedSpecsByComponent

    const beforeVal = validateGlobalSpecsCoherence({
      specsByComponent: afterL1,
      componentsGraph: state.componentsGraph,
      projects: state.projects,
    })
    assert.ok(beforeVal.errorCount >= 3, `Shell debe tener errores pendientes; actual=${beforeVal.errorCount}`)

    const shellIssues = beforeVal.issues.filter(
      (i) => i.severity === 'ERROR' && i.componentId === 'WorkBoardApp.Shell',
    )
    const microPrompt = buildReconcilerPromptForComponent({
      componentId: 'WorkBoardApp.Shell',
      compIssues: shellIssues,
      specsByComponent: afterL1,
      componentsGraph: state.componentsGraph,
    })
    assert.ok(
      microPrompt.includes('FeedbackTone'),
      'El micro-contexto debe incluir el candidato similar FeedbackTone para ToastTone',
    )
    assert.ok(
      microPrompt.length < 15_000,
      `El micro-contexto debe ser ligero (<15 KB), obtenido=${microPrompt.length}c`,
    )

    // 4a. Test de guardrail anti-regresión: un parche que rompe un componente sano (DesignSystem) se revierte
    setPhase2ReconcilerRunnerOverride(async ({ applyTool }) => {
      // Añadir un export interface sin fields ni isMarker en DesignSystem (provoca INCOMPLETE_COMPOUND_EXPORT en proveedor sano)
      applyTool(UPSERT_CONTRACT_EXPORT_TOOL_NAME, {
        targetComponentId: 'WorkBoardApp.DesignSystem',
        targetFilePath: 'work-board-app/src/design-system/tokens/colors.ts',
        exportSpec: {
          name: 'BrokenProviderInterface',
          kind: 'interface',
          signature: 'interface BrokenProviderInterface',
          dataRole: 'value_object',
          fields: [],
          methods: [],
        },
      })
      applyTool(REMAP_CONTRACT_IMPORT_TOOL_NAME, {
        consumerComponentId: 'WorkBoardApp.Shell',
        consumerFilePath: 'work-board-app/src/shell/shellService.ts',
        oldFrom: 'work-board-app/src/feedback/fb-types.ts',
        oldSymbol: 'ToastTone',
        newFrom: 'work-board-app/src/feedback/fb-types.ts',
        newSymbol: 'FeedbackTone',
      })
    })
    const regGuardRes = await reconcileCoherenceIssuesWithSubagent({
      state,
      specsByComponent: afterL1,
      pendingComponentIds: Object.keys(afterL1),
      initialValidation: beforeVal,
    })
    assert.equal(
      regGuardRes.modifiedComponentIds.length,
      0,
      'El guardrail anti-regresión debe revertir cualquier lote que rompa un componente previamente sano',
    )
    assert.equal(regGuardRes.afterErrorCount, beforeVal.errorCount)

    // 4b. Test feliz bidireccional: remapea ToastTone -> FeedbackTone y añade getCssCustomProperties en DesignSystem
    setPhase2ReconcilerRunnerOverride(async ({ applyTool }) => {
      const r1 = applyTool(REMAP_CONTRACT_IMPORT_TOOL_NAME, {
        consumerComponentId: 'WorkBoardApp.Shell',
        consumerFilePath: 'work-board-app/src/shell/shellService.ts',
        oldFrom: 'work-board-app/src/feedback/fb-types.ts',
        oldSymbol: 'ToastTone',
        newFrom: 'work-board-app/src/feedback/fb-types.ts',
        newSymbol: 'FeedbackTone',
      })
      assert.equal(r1.ok, true, r1.message)

      const r2 = applyTool(UPSERT_CONTRACT_EXPORT_TOOL_NAME, {
        targetComponentId: 'WorkBoardApp.DesignSystem',
        targetFilePath: 'work-board-app/src/design-system/tokens/colors.ts',
        exportSpec: {
          name: 'getCssCustomProperties',
          kind: 'function',
          signature: 'function getCssCustomProperties(): Record<string, string>',
          dataRole: 'service_or_logic',
          description: 'Genera el mapa de variables CSS desde COLOR_TOKENS',
        },
      })
      assert.equal(r2.ok, true, r2.message)

      const r3 = applyTool(REMAP_CONTRACT_IMPORT_TOOL_NAME, {
        consumerComponentId: 'WorkBoardApp.Shell',
        consumerFilePath: 'work-board-app/src/shell/shellService.ts',
        oldFrom: 'work-board-app/src/design-system/tokens/tokens.ts',
        oldSymbol: 'getCssCustomProperties',
        newFrom: 'work-board-app/src/design-system/tokens/colors.ts',
        newSymbol: 'getCssCustomProperties',
      })
      assert.equal(r3.ok, true, r3.message)
    })

    const recRes = await reconcileCoherenceIssuesWithSubagent({
      state,
      specsByComponent: afterL1,
      pendingComponentIds: Object.keys(afterL1),
      initialValidation: beforeVal,
    })
    assert.equal(recRes.afterErrorCount, 0, 'Debe resolver todos los errores hasta 0')
    assert.ok(recRes.modifiedComponentIds.includes('WorkBoardApp.Shell'))
    assert.ok(
      recRes.modifiedComponentIds.includes('WorkBoardApp.DesignSystem'),
      'Debe haber modificado también al proveedor WorkBoardApp.DesignSystem',
    )
    console.log('✓ 4. Capa 2: Reconciliador JSON bidireccional resuelve equivalentes + añade export al proveedor con guardrail anti-regresión.')

    // 4c. Integración end-to-end en node_phase2_coordinate_designs (Capas 1 + 2 juntas -> APPROVED en 1 pasada)
    clearVirtualFiles()
    setRequireLiveLlm(false)
    setWorkerLlmConfig({ ...defaultLlmConfig, baseUrl: 'http://127.0.0.1:1/v1' })
    resetProfileConcurrencyGates()

    for (const [cid, sp] of Object.entries(specs)) {
      const p = `.localloop/work-board-app/doc/fase-2-diseno-tecnico/${cid}.spec.json`
      await writeWorkspaceFileDirect(p, JSON.stringify(sp, null, 2))
      state.componentsGraph[cid].specFilePath = p
    }
    const coordOut = await node_phase2_coordinate_designs(state)
    assert.equal(coordOut.phase2DesignApproved, true, 'Fase 2.2 debe aprobar tras Capas 1 + 2')
    assert.equal(coordOut.pendingPhase2GatekeeperHitl, null)
    const dsDisk = JSON.parse(
      getVirtualFile('.localloop/work-board-app/doc/fase-2-diseno-tecnico/WorkBoardApp.DesignSystem.spec.json') || '{}',
    )
    assert.ok(
      dsDisk.files[0].exports.some((e: any) => e.name === 'getCssCustomProperties'),
      'El contrato actualizado del proveedor DesignSystem debe quedar persistido en disco',
    )
    setPhase2ReconcilerRunnerOverride(null)
    console.log('✓ 5. Integración E2E: node_phase2_coordinate_designs ejecuta Capas 1 + 2 y aprueba persistiendo consumidor y proveedor.')
  }

  // ---------------------------------------------------------------------------
  // 5. Literal HITL Fase 2.1 vs Fase 2.2
  // ---------------------------------------------------------------------------
  {
    const msg21 = formatPhase2GatekeeperHitlSubmission({
      decision: 'revalidate',
      componentId: 'WorkBoardApp.Theming',
      origin: 'phase2_1_design',
    })
    assert.ok(msg21.includes('Fase 2.1'), `Debe mencionar Fase 2.1; obtenido: ${msg21}`)
    assert.ok(!msg21.includes('Fase 2.2'), `NO debe mencionar Fase 2.2 cuando origin=phase2_1_design; obtenido: ${msg21}`)

    const msg22 = formatPhase2GatekeeperHitlSubmission({
      decision: 'revalidate',
      componentId: 'WorkBoardApp.Shell',
      origin: 'phase2_2_coordination',
    })
    assert.ok(msg22.includes('Fase 2.2'), `Debe mantener Fase 2.2 cuando origin=phase2_2_coordination; obtenido: ${msg22}`)
    console.log('✓ 6. Literal HITL distingue Fase 2.1 vs Fase 2.2 en el mensaje enviado al chat.')
  }

  // ---------------------------------------------------------------------------
  // 7. Merge conservador en upsert_contract_export: no degrada definiciones previas
  // ---------------------------------------------------------------------------
  {
    const state = makeTestState()
    const specs = makeRichSpecsFixture()
    const dsFile = specs['WorkBoardApp.DesignSystem'].files[0]
    dsFile.exports.push({
      name: 'ThemeErrorCode',
      kind: 'type',
      dataRole: 'error_type',
      signature: "type ThemeErrorCode = 'INVALID_HEX' | 'UNKNOWN_TOKEN'",
      description: 'Códigos cerrados de tema',
      allowedValues: ['INVALID_HEX', 'UNKNOWN_TOKEN'],
      fields: [
        { name: 'code', type: 'string', required: true },
        { name: 'severity', type: 'string', required: true },
      ],
    })

    const res = applyReconcilerToolOperation({
      workingSpecs: specs,
      componentsGraph: state.componentsGraph,
      projects: state.projects,
      toolName: UPSERT_CONTRACT_EXPORT_TOOL_NAME,
      args: {
        targetComponentId: 'WorkBoardApp.DesignSystem',
        targetFilePath: dsFile.path,
        exportSpec: {
          name: 'ThemeErrorCode',
          kind: 'type',
          dataRole: 'error_type',
          signature: "type ThemeErrorCode = 'INVALID_HEX' | 'UNKNOWN_TOKEN' | 'CONTRAST_LOW'",
          description: 'Códigos ampliados',
          allowedValues: ['CONTRAST_LOW'],
          fields: [{ name: 'detail', type: 'string', required: false }],
        },
      },
    })
    assert.equal(res.ok, true, `upsert_contract_export conservador debe aceptarse: ${res.message}`)
    const updated = dsFile.exports.find((e) => e.name === 'ThemeErrorCode')!
    assert.deepEqual(
      [...(updated.allowedValues || [])].sort(),
      ['CONTRAST_LOW', 'INVALID_HEX', 'UNKNOWN_TOKEN'],
      'Merge conservador debe preservar allowedValues[] previos al añadir uno nuevo',
    )
    assert.deepEqual(
      (updated.fields || []).map((f) => f.name).sort(),
      ['code', 'detail', 'severity'],
      'Merge conservador debe preservar fields[] previos al añadir un nuevo campo',
    )
    console.log('✓ 7. Reconciliador Capa 2 aplica merge conservador en upsert_contract_export sin perder definiciones previas.')
  }

  console.log('\n🎉 Todos los tests de coherencia en 3 capas y reconciliador JSON pasaron correctamente.')
}

runTests().catch((err) => {
  setPhase2ReconcilerRunnerOverride(null)
  console.error('❌ Test fallido:', err)
  process.exit(1)
})
