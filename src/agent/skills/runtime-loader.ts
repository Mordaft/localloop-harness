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
import { getEngramToolSpecs } from '../agent-graph'
import { getAssistedExecutionToolSpec } from '../sdlc/verification/assisted-execution'
import type { SDLCStateType } from '../sdlc-state'
import { getSkillDefinition } from './skills-tree'
import type { EngramContextFilter, SkillDefinition } from './types'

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
 * Catálogo maestro de especificaciones de herramientas de localloop.
 */
export function getAllMasterToolSpecs(): Map<string, OpenAiToolSpec> {
  const map = new Map<string, OpenAiToolSpec>()

  // Herramientas de sistema de archivos
  for (const spec of getFileSystemToolSpecs()) {
    map.set(spec.function.name, spec)
  }
  // Alias de fs_list_dir para compatibilidad con árbol de skills
  const listDirSpec = map.get('fs_list_dir')
  if (listDirSpec) {
    map.set('fs_list_files', listDirSpec)
  }

  // Herramientas de Sandbox
  const jsSandbox = getSandboxToolSpec()
  map.set(jsSandbox.function.name, jsSandbox)

  const browserSandbox = getBrowserSandboxToolSpec()
  map.set(browserSandbox.function.name, browserSandbox)

  const assistedExec = getAssistedExecutionToolSpec()
  map.set(assistedExec.function.name, assistedExec)

  // Herramientas de Modern Web Guidance (engram-ts + Lunr)
  for (const spec of getWebGuidanceToolSpecs()) {
    map.set(spec.function.name, spec)
  }

  // Herramientas de descomposición y delegación a sub-agentes fractales (engram-ts)
  for (const spec of getEngramToolSpecs()) {
    map.set(spec.function.name, spec)
  }

  // Herramientas nativas de Engram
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

  // Herramientas de Descubrimiento & Calibración
  map.set('ask_discovery_question', {
    type: 'function',
    function: {
      name: 'ask_discovery_question',
      description: 'Formula preguntas de rigor al usuario de negocio para calibrar los casos de uso.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          category: { type: 'string', enum: ['USE_CASE', 'ACCEPTANCE_CRITERIA', 'ARCHITECTURE_LIMIT'] },
        },
        required: ['question'],
      },
    },
  })

  map.set('save_use_cases', {
    type: 'function',
    function: {
      name: 'save_use_cases',
      description: 'Persiste la lista formal de casos de uso de negocio en la memoria del proyecto.',
      parameters: {
        type: 'object',
        properties: {
          useCases: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                acceptanceCriteriaGherkin: { type: 'string' },
              },
              required: ['id', 'title'],
            },
          },
        },
        required: ['useCases'],
      },
    },
  })

  // Herramientas de Conexión MCP
  map.set('mcp_connect_server', {
    type: 'function',
    function: {
      name: 'mcp_connect_server',
      description: 'Conecta con un servidor MCP de arquitectura empresarial vía SSE/WebSocket.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL del servidor MCP' },
        },
        required: ['url'],
      },
    },
  })

  map.set('mcp_import_landscape', {
    type: 'function',
    function: {
      name: 'mcp_import_landscape',
      description: 'Importa el catálogo de servicios y componentes desde el servidor MCP.',
      parameters: {
        type: 'object',
        properties: {
          scope: { type: 'string' },
        },
      },
    },
  })

  // Herramientas de Estrategia & Planificación
  map.set('map_capabilities_to_components', {
    type: 'function',
    function: {
      name: 'map_capabilities_to_components',
      description: 'Mapea las capacidades de negocio con los componentes de software (As-Is / To-Be).',
      parameters: {
        type: 'object',
        properties: {
          mappings: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                capability: { type: 'string' },
                componentId: { type: 'string' },
                status: { type: 'string', enum: ['AS_IS', 'TO_BE', 'TRANSITION'] },
              },
              required: ['capability', 'componentId'],
            },
          },
        },
        required: ['mappings'],
      },
    },
  })

  map.set('create_components_dag', {
    type: 'function',
    function: {
      name: 'create_components_dag',
      description:
        'Genera el grafo de dependencias Fin-Inicio (DAG) entre los componentes de la solución. Cada componente debe tener un identificador único compuesto en PascalCase con separador "." para espacios de nombres (sin duplicados y sin incluir el proyecto contenedor como componente).',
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
                    'Identificador único del componente en PascalCase con separador "." para espacios de nombres (ej. "Workboard.DomainCore", "Workboard.Ui.Kanban"). No se admiten duplicados.',
                },
                name: { type: 'string', description: 'Nombre descriptivo del componente.' },
                description: { type: 'string', description: 'Responsabilidad arquitectónica del componente.' },
                projectId: { type: 'string', description: 'Identificador del proyecto al que pertenece el componente.' },
                dependsOn: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Lista de IDs exactos de otros componentes declarados en este mismo DAG de los que depende (Fin-Inicio).',
                },
              },
              required: ['id', 'name', 'dependsOn'],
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

  map.set('declare_project_dependencies', {
    type: 'function',
    function: {
      name: 'declare_project_dependencies',
      description:
        'Declara formalmente dependencias y librerías adicionales (producción y desarrollo) requeridas según las necesidades de negocio (ej. dexie para IndexedDB, go-redis para GoLang, etc.).',
      parameters: {
        type: 'object',
        properties: {
          dependencies: {
            type: 'object',
            description: 'Pares clave-valor de paquetes y sus versiones (ej: {"dexie": "^4.0.11"} o {"github.com/redis/go-redis/v9": "v9.5.1"}).',
            additionalProperties: { type: 'string' },
          },
          devDependencies: {
            type: 'object',
            description: 'Pares clave-valor de paquetes de desarrollo y sus versiones.',
            additionalProperties: { type: 'string' },
          },
          reason: {
            type: 'string',
            description: 'Justificación técnica de por qué se requieren estas dependencias.',
          },
        },
        required: ['dependencies'],
      },
    },
  })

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

  map.set('set_quality_gates', {
    type: 'function',
    function: {
      name: 'set_quality_gates',
      description: 'Establece los umbrales de calidad y compuertas de paso por componente.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string' },
          minCoverage: { type: 'number' },
          requireUnitPass: { type: 'boolean' },
        },
        required: ['componentId'],
      },
    },
  })

  // Herramientas de Diseño Técnico & Gatekeeper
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

  map.set('approve_design', {
    type: 'function',
    function: {
      name: 'approve_design',
      description: 'Aprueba formalmente el diseño técnico seleccionado para autorizar su construcción.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string' },
          approachName: { type: 'string' },
          rationale: { type: 'string' },
        },
        required: ['componentId', 'approachName'],
      },
    },
  })

  map.set('reject_with_redesign', {
    type: 'function',
    function: {
      name: 'reject_with_redesign',
      description: 'Rechaza el diseño técnico exigiendo a Fase 2.1 una actualización concreta por cada punto incumplido.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string' },
          rejectionReasons: { type: 'array', items: { type: 'string' } },
          conflicts: {
            type: 'array',
            description: 'Lista estructurada de puntos incumplidos y su impacto previsto en el desarrollo.',
            items: {
              type: 'object',
              properties: {
                point: { type: 'string', description: 'Punto específico que no cumple el diseño de Fase 2.1.' },
                expectedImpact: { type: 'string', description: 'Impacto previsto en el desarrollo o integración si no se corrige.' },
              },
              required: ['point', 'expectedImpact'],
            },
          },
        },
        required: ['componentId', 'rejectionReasons'],
      },
    },
  })

  // Herramienta de sincronización de Deuda Técnica con MCP
  map.set('register_technical_debt_mcp', {
    type: 'function',
    function: {
      name: 'register_technical_debt_mcp',
      description: 'Registra un ítem de deuda técnica formal y lo sincroniza con el MCP de arquitectura empresarial.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          riskLevel: { type: 'string', enum: ['BAJO', 'MEDIO', 'ALTO'] },
          mitigationPlan: { type: 'string' },
        },
        required: ['componentId', 'title', 'description', 'riskLevel', 'mitigationPlan'],
      },
    },
  })

  // Herramientas de Verificación Unitaria & E2E
  map.set('emit_unit_evidence', {
    type: 'function',
    function: {
      name: 'emit_unit_evidence',
      description: 'Emite y registra formalmente las evidencias de pruebas unitarias ejecutadas en Sandbox JS.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string' },
          assertionsCount: { type: 'integer' },
          passed: { type: 'boolean' },
          summary: { type: 'string' },
        },
        required: ['componentId', 'assertionsCount', 'passed'],
      },
    },
  })

  map.set('compile_business_report', {
    type: 'function',
    function: {
      name: 'compile_business_report',
      description: 'Compila el informe ejecutivo de resultados frente a KPIs de negocio para la aprobación humana.',
      parameters: {
        type: 'object',
        properties: {
          useCasesCompleted: { type: 'array', items: { type: 'string' } },
          executiveSummary: { type: 'string' },
        },
        required: ['useCasesCompleted', 'executiveSummary'],
      },
    },
  })

  map.set('prepare_hitl_approval', {
    type: 'function',
    function: {
      name: 'prepare_hitl_approval',
      description: 'Prepara la solicitud interactiva de Aprobación Formal de Negocio (HITL).',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          pendingDebts: { type: 'array', items: { type: 'string' } },
        },
        required: ['summary'],
      },
    },
  })

  // Herramientas de Resiliencia
  map.set('diagnose_root_cause', {
    type: 'function',
    function: {
      name: 'diagnose_root_cause',
      description: 'Diagnostica la causa raíz estructural (RCA) tras un rechazo de negocio o fallo E2E.',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', enum: ['BUSINESS_ASSUMPTION', 'ARCHITECTURE_LIMIT', 'CODE_DEFECT'] },
          detail: { type: 'string' },
          remedy: { type: 'string' },
        },
        required: ['category', 'detail', 'remedy'],
      },
    },
  })

  map.set('create_respec_contract', {
    type: 'function',
    function: {
      name: 'create_respec_contract',
      description: 'Crea el nuevo contrato de re-especificación funcional conjunta post-RCA.',
      parameters: {
        type: 'object',
        properties: {
          specTitle: { type: 'string' },
          changes: { type: 'array', items: { type: 'string' } },
        },
        required: ['specTitle', 'changes'],
      },
    },
  })

  map.set('insert_backlog_item', {
    type: 'function',
    function: {
      name: 'insert_backlog_item',
      description: 'Inserta un nuevo ítem en el backlog del proyecto tras un ciclo de resiliencia.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          spec: { type: 'string' },
          priority: { type: 'integer' },
        },
        required: ['title', 'spec'],
      },
    },
  })

  map.set('update_project_plan', {
    type: 'function',
    function: {
      name: 'update_project_plan',
      description: 'Actualiza los hitos y estimaciones del plan de proyecto.',
      parameters: {
        type: 'object',
        properties: {
          statusSummary: { type: 'string' },
        },
        required: ['statusSummary'],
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
   * inyectando además las herramientas MCP asignadas dinámicamente según las capacidades requeridas por el rol.
   */
  public static resolveContext(state: SDLCStateType): ResolvedAgentContext {
    const skill = getSkillDefinition(state.activeSkill)
    const engramFilter = skill.resolveEngramFilter(state)
    const rolePrologue = skill.buildSystemPrompt(state)

    // Filtrar las herramientas nativas permitidas para esta skill
    const tools: OpenAiToolSpec[] = []
    const seenNames = new Set<string>()
    for (const toolName of skill.allowedTools) {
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

