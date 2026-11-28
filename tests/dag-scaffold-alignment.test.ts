import assert from 'node:assert'
import {
  buildUniversalScaffold,
  extractComponentsFromText,
  extractExplicitScaffoldToolPayloadFromText,
  ScaffoldViabilityError,
  registerScaffoldPresetProvider,
} from '../src/agent/sdlc/scaffold/scaffold-engine'

async function runDagAndLldScaffoldTests(): Promise<void> {
  console.log('--- Iniciando pruebas de Alineación Component DAG y Soberanía LLD en Scaffolding ---')
  registerScaffoldPresetProvider(null)

  // Test 1: extractComponentsFromText desde bloque Mermaid
  console.log('[Test 1] Verificando extracción de componentes desde diagrama Mermaid...')
  const mermaidProposal = `
### 📋 Propuesta de Solución Técnica
#### 3. Topología Visual del Grafo (Diagrama Mermaid)
\`\`\`mermaid
graph TD
    comp_auth["Módulo de Autenticación JWT"] --> comp_user_service["Servicio de Usuarios"]
    comp_user_service --> comp_dashboard_view["Vista del Dashboard"]
    comp_notifications["Servicio de Notificaciones"] --> comp_dashboard_view
\`\`\`
`

  const extractedMermaid = extractComponentsFromText(mermaidProposal)
  assert.strictEqual(extractedMermaid.length, 4, 'Debe extraer exactamente 4 componentes del bloque Mermaid')

  const authComp = extractedMermaid.find((c) => c.id === 'comp_auth')
  assert.ok(authComp, 'Debe encontrar comp_auth')
  assert.strictEqual(authComp.name, 'Módulo de Autenticación JWT')
  assert.deepStrictEqual(authComp.dependsOn, [], 'comp_auth debe ser raíz sin dependencias')

  const userComp = extractedMermaid.find((c) => c.id === 'comp_user_service')
  assert.ok(userComp, 'Debe encontrar comp_user_service')
  assert.deepStrictEqual(userComp.dependsOn, ['comp_auth'], 'comp_user_service debe depender de comp_auth')

  const dashComp = extractedMermaid.find((c) => c.id === 'comp_dashboard_view')
  assert.ok(dashComp, 'Debe encontrar comp_dashboard_view')
  assert.ok(dashComp.dependsOn.includes('comp_user_service'), 'comp_dashboard_view debe depender de comp_user_service')
  assert.ok(dashComp.dependsOn.includes('comp_notifications'), 'comp_dashboard_view debe depender de comp_notifications')

  console.log('✓ Extracción de componentes y dependencias Fin-Inicio desde Mermaid validada con éxito.')

  // Test 2: extractComponentsFromText desde lista Markdown
  console.log('[Test 2] Verificando extracción de componentes desde lista estructurada Markdown...')
  const markdownListProposal = `
#### 2. Diseño de Componentes
* **\`comp_payment_gateway\`** (Pasarela de Pagos Stripe): Procesa cobros seguros. Depende de: ninguno
* **\`comp_checkout_flow\`** (Flujo de Checkout): Orquesta el carrito y pago. Depende de: \`comp_payment_gateway\`
`
  const extractedList = extractComponentsFromText(markdownListProposal)
  assert.strictEqual(extractedList.length, 2, 'Debe extraer 2 componentes de la lista Markdown')
  const checkout = extractedList.find((c) => c.id === 'comp_checkout_flow')
  assert.ok(checkout, 'Debe encontrar comp_checkout_flow')
  assert.deepStrictEqual(checkout.dependsOn, ['comp_payment_gateway'], 'Debe registrar la dependencia')
  console.log('✓ Extracción desde lista Markdown validada con éxito.')

  // Test 3: Soberanía absoluta del LLD (sin inferencia ni inyección de archivos/dependencias desde código)
  console.log('[Test 3] Verificando que buildUniversalScaffold respeta al 100% la propuesta del LLD sin inyectar stacks...')
  const lldRawResponse = `
\`\`\`json
{
  "name": "propose_project_scaffold",
  "args": {
    "runtime": "rust",
    "archetype": "API_SERVICE",
    "hasUI": false,
    "frameworkTitle": "Rust + Axum",
    "componentDirectory": "src/handlers",
    "serviceDirectory": "src/services",
    "testDirectory": "tests",
    "fileExtension": "rs",
    "manifestFiles": [
      {
        "path": "Cargo.toml",
        "content": "[package]\\nname = \\"portal-api\\"\\nversion = \\"0.1.0\\"\\nedition = \\"2021\\"",
        "purpose": "Manifiesto Cargo"
      }
    ],
    "skeletonFiles": [
      {
        "path": "src/main.rs",
        "content": "fn main() { println!(\\"ready\\"); }",
        "purpose": "Entrada Rust"
      }
    ],
    "lifecycle": {
      "setupCmd": "cargo fetch",
      "setupSh": "cargo fetch",
      "startCmd": "cargo run",
      "startSh": "cargo run",
      "testCmd": "cargo test",
      "testSh": "cargo test"
    }
  }
}
\`\`\`
`
  const extractedProposal = extractExplicitScaffoldToolPayloadFromText(lldRawResponse)
  assert.ok(extractedProposal, 'Debe extraer la propuesta explícita del LLD')

  const scaffold = await buildUniversalScaffold({
    proposedScaffold: extractedProposal,
    skipMaterialize: true,
  })
  assert.strictEqual(scaffold.runtime, 'rust')
  assert.strictEqual(scaffold.frameworkTitle, 'Rust + Axum')
  assert.strictEqual(scaffold.fileExtension, 'rs')
  assert.strictEqual(scaffold.manifestFiles.length, 1)
  assert.strictEqual(scaffold.manifestFiles[0].path, 'Cargo.toml')
  assert.strictEqual(scaffold.configFiles.length, 0, 'NO debe inyectar tsconfig.json ni vite.config.ts')
  assert.strictEqual(scaffold.skeletonFiles.length, 1, 'NO debe inyectar index.html ni src/main.ts')
  assert.strictEqual(Object.keys(scaffold.dependencies.runtime).length, 0, 'NO debe inyectar dexie ni dependencias hardcodeadas')

  // Si el LLD solo emite prosa sin propose_project_scaffold, NO debe inferirse tecnología alguna
  assert.strictEqual(
    extractExplicitScaffoldToolPayloadFromText('Construiremos una web moderna con HTML5, React y Tailwind.'),
    null,
    'Texto en prosa sin propuesta explícita NO debe inferir ningún stack',
  )
  assert.throws(
    () => buildUniversalScaffold({ userText: 'Construir app en Python con FastAPI' }),
    (err: any) => err instanceof ScaffoldViabilityError,
    'Sin propuesta del LLD debe invalidar viabilidad en lugar de inferir desde código',
  )
  console.log('✓ Soberanía absoluta del LLD verificada sin condicionamiento tecnológico desde código.')

  // Test 4: extractComponentsFromText desde bloque <tool_call><function=create_components_dag><parameter=components>[...]
  console.log('[Test 4] Verificando extracción de componentes desde bloque <tool_call>...')
  const toolCallProposal = `
<tool_call>
<function=create_components_dag>
<parameter=components>
[{"id": "comp_scaffold", "name": "Scaffold & Toolchain", "description": "Base", "dependsOn": []}, {"id": "comp_domain", "name": "Núcleo de Dominio", "description": "Core", "dependsOn": ["comp_scaffold"]}]
</tool_call>
`
  const extractedToolCall = extractComponentsFromText(toolCallProposal)
  assert.strictEqual(extractedToolCall.length, 2, 'Debe extraer 2 componentes del bloque <tool_call>')
  const domainComp = extractedToolCall.find((c) => c.id === 'comp_domain')
  assert.ok(domainComp, 'Debe encontrar comp_domain')
  assert.strictEqual(domainComp.name, 'Núcleo de Dominio')
  assert.deepStrictEqual(domainComp.dependsOn, ['comp_scaffold'], 'comp_domain debe depender de comp_scaffold')
  console.log('✓ Extracción desde bloque <tool_call> validada con éxito.')

  console.log('=== ¡Todas las pruebas de alineación DAG y Soberanía LLD en Scaffolding pasaron exitosamente! ===')
}

void runDagAndLldScaffoldTests().catch((err) => {
  console.error('Error en pruebas de alineación DAG y Scaffolding:', err)
  process.exit(1)
})
