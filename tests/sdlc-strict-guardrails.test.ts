import assert from 'node:assert'
import {
  evaluateFileWritePolicy,
  resolveLocalloopDocPath,
  validateLlmOutputForRole,
  validateTechnicalSpecCompleteness,
  parseCoverageOutput,
  evaluatePerFileCoverage,
  executeMultiProjectScaffolding,
  resolveValidationCommand,
  assembleScaffoldDefinition,
  node_component_scheduler,
  node_phase2_5_scaffolding,
} from '../src/agent/sdlc'
import { extractAndPersistGatekeeperGuardrails } from '../src/agent/context/error-learning'
import { ROLE_CAPABILITY_MATRIX } from '../src/mcp/mcp-client'
import { getVirtualFile } from '../src/fs/workspace-fs'
import type { SDLCStateType } from '../src/agent/sdlc-state'
import { executeFileSystemTool } from '../src/fs/fs-tools'
import { FsWriteMode } from '../src/enums'
import { streamChatCompletion } from '../src/llm/llm-client'
import { emitSDLCProgress } from '../src/agent/sdlc/execution/progress-emitter'
import { listSessionMessages } from '../src/memory/app-db'

async function runTests() {
  console.log('--- Iniciando pruebas de Guardrails Estrictos SDLC ---')

  // 1. Rutas .localloop/[proyecto(opcional)]/...
  assert.strictEqual(
    resolveLocalloopDocPath('doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md'),
    '.localloop/doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md',
  )
  assert.strictEqual(
    resolveLocalloopDocPath('doc/fase-2-diseno-tecnico/comp_orders.spec.md', 'services-orders'),
    '.localloop/services-orders/doc/fase-2-diseno-tecnico/comp_orders.spec.md',
  )

  // 2. ACL de escritura por rol y fase (Role Policy)
  const p1CodeWrite = evaluateFileWritePolicy({
    roleId: 'GovernanceProject_Planner',
    sdlcPhase: '1_STRATEGY_AND_PLAN',
    path: 'src/domain/order.ts',
  })
  assert.strictEqual(p1CodeWrite.allowed, false, 'Fase 1 (Arquitectura) debe bloquear escritura de código fuente')

  const p1DocWrite = evaluateFileWritePolicy({
    roleId: 'GovernanceProject_Planner',
    sdlcPhase: '1_STRATEGY_AND_PLAN',
    path: '.localloop/doc/fase-1-arquitectura/ARQUITECTURA_SOLUCION.md',
  })
  assert.strictEqual(p1DocWrite.allowed, true, 'Fase 1 debe permitir documentación bajo .localloop/doc/fase-1-arquitectura/')

  const p2CodeWrite = evaluateFileWritePolicy({
    roleId: 'ComponentTechnical_Designer',
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    path: 'src/services/billing.ts',
  })
  assert.strictEqual(p2CodeWrite.allowed, false, 'Fase 2 (Diseño Técnico) debe bloquear escritura de código fuente')

  const p2SpecWrite = evaluateFileWritePolicy({
    roleId: 'ComponentTechnical_Designer',
    sdlcPhase: '2_TECHNICAL_DESIGN_GATE',
    path: '.localloop/billing/doc/fase-2-diseno-tecnico/comp_billing.spec.md',
  })
  assert.strictEqual(p2SpecWrite.allowed, true, 'Fase 2 debe permitir especificaciones revisables bajo .localloop/[proyecto]/doc/fase-2-diseno-tecnico/')

  const p4MainTsWrite = evaluateFileWritePolicy({
    roleId: 'BusinessOutcome_Auditor',
    sdlcPhase: '4_E2E_BUSINESS_AUDIT',
    path: 'src/main.ts',
  })
  assert.strictEqual(p4MainTsWrite.allowed, false, 'Fase 4 debe ser read-only sobre código fuente (prohibido escribir src/main.ts)')

  const p4EvidenceWrite = evaluateFileWritePolicy({
    roleId: 'BusinessOutcome_Auditor',
    sdlcPhase: '4_E2E_BUSINESS_AUDIT',
    path: '.localloop/evidences/e2e-summary.json',
  })
  assert.strictEqual(p4EvidenceWrite.allowed, true, 'Fase 4 puede escribir evidencias bajo .localloop/')

  const p3InProject = evaluateFileWritePolicy({
    roleId: 'Component_Implementer',
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    path: 'apps/web/src/components/CartView.tsx',
    projectRootDir: 'apps/web',
  })
  assert.strictEqual(p3InProject.allowed, true, 'Fase 3 debe permitir escribir código dentro de su projectRootDir')

  const p3OutsideProject = evaluateFileWritePolicy({
    roleId: 'Component_Implementer',
    sdlcPhase: '3_COMPONENT_CONSTRUCTION',
    path: 'services/api/src/server.go',
    projectRootDir: 'apps/web',
  })
  assert.strictEqual(p3OutsideProject.allowed, false, 'Fase 3 debe bloquear escrituras fuera de su projectRootDir en multi-proyecto')

  // Integración con executeFileSystemTool
  const fsBlocked = await executeFileSystemTool(
    'fs_write_file',
    { path: 'src/hack.ts', content: 'export const x = 1' },
    {
      sessionId: 1,
      fsWriteMode: FsWriteMode.AUTO,
      guardrailContext: { roleId: 'GovernanceProject_Planner', sdlcPhase: '1_STRATEGY_AND_PLAN' },
    },
  )
  assert.ok(fsBlocked.output.includes('blocked_by_guardrail'), 'executeFileSystemTool debe bloquear escrituras prohibidas por guardrail')

  // 3. Validador determinista de salida LLM (0 código en Fase 1 y Fase 2)
  const p1BadOutput = validateLlmOutputForRole({
    roleId: 'GovernanceProject_Planner',
    sdlcPhase: '1_STRATEGY_AND_PLAN',
    content: '## Arquitectura\n```typescript\nexport class OrderService { run() {} }\n```',
  })
  assert.strictEqual(p1BadOutput.ok, false, 'Fase 1 debe rechazar bloques typescript')
  assert.ok(p1BadOutput.correctivePrompt?.includes('TERMINANTEMENTE PROHIBIDO'))

  const p1GoodOutput = validateLlmOutputForRole({
    roleId: 'GovernanceProject_Planner',
    sdlcPhase: '1_STRATEGY_AND_PLAN',
    content: `## Arquitectura de Solución
\`\`\`mermaid
sequenceDiagram
  Usuario->>API: POST /orders
  API-->>Usuario: 201 Created
\`\`\`
\`\`\`yaml
openapi: "3.1.0"
info:
  title: Orders API
  version: "1.0.0"
\`\`\``,
  })
  assert.strictEqual(p1GoodOutput.ok, true, 'Fase 1 debe aceptar Mermaid + OpenAPI YAML')

  const p2SpecValid = validateTechnicalSpecCompleteness(
    `## Modelo de Datos
| Campo | Tipo | Descripción |
| :--- | :--- | :--- |
| id | string | ID de orden |
## Carpeta y Ficheros / Clases
- Carpeta \`src/domain\`, fichero \`src/domain/order.ts\`, clase \`OrderAggregate\`.
\`\`\`mermaid
sequenceDiagram
  Client->>OrderAggregate: create()
\`\`\`
## Diseño Externo (UI)
- Catálogo de componentes visuales y estados.`,
    { requireExternalDesign: true },
  )
  assert.strictEqual(p2SpecValid.ok, true, 'Especificación técnica completa con Diseño Externo debe pasar')

  // 4. Scaffolding Multi-Proyecto con Generadores Estándar, Compilación y Relajación Visual Browser-Only
  const scaffoldWithBuild = assembleScaffoldDefinition(
    {
      runtime: 'node',
      archetype: 'WEB_APP',
      hasUI: true,
      manifestFiles: [{ path: 'package.json', content: '{"name":"app"}', purpose: 'manifest' }],
      lifecycle: {
        setupCmd: 'pnpm install',
        setupSh: 'pnpm install',
        buildCmd: 'pnpm run build',
        buildSh: 'pnpm run build',
        startCmd: 'pnpm dev',
        startSh: 'pnpm dev',
        testCmd: 'pnpm test',
        testSh: 'pnpm test',
      },
      standardGeneratorCmd: 'pnpm create vite . --template react-ts',
    },
    {},
  )
  const resolvedCmd = resolveValidationCommand(scaffoldWithBuild)
  assert.ok(
    resolvedCmd.includes('pnpm install') && resolvedCmd.includes('pnpm run build'),
    `resolveValidationCommand debe encadenar setup + build (obtenido: ${resolvedCmd})`,
  )

  const executedCmds: string[] = []
  const multiProjRes = await executeMultiProjectScaffolding({
    projects: [
      {
        projectId: 'apps-web',
        name: 'Frontend Web',
        rootDir: 'apps/web',
        frameworkTitle: 'Vite + React TS',
        standardGeneratorCmd: 'pnpm create vite . --template react-ts',
        setupCmd: 'pnpm install',
        buildCmd: 'pnpm run build',
      },
      {
        projectId: 'services-api',
        name: 'API Go',
        rootDir: 'services/api',
        frameworkTitle: 'Go 1.22',
        standardGeneratorCmd: 'go mod init example.com/api',
        buildCmd: 'go build ./...',
      },
    ],
    executeCommand: async (cmd) => {
      executedCmds.push(cmd)
      return { ok: true, output: 'Build succeeded', exitCode: 0 }
    },
  })
  assert.strictEqual(multiProjRes.ok, true, 'Scaffolding multi-proyecto con compilación en verde debe pasar')
  assert.strictEqual(executedCmds.length, 2)
  assert.ok(executedCmds[0].includes('cd apps/web && pnpm create vite'))
  assert.ok(executedCmds[1].includes('cd services/api && go mod init'))

  // Sin Tether: proyecto nativo exige HITL; proyecto browser-only relaja con aviso visual
  const noTetherNative = await executeMultiProjectScaffolding({
    tetherAvailableOverride: false,
    projects: [
      {
        projectId: 'services-api',
        name: 'API Go',
        rootDir: 'services/api',
        frameworkTitle: 'Go 1.22',
        buildCmd: 'go build ./...',
        browserOnlyCompatible: false,
      },
    ],
  })
  assert.strictEqual(noTetherNative.ok, false)
  assert.strictEqual(noTetherNative.requiresHitlAssistance, true, 'Sin Tether en proyecto nativo debe exigir ciclo HITL')

  const noTetherBrowser = await executeMultiProjectScaffolding({
    tetherAvailableOverride: false,
    projects: [
      {
        projectId: 'simple-widget',
        name: 'Widget HTML',
        rootDir: '.',
        frameworkTitle: 'Vanilla HTML/JS',
        browserOnlyCompatible: true,
      },
    ],
  })
  assert.strictEqual(noTetherBrowser.ok, true)
  assert.ok(
    noTetherBrowser.browserOnlyRelaxationNotice?.includes('Aviso Visual'),
    'Relajación browser-only sin Tether debe emitir aviso visual explícito',
  )

  // 5. Guardrail DDD de Cobertura por Fichero (>85% PASS, 75-85% HITL Waiver, <75% HARD FAIL)
  const lcovSample = `
SF:src/domain/order.ts
LF:100
LH:90
end_of_record
SF:src/application/order-service.ts
LF:100
LH:88
end_of_record
`
  const passEval = evaluatePerFileCoverage(parseCoverageOutput(lcovSample))
  assert.strictEqual(passEval.status, 'PASS', 'Todos los ficheros >85% deben dar PASS')

  const waiverSample = `
SF:src/domain/order.ts
LF:100
LH:92
end_of_record
SF:src/infrastructure/legacy-adapter.ts
LF:100
LH:80
end_of_record
`
  const waiverEval = evaluatePerFileCoverage(parseCoverageOutput(waiverSample))
  assert.strictEqual(waiverEval.status, 'REQUIRES_HITL_WAIVER', 'Fichero en 80% (75-85%) debe solicitar dispensa HITL')
  assert.strictEqual(waiverEval.waiverEligible, true)

  const waivedPassEval = evaluatePerFileCoverage(parseCoverageOutput(waiverSample), {
    approvedWaivers: {
      'src/infrastructure/legacy-adapter.ts': {
        filePath: 'src/infrastructure/legacy-adapter.ts',
        approvedPercent: 78,
        justification: 'Adaptador legacy con ramas de hardware no simulables',
        approvedAt: new Date().toISOString(),
      },
    },
  })
  assert.strictEqual(waivedPassEval.status, 'PASS', 'Con dispensa HITL >=75% aprobada debe pasar')

  const hardFailSample = `
SF:src/domain/order.ts
LF:100
LH:70
end_of_record
`
  const hardFailEval = evaluatePerFileCoverage(parseCoverageOutput(hardFailSample), {
    approvedWaivers: {
      'src/domain/order.ts': {
        filePath: 'src/domain/order.ts',
        approvedPercent: 70,
        justification: 'Intento de dispensa bajo el suelo duro',
        approvedAt: new Date().toISOString(),
      },
    },
  })
  assert.strictEqual(hardFailEval.status, 'HARD_FAIL', 'Fichero <75% debe ser HARD_FAIL infranqueable')
  assert.strictEqual(hardFailEval.waiverEligible, false)

  // 6. Regresión: parser XML multi-parámetro (<parameter=...>...</parameter>) sin corromper archetype ni manifestFiles
  const origFetch = globalThis.fetch
  try {
    const xmlToolPayload = `<tool_call>
<function=propose_project_scaffold>
<parameter=runtime>node</parameter>
<parameter=archetype>WEB_APP</parameter>
<parameter=hasUI>true</parameter>
<parameter=manifestFiles>[{"path":"package.json","content":"{\\"name\\":\\"demo\\"}"}]</parameter>
</function>
</tool_call>`
    globalThis.fetch = (async () =>
      new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: xmlToolPayload } }] })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )) as typeof fetch
    const parsedXmlResp = await streamChatCompletion({
      scopeId: 'test_xml_multi_param',
      messages: [{ role: 'user', content: 'test' }],
      tools: [],
    })
    assert.strictEqual(parsedXmlResp.toolCalls.length, 1, 'Debe parsear 1 tool call XML multi-parámetro')
    const tcArgs = parsedXmlResp.toolCalls[0].args as Record<string, any>
    assert.strictEqual(tcArgs.runtime, 'node')
    assert.strictEqual(tcArgs.archetype, 'WEB_APP', 'archetype no debe contener etiquetas </parameter>')
    assert.strictEqual(tcArgs.hasUI, true)
    assert.ok(Array.isArray(tcArgs.manifestFiles) && tcArgs.manifestFiles[0]?.path === 'package.json')
  } finally {
    globalThis.fetch = origFetch
  }

  // 7. Regresión: deduplicación de pastilla en emitSDLCProgress (evita pastilla de Fase 1 duplicada en IndexedDB)
  const dedupSessionId = 987654
  const samePhase1Content = '### Fase 1: Arquitectura de Solución Única'
  await emitSDLCProgress(dedupSessionId, { role: 'assistant', content: samePhase1Content }, 'Fase 1', '1_STRATEGY_AND_PLAN')
  await emitSDLCProgress(dedupSessionId, { role: 'assistant', content: samePhase1Content }, 'Fase 1', '1_STRATEGY_AND_PLAN')
  const storedDedupMsgs = (await listSessionMessages(dedupSessionId)).filter((m) => m.content === samePhase1Content)
  assert.strictEqual(storedDedupMsgs.length, 1, 'emitSDLCProgress no debe duplicar la pastilla de Fase 1 en almacenamiento')

  // 8. Regresión: Hallazgos del Gatekeeper se persisten en Lecciones Aprendidas (LearnedGuardrails)
  const gkGuardrails = await extractAndPersistGatekeeperGuardrails({
    componentId: 'comp_core',
    gatekeeperMarkdown: `### Dictamen Gatekeeper
#### Defectos y Hallazgos
- Defecto estructural: definir carpetas DDD explícitas (domain/application/infrastructure) antes de codificar.
- Directriz operativa: todas las interfaces externas deben declararse en OpenAPI YAML sin código fuente.`,
    debtMitigationPlan: 'Retirar adaptador legacy al completar migración.',
  })
  assert.ok(gkGuardrails.length >= 2, 'El Gatekeeper debe extraer hallazgos y directrices como LearnedGuardrails')
  assert.ok(
    gkGuardrails.some((g) => g.rule.includes('[Gatekeeper comp_core]') && g.rule.includes('DDD')),
    'Los hallazgos del Gatekeeper deben quedar indexados para alinear diseños posteriores',
  )

  // 9. Regresión: Desacoplamiento Oleada Diseño (Fase 2) -> Puerta Scaffolding (Fase 2.5) -> Oleada Construcción (Fase 3)
  const waveStateBase = {
    componentsGraph: {
      comp_a: { id: 'comp_a', name: 'Core', description: 'Core', dependsOn: [], status: 'DESIGN_APPROVED' },
      comp_b: { id: 'comp_b', name: 'Service', description: 'Service', dependsOn: ['comp_a'], status: 'BLOCKED' },
    },
    phase2ScaffoldingCompleted: false,
  } as unknown as SDLCStateType

  // Mientras comp_b no esté en DESIGN_APPROVED, scheduler despacha comp_b a Fase 2 (Diseño)
  const stepDesignB = await node_component_scheduler(waveStateBase)
  assert.strictEqual(stepDesignB.currentPhase, '2_TECHNICAL_DESIGN_GATE', 'Debe completar Fase 2 de comp_b antes de Fase 2.5 y Fase 3')
  assert.strictEqual(stepDesignB.activeComponentId, 'comp_b')

  // Una vez comp_a y comp_b están en DESIGN_APPROVED y phase2ScaffoldingCompleted=false -> despacha Fase 2.5 Scaffolding
  const waveAllDesigned = {
    ...waveStateBase,
    componentsGraph: {
      comp_a: { id: 'comp_a', name: 'Core', description: 'Core', dependsOn: [], status: 'DESIGN_APPROVED' },
      comp_b: { id: 'comp_b', name: 'Service', description: 'Service', dependsOn: ['comp_a'], status: 'DESIGN_APPROVED' },
    },
    phase2ScaffoldingCompleted: false,
  } as unknown as SDLCStateType
  const stepScaffold = await node_component_scheduler(waveAllDesigned)
  assert.strictEqual(stepScaffold.currentPhase, '2_5_PROJECT_SCAFFOLDING', 'Al cerrar todos los Diseños Técnicos debe disparar Fase 2.5 Scaffolding')
  assert.strictEqual(stepScaffold.activeComponentId, null)

  // Tras completar Fase 2.5 Scaffolding -> despacha comp_a a Fase 3 (respetando Fin-Inicio: comp_b espera a que comp_a sea VERIFIED)
  const afterScaffold = await node_phase2_5_scaffolding({
    ...waveAllDesigned,
    messages: [],
    projects: [],
  } as unknown as SDLCStateType)
  assert.strictEqual(afterScaffold.phase2ScaffoldingCompleted, true, 'Fase 2.5 debe marcar phase2ScaffoldingCompleted=true')

  const stepBuildA = await node_component_scheduler({
    ...waveAllDesigned,
    ...afterScaffold,
  } as unknown as SDLCStateType)
  assert.strictEqual(stepBuildA.currentPhase, '3_COMPONENT_CONSTRUCTION', 'Tras Scaffolding debe iniciar Fase 3')
  assert.strictEqual(stepBuildA.activeComponentId, 'comp_a', 'Debe despachar comp_a primero (Fin-Inicio)')

  // 10. Regresión: Project_Scaffolder registrado en ROLE_CAPABILITY_MATRIX (recibe Tether CLI y Context7),
  //     resolveValidationCommand encadena standardGeneratorCmd && setupCmd && buildCmd,
  //     y Gate estricto bloquea paso a Fase 3 si falla scaffolding sin Tether en stack nativo
  const scaffolderProfile = ROLE_CAPABILITY_MATRIX.find((r) => r.roleId === 'Project_Scaffolder')
  assert.ok(scaffolderProfile, 'Project_Scaffolder debe estar registrado en ROLE_CAPABILITY_MATRIX')
  assert.ok(
    scaffolderProfile.primaryCategories.includes('CLI_EXECUTION_AND_BUILD'),
    'Project_Scaffolder debe recibir herramientas Tether CLI (CLI_EXECUTION_AND_BUILD)',
  )
  assert.ok(
    resolvedCmd.includes('pnpm create vite') && resolvedCmd.includes('pnpm install') && resolvedCmd.includes('pnpm run build'),
    `resolveValidationCommand debe encadenar standardGeneratorCmd && setupCmd && buildCmd (obtenido: ${resolvedCmd})`,
  )

  const blockedScaffoldRes = await node_phase2_5_scaffolding({
    ...waveAllDesigned,
    messages: [],
    projects: [
      {
        projectId: 'backend-go',
        name: 'Backend Go',
        rootDir: 'services/api',
        runtime: 'go',
        archetype: 'API_SERVICE',
        frameworkTitle: 'Go 1.22',
        hasUI: false,
        standardGeneratorCmd: 'go mod init example.com/api',
        buildCmd: 'go build ./...',
        browserOnlyCompatible: false,
      },
    ],
  } as unknown as SDLCStateType)
  assert.strictEqual(
    blockedScaffoldRes.phase2ScaffoldingCompleted,
    false,
    'Gate Fase 2.5 NO debe marcar phase2ScaffoldingCompleted=true si falla o falta Tether en stack nativo',
  )
  assert.ok(
    blockedScaffoldRes.pendingAssistedExecution,
    'Gate Fase 2.5 debe solicitar asistencia HITL cuando no se puede compilar el artefacto vacío',
  )
  assert.ok(
    getVirtualFile('.localloop/doc/fase-2-5-scaffolding/EVIDENCIA_SCAFFOLDING.md'),
    'Fase 2.5 debe persistir evidencia revisable en .localloop/doc/fase-2-5-scaffolding/EVIDENCIA_SCAFFOLDING.md',
  )

  console.log('✓ Todas las pruebas de Guardrails Estrictos SDLC pasaron exitosamente.')
}

runTests().catch((err) => {
  console.error('❌ Fallo en pruebas de Guardrails Estrictos SDLC:', err)
  process.exit(1)
})
