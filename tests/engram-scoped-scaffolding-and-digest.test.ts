import assert from 'node:assert'
import {
  getLatestScopedEngramArtifact,
  InMemoryEngramStore,
  listLatestScopedEngramArtifacts,
  upsertScopedEngramArtifact,
} from '../src/memory/engram-memory'
import {
  buildComponentScaffoldContract,
  formatComponentScaffoldContractMarkdown,
  formatE2eInterfaceAtlasMarkdown,
} from '../src/agent/context/context-assembler'
import { extractComponentInterfaceDigest } from '../src/agent/context/interface-digest-extractor'
import type { ComponentInterfaceDigest, ComponentScaffoldContract } from '../src/agent/context/types'

async function runEngramScopedScaffoldingAndDigestTests(): Promise<void> {
  console.log('=== Iniciando Pruebas de Engram Scoped Store y Compresión Determinista de Interfaces ===\n')

  // 1. Verificar upsert/get determinista en Engram sin truncado a 450 caracteres y con aislamiento por componente
  console.log('[Test 1] Verificando upsert/get determinista en Engram sin truncado de 450 chars...')
  const store = new InMemoryEngramStore()
  const longSchema = `export interface OrderPayload {\n${Array.from({ length: 30 }, (_, i) => `  field_${i}: string // documentación detallada del campo ${i}`).join('\n')}\n}`
  assert(longSchema.length > 1500, 'El contrato de prueba debe superar ampliamente los 450 caracteres')

  const contractA_v1 = buildComponentScaffoldContract({
    component: {
      id: 'comp_orders',
      name: 'Servicio de Pedidos',
      description: 'Gestiona creación y validación de pedidos.',
      dependsOn: [],
      status: 'READY',
      targetPath: 'src/services/comp_orders.ts',
    },
    phaseOrigin: '1_STRATEGY_AND_PLAN',
    chosenDesign: {
      componentId: 'comp_orders',
      approachName: 'Borrador Fase 1',
      isChosen: true,
      description: 'Inicial',
      contracts: [{ name: 'OrderPayload', schema: longSchema }],
      dependencies: [],
    },
  })

  await upsertScopedEngramArtifact({
    sessionId: 42,
    scope: 'component_comp_orders',
    artifactType: 'component_scaffold_contract',
    title: 'Scaffolding Fase 1 comp_orders',
    payload: contractA_v1,
    store,
  })

  // Guardar componente hermano para validar aislamiento estricto
  const contractB = buildComponentScaffoldContract({
    component: {
      id: 'comp_ui',
      name: 'Panel Pedidos UI',
      description: 'Interfaz web de pedidos.',
      dependsOn: ['comp_orders'],
      status: 'BLOCKED',
      targetPath: 'src/components/comp_ui.ts',
    },
    phaseOrigin: '1_STRATEGY_AND_PLAN',
  })
  await upsertScopedEngramArtifact({
    sessionId: 42,
    scope: 'component_comp_ui',
    artifactType: 'component_scaffold_contract',
    title: 'Scaffolding Fase 1 comp_ui',
    payload: contractB,
    store,
  })

  // Actualizar comp_orders en Fase 2 (debe prevalecer la versión 2 incluso dentro del mismo milisegundo)
  const contractA_v2: ComponentScaffoldContract = {
    ...contractA_v1,
    phaseOrigin: '2_TECHNICAL_DESIGN_GATE',
    approvedApproachName: 'Arquitectura Hexagonal Definitiva',
    gatekeeperFeedback: 'Aprobado sin deuda técnica.',
  }
  await upsertScopedEngramArtifact({
    sessionId: 42,
    scope: 'component_comp_orders',
    artifactType: 'component_scaffold_contract',
    title: 'Scaffolding Fase 2 comp_orders',
    payload: contractA_v2,
    store,
  })

  const fetchedA = await getLatestScopedEngramArtifact<ComponentScaffoldContract>({
    sessionId: 42,
    scope: 'component_comp_orders',
    artifactType: 'component_scaffold_contract',
    store,
  })
  assert(fetchedA !== null, 'Debe recuperar el contrato de comp_orders')
  assert.strictEqual(fetchedA.payload.phaseOrigin, '2_TECHNICAL_DESIGN_GATE', 'Debe devolver la última versión actualizada (Fase 2)')
  assert.strictEqual(fetchedA.payload.approvedApproachName, 'Arquitectura Hexagonal Definitiva')
  assert.strictEqual(
    fetchedA.payload.contracts[0].schema.length,
    longSchema.length,
    'El payload recuperado NO debe truncarse a 450 caracteres',
  )

  const fetchedB = await getLatestScopedEngramArtifact<ComponentScaffoldContract>({
    sessionId: 42,
    scope: 'component_comp_ui',
    artifactType: 'component_scaffold_contract',
    store,
  })
  assert(fetchedB !== null && fetchedB.payload.componentId === 'comp_ui', 'El scope de comp_ui debe mantenerse aislado de comp_orders')

  const allContracts = await listLatestScopedEngramArtifacts<ComponentScaffoldContract>({
    sessionId: 42,
    artifactType: 'component_scaffold_contract',
    store,
  })
  assert.strictEqual(allContracts.length, 2, 'listLatestScopedEngramArtifacts debe devolver exactamente 1 versión más reciente por scope')
  console.log('✓ Almacenamiento y recuperación determinista por scope en Engram verificados.')

  // 2. Verificar compresión determinista multi-lenguaje y tasa de reducción del Interface Digest
  console.log('[Test 2] Verificando extractor estático ComponentInterfaceDigest (TS, HTML, Go, Python, C#)...')
  const verboseTsImpl = `
export interface OrderItem {
  sku: string
  qty: number
}

export class OrderService {
  private readonly items: OrderItem[] = []

  public createOrder(customerId: string, items: OrderItem[]): string {
    // Implementación interna larga que NO debe viajar entera al Atlas E2E
    ${Array.from({ length: 40 }, (_, i) => `const check_${i} = customerId.length + items.length + ${i}; if (check_${i} < 0) throw new Error('inv');`).join('\n    ')}
    return 'ORD-' + customerId
  }

  public async cancelOrder(orderId: string): Promise<boolean> {
    ${Array.from({ length: 25 }, (_, i) => `const log_${i} = orderId + '_step_${i}';`).join('\n    ')}
    return Boolean(orderId)
  }
}

export function formatOrderTotal(amount: number, currency = 'EUR'): string {
  return amount.toFixed(2) + ' ' + currency
}
`

  const verboseUiImpl = `
export class OrderDashboardView {
  public mount(container: HTMLElement): void {
    container.innerHTML = '<section id="orders-panel"><form id="order-form"><input name="sku" data-testid="sku-input" /><button id="submit-order-btn" data-testid="submit-order">Crear</button></form></section>'
    const form = container.querySelector('#order-form')
    form?.addEventListener('submit', () => {
      window.dispatchEvent(new CustomEvent('order:created', { detail: { ok: true } }))
    })
  }
}
`

  const goImpl = `package cache
type RedisStore struct { addr string }
func NewRedisStore(addr string) *RedisStore { return &RedisStore{addr: addr} }
func (r *RedisStore) GetKey(k string) (string, error) { return "", nil }
func internalHelper() {}
`

  const pyImpl = `class ForecastEngine:
    pass
def predict_demand(horizon_days: int) -> list:
    return [horizon_days]
def _private_fn():
    pass
`

  const digestCore = extractComponentInterfaceDigest({
    component: {
      id: 'comp_orders',
      name: 'Servicio de Pedidos',
      description: 'Core pedidos',
      dependsOn: [],
      status: 'VERIFIED',
      files: [{ path: 'src/services/comp_orders.ts', content: verboseTsImpl }],
    },
    unitEvidence: {
      ejecutada: true,
      exito: true,
      modo: 'js_sandbox',
      logs: ['OK'],
      resumen: 'OrderService verificado al 100%',
    },
  })

  const digestUi = extractComponentInterfaceDigest({
    component: {
      id: 'comp_ui',
      name: 'Panel Pedidos UI',
      description: 'Vista',
      dependsOn: ['comp_orders'],
      status: 'VERIFIED',
      files: [{ path: 'src/components/comp_ui.ts', content: verboseUiImpl }],
    },
    unitEvidence: {
      ejecutada: true,
      exito: true,
      modo: 'browser_iframe_sandbox',
      logs: ['DOM OK'],
      resumen: 'DOM renderizado correctamente',
    },
  })

  const digestPolyglot = extractComponentInterfaceDigest({
    component: {
      id: 'comp_poly',
      name: 'Servicios Auxiliares',
      description: 'Go + Python',
      dependsOn: [],
      status: 'VERIFIED',
      files: [
        { path: 'pkg/cache/store.go', content: goImpl },
        { path: 'ml/forecast.py', content: pyImpl },
      ],
    },
  })

  assert(
    digestCore.files[0].exports.some((e) => e.includes('class OrderService') && e.includes('createOrder(') && e.includes('cancelOrder(')),
    'Debe extraer clase exportada y firmas de métodos públicos',
  )
  assert(
    digestCore.files[0].exports.some((e) => e.includes('function formatOrderTotal(')),
    'Debe extraer función exportada con parámetros',
  )
  assert(
    !JSON.stringify(digestCore).includes('check_35'),
    'El digest NO debe arrastrar cuerpos internos de implementación',
  )
  assert(
    digestUi.files[0].domSelectors?.includes('#orders-panel') &&
      digestUi.files[0].domSelectors?.includes('[data-testid="submit-order"]'),
    'Debe extraer selectores DOM observables (#id y data-testid) para pruebas E2E',
  )
  assert(
    digestUi.files[0].events?.includes('on:submit') && digestUi.files[0].events?.includes('emit:order:created'),
    'Debe extraer eventos DOM y CustomEvent observables',
  )
  assert(
    digestPolyglot.files[0].exports.some((e) => e.includes('func NewRedisStore')) &&
      !digestPolyglot.files[0].exports.some((e) => e.includes('internalHelper')),
    'En Go solo debe exportar símbolos públicos (mayúscula)',
  )
  assert(
    digestPolyglot.files[1].exports.some((e) => e.includes('def predict_demand')) &&
      !digestPolyglot.files[1].exports.some((e) => e.includes('_private_fn')),
    'En Python debe omitir funciones privadas con _',
  )

  // Verificar tasa de compresión real en el Atlas E2E
  const digestsMap: Record<string, ComponentInterfaceDigest> = {
    comp_orders: digestCore,
    comp_ui: digestUi,
  }
  const atlasMd = formatE2eInterfaceAtlasMarkdown({
    digests: digestsMap,
    dagOrder: ['comp_orders', 'comp_ui'],
  })
  const rawSourceChars = verboseTsImpl.length + verboseUiImpl.length
  assert(
    atlasMd.length < rawSourceChars * 0.45,
    `El Atlas E2E debe comprimir drásticamente el código fuente (raw=${rawSourceChars}, atlas=${atlasMd.length})`,
  )
  assert(atlasMd.indexOf('comp_orders') < atlasMd.indexOf('comp_ui'), 'El Atlas debe respetar el orden topológico del DAG')

  // Verificar slice de scaffolding + dependencias para Fase 3
  const sliceForUi = formatComponentScaffoldContractMarkdown(contractB, [digestCore])
  assert(sliceForUi.includes('comp_ui'), 'El slice debe incluir las restricciones de comp_ui')
  assert(sliceForUi.includes('createOrder('), 'El slice debe incluir firmas reales de su dependencia comp_orders')
  assert(!sliceForUi.includes('check_35'), 'El slice no debe filtrar cuerpo de implementación de la dependencia')

  console.log(`✓ Extractor multi-lenguaje y compresión Atlas E2E verificados (${rawSourceChars} chars -> ${atlasMd.length} chars).`)
  console.log('\n=== ¡Todas las pruebas de Engram Scoped Store y Digest de Interfaces pasaron exitosamente! ===')
}

void runEngramScopedScaffoldingAndDigestTests().catch((err) => {
  console.error('Error fatal en pruebas de Engram Scoped y Digest:', err)
  process.exit(1)
})
