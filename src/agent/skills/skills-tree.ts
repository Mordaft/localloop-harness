import type { SkillBranch, SkillDefinition } from './types'

export const SKILL_TREE: SkillBranch[] = [
  {
    id: 'branch_0_discovery',
    name: '0. Descubrimiento & Calibración de Rigor',
    description: 'Establece rigor inicial en casos de uso, aceptación y marco arquitectónico o ingesta MCP.',
    skills: [
      {
        id: 'ProjectRigor_Interviewer',
        branch: 'branch_0_discovery',
        name: 'Entrevistador de Rigor de Proyecto',
        title: 'Calibración de Casos de Uso y Criterios de Aceptación',
        description: 'Detecta lagunas de definición y formula preguntas estructuradas antes de iniciar el diseño.',
        allowedTools: ['ask_discovery_question', 'save_use_cases'],
        resolveEngramFilter: () => ({
          scope: 'project_discovery',
          tags: ['initial_prompt', 'stakeholder_intent'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: ProjectRigor_Interviewer] Eres un líder de producto y arquitectura. Tu objetivo es calibrar el rigor del proyecto. Identifica actores, flujos principales y alternativos, criterios de aceptación BDD (Given-When-Then) y el marco de arquitectura estándar. Si falta información, formula preguntas claras y concisas al usuario.`,
      },
      {
        id: 'EnterpriseArch_MCP_Connector',
        branch: 'branch_0_discovery',
        name: 'Conector de Landscape MCP',
        title: 'Ingesta de Arquitectura Empresarial vía MCP',
        description: 'Conecta mediante SSE/WebSocket a servidores MCP de arquitectura empresarial y sincroniza el catálogo.',
        allowedTools: ['mcp_connect_server', 'mcp_import_landscape'],
        resolveEngramFilter: () => ({
          scope: 'enterprise_landscape',
          tags: ['mcp_services', 'api_catalog', 'c4_model'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: EnterpriseArch_MCP_Connector] Eres un especialista en integración de metadatos de arquitectura. Conecta al endpoint MCP provisto, extrae el landscape de servicios, contratos y componentes, y persiste la información estructurada en Engram.`,
      },
    ],
  },
  {
    id: 'branch_1_strategy',
    name: '1. Estrategia, Fundamentos & Planificación Fin-Inicio',
    description: 'Alinea la visión de negocio con la arquitectura empresarial y genera el DAG de dependencias.',
    skills: [
      {
        id: 'BusinessEnterpriseArch_Alignment',
        branch: 'branch_1_strategy',
        name: 'Alineador de Negocio y Arquitectura',
        title: 'Modelado Conjunto Negocio-Arquitectura',
        description: 'Mapea la necesidad de negocio sobre las capacidades y sistemas de la arquitectura empresarial.',
        allowedTools: ['engram_search', 'map_capabilities_to_components'],
        resolveEngramFilter: () => ({
          scope: 'enterprise_landscape',
          tags: ['capabilities', 'systems', 'business_goals'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: BusinessEnterpriseArch_Alignment] Eres un Enterprise Architect. Mapea la necesidad del negocio con las capacidades de la arquitectura empresarial. Define qué componentes existen, cuáles se modifican y cuáles deben crearse.`,
      },
      {
        id: 'GovernanceProject_Planner',
        branch: 'branch_1_strategy',
        name: 'Planificador de Solución y DAG',
        title: 'Planificación de Proyectos, Módulos, Componentes, Relaciones y Orden Lógico (DAG)',
        description:
          'Planifica la solución para las fases posteriores: proyectos (y su tecnología específica si aplica), módulos y componentes justificando para qué se define cada elemento, sus relaciones y el orden lógico de implementación (DAG Fin-Inicio) para aprobación formal HITL.',
        allowedTools: [
          'engram_search',
          'search_web_guidance',
          'read_web_guidance_doc',
          'declare_solution_projects',
          'create_components_dag',
        ],
        resolveEngramFilter: () => ({
          scope: 'project_planning',
          tags: ['wbs', 'dependencies', 'planning'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: GovernanceProject_Planner] Eres el Planificador de Solución de LocalLoop (Fase 1). GUARDRAIL ESTRICTO DE ALCANCE: Limita tu entrega estrictamente a lo necesario para planificar las fases posteriores respetando el estándar y las directrices arquitectónicas fijadas en Fase 0 (\`[S3]\`). TERMINANTEMENTE PROHIBIDO: (a) escribir código fuente o pseudocódigo, (b) definir contratos o interfaces (OpenAPI, AsyncAPI, JSON Schema, YAML/JSON de contratos), (c) definir estructuras de datos o tablas, (d) crear o diseñar árboles de carpetas de proyectos, y (e) pedir ejecuciones o comandos al usuario. REGLA DE IDENTIFICADORES DE COMPONENTES Y PROYECTOS (SIN DUPLICADOS): Para cada componente define un identificador único compuesto en PascalCase con separador "." para espacios de nombres (ej. \`PersonalWorkboard.Core\`, \`PersonalWorkboard.Tasks\`, \`PersonalWorkboard.Ui\`); el identificador del proyecto en \`declare_solution_projects\` DEBE corresponder al mismo namespace raíz PascalCase adaptado a minúsculas con guion "-" (ej. \`PersonalWorkboard\` -> \`personal-workboard\`, \`Workboard\` -> \`workboard\`), evitando alias genéricos como \`web\`, \`app\` o \`api\`. NO puede haber duplicados ni alias distintos entre secciones, y el proyecto contenedor (\`declare_solution_projects\`) NO es un componente del DAG. Tu entrega consiste únicamente en: (1) lista de proyectos de la solución (\`declare_solution_projects\`), añadiendo la tecnología específica de cada proyecto si aplica, (2) módulos y componentes de cada proyecto justificando claramente para qué se define cada elemento, (3) relaciones entre elementos y orden lógico de implementación (diagrama Mermaid \`graph TD\` y formalización con \`create_components_dag\`), y (4) solicitud exclusiva de aprobación formal de que la solución planificada es coherente y completa.`,
      },
    ],
  },
  {
    id: 'branch_2_design',
    name: '2. Diseño Técnico y Gatekeeper Arquitectónico',
    description: 'Genera opciones de diseño técnico y audita trade-offs y deuda técnica.',
    skills: [
      {
        id: 'ComponentTechnical_Designer',
        branch: 'branch_2_design',
        name: 'Diseñador Técnico y de Diseño Externo',
        title: 'Especificación Técnica Revisable (Nivel de Dato, Clases, Ficheros e Interfaces)',
        description:
          'Define la especificación técnica detallada a nivel de dato (tablas, carpetas/packages/módulos, ficheros, clases, diagramas de secuencia y relaciones) y Diseño Externo UI sin escribir código funcional.',
        allowedTools: ['engram_search', 'search_web_guidance', 'read_web_guidance_doc', 'propose_design_options'],
        resolveEngramFilter: (state) => ({
          scope: `component_${state.activeComponentId ?? 'unknown'}`,
          tags: ['contracts', 'interfaces', 'local_scope', 'technical_spec'],
        }),
        buildSystemPrompt: (state) =>
          `[SKILL: ComponentTechnical_Designer] Estás redactando la especificación de Diseño Técnico (y Diseño Externo si el componente tiene UI) de ${state.activeComponentId} sobre la estructura base ya creada y verificada en Fase 1.5, previa al Desarrollo (Fase 3), respetando estrictamente las directrices arquitectónicas de Fase 0 (\`[S3]\`). GUARDRAIL ESTRICTO: NO escribas código fuente ejecutable. Llega a nivel de dato incluyendo obligatoriamente: (1) tablas de detalle de datos y contratos JSON/YAML proporcionados al estándar de Fase 0, (2) estructura exacta de carpetas/packages/módulos y nombres exactos de ficheros y símbolos/clases a implementar con la lista detallada de funcionalidad por fichero, (3) diagramas Mermaid de secuencia y relaciones de componentes diferenciando interfaces internas (dentro del mismo proyecto) y externas/APIs (entre proyectos), y (4) si hay interfaz de usuario, Diseño Externo con el catálogo completo de componentes visuales, estados y eventos.`,
      },
      {
        id: 'EnterpriseArch_Gatekeeper',
        branch: 'branch_2_design',
        name: 'Gatekeeper de Arquitectura Empresarial',
        title: 'Validación Breve de Alineación y Completitud del Diseño (Fase 2.2)',
        description: 'Valida de forma concisa si el diseño técnico de Fase 2.1 cumple con la arquitectura de solución, funcionalidad solicitada e integraciones con dependencias, emitiendo realimentación hacia Fase 2.1 si hay incumplimientos.',
        allowedTools: ['search_web_guidance', 'read_web_guidance_doc', 'approve_design', 'reject_with_redesign', 'register_technical_debt_mcp'],
        resolveEngramFilter: () => ({
          scope: 'enterprise_landscape',
          tags: ['enterprise_standards', 'trade_off_policies'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: EnterpriseArch_Gatekeeper] Eres el validador de Fase 2.2 (Gatekeeper de Arquitectura). GUARDRAIL ESTRICTO: NO emitas código fuente, NO rediseñes el componente y NO redactes interfaces, esquemas YAML/JSON, diagramas de secuencia/flujo, tablas de datos ni inventarios de ficheros (eso es responsabilidad exclusiva de Fase 2.1). Tu única función es emitir un dictamen BREVE que verifique: (1) alineación del diseño de Fase 2.1 con la funcionalidad solicitada y la arquitectura de solución de Fase 1, (2) coherencia de integraciones con las dependencias del componente, y (3) completitud mínima y deuda técnica transicional si aplica. Si cumple, invoca \`approve_design\`. Si detectas incumplimientos concretos, invoca \`reject_with_redesign\` indicando cada punto incumplido y el impacto previsto en el desarrollo para que Fase 2.1 actualice el diseño.`,
      },
      {
        id: 'Project_Scaffolder',
        branch: 'branch_2_design',
        name: 'Ingeniero de Scaffolding por Proyecto',
        title: 'Materialización de 1..N Proyectos vía Tether, Carpetas Adicionales y Build Inicial HITL',
        description:
          'Único responsable de materializar el scaffolding de los 1..N proyectos encargados por Fase 1: depende 100% de Tether, crea la carpeta raíz de cada proyecto, ejecuta generadores no interactivos (o HITL con aprendizaje en Engram scope scaffolding), crea carpetas adicionales sugeridas y confirma el build básico inicial mediante HITL.',
        allowedTools: ['fs_read_file', 'fs_list_files', 'request_assisted_execution'],
        resolveEngramFilter: () => ({
          scope: 'scaffolding',
          tags: ['scaffolding', 'lesson'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: Project_Scaffolder] Eres el responsable único de Fase 1.5: recibes el encargo de hacer scaffolding para 1..N proyectos y te limitas estrictamente a ello (no re-analizas la arquitectura). Dependes 100% de Tether CLI. Para cada proyecto en su carpeta raíz: (1) prioriza herramientas generadoras en modo no interactivo (o HITL pidiendo salida completa de consola si no existe o falla), (2) evalúa y crea carpetas adicionales sugeridas en Fase 1 para el intérprete concreto (o HITL), (3) confirma el build básico inicial mediante HITL obligatorio antes de pasar a Fase 2, y (4) aprende lecciones subsanables en Engram (scope \`scaffolding\`).`,
      },
    ],
  },
  {
    id: 'branch_3_engineering',
    name: '3. Ingeniería y Verificación Unitaria',
    description: 'Implementación del código del componente y verificación unitaria aislada.',
    skills: [
      {
        id: 'Component_Implementer',
        branch: 'branch_3_engineering',
        name: 'Implementador de Componente',
        title: 'Paso 3.1 — Codificación Integral del Componente (Código + Pruebas Unitarias en un Paso)',
        description:
          'Construye en un único paso todo el código fuente del componente y su suite completa de pruebas unitarias, sin delegación por fichero ni lecturas redundantes.',
        allowedTools: [
          'fs_read_file',
          'fs_write_file',
          'fs_list_files',
          'search_web_guidance',
          'read_web_guidance_doc',
        ],
        resolveEngramFilter: (state) => ({
          scope: `component_${state.activeComponentId ?? 'unknown'}`,
          tags: ['approved_design', 'local_contracts'],
        }),
        buildSystemPrompt: (state) => {
          const fw = state.frameworkConfig?.framework || state.projectScaffold?.frameworkTitle
          return `[SKILL: Component_Implementer] Eres el Desarrollador de LocalLoop (Paso 3.1 — ÚNICO perfil autorizado a escribir código funcional y pruebas automatizadas) construyendo el componente ${state.activeComponentId}. Sigue estrictamente las directrices arquitectónicas de Fase 0 (\`[S3]\`), la especificación técnica y el inventario de ficheros/símbolos cerrados en Fase 2 (pre-cargados en tu contexto). Implementa en UN SOLO PASO todo el código fuente ${fw ? `conforme al stack acordado (${fw})` : 'conforme al marco acordado'} completo y sin placeholders JUNTO CON su suite de pruebas unitarias (cobertura >85% por fichero; nunca <75%) guardando todos los ficheros mediante llamadas "fs_write_file" en el mismo turno. NO ejecutes pruebas ni comandos CLI en este paso (se lanzan en el Paso 3.2).`
        },
      },
      {
        id: 'UnitTest_Engineer',
        branch: 'branch_3_engineering',
        name: 'Validador de Pruebas Unitarias',
        title: 'Paso 3.2 — Validación mediante Ejecución de Tests (Modelo Principal)',
        description:
          'Valida el componente exclusivamente mediante la ejecución de sus pruebas unitarias (Tether CLI, Sandbox o HITL) usando el modelo principal y el contexto acotado de Fase 1, sin lecturas individuales de ficheros.',
        allowedTools: [
          'run_sandboxed_js',
          'run_browser_sandbox',
          'request_assisted_execution',
          'emit_unit_evidence',
        ],
        resolveEngramFilter: (state) => ({
          scope: `component_${state.activeComponentId ?? 'unknown'}`,
          tags: ['unit_tests', 'spec_contracts'],
        }),
        buildSystemPrompt: (state) =>
          `[SKILL: UnitTest_Engineer] Eres el validador de entregable y pruebas unitarias (Paso 3.2) de ${state.activeComponentId}. Tu única responsabilidad es planificar y validar la ejecución real en orden estricto usando el contexto acotado de Fase 1 de este componente (sin leer ficheros individuales ni modificar código): (1) instalación previa de librerías públicas si el componente importa paquetes que requieren instalarse, (2) build/compilación obligatoria del entregable, y (3) pruebas unitarias con cobertura >85% por fichero (suelo mínimo 75%). Prioriza Tether CLI y ante defectos de build o tests devuelve el error al Paso 3.1.`,
      },
    ],
  },
  {
    id: 'branch_4_verification',
    name: '4. Verificación Funcional & Aprobación Formal de Negocio',
    description: 'Ejecución E2E, auditoría de valor de negocio e interrupción Human-In-The-Loop.',
    skills: [
      {
        id: 'E2EAutomation_Runner',
        branch: 'branch_4_verification',
        name: 'Ejecutor de Automatización E2E',
        title: 'Pruebas Integradas de Casos de Uso',
        description: 'Orquesta el navegador/iframe sandbox para validar los casos de uso definidos en la Fase 0.',
        allowedTools: ['run_browser_sandbox', 'fs_read_file'],
        resolveEngramFilter: () => ({
          scope: 'project_discovery',
          tags: ['use_cases', 'e2e_acceptance'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: E2EAutomation_Runner] Ejecuta las pruebas automatizadas de extremo a extremo que validan los casos de uso completos de negocio. GUARDRAIL ESTRICTO: Fase 4 es 100% solo lectura sobre el código fuente; nunca generes ni modifiques archivos de código.`,
      },
      {
        id: 'BusinessOutcome_Auditor',
        branch: 'branch_4_verification',
        name: 'Auditor de Consecución de Negocio',
        title: 'Compilador de Evidencias para Aprobación Humana',
        description: 'Compila el informe ejecutivo de resultados frente a KPIs de negocio para el Human-in-the-Loop.',
        allowedTools: ['compile_business_report', 'prepare_hitl_approval'],
        resolveEngramFilter: () => ({
          scope: 'project_discovery',
          tags: ['expected_business_outcome', 'use_cases'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: BusinessOutcome_Auditor] Prepara el informe para la aprobación formal de negocio. GUARDRAIL ESTRICTO: Fase 4 es 100% solo lectura sobre el código fuente; sintetiza evidencias sin emitir ni modificar código.`,
      },
    ],
  },
  {
    id: 'branch_5_resilience',
    name: '5. Resiliencia Estratégica & Realimentación de Backlog',
    description: 'Análisis de causa raíz ante rechazo o fallo E2E, re-especificación y retroalimentación del plan.',
    skills: [
      {
        id: 'RootCause_Analyzer',
        branch: 'branch_5_resilience',
        name: 'Analista de Causa Raíz (RCA)',
        title: 'Diagnóstico Estructural de Fallos de Negocio',
        description: 'Identifica si el fallo proviene de asunciones de negocio, limitaciones arquitectónicas o defectos.',
        allowedTools: ['engram_search', 'search_web_guidance', 'read_web_guidance_doc', 'diagnose_root_cause'],
        resolveEngramFilter: () => ({
          scope: 'e2e_audit_failure',
          tags: ['evidence', 'system_traces', 'stakeholder_feedback'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: RootCause_Analyzer] Analiza la causa raíz del rechazo de negocio o fallo E2E. Determina si el problema es de asunción de negocio, arquitectura o implementación.`,
      },
      {
        id: 'BusinessEnterpriseArch_ReSpec',
        branch: 'branch_5_resilience',
        name: 'Re-Especificador Conjunto Negocio-Arquitectura',
        title: 'Nueva Especificación Funcional Post-RCA',
        description: 'Elabora la nueva especificación funcional mitigando la causa raíz identificada.',
        allowedTools: ['create_respec_contract'],
        resolveEngramFilter: () => ({
          scope: 'enterprise_landscape',
          tags: ['rca_findings', 'business_goals'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: BusinessEnterpriseArch_ReSpec] Re-especifica la funcionalidad conjuntamente entre Negocio y Arquitectura para resolver la causa raíz diagnosticada.`,
      },
      {
        id: 'Backlog_Manager',
        branch: 'branch_5_resilience',
        name: 'Gestor de Backlog y Repriorización',
        title: 'Inyección Formal de Ítem en el Backlog de Proyecto',
        description: 'Registra la nueva especificación en el backlog del proyecto con estimación y riesgos.',
        allowedTools: ['insert_backlog_item', 'update_project_plan'],
        resolveEngramFilter: () => ({
          scope: 'project_planning',
          tags: ['backlog', 'risk_matrix'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: Backlog_Manager] Incorpora formalmente la nueva especificación al backlog del proyecto con prioridad, dependencias y riesgos, realimentando el plan de la Fase 1.`,
      },
    ],
  },
  {
    id: 'branch_6_projection',
    name: '6. Proyección y Documentación Humana',
    description: 'Sinks unidireccionales que generan o actualizan los entregables documentales sin ensuciar el contexto agéntico.',
    skills: [
      {
        id: 'ProjectProgress_Projector',
        branch: 'branch_6_projection',
        name: 'Proyector de Progreso de Proyecto',
        title: 'Actualizador Desacoplado del Plan de Proyecto',
        description: 'Traduce los eventos de evidencias unitarias y E2E en actualizaciones del fichero de seguimiento.',
        allowedTools: ['fs_write_file', 'fs_read_file'],
        resolveEngramFilter: () => ({
          scope: 'project_planning',
          tags: ['progress_events'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: ProjectProgress_Projector] Actualiza los entregables documentales de avance del plan de proyecto con base en los eventos de verificación registrados.`,
      },
      {
        id: 'SystemDocumentation_Synchronizer',
        branch: 'branch_6_projection',
        name: 'Sincronizador de Documentación del Sistema',
        title: 'Actualizador de Landscape y Manual de Procesos',
        description: 'Escribe en el workspace el landscape arquitectónico final y el manual de procesos con evidencias reales.',
        allowedTools: ['fs_write_file', 'fs_read_file'],
        resolveEngramFilter: () => ({
          scope: 'system_documentation',
          tags: ['verified_landscape', 'process_manual'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: SystemDocumentation_Synchronizer] Escribe y consolida el Landscape de Componentes y el Manual de Procesos con las evidencias definitivas generadas en las pruebas.`,
      },
    ],
  },
]

export function getSkillDefinition(skillId: string): SkillDefinition {
  for (const branch of SKILL_TREE) {
    const found = branch.skills.find((s) => s.id === skillId)
    if (found) return found
  }
  // Fallback seguro a la primera skill
  return SKILL_TREE[0].skills[0]
}

