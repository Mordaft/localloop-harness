import assert from 'node:assert'
import { extractComponentsFromText, resolveScaffoldProposal } from '../src/agent/sdlc/scaffold/scaffold-engine'
import type { ComponentNode } from '../src/agent/sdlc-state'

console.log('--- Iniciando pruebas de Alineación Component DAG y resolveScaffoldProposal ---')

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

// Test 3: resolveScaffoldProposal alinea index.html y src/main.ts con componentsGraph
console.log('[Test 3] Verificando que resolveScaffoldProposal alinea el scaffold con componentsGraph...')
const testDag: Record<string, ComponentNode> = {
  comp_auth: {
    id: 'comp_auth',
    name: 'Módulo de Autenticación',
    description: 'Gestión de credenciales',
    dependsOn: [],
    status: 'READY',
  },
  comp_dashboard: {
    id: 'comp_dashboard',
    name: 'Dashboard Principal',
    description: 'Interfaz gráfica principal',
    dependsOn: ['comp_auth'],
    status: 'BLOCKED',
  },
}

const scaffold = resolveScaffoldProposal({
  initiativeTitle: 'Portal Financiero',
  initiativeNarrative: 'Plataforma web para gestión de inversiones',
  componentsGraph: testDag,
})

assert.ok(scaffold, 'Debe resolver el scaffold')
assert.ok(Array.isArray(scaffold.skeletonFiles), 'Debe contener skeletonFiles')

const indexHtml = scaffold.skeletonFiles.find((f) => f.path === 'index.html')
assert.ok(indexHtml, 'Debe generar index.html')
assert.ok(
  indexHtml.content.includes('id="comp_auth"'),
  'index.html debe contener el slot para comp_auth del DAG',
)
assert.ok(
  indexHtml.content.includes('id="comp_dashboard"'),
  'index.html debe contener el slot para comp_dashboard del DAG',
)

const mainTs = scaffold.skeletonFiles.find((f) => f.path === 'src/main.ts')
assert.ok(mainTs, 'Debe generar src/main.ts')
assert.ok(
  mainTs.content.includes("'comp_auth'") && mainTs.content.includes("'comp_dashboard'"),
  'src/main.ts debe inicializar los componentes del DAG en bootstrapApplication()',
)
assert.ok(
  mainTs.content.includes('mounted: 2'),
  'src/main.ts debe reflejar la cantidad de componentes montados',
)

console.log('✓ resolveScaffoldProposal alinea perfectamente los slots y bootstrap con componentsGraph.')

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

console.log('=== ¡Todas las pruebas de alineación DAG y Scaffolding pasaron exitosamente! ===')
