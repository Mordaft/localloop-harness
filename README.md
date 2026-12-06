# LocalLoop AI

> **Local-First Agentic SDLC & Engineering Harness in a Progressive Web App (PWA)**  
> Built with Vanilla TypeScript, LangGraph.js, Engram-TS, IndexedDB (Dexie), Web Workers, Model Context Protocol (MCP), and the File System Access API.

**[English](README.md)** | **[Español](README.es.md)**

---

## Overview

**LocalLoop** is a 100% client-side, local-first agentic software engineering workspace designed to run directly in modern browsers as a Single Page Application (SPA) and Progressive Web App (PWA). It connects directly to local or OpenAI-compatible LLM/SLM runtimes (**Ollama**, **LM Studio**, **vLLM**, **llama.cpp**, **SGLang**) with zero backend infrastructure.

Beyond a simple chat loop, LocalLoop orchestrates a full **7-phase Software Development Life Cycle (SDLC, Phases 0–6)** on top of **LangGraph.js**, backed by **cache-first context engineering** for maximum KV/Prefix Cache reuse, strict **role and output guardrails**, **Human-in-the-Loop (HITL)** approval gates, **dual-model pipelining** (`primary` + dedicated `coding` model), persistent episodic/scoped memory (**Engram-TS + Lunr + IndexedDB**), isolated JS & Browser Iframe sandboxes, and **MCP** integrations (**Tether CLI** & **Context7**).

---

## Key Features

### 1. End-to-End SDLC State Graph (`LangGraph.js`, Phases 0–6)
LocalLoop orchestrates multi-project and multi-component initiatives through a strict Finish-to-Start dependency DAG with persisted checkpoints (`IndexedDBSaver`) and HITL interrupts:

- **Phase 0 — Discovery & Architectural Rigor**: 3-step structured capture of Business Needs, Enterprise Architecture alignment (As-Is / To-Be / Transition), Solution Components, BDD use cases, and optional visual design documents (multimodal vision support).
- **Phase 1 — Solution Architecture, Multi-Project WBS & DAG**: Produces solution architecture docs (`.localloop/doc/fase-1-arquitectura/`), Mermaid sequence/DAG diagrams, OpenAPI/AsyncAPI/JSON Schema contracts, and multi-project declarations. *Strict zero-source-code guardrail*. Pauses for HITL approval.
- **Phase 1.5 — Universal Multi-Project Scaffolding**: Materializes project root folders, runs official non-interactive generators via **Tether CLI** (or HITL-assisted fallback), creates WBS directory structures, validates an initial base build (HITL), records reusable scaffolding lessons in Engram, and runs an **automatic (non-HITL) LLM analysis of the generated project configuration** (`tsconfig*.json` including `references`, `package.json`, linters, `go.mod`, `Cargo.toml`, `pyproject.toml`, `*.csproj`, etc.) to extract stack-agnostic **coding, compiler, linting, and unit-testing rules** (persisted to `.localloop/[project/]doc/fase-1-5-scaffolding/REGLAS_CODIFICACION.md`, `EVIDENCIA_SCAFFOLDING.md`, and Engram).
- **Phase 2 — Technical Design (2.1) & Architectural Gatekeeper (2.2)**:
  - **2.1 Technical & External UI Design**: Generates reviewable per-component specs (`.localloop/[project/]doc/fase-2-diseno-tecnico/`) with closed file inventories, class/module contracts, and UI inventories. *Strict zero-source-code guardrail*.
  - **2.2 Brief Gatekeeper Validation**: Audits compliance against Phase 1 architecture and dependencies without redesigning; loops back to 2.1 on conflicts or escalates to **Gatekeeper HITL** (accept with formal technical debt or provide targeted human instructions).
- **Phase 3 — DDD Component Construction & Unit Verification**:
  - The **only** phase authorized to write or modify functional source code and automated tests (including remediation cycles triggered from Phase 4), scoped strictly to each project's root directory and governed by the frozen **`[S5]` project coding & testing rules** from Phase 1.5.
  - **Two-Step Execution**: Step 3.1 writes complete DDD implementation + unit tests in a single turn using the dedicated coding profile; Step 3.2 plans and runs validation in strict order (**public dependency install → mandatory build/typecheck → unit tests**) using scoped component context + Phase 1.5 testing rules.
  - **Adaptive Verification Routing**: Automatically chooses between isolated **JS / Browser Iframe Sandboxes**, **Tether CLI** host execution, or **Assisted HITL** execution when browser sandboxes are not viable (e.g., native runtimes, TypeScript builds, external packages).
  - **Per-File Coverage Gate**: Enforces `>85%` line coverage per file (justifiable HITL waiver between `75%` and `85%`; hard floor at `75%`).
  - **Automated Repair Loop & Error Learning**: Captures compilation/test failures in a `RepairAttemptLedger` and distills reusable `LearnedGuardrails` into Engram.
- **Phase 4 — E2E Business Audit & Production Readiness Gate**: Evaluates end-to-end criteria against a compressed **E2E Interface Atlas**, runs static cross-component integration & compilation checks, and pauses for formal **Business HITL Approval**.
- **Phase 5 — Strategic Resilience & Root Cause Analysis (RCA)**: Routes failures to localized component remediation, cross-component integration redesign (Phase 2 + 3), or global re-planning (Phase 1).
- **Phase 6 — Documentation Projection & Closure**: Consolidates progress events, technical debt records, and final human deliverables.

### 2. Cache-First Context Engineering & KV Cache Optimization
LocalLoop is engineered specifically for local LLM/SLM inference speed and high KV/Prefix Cache hit rates:
- **Immutable, Profile-Separated `MESSAGE 0` (`system`)**: Built deterministically with an invariant `systemPrefixFingerprint` per model profile so design and coding runtimes maintain separate, warm KV caches:
  - **Design, Audit & Reasoning Phases (Phases 2, 4, 5, 6 — `primary` model)**: `[S1]` Fixed Harness Rules + `[S2]` Initial Global Lessons + `[S3]` Frozen Phase 0 Anchor + `[S4]` Frozen Phase 1 Anchor (never polluted with `[S5]` coding rules).
  - **Programming & Unit Testing Phase (Phase 3 — dedicated `coding` model)**: `[S1]` + `[S2]` + `[S3]` + **`[S5]` Frozen Project Coding, Compiler, Linting & Testing Rules (from Phase 1.5)** — omitting `[S4]` so the coding model keeps a compact, dedicated immutable KV prefix across every component and repair turn.
- **Ephemeral `MESSAGE 1` (`user`)**: Carries turn- and component-specific context (`[U1]` Role Prologue & validated MCP notice + `[U2]` Live Session Delta Lessons + `[U3]` Component Scaffold Contract, Approved Phase 2 Technical Design & Closed File Inventory, Verified Dependency Digests / E2E Atlas / Verification Routing + `[U4]` Ephemeral Task & Repair Ledger).
- **Stable Tool Catalog (`stableToolCatalog`)**: Optional setting that keeps the published `tools` array sorted and fixed across phases (and preserves it with `tool_choice: "none"` during synthesis/guardrail passes) so engines where `<tools>` precedes `system` (e.g., Qwen / llama.cpp) do not invalidate the KV prefix. Role restrictions are enforced at runtime.
- **Cache Affinity & Telemetry**: Sends `cache_prompt: true` and `prompt_cache_key` (`systemPrefixFingerprint`), and captures real `cachedPromptTokens` and `cacheHitRatio` from OpenAI/vLLM (`usage.prompt_tokens_details.cached_tokens`) and llama.cpp (`timings.cache_n`).
- **Session-Level FIFO Serialization**: Prevents distinct browser sessions from competing on the same local model (eliminating KV cache thrashing and global workspace path races in the Web Worker).

### 3. Dedicated Coding Model & Dual-Profile Pipelining (`primary` + `coding`)
- Configure an optional **dedicated Coding & Unit Testing SLM/LLM** (`codingModel`) with its own `baseUrl`, `model`, `enableThinking`, and independent `SlmConcurrencyGate`.
- **Dual-Profile Pipeline (`dual_pipeline_design_and_build`)**: When the dedicated coding model runs on an **independent runtime endpoint** (`coding.baseUrl !== primary.baseUrl`), the DAG scheduler automatically overlaps **Phase 2 (`primary`)** for one component with **Phase 3 (`coding`)** for an already-approved component in parallel—keeping isolated KV caches warm on both servers without model swapping or cache eviction.

### 4. Dual Sandboxes, MCP Ecosystem & Live Observability
- **Dual Local Sandboxes**:
  - **JS Sandbox (`run_sandboxed_js`)**: Network-blocked (`connect-src 'none'`) ephemeral Web Worker with console capture and strict timeouts.
  - **Browser Iframe Sandbox (`run_browser_sandbox`)**: Renders HTML/CSS/JS inside an isolated iframe, inspects DOM state, captures console errors, and generates visual screenshots.
- **MCP (Model Context Protocol) Ecosystem**:
  - Connects HTTP/JSON-RPC and SSE MCP servers with role-based capability assignment (`ROLE_CAPABILITY_MATRIX`).
  - First-class support for **Tether CLI** (host shell execution for builds/tests/scaffolding) and **Context7** (up-to-date library documentation), routed cleanly through the built-in Vite local MCP proxy (`/__mcp_proxy__`).
- **Live SDLC Map & Timeline**: Interactive visual timeline with expandable phase/component pills, remediation loops, HITL pause markers, durations, and parallel overlap visualization.
- **Modern Web Guidance**: Automatically syncs modern web best-practice docs into Engram (`search_web_guidance` / `read_web_guidance_doc`).
- **White-Label Branding & Bilingual UI (`ES` / `EN`)**: Customizable brand name, SVG/URL logo, typography (`Inter` / `Roboto`), and 5 semantic Light/Dark theme colors.

---

## System Architecture

```text
┌──────────────────────────────────────────────────────────────────────────────────┐
│                                 Browser (PWA)                                    │
│                                                                                  │
│  ┌───────────────────────────┐            ┌───────────────────────────────────┐  │
│  │        UI Thread          │◄── RPC ───►│       Dedicated Web Worker        │  │
│  │  • Sessions Dashboard     │  Streams   │  • Session FIFO Gate (KV-safe)    │  │
│  │  • Workspace & Live Map   │            │  • SDLC StateGraph (Phases 0–6)   │  │
│  │  • HITL Diff & Approval   │            │  • Dual Pipeline (primary+coding) │  │
│  │  • Browser Iframe Sandbox │            │  • Cache-First Context Assembler  │  │
│  │  • File System Access API │            │  • Strict Role & Output Guardrails│  │
│  └─────────────┬─────────────┘            └────────┬────────────────┬─────────┘  │
│                │                                   │                │            │
│                ▼                                   ▼                ▼            │
│  ┌───────────────────────────┐   ┌───────────────────────┐ ┌──────────────────┐  │
│  │   IndexedDB (Dexie.js)    │   │   LLM/SLM Endpoints   │ │  MCP Servers     │  │
│  │  • IndexedDBSaver (Graph) │   │  • Primary Runtime    │ │  • Tether CLI    │  │
│  │  • Engram-TS + Lunr Index │   │  • Coding Runtime     │ │  • Context7 Docs │  │
│  │  • Sessions & Proposals   │   │  (KV Prefix Caching)  │ │  • Custom MCP    │  │
│  └───────────────────────────┘   └───────────────────────┘ └──────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────────┘
```

---

## Screens & Navigation

LocalLoop uses hash-based routing (`src/main.ts`) organized into four main views:

1. **Sessions Dashboard (`#/sessions`)**:
   - Mount a local directory via `window.showDirectoryPicker()` (File System Access API).
   - Launch new SDLC sessions (with the 3-step Phase 0 wizard and optional visual design document) or general agentic sessions.
   - Monitor active sessions, live thinking indicators, turn/token usage, and session status.
2. **Agent Workspace (`#/sessions/:id`)**:
   - **Conversation & Reasoning Stream**: Real-time streaming output, optional collapsible `<think>` blocks, tool execution traces, and token usage.
   - **Live SDLC Map & Timeline**: Visual phase/DAG tracker showing component states, iterations, HITL pauses, and `primary` + `coding` parallel execution.
   - **HITL Widgets & Diff Proposals Tray**: Approve/reject file edits (`confirm` vs `auto` mode), respond to Phase 1 architecture confirmation, Phase 2.2 Gatekeeper conflicts, Phase 3 assisted execution / coverage waivers, and Phase 4 business approval.
   - **Checkpoint Inspector**: Inspect LangGraph state snapshots stored in `IndexedDBSaver`.
3. **Memory Explorer (`#/memory`)**:
   - Full-text **Lunr** search over `engram-ts` episodic memories, scoped component artifacts, learned guardrails, and sub-agent deliverables.
   - Full `.json` export/import backup of `IndexedDB` + `engram-ts`.
4. **Settings (`#/settings`)**:
   - **Primary LLM / SLM Runtime**: `baseUrl`, `model`, `temperature`, `maxTokens`, `maxTurns`, `maxTokenBudget`, `maxDepth`, `maxConcurrency`, `renderThinking`, `supportsVision`, **`stableToolCatalog` (Prefix / KV Cache)**, `fsWriteMode`, and live `/models` tester.
   - **Dedicated Coding & Unit Testing Model (Optional)**: Independent `baseUrl`, `model`, `maxConcurrency`, and `enableThinking` for Phase 3 & coding sub-agents (enables Dual-Profile Pipelining when pointing to a separate endpoint).
   - **MCP Servers**: Manage, validate, and test Tether, Context7, and custom MCP servers.
   - **White-Label Branding**: Company name, logo, font, and Light/Dark semantic palette.

---

## Built-in Agent Tools

Tools are deterministically sorted and governed by role-based policies (`ROLE_GUARDRAIL_POLICIES`):

| Category | Tool(s) | Purpose |
| :--- | :--- | :--- |
| **File System** | `fs_list_dir`, `fs_read_file`, `fs_write_file`, `fs_search` | Workspace exploration and controlled file persistence (subject to role/path ACLs and `confirm`/`auto` write mode). |
| **Episodic & Scoped Memory** | `memory_search`, `memory_get`, `memory_save`, `engram_search` | Full-text Lunr retrieval and persistence of architectural decisions, contracts, and learned guardrails in `engram-ts`. |
| **Fractal Sub-Agents** | `plan_and_delegate_tasks`, `delegate_subagent_scope` | TDD-driven subtask decomposition and execution with immutable `MESSAGE 0` KV preservation and `SlmConcurrencyGate`. |
| **Sandboxes** | `run_sandboxed_js`, `run_browser_sandbox` | Isolated JS execution (network-blocked Worker) and interactive DOM/CSS/JS testing with screenshot capture (iframe). |
| **Web Guidance** | `search_web_guidance`, `read_web_guidance_doc` | Query synced modern web development best practices stored in Engram. |
| **SDLC Governance** | `declare_solution_projects`, `create_components_dag`, `propose_design_options`, `approve_design`, `reject_with_redesign`, `request_assisted_execution`, `diagnose_root_cause`, ... | Structured phase transitions, multi-project DAG declarations, Gatekeeper verdicts, HITL assisted execution, and RCA. |
| **MCP Ecosystem** | `mcp_<server>_<tool>` (e.g., Tether CLI, Context7) | Dynamically discovered and validated tools assigned per role. |

---

## Getting Started

### Prerequisites

- **Node.js** (v20+ recommended) and **pnpm**
- A modern Chromium-based browser (Chrome, Edge, Brave) for full `File System Access API` support
- At least one local OpenAI-compatible LLM/SLM server (e.g., [Ollama](https://ollama.com/) at `http://localhost:11434/v1`, [LM Studio](https://lmstudio.ai/) at `http://localhost:1234/v1`, **llama.cpp**, or **vLLM**) with CORS enabled
- *(Optional)* **Tether MCP** daemon for host CLI execution (scaffolding, builds, unit tests, coverage) and/or a second LLM endpoint for the dedicated **Coding Model**

### Installation

```bash
pnpm install
```

### Development Server

```bash
pnpm dev
```

*(Includes the built-in `/__mcp_proxy__` middleware for local/Context7 MCP servers and coalesced streaming proxy support.)*

### Production Build & Preview

```bash
pnpm run build
pnpm run preview
```

### Running Tests

The automated test suite (executed via `jiti`) covers the LLM client, KV cache affinity & dual-pipeline execution, dedicated coding model routing, cache-first context assembly, SDLC phases 0–6, guardrails, scaffolding, Tether/MCP integration, Engram/IndexedDB persistence, sandboxes, i18n, and PWA Service Worker rules:

```bash
pnpm test
```

---

## Project Structure

```text
localloop/
├── public/
│   ├── sw.js                           # Offline-first PWA Service Worker
│   ├── manifest.webmanifest            # PWA Web App Manifest
│   └── favicon.svg
├── src/
│   ├── agent/
│   │   ├── agent-graph.ts              # General cyclic LangGraph.js workflow
│   │   ├── sdlc-graph.ts               # Full SDLC StateGraph (Phases 0–6 + Dual Pipeline + HITL)
│   │   ├── sdlc-state.ts               # Typed SDLCState annotations, anchors & timeline types
│   │   ├── context/
│   │   │   ├── context-assembler.ts    # Cache-first MESSAGE 0 / MESSAGE 1 assembler & E2E Atlas
│   │   │   ├── error-learning.ts       # RepairAttemptLedger & LearnedGuardrail extraction
│   │   │   └── interface-digest-extractor.ts # Per-component exported interface digests
│   │   ├── sdlc/
│   │   │   ├── execution/              # llm-phase-streamer.ts (streaming, stable tools, compaction)
│   │   │   ├── guardrails/             # role-policy.ts, output-validator.ts, coverage-guardrail.ts
│   │   │   ├── nodes/                  # Phase 0, 1, 1.5, 2, 3, 4, 5 graph nodes
│   │   │   ├── scaffold/               # Universal multi-project scaffolding, DAG parser & coding-rules extractor
│   │   │   ├── scheduler/              # component-scheduler.ts & dual-pipeline-executor.ts
│   │   │   ├── timeline/               # live-timeline-projector.ts (live activity & overlap map)
│   │   │   ├── verification/           # compilation-verifier, unit-test-planner, assisted-execution
│   │   │   └── documentation/          # doc-projector.ts (Phase 6 deliverables)
│   │   └── skills/                     # skills-tree.ts & runtime-loader.ts
│   ├── config/                         # brand-config.ts & heroicons.ts
│   ├── fs/                             # workspace-fs.ts & fs-tools.ts
│   ├── i18n/                           # Bilingual ES / EN dictionaries
│   ├── llm/
│   │   ├── llm-client.ts               # OpenAI SSE client, KV cache telemetry, SlmConcurrencyGate & scopes
│   │   └── llm-config.ts               # Primary & dedicated coding model configuration
│   ├── mcp/                            # mcp-client.ts (Tether, Context7 & custom MCP role matrix)
│   ├── memory/                         # app-db.ts, engram-memory.ts, indexeddb-saver.ts, web-guidance-manager.ts
│   ├── sandbox/                        # code-runner.ts (JS Worker) & browser-sandbox.ts (Iframe)
│   ├── screens/                        # dashboard.ts, workspace.ts, sdlc-timeline-view.ts, memory-explorer.ts, settings.ts
│   ├── worker/                         # agent.worker.ts, agent-bridge.ts, session-runner.ts (FIFO session gate)
│   ├── diagnostics.ts                  # Structured ring-buffer telemetry (__localloop_diagnostics)
│   └── main.ts                         # SPA hash router & PWA update banner
├── vite.config.ts                      # Vite build, PWA versioning & local MCP proxy
└── tests/                              # 47 automated unit & integration test suites
```
