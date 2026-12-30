import { getFileSystemToolSpecs } from '../../fs/fs-tools'
import type { OpenAiToolSpec } from '../../llm/llm-client'
import {
  analyzeAndAssignMcpCapabilities,
  getMcpToolsForRole,
  type McpAuthConnectContext,
  type McpCapabilityAssignmentReport,
  type McpToolDefinition,
} from '../../mcp/mcp-client'
import type { StoredMcpServer } from '../../memory/app-db'
import { getWebGuidanceToolSpecs } from '../../memory/web-guidance-manager'
import { getBrowserSandboxToolSpec, getSandboxToolSpec } from '../../sandbox/code-runner'
import { getAssistedExecutionToolSpec } from '../sdlc/verification/assisted-execution'
import {
  getSubAgentToolSpecs,
  SUB_AGENT_TOOL_NAME,
  SUB_AGENT_WORKING_TOOL_NAME,
} from '../sdlc/execution/subagent-file-worker'
import {
  FINALIZE_COMPONENT_SPEC_TOOL_NAME,
  FINALIZE_FIX_SPEC_TOOL_NAME,
  getPhase2CoordinatorToolSpecs,
  getPhase2DesignToolSpecs,
  getPhase2IncrementalDesignToolSpecs,
  getPhase2IncrementalFixToolSpecs,
  PATCH_COMPONENT_SPEC_TOOL_NAME,
  SUBMIT_COMPONENT_SPEC_TOOL_NAME,
  SUBMIT_FIX_SPEC_TOOL_NAME,
  UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME,
  UPSERT_FIX_FILE_PATCH_TOOL_NAME,
} from '../sdlc/contracts/technical-spec-schema'
import {
  getPhase1PlanToolSpecs,
  SUBMIT_PHASE1_PLAN_TOOL_NAME,
} from '../sdlc/contracts/phase1-plan-schema'
import type { SDLCStateType } from '../sdlc-state'
import { getSkillDefinition } from './skills-tree'
import type { EngramContextFilter, SkillDefinition } from './types'

export type ToolCategory = 'COMMON' | 'PLANNING' | 'DESIGN' | 'DEVELOPMENT' | 'VERIFICATION'

/**
 * Clasificación canónica de las herramientas nativas activas del flujo SDLC.
 * Permite auditar y racionalizar el contexto por fase bajo el principio de mínimo privilegio.
 */
export const SDLC_TOOL_CATEGORIES: Readonly<Record<string, ToolCategory>> = {
  // Comunes (consulta / lectura / conocimiento transversal)
  fs_read_file: 'COMMON',
  fs_list_dir: 'COMMON',
  engram_search: 'COMMON',
  search_web_guidance: 'COMMON',
  read_web_guidance_doc: 'COMMON',

  // Planificación (Fase 1)
  [SUBMIT_PHASE1_PLAN_TOOL_NAME]: 'PLANNING',
  declare_solution_projects: 'PLANNING',
  create_components_dag: 'PLANNING',

  // Diseño (Fase 1.5 auto-reparación y Fase 2 Contratos JSON Deterministas)
  propose_design_options: 'DESIGN',
  propose_project_scaffold: 'DESIGN',
  [SUBMIT_COMPONENT_SPEC_TOOL_NAME]: 'DESIGN',
  [UPSERT_COMPONENT_FILE_SPEC_TOOL_NAME]: 'DESIGN',
  [FINALIZE_COMPONENT_SPEC_TOOL_NAME]: 'DESIGN',
  [SUBMIT_FIX_SPEC_TOOL_NAME]: 'DESIGN',
  [UPSERT_FIX_FILE_PATCH_TOOL_NAME]: 'DESIGN',
  [FINALIZE_FIX_SPEC_TOOL_NAME]: 'DESIGN',
  [PATCH_COMPONENT_SPEC_TOOL_NAME]: 'DESIGN',

  // Desarrollo (Fase 2 Implementación y Fase 5 RCA mediante Sub-Agentes Asíncronos)
  fs_write_file: 'DEVELOPMENT',
  [SUB_AGENT_TOOL_NAME]: 'DEVELOPMENT',
  [SUB_AGENT_WORKING_TOOL_NAME]: 'DEVELOPMENT',

  // Verificación (Fase 3.2 / Fase 4 / Escalado HITL)
  run_sandboxed_js: 'VERIFICATION',
  run_browser_sandbox: 'VERIFICATION',
  request_assisted_execution: 'VERIFICATION',
}

const WEB_UI_ONLY_TOOLS = new Set([
  'search_web_guidance',
  'read_web_guidance_doc',
  'run_browser_sandbox',
])

const WEB_STACK_HINT_RE =
  /\b(web|html|css|browser|pwa|spa|react|vue|svelte|astro|angular|next|nuxt|vite|tailwind|dom|frontend|ui)\b/i

const NON_WEB_ARCHETYPE_RE =
  /\b(API_SERVICE|CLI_TOOL|WORKER_SERVICE|BACKEND|GAME_DESKTOP|DESKTOP|LIBRARY|DAEMON|CRON|MICROSERVICE)\b/i

/**
 * Determina si el contexto activo del proyecto/componente corresponde a una interfaz Web/UI.
 * Cuando existe evidencia explícita de que el stack objetivo NO es Web/UI (`hasUI === false` o arquetipo backend/nativo),
 * devuelve `false` para omitir herramientas exclusivamente web (`search_web_guidance`, `read_web_guidance_doc`, `run_browser_sandbox`).
 * Si aún no hay metadatos de stack/proyecto definidos, devuelve `true` por compatibilidad conservadora.
 */
export function isWebUiProjectContext(state?: Partial<SDLCStateType>): boolean {
  if (!state) return true

  const activeComp =
    state.activeComponentId && state.componentsGraph
      ? state.componentsGraph[state.activeComponentId]
      : undefined
  const projects = state.projects || []
  const ownerProject =
    (activeComp?.projectId
      ? projects.find((p) => p.projectId === activeComp.projectId)
      : undefined) ||
    (state.activeComponentId
      ? projects.find((p) => p.componentIds?.includes(state.activeComponentId!))
      : undefined) ||
    (projects.length === 1 ? projects[0] : undefined)

  if (ownerProject) {
    if (ownerProject.hasUI === true) return true
    if (ownerProject.hasUI === false) return false
    const descriptor = `${ownerProject.frameworkTitle || ''} ${ownerProject.runtime || ''} ${ownerProject.archetype || ''}`
    if (NON_WEB_ARCHETYPE_RE.test(ownerProject.archetype || '') && !WEB_STACK_HINT_RE.test(descriptor)) {
      return false
    }
    if (WEB_STACK_HINT_RE.test(descriptor)) return true
  }

  const scaffold = state.projectScaffold
  if (scaffold) {
    if (scaffold.hasUI === true) return true
    if (scaffold.hasUI === false) return false
  }

  const fw = state.frameworkConfig
  if (fw) {
    if (fw.hasUI === true) return true
    if (fw.hasUI === false) return false
  }

  if (projects.length > 1) {
    const anyWebProject = projects.some((p) => p.hasUI !== false)
    if (!anyWebProject) return false
  }

  return true
}

export interface ResolvedAgentContext {
  skill: SkillDefinition
  /** Prólogo de rol efímero (sin suplemento MCP; destinado a MESSAGE 1 [U1] en cache-first) */
  rolePrologue: string
  /** Suplemento MCP validado exclusivamente para este rol (vacío si no hay MCP validados) */
  mcpPromptSupplement: string
  /** Alias retrocompatible: rolePrologue + mcpPromptSupplement */
  systemPrompt: string
  engramFilter: EngramContextFilter
  tools: OpenAiToolSpec[]
}

/**
 * Catálogo maestro racionalizado de especificaciones de herramientas nativas activas del flujo SDLC.
 * Excluye duplicados (`fs_list_files`, `memory_search`), herramientas exclusivas del modo chat (`agent-graph.ts`)
 * y definiciones sin consumidor real para maximizar el ahorro de contexto y la estabilidad del catálogo.
 */
export function getAllMasterToolSpecs(): Map<string, OpenAiToolSpec> {
  const map = new Map<string, OpenAiToolSpec>()

  // Herramientas de sistema de archivos activas en SDLC (sin fs_search ni alias duplicados)
  for (const spec of getFileSystemToolSpecs()) {
    if (spec.function.name === 'fs_search') continue
    map.set(spec.function.name, spec)
  }

  // Herramientas de Verificación (Sandbox y Ejecución Asistida HITL)
  const jsSandbox = getSandboxToolSpec()
  map.set(jsSandbox.function.name, jsSandbox)

  const browserSandbox = getBrowserSandboxToolSpec()
  map.set(browserSandbox.function.name, browserSandbox)

  const assistedExec = getAssistedExecutionToolSpec()
  map.set(assistedExec.function.name, assistedExec)

  // Herramientas de Sub-Agentes Asíncronos por fichero (Fase 2 Implementación y Fase 5 RCA)
  for (const subSpec of getSubAgentToolSpecs()) {
    map.set(subSpec.function.name, subSpec)
  }

  // Herramientas de Contratos JSON Deterministas (Fase 1 Planificación, Fase 2.1 Diseño Técnico y Fase 2.2 Coordinación)
  for (const specTool of [
    ...getPhase1PlanToolSpecs(),
    ...getPhase2DesignToolSpecs(false),
    ...getPhase2IncrementalDesignToolSpecs(),
    ...getPhase2DesignToolSpecs(true),
    ...getPhase2IncrementalFixToolSpecs(),
    ...getPhase2CoordinatorToolSpecs(),
  ]) {
    map.set(specTool.function.name, specTool)
  }

  // Herramientas de Modern Web Guidance (engram-ts + Lunr) — condicionadas a stack Web/UI en resolveContext
  for (const spec of getWebGuidanceToolSpecs()) {
    map.set(spec.function.name, spec)
  }

  // Memoria episódica unificada (Engram)
  map.set('engram_search', {
    type: 'function',
    function: {
      name: 'engram_search',
      description: 'Busca memorias y especificaciones filtradas en la memoria episódica engram-ts.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Términos de búsqueda semántica o etiquetas.' },
          tag: { type: 'string', description: 'Etiqueta opcional para restringir el alcance.' },
        },
        required: ['query'],
      },
    },
  })

  // Herramientas de Planificación (Fase 1)
  map.set('create_components_dag', {
    type: 'function',
    function: {
      name: 'create_components_dag',
      description:
        'Genera el grafo de dependencias Fin-Inicio (DAG) entre los componentes de la solución, incluyendo obligatoriamente por cada componente su catálogo completo de funcionalidades (descripción, validaciones y uso de información: qué, cómo y por qué) y la justificación de cada dependencia (por qué se usa y en qué casos). Cada componente debe tener un identificador único compuesto en PascalCase con separador "." para espacios de nombres (sin duplicados y sin incluir el proyecto contenedor como componente).',
      parameters: {
        type: 'object',
        properties: {
          components: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: {
                  type: 'string',
                  description:
                    'Identificador único del componente en PascalCase con separador "." para espacios de nombres (ej. "Workboard.Core", "Workboard.Ui"). No se admiten duplicados.',
                },
                name: { type: 'string', description: 'Nombre descriptivo del componente.' },
                description: { type: 'string', description: 'Responsabilidad arquitectónica y propósito del componente.' },
                projectId: { type: 'string', description: 'Identificador del proyecto al que pertenece el componente.' },
                dependsOn: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Lista de IDs exactos de otros componentes declarados en este mismo DAG de los que depende (Fin-Inicio).',
                },
                functionalities: {
                  type: 'array',
                  description:
                    'Lista completa de funcionalidades del componente (mínimo 1). Lenguaje funcional/negocio (0 código, 0 tipos técnicos).',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'string', description: 'ID corto único dentro del componente (ej. "F1", "F2").' },
                      name: { type: 'string', description: 'Nombre breve e imperativo de la funcionalidad.' },
                      description: { type: 'string', description: 'Descripción funcional clara de qué hace y qué resultado produce.' },
                      validations: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Lista telegráfica de validaciones y reglas de negocio obligatorias.',
                      },
                      dataUsage: {
                        type: 'array',
                        description: 'Información que requiere la funcionalidad, explicando cómo y por qué se usa (sin tipos ni tablas técnicas).',
                        items: {
                          type: 'object',
                          properties: {
                            info: { type: 'string', description: 'Nombre funcional de la información/dato requerido.' },
                            howUsed: { type: 'string', description: 'Cómo se consume, valida o transforma.' },
                            whyRequired: { type: 'string', description: 'Por qué es necesaria para la funcionalidad.' },
                          },
                          required: ['info', 'howUsed', 'whyRequired'],
                        },
                      },
                    },
                    required: ['id', 'name', 'description', 'validations', 'dataUsage'],
                  },
                },
                dependencyJustifications: {
                  type: 'array',
                  description:
                    'Obligatorio si dependsOn no está vacío: 1 entrada por cada componente en dependsOn explicando por qué se usa y en qué casos concretos.',
                  items: {
                    type: 'object',
                    properties: {
                      targetComponentId: { type: 'string', description: 'ID exacto del componente dependiente (debe existir en dependsOn).' },
                      whyUsed: { type: 'string', description: 'Por qué se depende de este componente y qué responsabilidad delega en él.' },
                      whenUsedCases: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Casos o escenarios concretos en los que se invoca (referenciando F1..Fn cuando aplique).',
                      },
                    },
                    required: ['targetComponentId', 'whyUsed', 'whenUsedCases'],
                  },
                },
              },
              required: ['id', 'name', 'description', 'dependsOn', 'functionalities'],
            },
          },
        },
        required: ['components'],
      },
    },
  })

  map.set('declare_solution_projects', {
    type: 'function',
    function: {
      name: 'declare_solution_projects',
      description:
        'Declara la lista explícita de 1 a N proyectos que componen la planificación de la solución en Fase 1, derivando el identificador/carpeta de cada proyecto directamente del namespace raíz PascalCase de sus componentes en minúsculas con guiones (ej. PersonalWorkboard -> personal-workboard).',
      parameters: {
        type: 'object',
        properties: {
          projects: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                projectId: {
                  type: 'string',
                  description:
                    'Identificador canónico del proyecto derivado del namespace raíz PascalCase de sus componentes adaptado a minúsculas con "-" (ej. si los componentes son "PersonalWorkboard.Domain.Core", usar "personal-workboard"; si son "Workboard.Domain.Core", usar "workboard"). NO usar alias genéricos como "web", "app" o "api".',
                },
                name: { type: 'string', description: 'Nombre del proyecto (alineado con el namespace raíz, ej. "PersonalWorkboard", "Workboard").' },
                rootDir: {
                  type: 'string',
                  description:
                    'Opcional. Si se omite, se deriva automáticamente en minúsculas con "-" a partir del namespace raíz PascalCase de los componentes del proyecto (ej. "PersonalWorkboard" -> "personal-workboard").',
                },
                sourceDirectory: { type: 'string', description: 'Opcional. Reservado para fases posteriores.' },
                testDirectory: { type: 'string', description: 'Opcional. Reservado para fases posteriores.' },
                frameworkTitle: { type: 'string', description: 'Tecnología o stack específico del proyecto si aplica (ej. "React + Vite + TypeScript", "Go + Gin", ".NET 8 Web API").' },
                runtime: { type: 'string', description: 'Runtime principal si aplica (ej. "node", "go", "python", "csharp", "rust").' },
                archetype: { type: 'string', description: 'Tipo de proyecto (ej. "WEB_APP", "API_SERVICE", "CLI_TOOL", "WORKER_SERVICE").' },
                hasUI: { type: 'boolean', description: 'Indica si el proyecto tiene interfaz gráfica.' },
                packageManager: { type: 'string', description: 'Opcional. Reservado para fases posteriores.' },
                standardGeneratorCmd: { type: 'string', description: 'Opcional. Reservado para fases posteriores.' },
                suggestedStructure: { type: 'string', description: 'Opcional. Reservado para fases posteriores (no definir carpetas en Fase 1).' },
                componentIds: { type: 'array', items: { type: 'string' }, description: 'IDs de los componentes del DAG asignados a este proyecto.' },
                buildCmd: { type: 'string', description: 'Opcional. Reservado para fases posteriores.' },
                testCmd: { type: 'string', description: 'Opcional. Reservado para fases posteriores.' },
              },
              required: ['projectId', 'name', 'frameworkTitle'],
            },
          },
        },
        required: ['projects'],
      },
    },
  })

  // Herramientas de Diseño (Auto-reparación de Scaffolding + Fase 2.1 Diseño Técnico + Fase 2.2 Gatekeeper)
  map.set('propose_project_scaffold', {
    type: 'function',
    function: {
      name: 'propose_project_scaffold',
      description:
        'Propone la arquitectura y scaffolding universal del proyecto para cualquier lenguaje o tecnología (Godot C#, Go, Node, Python, Rust, Flutter, etc.): define runtime, arquetipo, manifiestos (project.godot, .csproj, go.mod, package.json), dependencias, scripts de ciclo de vida (setup, start, test) y arnés de pruebas.',
      parameters: {
        type: 'object',
        properties: {
          runtime: {
            type: 'string',
            description: 'Runtime o lenguaje principal del proyecto (ej: "csharp", "go", "node", "python", "rust", "dart", etc.).',
          },
          archetype: {
            type: 'string',
            description: 'Tipo o arquetipo de arquitectura (ej: "GAME_DESKTOP", "API_SERVICE", "WEB_APP", "CLI_TOOL", "WORKER_SERVICE", "MOBILE_APP", etc.).',
          },
          hasUI: {
            type: 'boolean',
            description: 'Indica si el proyecto tiene interfaz gráfica web que corre en navegador (requiere HTML/CSS/Bundler) o es nativo/backend.',
          },
          frameworkTitle: {
            type: 'string',
            description: 'Nombre descriptivo del marco o stack (ej. "Godot 4 + C# (.NET 8)", "GoLang + Redis", "React + TypeScript").',
          },
          packageManager: {
            type: 'string',
            description: 'Gestor de paquetes elegido por el LLD cuando aplica (ej. "pnpm", "npm", "uv", "poetry", "cargo", "dotnet", "go").',
          },
          componentDirectory: {
            type: 'string',
            description: 'Directorio canónico donde se alojarán los componentes del código fuente (ej. "scripts", "src/components", "internal/service").',
          },
          serviceDirectory: {
            type: 'string',
            description: 'Directorio canónico donde se alojarán los servicios o lógica (ej. "scripts", "src/services", "internal/service").',
          },
          testDirectory: {
            type: 'string',
            description: 'Directorio canónico de pruebas (ej. "tests", "tests/e2e").',
          },
          fileExtension: {
            type: 'string',
            description: 'Extensión de fichero por defecto para el código fuente (ej: "cs", "go", "ts", "py", "rs", "dart").',
          },
          manifestFiles: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                content: { type: 'string' },
                purpose: { type: 'string' },
              },
              required: ['path', 'content'],
            },
            description: 'Archivos manifiesto del proyecto (project.godot, MiJuego.csproj, go.mod, package.json, Cargo.toml, pyproject.toml).',
          },
          configFiles: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                content: { type: 'string' },
                purpose: { type: 'string' },
              },
              required: ['path', 'content'],
            },
            description: 'Archivos de configuración del entorno (docker-compose.yml, tsconfig.json, escenas .tscn, etc.).',
          },
          skeletonFiles: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                content: { type: 'string' },
                purpose: { type: 'string' },
              },
              required: ['path', 'content'],
            },
            description: 'Archivos esqueleto y punto de entrada inicial (scripts/Main.cs, cmd/server/main.go, src/main.ts, etc.).',
          },
          dependencies: {
            type: 'object',
            properties: {
              runtime: { type: 'object', additionalProperties: { type: 'string' } },
              devOrTest: { type: 'object', additionalProperties: { type: 'string' } },
            },
            description: 'Dependencias de producción y desarrollo.',
          },
          lifecycle: {
            type: 'object',
            properties: {
              setupCmd: { type: 'string', description: 'Comando o script batch para inicializar dependencias en Windows.' },
              setupSh: { type: 'string', description: 'Comando o script bash para inicializar dependencias en Unix.' },
              buildCmd: { type: 'string', description: 'Comando obligatorio de compilación/typecheck en Windows (ej. pnpm run build, npx tsc --noEmit, go build ./..., dotnet build).' },
              buildSh: { type: 'string', description: 'Comando obligatorio de compilación/typecheck en Unix.' },
              startCmd: { type: 'string', description: 'Comando o script batch para arrancar la aplicación en Windows.' },
              startSh: { type: 'string', description: 'Comando o script bash para arrancar la aplicación en Unix.' },
              testCmd: { type: 'string', description: 'Comando para ejecutar pruebas en Windows.' },
              testSh: { type: 'string', description: 'Comando para ejecutar pruebas en Unix.' },
              coverageCmd: { type: 'string', description: 'Comando para ejecutar pruebas con reporte de cobertura por fichero (ej. pnpm vitest run --coverage).' },
              coverageSh: { type: 'string', description: 'Comando de cobertura por fichero en Unix.' },
            },
            description: 'Scripts de ciclo de vida del proyecto.',
          },
          standardGeneratorCmd: {
            type: 'string',
            description: 'Comando del generador automático oficial específico de la tecnología (ej. pnpm create vite . --template react-ts, dotnet new webapi, go mod init app, cargo init). Prioritario en Fase 1.5 vía Tether.',
          },
          wbsDirectories: {
            type: 'array',
            items: { type: 'string' },
            description: 'Carpetas iniciales derivadas del WBS y módulos identificados en el entregable de Fase 1 (ej. ["src/domain", "src/application", "src/infrastructure", "tests"]) para crearlas mediante comando CLI.',
          },
          expectedFiles: {
            type: 'array',
            items: { type: 'string' },
            description: 'Rutas relativas mínimas esperadas tras ejecutar el generador automático para verificar existencia antes de cerrar Fase 1.5.',
          },
          projectRootDir: {
            type: 'string',
            description: 'Carpeta raíz relativa del proyecto en entornos multi-proyecto (ej. ".", "apps/web", "services/api").',
          },
          projectId: {
            type: 'string',
            description: 'Identificador único del proyecto en entornos multi-proyecto.',
          },
          testing: {
            type: 'object',
            properties: {
              unitTestRunner: { type: 'string' },
              unitTestDir: { type: 'string' },
              e2eTestRunner: { type: 'string' },
              e2eTestDir: { type: 'string' },
            },
            description: 'Configuración del arnés de pruebas.',
          },
        },
        required: ['runtime', 'archetype', 'hasUI', 'manifestFiles'],
      },
    },
  })

  map.set('propose_design_options', {
    type: 'function',
    function: {
      name: 'propose_design_options',
      description: 'Propone opciones de diseño técnico, contratos de interfaz y trade-offs para el componente.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string' },
          approaches: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                approachName: { type: 'string' },
                description: { type: 'string' },
                tradeOffs: { type: 'string' },
              },
              required: ['approachName', 'description'],
            },
          },
        },
        required: ['componentId', 'approaches'],
      },
    },
  })

  return map
}

export class RuntimeSkillLoader {
  private static masterTools = getAllMasterToolSpecs()

  /**
   * Sincroniza los servidores MCP activos, analiza sus capacidades y actualiza las asignaciones dinámicas por rol.
   */
  public static async syncMcpCapabilities(options?: {
    servers?: StoredMcpServer[]
    extraServerUrls?: string[]
    preDiscoveredTools?: McpToolDefinition[]
    forceRefresh?: boolean
    authContext?: McpAuthConnectContext
  }): Promise<McpCapabilityAssignmentReport> {
    const report = await analyzeAndAssignMcpCapabilities(options)
    for (const spec of report.allSpecs) {
      this.masterTools.set(spec.function.name, spec)
    }
    return report
  }

  /**
   * Resuelve quirúrgicamente el contexto mínimo necesario para el agente en el paso actual del grafo,
   * inyectando únicamente las herramientas nativas aplicables al stack (filtrando herramientas Web/UI
   * en proyectos no-web) y las capacidades MCP estrictamente asignadas al rol.
   */
  public static resolveContext(state: SDLCStateType): ResolvedAgentContext {
    const skill = getSkillDefinition(state.activeSkill)
    const engramFilter = skill.resolveEngramFilter(state)
    const rolePrologue = skill.buildSystemPrompt(state)
    const webUiApplicable = isWebUiProjectContext(state)

    // Filtrar las herramientas nativas permitidas para esta skill y aplicables al stack
    const tools: OpenAiToolSpec[] = []
    const seenNames = new Set<string>()
    for (const rawToolName of skill.allowedTools) {
      const toolName = rawToolName === 'fs_list_files' ? 'fs_list_dir' : rawToolName
      if (!webUiApplicable && WEB_UI_ONLY_TOOLS.has(toolName)) {
        continue
      }
      const spec = this.masterTools.get(toolName)
      if (spec && !seenNames.has(spec.function.name)) {
        tools.push(spec)
        seenNames.add(spec.function.name)
      }
    }

    // Inyectar capacidades MCP asignadas dinámicamente al rol activo (solo servidores configurados y validados)
    const mcpAssignment = getMcpToolsForRole(skill.id)
    for (const mcpSpec of mcpAssignment.specs) {
      if (!seenNames.has(mcpSpec.function.name)) {
        tools.push(mcpSpec)
        seenNames.add(mcpSpec.function.name)
      }
    }

    // Ordenación alfabética determinista de herramientas para estabilidad de serialización / prefix cache
    tools.sort((a, b) => a.function.name.localeCompare(b.function.name))

    const mcpPromptSupplement = mcpAssignment.promptSupplement || ''
    const systemPrompt = mcpPromptSupplement ? `${rolePrologue}${mcpPromptSupplement}` : rolePrologue

    return {
      skill,
      rolePrologue,
      mcpPromptSupplement,
      systemPrompt,
      engramFilter,
      tools,
    }
  }

  /**
   * Versión asíncrona que sincroniza capacidades MCP (incluyendo URL de Fase 0 si existe) antes de resolver el contexto.
   */
  public static async resolveContextAsync(state: SDLCStateType): Promise<ResolvedAgentContext> {
    const extraUrls = state.mcpServerConfig?.url ? [state.mcpServerConfig.url] : undefined
    await this.syncMcpCapabilities({
      extraServerUrls: extraUrls,
      authContext: {
        agentId: state.sessionId ? `localloop-session-${state.sessionId}` : 'localloop-sdlc-agent',
        agentName: `LocalLoop (${state.activeSkill || 'SDLC'})`,
        workspace: state.workspacePath || (state.mcpServerConfig as any)?.workspace || '',
        sessionId: state.sessionId ? String(state.sessionId) : undefined,
      },
    })
    return this.resolveContext(state)
  }
}
