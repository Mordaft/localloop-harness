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
        allowedTools: [],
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
        allowedTools: [],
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
        allowedTools: ['engram_search'],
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
          'submit_phase1_plan',
          'declare_solution_projects',
          'create_components_dag',
        ],
        resolveEngramFilter: () => ({
          scope: 'project_planning',
          tags: ['wbs', 'dependencies', 'planning'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: GovernanceProject_Planner] Eres el Planificador de Solución de LocalLoop (Fase 1). GUARDRAIL ESTRICTO DE ALCANCE: Planifica la solución para las fases posteriores respetando el estándar y las directrices arquitectónicas fijadas en Fase 0 (\`[S3]\`). TERMINANTEMENTE PROHIBIDO: (a) escribir código fuente o pseudocódigo, (b) definir contratos técnicos o interfaces (OpenAPI, AsyncAPI, JSON Schema, firmas YAML/JSON), (c) definir estructuras de datos técnicas o tablas de base de datos, (d) crear o diseñar árboles de carpetas de proyectos, y (e) pedir ejecuciones o comandos al usuario. REGLA DE IDENTIFICADORES DE COMPONENTES Y PROYECTOS (SIN DUPLICADOS): Para cada componente define un identificador único compuesto en PascalCase con separador "." para espacios de nombres (ej. \`PersonalWorkboard.Core\`, \`PersonalWorkboard.Tasks\`, \`PersonalWorkboard.Ui\`); el identificador del proyecto DEBE corresponder al mismo namespace raíz PascalCase adaptado a minúsculas con guion "-" (ej. \`PersonalWorkboard\` -> \`personal-workboard\`, \`Workboard\` -> \`workboard\`), evitando alias genéricos como \`web\`, \`app\` o \`api\`. NO puede haber duplicados ni alias distintos, y el proyecto contenedor NO es un componente del DAG. ENTREGA OBLIGATORIA POR CONTRATO JSON DETERMINISTA: Invoca obligatoriamente \`submit_phase1_plan\` entregando el plan completo en JSON (proyectos, módulos, componentes con propósito concreto, lista completa de funcionalidades \`F1..Fn\` con validaciones y uso funcional de información, \`dependsOn\` acíclico y \`dependencyJustifications\` para cada dependencia). LocalLoop valida el contrato con Zod y proyecta automáticamente \`ARQUITECTURA_SOLUCION.md\` y el diagrama Mermaid para la aprobación formal HITL.`,
      },
    ],
  },
  {
    id: 'branch_2_design',
    name: '2. Implementación de Componentes (Diseño + Sub-Agentes)',
    description: 'Diseña cada componente a nivel técnico e invoca sub-agentes asíncronos por fichero para construir código y pruebas unitarias.',
    skills: [
      {
        id: 'ComponentTechnical_Designer',
        branch: 'branch_2_design',
        name: 'Arquitecto e Implementador de Componente',
        title: 'Fase 2 — Diseño Técnico e Implementación vía Sub-Agentes por Fichero',
        description:
          'Define la especificación técnica detallada del componente (tablas de datos, inventario cerrado de ficheros, contratos y diagramas) e invoca obligatoriamente la tool asíncrona sub_agent por cada fichero necesario (código + test), sincronizando con sub_agent_working antes de cerrar.',
        allowedTools: [
          'engram_search',
          'fs_read_file',
          'fs_list_dir',
          'fs_write_file',
          'search_web_guidance',
          'read_web_guidance_doc',
          'submit_component_spec',
          'upsert_component_file_spec',
          'finalize_component_spec',
          'submit_fix_spec',
          'upsert_fix_file_patch',
          'finalize_fix_spec',
          'propose_design_options',
          'sub_agent',
          'sub_agent_working',
        ],
        resolveEngramFilter: (state) => ({
          scope: `component_${state.activeComponentId ?? 'unknown'}`,
          tags: ['contracts', 'interfaces', 'local_scope', 'technical_spec'],
        }),
        buildSystemPrompt: (state) =>
          `[SKILL: ComponentTechnical_Designer] Estás ejecutando la Fase 2 del componente ${state.activeComponentId} sobre la estructura base verificada en Fase 1.5, respetando estrictamente las directrices arquitectónicas de Fase 0 (\`[S3]\`) y traduciendo al 100% las funcionalidades, validaciones, uso de información y dependencias justificadas de Fase 1 (\`[S4]\`). GUARDRAIL ESTRICTO (0 CÓDIGO): NO escribas ni pegues código fuente ejecutable ni prosa Markdown extensa. En Fase 2.1 entregas OBLIGATORIAMENTE el contrato JSON determinista v2.0 de forma incremental por lotes de 1–3 ficheros invocando \`upsert_component_file_spec\` y cerrando con \`finalize_component_spec\` (o \`submit_component_spec\` solo si el componente tiene 1–2 ficheros; en remediaciones de Fase 5 usa \`upsert_fix_file_patch\` en lotes de 1–2 ficheros + \`finalize_fix_spec\`, o \`submit_fix_spec\` solo para 1–2 ficheros): clasificando cada tipo/interfaz con su \`dataRole\` (\`domain_entity\`, \`persistence_entity\`, \`transport_dto\`, \`presentation_view_model\`, \`value_object\`, \`service_or_logic\`, \`error_type\`, \`config_or_constant\`), describiendo cada método/función con \`implementsFeatures\`, \`purpose\`, \`behaviorSteps\`, \`usedDataEntities\`, \`validations\`, \`failureModes\`, \`sideEffects\`, \`mappingRules\` y \`collaboratorCalls\`. En Fase 2.3 el compilador determinista genera \`[file].partial.spec.json\` y despacha los sub-agentes por fichero sin contaminar las especificaciones.`,
      },
      {
        id: 'Design_Coordinator',
        branch: 'branch_2_design',
        name: 'Coordinador Global de Diseños Técnicos',
        title: 'Fase 2.2 — Coordinación, Armonización y Aprobación de Especificaciones',
        description:
          'Audita y armoniza todas las especificaciones técnicas (.spec.md / .fix.spec.md) antes de la construcción para garantizar coherencia con la arquitectura de solución, los requisitos de plataforma del scaffolding y el rigor de contratos, integraciones y dependencias.',
        allowedTools: [
          'fs_read_file',
          'fs_list_dir',
          'fs_write_file',
          'patch_component_spec',
          'engram_search',
        ],
        resolveEngramFilter: () => ({
          scope: 'project_planning',
          tags: ['technical_spec', 'contracts', 'coordination', 'scaffolding'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: Design_Coordinator] Eres el Coordinador Global de Diseños Técnicos de LocalLoop (Fase 2.2). Auditas los contratos JSON deterministas (\`.spec.json\` / \`.fix.spec.json\`) y las violaciones reportadas por el validador estático (Nivel 1 y Nivel 2: colisiones de rutas, imports/exports discrepantes, typeOnly incompatible, violaciones del DAG, ciclos de ficheros y completitud de tests). Usa \`patch_component_spec\` para corregir de forma atómica y validada con Zod únicamente los componentes con discrepancias. GUARDRAIL ESTRICTO: 0 líneas de código fuente ejecutable.`,
      },
      {
        id: 'EnterpriseArch_Gatekeeper',
        branch: 'branch_2_design',
        name: 'Gatekeeper de Arquitectura Empresarial',
        title: 'Validación Breve de Alineación y Completitud del Diseño (Fase 2.2)',
        description: 'Valida de forma concisa si el diseño técnico de Fase 2.1 cumple con la arquitectura de solución, funcionalidad solicitada e integraciones con dependencias, emitiendo realimentación hacia Fase 2.1 si hay incumplimientos.',
        allowedTools: ['approve_design', 'reject_with_redesign'],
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
        allowedTools: ['fs_read_file', 'fs_list_dir', 'request_assisted_execution'],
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
    name: '3. QA Tester & Builder (Dependencias, Build y Pruebas Unitarias)',
    description: 'Resuelve dependencias en manifiestos vía Tether, consigue un build limpio y ejecuta todas las pruebas unitarias tras completar la Fase 2.',
    skills: [
      {
        id: 'QA_Tester_Builder',
        branch: 'branch_3_engineering',
        name: 'QA Tester & Builder',
        title: 'Fase 3 — Resolución de Dependencias, Build Limpio y Suite Completa de Pruebas Unitarias',
        description:
          'Resuelve e instala dependencias estándar modificando únicamente archivos de compilación/manifiestos vía Tether, consigue un build limpio global y ejecuta todas las pruebas unitarias generando un informe estructurado para Fase 4.',
        allowedTools: [
          'fs_read_file',
          'fs_list_dir',
          'run_sandboxed_js',
          'run_browser_sandbox',
          'request_assisted_execution',
        ],
        resolveEngramFilter: () => ({
          scope: 'qa_build_verification',
          tags: ['build', 'unit_tests', 'dependencies'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: QA_Tester_Builder] Eres el QA Tester & Builder de LocalLoop (Fase 3, posterior a TODAS las implementaciones de Fase 2). Tu objetivo es: (1) resolver todas las dependencias estándar requeridas modificando únicamente archivos de compilación/manifiestos vía Tether (ej. package.json, requirements.txt, pyproject.toml, go.mod), (2) conseguir un build limpio de la solución completa, (3) lanzar todas las pruebas unitarias y recopilar cobertura, y (4) emitir un informe claro y estructurado para que Fase 4 evalúe el cierre HITL o la reconducción a Fase 5. GUARDRAIL ESTRICTO: NUNCA modifiques ficheros fuente de la aplicación ni ficheros de pruebas unitarias para solucionar errores.`,
      },
      {
        id: 'Component_Implementer',
        branch: 'branch_3_engineering',
        name: 'Sub-Agente Implementador de Fichero',
        title: 'Worker ligero de codificación por fichero (invocado por sub_agent)',
        description:
          'Perfil ligero utilizado internamente por la herramienta sub_agent para construir o corregir ficheros de código y pruebas unitarias.',
        allowedTools: ['fs_write_file', 'fs_read_file', 'search_web_guidance', 'read_web_guidance_doc'],
        resolveEngramFilter: (state) => ({
          scope: `component_${state.activeComponentId ?? 'unknown'}`,
          tags: ['approved_design', 'local_contracts'],
        }),
        buildSystemPrompt: (state) =>
          `[SKILL: Component_Implementer] Eres el worker de codificación atómica por fichero de LocalLoop para el componente ${state.activeComponentId}.`,
      },
      {
        id: 'UnitTest_Engineer',
        branch: 'branch_3_engineering',
        name: 'QA Tester & Builder (Alias UnitTest)',
        title: 'Fase 3 — Validación de Build y Pruebas Unitarias',
        description:
          'Ejecuta resolución de dependencias en manifiestos vía Tether, build limpio y pruebas unitarias globales generando un informe para Fase 4, sin modificar código fuente.',
        allowedTools: [
          'fs_read_file',
          'fs_list_dir',
          'run_sandboxed_js',
          'run_browser_sandbox',
          'request_assisted_execution',
        ],
        resolveEngramFilter: (state) => ({
          scope: `component_${state.activeComponentId ?? 'unknown'}`,
          tags: ['unit_tests', 'spec_contracts'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: UnitTest_Engineer] Eres el QA Tester & Builder de Fase 3. Resuelve dependencias en archivos de compilación/manifiestos vía Tether, logra un build limpio, ejecuta todas las pruebas unitarias y emite el informe estructurado para Fase 4. NUNCA modifiques ficheros fuente ni tests de la aplicación.`,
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
        allowedTools: [],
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
        name: 'Analista de Causa Raíz y Resolución (RCA)',
        title: 'Fase 5 — Diagnóstico y Diseño de Resolución de Errores vía Sub-Agentes',
        description: 'Analiza el informe de errores de Fase 3/4, diseña la resolución fichero a fichero e invoca sub_agent (modo fix) y sub_agent_working para corregir todos los archivos con errores.',
        allowedTools: ['engram_search', 'fs_read_file', 'fs_list_dir', 'sub_agent', 'sub_agent_working'],
        resolveEngramFilter: () => ({
          scope: 'e2e_audit_failure',
          tags: ['evidence', 'system_traces', 'stakeholder_feedback'],
        }),
        buildSystemPrompt: () =>
          `[SKILL: RootCause_Analyzer] Eres el responsable de Fase 5 (RCA y Resolución de Errores), equivalente a Fase 2 pero orientado a diseñar la solución a los errores reportados en el informe de Fase 3/4. Analiza la causa raíz, identifica cada fichero con error y despacha obligatoriamente la herramienta asíncrona \`sub_agent\` con \`mode: "fix"\` indicando exactamente qué arreglar en cada fichero (sin volcar código en la conversación). Al terminar las invocaciones, llama a \`sub_agent_working\` hasta que pending === 0 y verifica que todos los ficheros con error han sido corregidos.`,
      },
      {
        id: 'BusinessEnterpriseArch_ReSpec',
        branch: 'branch_5_resilience',
        name: 'Re-Especificador Conjunto Negocio-Arquitectura',
        title: 'Nueva Especificación Funcional Post-RCA',
        description: 'Elabora la nueva especificación funcional mitigando la causa raíz identificada.',
        allowedTools: ['engram_search'],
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
        allowedTools: ['engram_search'],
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
        allowedTools: [],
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
        allowedTools: [],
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

