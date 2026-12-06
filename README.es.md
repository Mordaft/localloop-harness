# LocalLoop AI

> **Arnés Agéntico de Ingeniería SDLC Local-First en formato Progressive Web App (PWA)**  
> Desarrollado con Vanilla TypeScript, LangGraph.js, Engram-TS, IndexedDB (Dexie), Web Workers, Model Context Protocol (MCP) y File System Access API.

**[English](README.md)** | **[Español](README.es.md)**

---

## Descripción General

**LocalLoop** es un entorno de ingeniería de software agéntica 100 % ejecutado en el cliente y *local-first*, diseñado como una Single Page Application (SPA) y Progressive Web App (PWA). Se conecta directamente a motores LLM/SLM locales o compatibles con la API de OpenAI (**Ollama**, **LM Studio**, **vLLM**, **llama.cpp**, **SGLang**) sin necesidad de servidor backend.

Más allá de un chat con herramientas, LocalLoop orquesta un **ciclo de vida completo de ingeniería de software (SDLC, Fases 0 a 6)** sobre **LangGraph.js**, respaldado por **ingeniería de contexto `cache-first`** para maximizar el aprovechamiento de la caché K/V (Prefix Caching), **guardrails estrictos de rol y salida**, puntos de control **Human-in-the-Loop (HITL)**, **pipeline dual de modelos** (`primary` + modelo dedicado de `coding`), memoria episódica y acotada persistente (**Engram-TS + Lunr + IndexedDB**), sandboxes aislados de JS y navegador (iframe), e integración nativa con **MCP** (**Tether CLI** y **Context7**).

---

## Características Principales

### 1. Grafo SDLC Completo (`LangGraph.js`, Fases 0 a 6)
LocalLoop orquesta iniciativas mono-proyecto y multi-proyecto mediante un DAG estricto de dependencias Fin-Inicio, con checkpoints persistidos en `IndexedDBSaver` e interrupciones HITL:

- **Fase 0 — Descubrimiento y Rigor Arquitectónico**: Captura estructurada en 3 pasos de Necesidades de Negocio, Alineación de Arquitectura Empresarial (As-Is / To-Be / Transición), Componentes de Solución, casos de uso BDD y documento visual de diseño opcional (soporte multimodal/visión).
- **Fase 1 — Arquitectura de Solución, WBS Multi-Proyecto y DAG**: Genera documentación arquitectónica (`.localloop/doc/fase-1-arquitectura/`), diagramas Mermaid de secuencia y DAG, contratos estándar (OpenAPI, AsyncAPI, JSON Schema) y declaración explícita de los 1..N proyectos. *Guardrail estricto de cero código fuente*. Pausa para aprobación HITL.
- **Fase 1.5 — Scaffolding Universal por Proyecto**: Crea la carpeta raíz de cada proyecto, ejecuta generadores oficiales en modo no interactivo vía **Tether CLI** (o reconducción asistida HITL), materializa carpetas WBS, valida el build inicial (HITL), persiste lecciones reutilizables de scaffolding en Engram y ejecuta un **análisis automático (sin HITL) mediante LLM de la configuración real generada** (`tsconfig*.json` incluyendo `references`, `package.json`, linters, `go.mod`, `Cargo.toml`, `pyproject.toml`, `*.csproj`, etc.) para extraer de forma agnóstica de tecnología las **reglas de codificación, compilación, linting y pruebas unitarias** del proyecto (persistidas en `.localloop/[proyecto/]doc/fase-1-5-scaffolding/REGLAS_CODIFICACION.md`, `EVIDENCIA_SCAFFOLDING.md` y Engram).
- **Fase 2 — Diseño Técnico (2.1) y Gatekeeper Arquitectónico (2.2)**:
  - **2.1 Diseño Técnico y Diseño Externo UI**: Genera especificaciones revisables por componente (`.localloop/[proyecto/]doc/fase-2-diseno-tecnico/`) con inventario cerrado de ficheros, clases, contratos e inventario visual. *Guardrail estricto de cero código fuente*.
  - **2.2 Validación Gatekeeper Breve**: Audita el cumplimiento frente a Fase 1 y dependencias sin rediseñar; realimenta a Fase 2.1 ante incumplimientos o escala a **HITL de Gatekeeper** (aceptar anotando deuda técnica formal o aportar instrucciones humanas puntuales).
- **Fase 3 — Construcción DDD de Componentes y Verificación Unitaria**:
  - **Única fase** autorizada a escribir o modificar código fuente funcional y pruebas automatizadas (incluidas las iteraciones de remediación identificadas en Fase 4), con visibilidad acotada a la carpeta raíz de cada proyecto y gobernada por el bloque fijo **`[S5]` de reglas de codificación y pruebas** extraído en Fase 1.5.
  - **Ejecución en 2 Pasos**: el Paso 3.1 codifica implementación DDD + pruebas unitarias en un solo turno sobre el perfil de programación; el Paso 3.2 planifica y valida en orden estricto (**instalación de librerías públicas → build/compilación obligatoria → pruebas unitarias**) combinando el contexto acotado del componente con las reglas de pruebas de Fase 1.5.
  - **Reconducción Adaptativa de Verificación**: Selecciona automáticamente entre **Sandbox JS / Navegador Iframe**, ejecución en anfitrión vía **Tether CLI** o **Ejecución Asistida HITL** cuando el sandbox de navegador no es viable (runtimes nativos, TypeScript modular, dependencias externas).
  - **Puerta de Cobertura por Fichero**: Exige `>85 %` de cobertura de líneas por fichero (dispensa HITL justificada entre `75 %` y `85 %`; suelo estricto del `75 %`).
  - **Bucle de Auto-reparación y Aprendizaje de Errores**: Registra intentos en `RepairAttemptLedger` y destila `LearnedGuardrails` reutilizables en Engram.
- **Fase 4 — Auditoría E2E de Negocio y Gate de Producción**: Evalúa los criterios BDD sobre un **Atlas Comprimido de Interfaces E2E**, ejecuta auditoría estática de integración multi-componente y compilación, y pausa para **Aprobación Formal de Negocio (HITL)**.
- **Fase 5 — Resiliencia Estratégica y Análisis de Causa Raíz (RCA)**: Reconduce defectos hacia remediación localizada de un componente, iteración transversal de integración (Fase 2 + 3) o re-planificación global (Fase 1).
- **Fase 6 — Proyección Documental y Cierre**: Consolida eventos de progreso, deuda técnica y entregables finales.

### 2. Ingeniería de Contexto `cache-first` y Optimización de Caché K/V
Diseñado específicamente para acelerar la inferencia local y maximizar la tasa de acierto de Prefix / KV Cache:
- **`MESSAGE 0` (`system`) 100 % inmutable y separado por perfil de modelo**: Construido de forma determinista con una huella `systemPrefixFingerprint` estable por perfil para mantener cachés K/V calientes e independientes entre razonamiento y programación:
  - **Fases de Diseño, Auditoría y Razonamiento (Fases 2, 4, 5 y 6 — modelo `primary`)**: `[S1]` Reglas Globales del Harness + `[S2]` Lecciones Globales Iniciales + `[S3]` Ancla Congelada de Fase 0 + `[S4]` Ancla Congelada de Fase 1 (sin consumir tokens en `[S5]`).
  - **Fase de Programación y Pruebas Unitarias (Fase 3 — modelo dedicado `coding`)**: `[S1]` + `[S2]` + `[S3]` + **`[S5]` Reglas Congeladas de Codificación, Compilación, Linting y Pruebas del Proyecto (Fase 1.5)** — omitiendo `[S4]` para preservar un prefijo K/V dedicado e inmutable entre todos los componentes y rondas de auto-reparación.
- **`MESSAGE 1` (`user`) efímero y variable por tarea**: Contiene exclusivamente el contexto dinámico del turno (`[U1]` Prólogo de Rol y capacidades MCP validadas + `[U2]` Delta de Lecciones de Sesión + `[U3]` Contrato de Scaffolding del componente, **Diseño Técnico aprobado en Fase 2 e inventario cerrado de ficheros**, firmas reales de dependencias / Atlas E2E / Reconducción de Verificación + `[U4]` Tarea Efímera y Repair Ledger).
- **Catálogo Estable de Herramientas (`stableToolCatalog`)**: Opción configurable en Ajustes que mantiene el array `tools` fijo y ordenado entre fases (y lo conserva con `tool_choice: "none"` en pasos de síntesis y corrección de guardrails) para no invalidar el prefijo K/V en motores donde `<tools>` precede a `system` (p. ej. Qwen / llama.cpp). El aislamiento de rol se aplica en runtime.
- **Afinidad y Telemetría de Caché**: Envía `cache_prompt: true` y `prompt_cache_key` (`systemPrefixFingerprint`), y registra `cachedPromptTokens` y `cacheHitRatio` reales desde OpenAI/vLLM (`usage.prompt_tokens_details.cached_tokens`) y llama.cpp (`timings.cache_n`).
- **Serialización FIFO entre Sesiones**: Evita que dos sesiones distintas compitan sobre el mismo modelo local (eliminando *KV cache thrashing* y condiciones de carrera sobre el workspace activo en el Web Worker).

### 3. Modelo Dedicado de Programación y Pipeline Dual (`primary` + `coding`)
- Permite configurar un **modelo local SLM/LLM dedicado exclusivamente a programación y pruebas unitarias** (`codingModel`), con `baseUrl`, `model`, `enableThinking` y semáforo `SlmConcurrencyGate` independientes.
- **Pipeline Dual (`dual_pipeline_design_and_build`)**: Cuando el modelo de programación apunta a un **endpoint independiente** (`coding.baseUrl !== primary.baseUrl`), el planificador del DAG solapa automáticamente la **Fase 2 (`primary`)** de un componente con la **Fase 3 (`coding`)** de otro componente ya aprobado, manteniendo cachés K/V calientes y aisladas en ambos servidores sin *model swapping*.

### 4. Sandboxes Duales, Ecosistema MCP y Observabilidad en Vivo
- **Doble Sandbox Local**:
  - **Sandbox JS (`run_sandboxed_js`)**: Web Worker efímero sin acceso a red (`connect-src 'none'`), captura de `console.log` y timeouts estrictos.
  - **Sandbox de Navegador en Iframe (`run_browser_sandbox`)**: Monta HTML/CSS/JS en un iframe aislado, inspecciona el DOM resultante, captura logs/errores y genera capturas visuales.
- **Ecosistema MCP (Model Context Protocol)**:
  - Conecta servidores MCP vía HTTP/JSON-RPC o SSE con asignación de capacidades por rol (`ROLE_CAPABILITY_MATRIX`).
  - Integración de primer nivel con **Tether CLI** (ejecución de comandos en el host para scaffolding, compilación, tests y cobertura) y **Context7** (documentación actualizada de librerías), enrutados mediante el proxy MCP local integrado en Vite (`/__mcp_proxy__`).
- **Mapa Vivo y Timeline SDLC**: Línea temporal interactiva con pastillas expandibles por fase/componente, rondas de remediación, pausas HITL, duraciones y visualización de solapamiento paralelo.
- **Modern Web Guidance**: Sincronización automática de guías de desarrollo web moderno en Engram (`search_web_guidance` / `read_web_guidance_doc`).
- **Marca Blanca (White-Label) e Internacionalización (`ES` / `EN`)**: Personalización de nombre, logotipo SVG/URL, tipografía (`Inter` / `Roboto`) y 5 colores semánticos en modo Claro/Oscuro.

---

## Arquitectura del Sistema

```text
┌──────────────────────────────────────────────────────────────────────────────────┐
│                                Navegador (PWA)                                   │
│                                                                                  │
│  ┌───────────────────────────┐            ┌───────────────────────────────────┐  │
│  │      Hilo Principal       │◄── RPC ───►│       Web Worker Dedicado         │  │
│  │  • Panel de Sesiones      │  Streams   │  • Cola FIFO de Sesiones (KV-safe)│  │
│  │  • Workspace y Mapa Vivo  │            │  • Grafo SDLC (Fases 0–6)         │  │
│  │  • HITL y Revisión Diffs  │            │  • Pipeline Dual (primary+coding) │  │
│  │  • Sandbox Iframe DOM     │            │  • ContextAssembler (cache-first) │  │
│  │  • File System Access API │            │  • Guardrails Estrictos de Rol    │  │
│  └─────────────┬─────────────┘            └────────┬────────────────┬─────────┘  │
│                │                                   │                │            │
│                ▼                                   ▼                ▼            │
│  ┌───────────────────────────┐   ┌───────────────────────┐ ┌──────────────────┐  │
│  │   IndexedDB (Dexie.js)    │   │  Runtimes LLM / SLM   │ │  Servidores MCP  │  │
│  │  • IndexedDBSaver (Grafo) │   │  • Modelo Principal   │ │  • Tether CLI    │  │
│  │  • Engram-TS + Índice Lunr│   │  • Modelo Coding      │ │  • Context7 Docs │  │
│  │  • Sesiones y Propuestas  │   │  (Prefix / KV Cache)  │ │  • MCP Custom    │  │
│  └───────────────────────────┘   └───────────────────────┘ └──────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────────┘
```

---

## Pantallas y Navegación

LocalLoop utiliza enrutamiento por hash (`src/main.ts`) dividido en cuatro vistas principales:

1. **Panel de Sesiones (`#/sessions`)**:
   - Vincula la carpeta local del proyecto mediante `window.showDirectoryPicker()` (File System Access API).
   - Crea sesiones SDLC (con el asistente de 3 pasos de Fase 0 y documento visual de diseño opcional) o sesiones agénticas generales.
   - Supervisa sesiones activas, indicadores de pensamiento en vivo (*thinking pills*) y consumo de turnos/tokens.
2. **Workspace del Agente (`#/sessions/:id`)**:
   - **Flujo de Conversación y Razonamiento**: Streaming en tiempo real, bloques `<think>` desplegables opcionales, trazas de herramientas y métricas de tokens.
   - **Mapa Vivo & Timeline SDLC**: Seguimiento visual de fases y DAG con estado de cada componente, iteraciones, pausas HITL y solapamiento `primary` + `coding`.
   - **Widgets HITL y Bandeja de Propuestas**: Revisión de diffs de archivos (`confirm` vs `auto`), confirmación de arquitectura de Fase 1, resolución de conflictos del Gatekeeper (Fase 2.2), ejecución asistida / dispensas de cobertura (Fase 3) y aprobación formal de negocio (Fase 4).
   - **Inspector de Checkpoints**: Consulta los snapshots persistidos del grafo en `IndexedDBSaver`.
3. **Explorador de Memoria (`#/memory`)**:
   - Búsqueda full-text con **Lunr** sobre memorias episódicas de `engram-ts`, artefactos por componente, lecciones aprendidas y entregables de sub-agentes.
   - Exportación e importación completa en `.json` de `IndexedDB` + `engram-ts`.
4. **Ajustes (`#/settings`)**:
   - **Motor LLM / SLM Principal**: `baseUrl`, `model`, `temperature`, `maxTokens`, `maxTurns`, `maxTokenBudget`, `maxDepth`, `maxConcurrency`, `renderThinking`, `supportsVision`, **`stableToolCatalog` (Prefix / KV Cache)**, `fsWriteMode` y prueba en vivo contra `/models`.
   - **Modelo Dedicado de Programación y Pruebas Unitarias (Opcional)**: `baseUrl`, `model`, `maxConcurrency` y `enableThinking` independientes para Fase 3 y sub-agentes de código (habilita automáticamente el Pipeline Dual al usar un endpoint separado).
   - **Servidores MCP**: Registro, activación y verificación de Tether, Context7 y servidores MCP personalizados.
   - **Marca Blanca (White-Label)**: Nombre de empresa, logotipo, tipografía y paleta semántica Claro/Oscuro.

---

## Herramientas Integradas del Agente

Las herramientas se ordenan determinísticamente y se gobiernan mediante políticas estrictas por rol (`ROLE_GUARDRAIL_POLICIES`):

| Categoría | Herramienta(s) | Propósito |
| :--- | :--- | :--- |
| **Sistema de Archivos** | `fs_list_dir`, `fs_read_file`, `fs_write_file`, `fs_search` | Exploración del workspace y escritura controlada (sujeta a ACLs por rol/ruta y modo `confirm`/`auto`). |
| **Memoria Episódica y Acotada** | `memory_search`, `memory_get`, `memory_save`, `engram_search` | Búsqueda full-text con Lunr y persistencia de decisiones, contratos y guardrails aprendidos en `engram-ts`. |
| **Sub-Agentes Fractales** | `plan_and_delegate_tasks`, `delegate_subagent_scope` | Descomposición orientada a pruebas (TDD agéntico) con preservación inmutable de `MESSAGE 0` y `SlmConcurrencyGate`. |
| **Sandboxes** | `run_sandboxed_js`, `run_browser_sandbox` | Ejecución aislada de JS (Web Worker sin red) y pruebas interactivas de DOM/CSS/JS con captura visual (iframe). |
| **Web Guidance** | `search_web_guidance`, `read_web_guidance_doc` | Consulta de buenas prácticas de desarrollo web moderno sincronizadas en Engram. |
| **Gobierno SDLC** | `declare_solution_projects`, `create_components_dag`, `propose_design_options`, `approve_design`, `reject_with_redesign`, `request_assisted_execution`, `diagnose_root_cause`, ... | Transiciones estructuradas de fase, declaración multi-proyecto, dictámenes del Gatekeeper, ejecución asistida HITL y RCA. |
| **Ecosistema MCP** | `mcp_<servidor>_<tool>` (p. ej. Tether CLI, Context7) | Herramientas descubiertas y validadas dinámicamente asignadas según rol. |

---

## Puesta en Marcha

### Requisitos Previos

- **Node.js** (v20+ recomendado) y **pnpm**
- Un navegador moderno basado en Chromium (Chrome, Edge, Brave) para soporte completo de `File System Access API`
- Al menos un servidor LLM/SLM local compatible con OpenAI (p. ej. [Ollama](https://ollama.com/) en `http://localhost:11434/v1`, [LM Studio](https://lmstudio.ai/) en `http://localhost:1234/v1`, **llama.cpp** o **vLLM**) con CORS habilitado
- *(Opcional)* Demonio **Tether MCP** para ejecución de comandos CLI en el host (scaffolding, builds, tests unitarios, cobertura) y/o una segunda instancia LLM para el **Modelo de Programación** dedicado

### Instalación

```bash
pnpm install
```

### Servidor de Desarrollo

```bash
pnpm dev
```

*(Incluye el middleware `/__mcp_proxy__` para servidores MCP locales / Context7 y buffering coalescente de streaming.)*

### Compilación para Producción y Previsualización

```bash
pnpm run build
pnpm run preview
```

### Ejecución de Pruebas

La suite automatizada (ejecutada con `jiti`) valida el cliente LLM, telemetría de caché K/V y pipeline dual, enrutamiento de modelo dedicado de coding, ensamblado `cache-first`, Fases 0–6 del grafo SDLC, guardrails, scaffolding, integración con Tether/MCP, persistencia Engram/IndexedDB, sandboxes, i18n y reglas del Service Worker PWA:

```bash
pnpm test
```

---

## Estructura del Proyecto

```text
localloop/
├── public/
│   ├── sw.js                           # Service Worker offline-first de la PWA
│   ├── manifest.webmanifest            # Manifiesto de la PWA
│   └── favicon.svg
├── src/
│   ├── agent/
│   │   ├── agent-graph.ts              # Grafo cíclico general en LangGraph.js
│   │   ├── sdlc-graph.ts               # Grafo SDLC completo (Fases 0–6 + Pipeline Dual + HITL)
│   │   ├── sdlc-state.ts               # Estado tipado SDLCState, anclas y timeline
│   │   ├── context/
│   │   │   ├── context-assembler.ts    # Ensamblador cache-first MESSAGE 0 / MESSAGE 1 y Atlas E2E
│   │   │   ├── error-learning.ts       # RepairAttemptLedger y extracción de LearnedGuardrails
│   │   │   └── interface-digest-extractor.ts # Digests de interfaces exportadas por componente
│   │   ├── sdlc/
│   │   │   ├── execution/              # llm-phase-streamer.ts (streaming, catálogo estable, compactación)
│   │   │   ├── guardrails/             # role-policy.ts, output-validator.ts, coverage-guardrail.ts
│   │   │   ├── nodes/                  # Nodos del grafo para Fases 0, 1, 1.5, 2, 3, 4 y 5
│   │   │   ├── scaffold/               # Scaffolding universal multi-proyecto, parser DAG y extractor de reglas de codificación
│   │   │   ├── scheduler/              # component-scheduler.ts y dual-pipeline-executor.ts
│   │   │   ├── timeline/               # live-timeline-projector.ts (actividad en vivo y solapamiento)
│   │   │   ├── verification/           # compilation-verifier, unit-test-planner, assisted-execution
│   │   │   └── documentation/          # doc-projector.ts (entregables de Fase 6)
│   │   └── skills/                     # skills-tree.ts y runtime-loader.ts
│   ├── config/                         # brand-config.ts y heroicons.ts
│   ├── fs/                             # workspace-fs.ts y fs-tools.ts
│   ├── i18n/                           # Diccionarios bilingües ES / EN
│   ├── llm/
│   │   ├── llm-client.ts               # Cliente OpenAI SSE, telemetría KV cache, SlmConcurrencyGate y scopes
│   │   └── llm-config.ts               # Configuración del modelo principal y modelo dedicado de coding
│   ├── mcp/                            # mcp-client.ts (matriz de roles para Tether, Context7 y MCP custom)
│   ├── memory/                         # app-db.ts, engram-memory.ts, indexeddb-saver.ts, web-guidance-manager.ts
│   ├── sandbox/                        # code-runner.ts (Worker JS) y browser-sandbox.ts (Iframe)
│   ├── screens/                        # dashboard.ts, workspace.ts, sdlc-timeline-view.ts, memory-explorer.ts, settings.ts
│   ├── worker/                         # agent.worker.ts, agent-bridge.ts, session-runner.ts (cola FIFO de sesiones)
│   ├── diagnostics.ts                  # Telemetría estructurada en memoria (__localloop_diagnostics)
│   └── main.ts                         # Enrutador SPA y gestor de actualizaciones PWA
├── vite.config.ts                      # Build Vite, versionado PWA y proxy MCP local
└── tests/                              # 47 suites de pruebas unitarias y de integración automatizadas
```
