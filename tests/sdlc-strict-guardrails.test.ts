import assert from 'node:assert'
import {
  evaluateFileWritePolicy,
  resolveLocalloopDocPath,
  validateLlmOutputForRole,
  validateTechnicalSpecCompleteness,
  parseCoverageOutput,
  evaluatePerFileCoverage,
  executeMultiProjectScaffolding,
  buildWbsDirectoryCreateCommand,
  buildStructureVerificationCommand,
  resolveValidationCommand,
  assembleScaffoldDefinition,
  node_component_scheduler,
  node_phase1_5_scaffolding,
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
  assert.ok(executedCmds.length >= 2, 'Debe ejecutar comandos por cada proyecto')
  assert.ok(executedCmds.some((c) => /apps[\\/]web/.test(c) && c.includes('pnpm create vite')))
  assert.ok(executedCmds.some((c) => /apps[\\/]web/.test(c) && c.includes('pnpm run build')))
  assert.ok(executedCmds.some((c) => /services[\\/]api/.test(c) && c.includes('go mod init')))
  assert.ok(executedCmds.some((c) => /services[\\/]api/.test(c) && c.includes('go build ./...')))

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

  // 9. Regresión: Adelanto de Scaffolding a Fase 1.5 (Fase 1 -> Fase 1.5 Scaffolding -> Oleada Diseño Fase 2 -> Oleada Construcción Fase 3)
  const wavePreScaffold = {
    componentsGraph: {
      comp_a: { id: 'comp_a', name: 'Core', description: 'Core', dependsOn: [], status: 'READY' },
      comp_b: { id: 'comp_b', name: 'Service', description: 'Service', dependsOn: ['comp_a'], status: 'BLOCKED' },
    },
    phase1_5ScaffoldingCompleted: false,
  } as unknown as SDLCStateType

  // Con phase1_5ScaffoldingCompleted=false, el scheduler DEBE despachar Fase 1.5 ANTES de Fase 2 (Diseño Técnico)
  const stepScaffold = await node_component_scheduler(wavePreScaffold)
  assert.strictEqual(
    stepScaffold.currentPhase,
    '1_5_PROJECT_SCAFFOLDING',
    'Antes de iniciar Fase 2 (Diseño Técnico) debe disparar Fase 1.5 Scaffolding',
  )
  assert.strictEqual(stepScaffold.activeComponentId, null)

  // Tras completar Fase 1.5 Scaffolding -> avanza a Fase 2 (Diseño Técnico)
  const afterScaffold = await node_phase1_5_scaffolding({
    ...wavePreScaffold,
    messages: [],
    projects: [],
  } as unknown as SDLCStateType)
  assert.strictEqual(afterScaffold.phase1_5ScaffoldingCompleted, true, 'Fase 1.5 debe marcar phase1_5ScaffoldingCompleted=true')
  assert.strictEqual(afterScaffold.currentPhase, '2_TECHNICAL_DESIGN_GATE', 'Fase 1.5 completada debe dar paso a Fase 2 (Diseño Técnico)')

  // Oleada Diseño Fase 2: despacha comp_a, luego comp_b antes de iniciar Fase 3
  const stepDesignB = await node_component_scheduler({
    componentsGraph: {
      comp_a: { id: 'comp_a', name: 'Core', description: 'Core', dependsOn: [], status: 'DESIGN_APPROVED' },
      comp_b: { id: 'comp_b', name: 'Service', description: 'Service', dependsOn: ['comp_a'], status: 'BLOCKED' },
    },
    phase1_5ScaffoldingCompleted: true,
  } as unknown as SDLCStateType)
  assert.strictEqual(stepDesignB.currentPhase, '2_TECHNICAL_DESIGN_GATE', 'Debe completar Fase 2 de comp_b antes de Fase 3')
  assert.strictEqual(stepDesignB.activeComponentId, 'comp_b')

  // Una vez todos los Diseños Técnicos están en DESIGN_APPROVED -> pasa directo a Oleada Construcción Fase 3 (sin Fase 2.5 intermedia)
  const stepBuildA = await node_component_scheduler({
    componentsGraph: {
      comp_a: { id: 'comp_a', name: 'Core', description: 'Core', dependsOn: [], status: 'DESIGN_APPROVED' },
      comp_b: { id: 'comp_b', name: 'Service', description: 'Service', dependsOn: ['comp_a'], status: 'DESIGN_APPROVED' },
    },
    phase1_5ScaffoldingCompleted: true,
  } as unknown as SDLCStateType)
  assert.strictEqual(stepBuildA.currentPhase, '3_COMPONENT_CONSTRUCTION', 'Tras cerrar todos los Diseños Técnicos debe iniciar Fase 3 directamente')
  assert.strictEqual(stepBuildA.activeComponentId, 'comp_a', 'Debe despachar comp_a primero (Fin-Inicio)')

  // 10. Regresión: Project_Scaffolder registrado en ROLE_CAPABILITY_MATRIX (recibe Tether CLI y Context7),
  //     comandos CLI de carpetas WBS + verificación de estructura + build básico por proyecto,
  //     y Gate estricto bloquea paso a Fase 2 si falla scaffolding/estructura/build o falta Tether en stack nativo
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

  // Verificar generación de comandos CLI de estructura WBS y verificación de existencia
  const wbsDirCmd = buildWbsDirectoryCreateCommand(['src/domain', 'src/application', 'tests/unit'], false)
  assert.ok(
    wbsDirCmd.includes('mkdir -p') && wbsDirCmd.includes('src/domain') && wbsDirCmd.includes('src/application'),
    `Debe generar comando CLI de creación de carpetas WBS (obtenido: ${wbsDirCmd})`,
  )
  const verifyStructCmd = buildStructureVerificationCommand(['src/domain'], ['package.json'], false)
  assert.ok(
    verifyStructCmd.includes('test -e "src/domain"') && verifyStructCmd.includes('test -e "package.json"'),
    `Debe generar comando CLI de verificación de estructura esperada (obtenido: ${verifyStructCmd})`,
  )

  // Verificar ejecución proyecto por proyecto: generador automático -> carpetas WBS CLI -> verificación estructura -> build básico
  const executedCommandsLog: Array<{ cmd: string; cwd?: string }> = []
  const multiProjectOk = await executeMultiProjectScaffolding({
    projects: [
      {
        projectId: 'frontend-web',
        name: 'Frontend Web',
        rootDir: 'apps/web',
        frameworkTitle: 'Vite + React',
        standardGeneratorCmd: 'pnpm create vite . --template react-ts',
        wbsDirectories: ['src/domain', 'src/features/dashboard'],
        expectedFiles: ['package.json'],
        setupCmd: 'pnpm install',
        buildCmd: 'pnpm run build',
      },
      {
        projectId: 'backend-api',
        name: 'Backend API',
        rootDir: 'services/api',
        frameworkTitle: 'Go 1.22',
        standardGeneratorCmd: 'go mod init example.com/api',
        wbsDirectories: ['cmd/server', 'internal/domain'],
        expectedFiles: ['go.mod'],
        buildCmd: 'go build ./...',
      },
    ],
    executeCommand: async (cmd, cwd) => {
      executedCommandsLog.push({ cmd, cwd })
      return { ok: true, output: `OK: ${cmd}`, exitCode: 0 }
    },
  })
  assert.strictEqual(multiProjectOk.ok, true, 'Scaffolding proyecto por proyecto debe aprobar cuando generador, estructura WBS y build básico pasan')
  assert.strictEqual(multiProjectOk.projects.length, 2, 'Debe procesar ambos proyectos de forma individual')
  assert.ok(
    multiProjectOk.projects.every((p) => p.structureVerified && p.buildVerified),
    'Cada proyecto debe registrar structureVerified=true y buildVerified=true',
  )
  assert.ok(
    executedCommandsLog.some((c) => c.cwd === 'apps/web' && c.cmd.includes('pnpm create vite') && /src[\\/]domain/.test(c.cmd)),
    'Debe ejecutar generador automático y creación de carpetas WBS en apps/web',
  )
  assert.ok(
    executedCommandsLog.some((c) => c.cwd === 'services/api' && c.cmd.includes('go mod init') && /internal[\\/]domain/.test(c.cmd)),
    'Debe ejecutar generador automático y creación de carpetas WBS en services/api',
  )

  // Verificar bloqueo si falla la verificación de estructura esperada (aunque el generador haya corrido)
  const missingStructureRes = await executeMultiProjectScaffolding({
    projects: [
      {
        projectId: 'backend-api',
        name: 'Backend API',
        rootDir: 'services/api',
        frameworkTitle: 'Go 1.22',
        standardGeneratorCmd: 'go mod init example.com/api',
        wbsDirectories: ['internal/domain'],
        expectedFiles: ['go.mod'],
        buildCmd: 'go build ./...',
      },
    ],
    executeCommand: async (cmd) => {
      if (cmd.includes('MISSING_STRUCTURE')) {
        return { ok: false, output: 'MISSING_STRUCTURE: internal/domain', exitCode: 1 }
      }
      return { ok: true, output: 'OK', exitCode: 0 }
    },
  })
  assert.strictEqual(missingStructureRes.ok, false, 'Fase 1.5 NO debe aprobar si falla la verificación de existencia de la estructura esperada')
  assert.strictEqual(missingStructureRes.projects[0]?.structureVerified, false)

  const blockedScaffoldRes = await node_phase1_5_scaffolding({
    ...wavePreScaffold,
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
        wbsDirectories: ['cmd/server', 'internal/domain'],
        expectedFiles: ['go.mod'],
        buildCmd: 'go build ./...',
        browserOnlyCompatible: false,
      },
    ],
  } as unknown as SDLCStateType)
  assert.strictEqual(
    blockedScaffoldRes.phase1_5ScaffoldingCompleted,
    false,
    'Gate Fase 1.5 NO debe marcar phase1_5ScaffoldingCompleted=true si falla o falta Tether en stack nativo',
  )
  assert.ok(
    blockedScaffoldRes.pendingAssistedExecution,
    'Gate Fase 1.5 debe solicitar asistencia HITL cuando Tether no está configurado o no se puede compilar el artefacto vacío',
  )
  assert.ok(
    getVirtualFile('.localloop/doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md'),
    'Fase 1.5 debe persistir evidencia consolidada revisable en .localloop/doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md',
  )
  assert.ok(
    getVirtualFile('.localloop/backend-go/doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md'),
    'Fase 1.5 debe persistir evidencia individual por proyecto en .localloop/backend-go/doc/fase-1-5-scaffolding/EVIDENCIA_SCAFFOLDING.md',
  )

  console.log('✓ Todas las pruebas de Guardrails Estrictos SDLC pasaron exitosamente.')
}

runTests().catch((err) => {
  console.error('❌ Fallo en pruebas de Guardrails Estrictos SDLC:', err)
  process.exit(1)
})
