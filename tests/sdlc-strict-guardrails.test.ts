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
} from '../src/agent/sdlc'
import { executeFileSystemTool } from '../src/fs/fs-tools'
import { FsWriteMode } from '../src/enums'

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

  console.log('✓ Todas las pruebas de Guardrails Estrictos SDLC pasaron exitosamente.')
}

runTests().catch((err) => {
  console.error('❌ Fallo en pruebas de Guardrails Estrictos SDLC:', err)
  process.exit(1)
})
