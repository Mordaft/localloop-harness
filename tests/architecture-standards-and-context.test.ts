import assert from 'node:assert'
import {
  ARCHITECTURE_STANDARDS,
  DEFAULT_ARCHITECTURE_STANDARD,
  TOGAF_MCP_STANDARD_ID,
  resolveArchitectureStandard,
} from '../src/agent/sdlc/architecture-standards'
import {
  HARNESS_FIXED_GLOBAL_RULES,
  assemblePhaseContext,
  buildGlobalPhase0Anchor,
  buildGlobalPhase1Anchor,
} from '../src/agent/context/context-assembler'
import { SKILL_TREE } from '../src/agent/skills/skills-tree'
import { generateP0Markdown, parseP0Markdown, p0State } from '../src/screens/workspace'
import type { SDLCStateType } from '../src/agent/sdlc-state'

console.log('=== Pruebas de Estándares de Arquitectura, Modo MCP TOGAF e Inmutabilidad en [S3] ===')

// 1. Verificar orden de sencillo a complejo y completitud de metadatos de ayuda
const expectedOrder = [
  'PRAGMATIC_SIMPLE',
  'COMPONENT_DRIVEN_UI',
  'LAYERED_MVC',
  'FEATURE_BASED_MODULAR',
  'C4_AND_CLEAN_ARCHITECTURE',
  'HEXAGONAL_ARCHITECTURE',
  'DOMAIN_DRIVEN_DESIGN',
  'TOGAF_ENTERPRISE_ARCH',
]
assert.deepStrictEqual(
  ARCHITECTURE_STANDARDS.map((s) => s.id),
  expectedOrder,
  'Los estándares deben estar ordenados estrictamente de sencillo a complejo',
)

for (const std of ARCHITECTURE_STANDARDS) {
  assert.ok(std.shortLabel.length > 0 && std.shortLabel.length <= 32, `Nombre corto válido para ${std.id}`)
  assert.ok(std.whenToUse.length >= 40, `Descripción extendida de ayuda presente para ${std.id}`)
  assert.ok(std.structureHint.length >= 10, `Estructura orientativa presente para ${std.id}`)
  assert.ok(std.contextDirectives.length >= 2, `Directrices de contexto presentes para ${std.id}`)
}
console.log('✓ Catálogo ordenado de sencillo a complejo con nombres cortos, ayudas extendidas y directrices.')

// 2. Verificar que S3 congela directrices del estándar sencillo y permanece inmutable entre Fases 2 y 3
const simpleAnchor = buildGlobalPhase0Anchor({
  phase0Data: {
    step1: {
      featureTitle: 'Gestor Rápido de Notas',
      rawBusinessLanguageText: 'App pequeña para crear, buscar y archivar notas.',
      needsList: [{ id: 'NEED-1', description: 'CRUD rápido de notas', expectedImpact: 'Productividad diaria' }],
    },
    step2: {
      architectureSource: 'STANDARD',
      marketStandard: 'PRAGMATIC_SIMPLE',
      currentSituation: { title: 'Notas sueltas', description: 'Manual', limitationsOrCapabilities: [] },
      desiredSituation: { title: 'App simple', description: 'Simple', limitationsOrCapabilities: [] },
    },
    step3: { featureComponentMappings: [] },
  },
  useCases: [
    {
      id: 'UC-001',
      title: 'Crear nota',
      actor: 'Usuario',
      happyPath: ['Escribir texto', 'Guardar'],
      exceptions: ['Texto vacío'],
      expectedBusinessOutcome: 'Nota guardada',
      acceptanceCriteriaGherkin: 'Given app abierta, When guardo nota, Then aparece listada.',
    },
  ],
  marketArchStandard: 'PRAGMATIC_SIMPLE',
})

assert.strictEqual(simpleAnchor.architectureSource, 'STANDARD')
assert.strictEqual(simpleAnchor.marketArchStandard, 'PRAGMATIC_SIMPLE')
assert.ok(
  (simpleAnchor.architectureDirectives || []).some((d) => /KISS|YAGNI/i.test(d)),
  'PRAGMATIC_SIMPLE debe congelar directrices KISS/YAGNI en GlobalPhase0Anchor',
)

const baseState = {
  sessionId: 1,
  threadId: 'arch-test',
  workspacePath: '/tmp/arch-test',
  globalPhase0Anchor: simpleAnchor,
  globalPhase1Anchor: buildGlobalPhase1Anchor({
    proposalDraft: 'Plan simple con 2 módulos.',
    userHitlDirectives: 'Aprobado.',
    frameworkConfig: {
      framework: 'TypeScript + Vite',
      packageManager: 'pnpm',
      bundler: 'vite',
      testRunner: 'vitest',
      projectStructureSummary: '- src/',
      setupScriptsGenerated: true,
      runtime: 'node',
      archetype: 'web-spa',
      hasUI: true,
    },
    scaffold: {
      runtime: 'node',
      archetype: 'web-spa',
      frameworkTitle: 'TypeScript + Vite',
      hasUI: true,
      packageManager: 'pnpm',
      componentDirectory: 'src',
      serviceDirectory: 'src',
      testDirectory: 'tests',
      fileExtension: 'ts',
      manifestFiles: [],
      configFiles: [],
      skeletonFiles: [],
      dependencies: { runtime: {}, devOrTest: {} },
      testing: { unitTestRunner: 'vitest', unitTestDir: 'tests' },
      lifecycle: {
        setupCmd: 'pnpm install',
        setupSh: 'pnpm install',
        startCmd: 'pnpm dev',
        startSh: 'pnpm dev',
        testCmd: 'pnpm test',
        testSh: 'pnpm test',
      },
    },
    componentsGraph: {},
  }),
  initialGlobalLessons: [],
  marketArchStandard: 'PRAGMATIC_SIMPLE',
} as unknown as SDLCStateType

const ctxPhase2 = assemblePhaseContext({
  state: baseState,
  sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
  roleId: 'ComponentTechnical_Designer',
  rolePrologue: 'Prologue 2',
  allowedToolNames: [],
  ephemeralTaskPrompt: 'Diseñar módulo notas.',
})
const ctxPhase3 = assemblePhaseContext({
  state: baseState,
  sdlcPhase: '3_COMPONENT_CONSTRUCTION',
  roleId: 'Component_Implementer',
  rolePrologue: 'Prologue 3',
  allowedToolNames: [],
  ephemeralTaskPrompt: 'Implementar módulo notas.',
})

const ctxPhase4 = assemblePhaseContext({
  state: baseState,
  sdlcPhase: '4_E2E_BUSINESS_AUDIT',
  roleId: 'E2EAutomation_Runner',
  rolePrologue: 'Prologue 4',
  allowedToolNames: [],
  ephemeralTaskPrompt: 'Auditar flujo E2E.',
})

assert.strictEqual(
  ctxPhase2.systemPrompt,
  ctxPhase4.systemPrompt,
  'El prefijo inmutable [S1..S4] debe ser byte a byte idéntico entre Fase 2 y Fase 4',
)
assert.ok(
  ctxPhase2.systemPrompt.startsWith(ctxPhase3.systemPrompt),
  'El prefijo inmutable [S1..S3] de Fase 3 debe coincidir exactamente con el bloque base [S1..S3] de Fase 2',
)
assert.ok(ctxPhase2.systemPrompt.includes('MVP Pragmático (Simple)'), 'S3 debe incluir el nombre del estándar')
assert.ok(ctxPhase3.systemPrompt.includes('MVP Pragmático (Simple)'), 'S3 en Fase 3 debe incluir el estándar')
assert.ok(
  ctxPhase3.systemPrompt.includes('Directrices Arquitectónicas Obligatorias'),
  'S3 en Fase 3 debe incluir las directrices arquitectónicas obligatorias',
)
console.log('✓ [S3] congela las directrices del estándar sencillo de forma inmutable en fases posteriores.')

// 3. Verificar que NO existen directrices DDD hardcodeadas en el harness ni en skills de Fases 1-4
assert.ok(
  !/\bDDD\b/i.test(HARNESS_FIXED_GLOBAL_RULES),
  'HARNESS_FIXED_GLOBAL_RULES no debe imponer DDD de forma fija',
)

const postPhase0Branches = SKILL_TREE.filter((b) => b.id !== 'branch_0_discovery')
for (const branch of postPhase0Branches) {
  for (const skill of branch.skills) {
    const prompt = skill.buildSystemPrompt(baseState)
    assert.ok(
      !/\bDDD\b|Clean Architecture|Hexagonal|DomainCore|Application\.UseCases/i.test(prompt),
      `La skill ${skill.id} (${branch.id}) no debe imponer DDD/Clean/Hexagonal ni machacar [S3]: ${prompt}`,
    )
    assert.ok(
      !/\bDDD\b/i.test(skill.description),
      `La descripción de la skill ${skill.id} no debe imponer DDD`,
    )
  }
}
console.log('✓ Fases posteriores a la 0 limpias de directrices DDD/Clean/Hexagonal hardcodeadas.')

// 4. Verificar modo exclusivo MCP TOGAF y volcado de principios y artefactos en [S3]
const togafMcpAnchor = buildGlobalPhase0Anchor({
  phase0Data: {
    step1: {
      featureTitle: 'Core Bancario Corporativo',
      rawBusinessLanguageText: 'Integración de pagos con gobierno TOGAF.',
      needsList: [{ id: 'NEED-1', description: 'Cumplir principios corporativos', expectedImpact: 'Gobierno EA' }],
    },
    step2: {
      architectureSource: 'TOGAF_MCP',
      marketStandard: TOGAF_MCP_STANDARD_ID,
      mcpUrl: 'http://ea-mcp.internal:3000/sse',
      togafMcpArtifacts: {
        serverUrl: 'http://ea-mcp.internal:3000/sse',
        fetchedAt: '2026-12-07T10:00:00.000Z',
        principles: ['P-01 API-First: Toda integración inter-sistema debe exponerse vía API versionada.'],
        artifacts: [
          {
            title: 'Catálogo de Servicios ADM',
            uri: 'togaf://catalog/services',
            summary: 'Servicios autorizados: PaymentsGateway v2 y IdentityBroker v3.',
          },
        ],
        discoveredTools: ['list_togaf_principles', 'get_architecture_artifacts'],
      },
      currentSituation: { title: 'Silos', description: 'Silos', limitationsOrCapabilities: [] },
      desiredSituation: { title: 'Gobierno TOGAF', description: 'TOGAF', limitationsOrCapabilities: [] },
    },
    step3: { featureComponentMappings: [] },
  },
  useCases: [],
  marketArchStandard: TOGAF_MCP_STANDARD_ID,
})

const ctxTogaf = assemblePhaseContext({
  state: { ...baseState, globalPhase0Anchor: togafMcpAnchor, marketArchStandard: TOGAF_MCP_STANDARD_ID },
  sdlcPhase: '1_STRATEGY_AND_PLAN',
  roleId: 'GovernanceProject_Planner',
  rolePrologue: 'Prologue 1',
  allowedToolNames: [],
  ephemeralTaskPrompt: 'Planificar solución corporativa.',
})

assert.strictEqual(togafMcpAnchor.architectureSource, 'TOGAF_MCP')
assert.ok(ctxTogaf.systemPrompt.includes('MCP de Arquitectura Empresarial (TOGAF)'))
assert.ok(ctxTogaf.systemPrompt.includes('P-01 API-First'))
assert.ok(ctxTogaf.systemPrompt.includes('Catálogo de Servicios ADM'))
console.log('✓ Modo MCP TOGAF congela principios y artefactos descargados directamente en [S3].')

// 5. Verificar round-trip Markdown para ambos modos (Estándar sencillo vs MCP TOGAF)
p0State.architectureSource = 'STANDARD'
p0State.marketStandard = 'COMPONENT_DRIVEN_UI'
p0State.mcpUrl = ''
const mdStandard = generateP0Markdown(p0State)
assert.ok(mdStandard.includes('COMPONENT_DRIVEN_UI'))
assert.ok(!mdStandard.includes('Conexión MCP:'), 'En modo estándar no debe exportarse Conexión MCP')

p0State.architectureSource = 'TOGAF_MCP'
p0State.marketStandard = DEFAULT_ARCHITECTURE_STANDARD
p0State.mcpUrl = 'http://togaf-mcp.local:4000/sse'
const mdMcp = generateP0Markdown(p0State)
assert.ok(mdMcp.includes(TOGAF_MCP_STANDARD_ID))
assert.ok(mdMcp.includes('http://togaf-mcp.local:4000/sse'))

// Parsear de vuelta el modo estándar
parseP0Markdown(mdStandard)
assert.strictEqual(p0State.architectureSource, 'STANDARD')
assert.strictEqual(p0State.marketStandard, 'COMPONENT_DRIVEN_UI')

// Parsear de vuelta el modo MCP TOGAF
parseP0Markdown(mdMcp)
assert.strictEqual(p0State.architectureSource, 'TOGAF_MCP')
assert.strictEqual(p0State.mcpUrl, 'http://togaf-mcp.local:4000/sse')

// Alias heredados
assert.strictEqual(resolveArchitectureStandard('CLEAN_ARCHITECTURE')?.id, 'C4_AND_CLEAN_ARCHITECTURE')
assert.strictEqual(resolveArchitectureStandard('MVC')?.id, 'LAYERED_MVC')

console.log('✓ Round-trip Markdown verificado para estándares sencillos y modo MCP TOGAF.')
console.log('=== TODAS LAS PRUEBAS SUPERADAS ===')
