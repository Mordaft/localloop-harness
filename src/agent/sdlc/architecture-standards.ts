/**
 * Catálogo único de estándares de arquitectura de LocalLoop (ordenados de sencillo a complejo)
 * y modo alternativo de ingesta vía MCP de Arquitectura Empresarial TOGAF.
 *
 * Esta definición alimenta tanto la UI de Fase 0 como el bloque inmutable `[S3]`
 * de la ingeniería de contexto (`GlobalPhase0Anchor`), evitando directrices
 * arquitectónicas hardcodeadas o contradictorias en fases posteriores (Fases 1 a 4).
 */

export type ArchitectureSourceMode = 'STANDARD' | 'TOGAF_MCP'

export type ArchitectureStandardId =
  | 'PRAGMATIC_SIMPLE'
  | 'COMPONENT_DRIVEN_UI'
  | 'LAYERED_MVC'
  | 'FEATURE_BASED_MODULAR'
  | 'C4_AND_CLEAN_ARCHITECTURE'
  | 'HEXAGONAL_ARCHITECTURE'
  | 'DOMAIN_DRIVEN_DESIGN'
  | 'TOGAF_ENTERPRISE_ARCH'

export const TOGAF_MCP_STANDARD_ID = 'TOGAF_ENTERPRISE_ARCH_MCP' as const

export type ArchitectureComplexityGroup = 'simple' | 'enterprise'

export interface ArchitectureStandardDefinition {
  id: ArchitectureStandardId
  /** Nombre breve para el desplegable (<select>) */
  shortLabel: string
  /** Agrupación visual en el desplegable */
  group: ArchitectureComplexityGroup
  /** Etiqueta de complejidad mostrada en la ayuda contextual */
  complexityBadge: 'Sencilla' | 'Intermedia' | 'Empresarial'
  /** Descripción extendida de cuándo conviene usarlo (ayuda bajo la combo) */
  whenToUse: string
  /** Resumen breve de la estructura de proyecto típica */
  structureHint: string
  /** Directrices inmutables que se congelan en `[S3]` (GlobalPhase0Anchor) para todas las fases */
  contextDirectives: string[]
}

export const DEFAULT_ARCHITECTURE_STANDARD: ArchitectureStandardId = 'FEATURE_BASED_MODULAR'

/**
 * Lista ordenada explícitamente de más sencillo a más complejo.
 */
export const ARCHITECTURE_STANDARDS: readonly ArchitectureStandardDefinition[] = [
  {
    id: 'PRAGMATIC_SIMPLE',
    shortLabel: 'MVP Pragmático (Simple)',
    group: 'simple',
    complexityBadge: 'Sencilla',
    whenToUse:
      'Ideal para prototipos, utilidades, herramientas internas, scripts o apps pequeñas donde priorizas velocidad, legibilidad inmediata y mínimo boilerplate.',
    structureHint: 'Estructura casi plana (`src/` con módulos directos por responsabilidad).',
    contextDirectives: [
      'Aplica KISS y YAGNI: mantén el menor número posible de carpetas, módulos y ficheros.',
      'Usa una estructura casi plana (`src/` con módulos directos) sin capas artificiales de dominio/aplicación/infraestructura.',
      'Evita abstracciones innecesarias (interfaces `I*Service`, puertos/adaptadores, repositorios genéricos o DTOs intermedios) salvo que existan múltiples implementaciones reales.',
      'Planifica un DAG muy acotado (pocos componentes cohesivos) y contratos ligeros y directos.',
    ],
  },
  {
    id: 'COMPONENT_DRIVEN_UI',
    shortLabel: 'Componentes UI y Estado',
    group: 'simple',
    complexityBadge: 'Sencilla',
    whenToUse:
      'Ideal para aplicaciones frontend puras, PWAs, dashboards interactivos o juegos web sin backend complejo. Evita capas empresariales innecesarias en cliente.',
    structureHint: '`components/`, `state/` (o `store/`), `utils/` y `styles/`.',
    contextDirectives: [
      'Organiza el proyecto alrededor de componentes visuales, gestión de estado, utilidades y estilos (`components/`, `state/` o `store/`, `utils/`, `styles/`).',
      'Evita introducir capas de dominio empresarial pesadas o contratos OpenAPI formales cuando toda la lógica se ejecuta en cliente.',
      'Separa únicamente la lógica pura/estado respecto a la vista lo justo para mantener código limpio y fácil de probar unitariamente.',
    ],
  },
  {
    id: 'LAYERED_MVC',
    shortLabel: 'Capas Clásica (MVC)',
    group: 'simple',
    complexityBadge: 'Sencilla',
    whenToUse:
      'Ideal para CRUDs, paneles de administración, APIs REST tradicionales o apps full-stack convencionales. Muy familiar para cualquier desarrollador sin ceremonia extra.',
    structureHint: '`controllers/` (o `routes/`), `services/`, `models/` y `views/` (si hay UI).',
    contextDirectives: [
      'Organiza la solución en capas clásicas directas: controladores/rutas (y vistas si aplica), servicios de lógica y modelos/acceso a datos.',
      'Mantén dependencias descendentes simples (Presentación/Controlador -> Servicio -> Modelo/Datos) sin puertos/adaptadores ni inversión de dependencias compleja.',
      'Usa modelos y firmas claras evitando patrones tácticos DDD (agregados, value objects o eventos de dominio) innecesarios.',
    ],
  },
  {
    id: 'FEATURE_BASED_MODULAR',
    shortLabel: 'Modular por Funcionalidades',
    group: 'simple',
    complexityBadge: 'Intermedia',
    whenToUse:
      'Mejor equilibrio para apps web, SaaS pequeños o APIs que empiezan sencillas pero pueden crecer. Agrupa todo lo de cada funcionalidad en una misma carpeta para facilitar el mantenimiento.',
    structureHint: '`features/<funcionalidad>/` (lógica, datos y vista juntos) + `shared/`.',
    contextDirectives: [
      'Organiza el código por slices verticales o funcionalidades (`features/<funcionalidad>/` + `shared/`), manteniendo juntos los ficheros que cambian por la misma razón.',
      'Minimiza el acoplamiento entre funcionalidades exponiendo una interfaz pública clara por módulo y manteniendo simples sus detalles internos.',
      'Evita fragmentar una misma funcionalidad en múltiples capas técnicas globales si no aportan desacoplamiento real.',
    ],
  },
  {
    id: 'C4_AND_CLEAN_ARCHITECTURE',
    shortLabel: 'C4 & Clean Architecture',
    group: 'enterprise',
    complexityBadge: 'Empresarial',
    whenToUse:
      'Recomendado para sistemas medianos o grandes que requieren alto desacoplamiento entre reglas de negocio e infraestructura, con capas concéntricas y documentación estructural C4.',
    structureHint: '`domain/`, `application/` (casos de uso), `adapters/` e `infrastructure/`.',
    contextDirectives: [
      'Aplica separación estricta en capas concéntricas (Dominio/Entidades, Casos de Uso, Adaptadores de Interfaz e Infraestructura) respetando la regla de dependencia hacia el interior.',
      'Desacopla la lógica de negocio de frameworks, bases de datos y UI mediante interfaces y contratos tipados explícitos.',
      'Documenta contenedores, componentes y dependencias con claridad alineada al modelo C4.',
    ],
  },
  {
    id: 'HEXAGONAL_ARCHITECTURE',
    shortLabel: 'Hexagonal (Ports & Adapters)',
    group: 'enterprise',
    complexityBadge: 'Empresarial',
    whenToUse:
      'Recomendado cuando la aplicación se integra con múltiples canales externos, APIs, bases de datos o sistemas legados cambiantes y necesitas aislar el núcleo mediante puertos y adaptadores.',
    structureHint: '`core/` (dominio + puertos entrantes/salientes) y `adapters/` (primarios/secundarios).',
    contextDirectives: [
      'Aísla completamente el núcleo de negocio frente a entradas y salidas externas definiendo Puertos (interfaces) y Adaptadores intercambiables.',
      'El núcleo no debe importar detalles de frameworks, transporte ni persistencia externa.',
      'Facilita el intercambio de adaptadores y la verificación aislada del núcleo mediante dobles sobre los puertos.',
    ],
  },
  {
    id: 'DOMAIN_DRIVEN_DESIGN',
    shortLabel: 'Domain-Driven Design (DDD)',
    group: 'enterprise',
    complexityBadge: 'Empresarial',
    whenToUse:
      'Recomendado para dominios de negocio muy complejos con múltiples subdominios, reglas ricas e invariantes críticos. Modela explícitamente Bounded Contexts, Lenguaje Ubicuo, Agregados y Eventos de Dominio.',
    structureHint: 'Contextos delimitados con capas `domain/`, `application/`, `infrastructure/` y `presentation/`.',
    contextDirectives: [
      'Modela explícitamente el dominio aplicando Lenguaje Ubicuo, Bounded Contexts y patrones tácticos DDD (Entidades, Value Objects, Agregados, Servicios de Dominio, Repositorios y Eventos de Dominio).',
      'Protege los invariantes de negocio dentro de los agregados y delimita fronteras entre contextos mediante contratos explícitos o capas anticorrupción.',
      'Refleja con rigor la separación entre dominio, aplicación, infraestructura y presentación en diseño técnico e implementación.',
    ],
  },
  {
    id: 'TOGAF_ENTERPRISE_ARCH',
    shortLabel: 'TOGAF Enterprise Arch',
    group: 'enterprise',
    complexityBadge: 'Empresarial',
    whenToUse:
      'Recomendado para iniciativas corporativas amplias que abarcan varios sistemas, gobierno de arquitectura empresarial (ADM: Negocio, Datos, Aplicaciones y Tecnología) y hojas de ruta de transición.',
    structureHint: 'Alineación por dominios ADM (Negocio, Datos, Aplicaciones, Tecnología) y estados As-Is/Transición/To-Be.',
    contextDirectives: [
      'Alinea la solución con los dominios de TOGAF ADM (Negocio, Datos, Aplicaciones y Tecnología), arquitectura base (As-Is), objetivo (To-Be) y arquitecturas de transición.',
      'Formaliza gobierno, interoperabilidad entre sistemas, contratos corporativos, cumplimiento de principios arquitectónicos y registro de deuda técnica transicional.',
    ],
  },
] as const

export const TOGAF_MCP_HELP_DESCRIPTION =
  'Conecta con tu servidor MCP corporativo de Arquitectura Empresarial TOGAF para descargar automáticamente todos los principios, estándares, catálogos y artefactos de arquitectura directamente al contexto fijo de Fase 0.'

export const TOGAF_MCP_BASE_DIRECTIVES: readonly string[] = [
  'Fuente autoritativa de arquitectura: servidor MCP de Arquitectura Empresarial TOGAF configurado en Fase 0.',
  'Respeta estrictamente todos los principios arquitectónicos, estándares corporativos y artefactos descargados del MCP TOGAF incluidos en este bloque `[S3]`.',
  'No introduzcas patrones ni capas que contradigan los principios corporativos descargados; alinea componentes, contratos e integraciones con el landscape TOGAF.',
]

export const VALID_ARCHITECTURE_STANDARD_IDS: readonly string[] = ARCHITECTURE_STANDARDS.map((s) => s.id)

export function isKnownArchitectureStandardId(value?: string | null): value is ArchitectureStandardId {
  if (!value) return false
  return VALID_ARCHITECTURE_STANDARD_IDS.includes(value.trim())
}

export function getArchitectureStandardById(
  id?: string | null,
): ArchitectureStandardDefinition | undefined {
  if (!id) return undefined
  const trimmed = id.trim()
  return ARCHITECTURE_STANDARDS.find((s) => s.id === trimmed)
}

/**
 * Resuelve un identificador o alias libre (p. ej. de tests legados como `CLEAN_ARCHITECTURE`)
 * a su definición canónica cuando existe, o devuelve `undefined` para valores personalizados.
 */
export function resolveArchitectureStandard(
  raw?: string | null,
): ArchitectureStandardDefinition | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  const exact = getArchitectureStandardById(trimmed)
  if (exact) return exact

  const upper = trimmed.toUpperCase()
  if (upper === 'CLEAN_ARCHITECTURE' || upper === 'CLEAN_ARCH') {
    return getArchitectureStandardById('C4_AND_CLEAN_ARCHITECTURE')
  }
  if (upper === 'HEXAGONAL' || upper === 'PORTS_AND_ADAPTERS') {
    return getArchitectureStandardById('HEXAGONAL_ARCHITECTURE')
  }
  if (upper === 'DDD') {
    return getArchitectureStandardById('DOMAIN_DRIVEN_DESIGN')
  }
  if (upper === 'TOGAF') {
    return getArchitectureStandardById('TOGAF_ENTERPRISE_ARCH')
  }
  if (upper === 'MVC' || upper === 'LAYERED') {
    return getArchitectureStandardById('LAYERED_MVC')
  }
  if (upper === 'SIMPLE' || upper === 'MVP' || upper === 'PRAGMATIC') {
    return getArchitectureStandardById('PRAGMATIC_SIMPLE')
  }
  if (upper === 'VERTICAL_SLICES' || upper === 'FEATURE_BASED') {
    return getArchitectureStandardById('FEATURE_BASED_MODULAR')
  }
  if (upper === 'COMPONENT_DRIVEN' || upper === 'PWA') {
    return getArchitectureStandardById('COMPONENT_DRIVEN_UI')
  }
  return undefined
}

export function getArchitectureStandardShortLabel(id?: string | null): string {
  if (!id) return getArchitectureStandardById(DEFAULT_ARCHITECTURE_STANDARD)!.shortLabel
  if (id.trim() === TOGAF_MCP_STANDARD_ID) {
    return 'MCP Arquitectura Empresarial (TOGAF)'
  }
  const found = resolveArchitectureStandard(id)
  return found ? found.shortLabel : id.trim()
}
