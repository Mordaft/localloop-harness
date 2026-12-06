import type { OpenAiToolSpec } from '../../../llm/llm-client'
import { detectStaticErrorSignals } from '../../../mcp/mcp-client'
import type {
  AssistedExecutionRequest,
  AssistedExecutionResponse,
  ComponentNode,
  GeneratedComponentFile,
  SDLCStateType,
} from '../../sdlc-state'
import {
  isTestFilePath,
  resolveComponentProjectContext,
  toProjectRelativePath,
} from '../project-paths'
import { wrapCommandInProjectDir } from '../scaffold/phase1-5-runner'

export const ASSISTED_EXECUTION_TOOL_NAME = 'request_assisted_execution'
export const TETHER_CONNECTED_RETRY_MARKER = '[LOCALLOOP_TETHER_CONNECTED_RETRY]'
export const MANUAL_EXECUTION_SUBMIT_MARKER = '[LOCALLOOP_ASSISTED_EXECUTION_RESULT]'

export function getAssistedExecutionToolSpec(): OpenAiToolSpec {
  return {
    type: 'function',
    function: {
      name: ASSISTED_EXECUTION_TOOL_NAME,
      description:
        'Solicita ejecución asistida por el usuario (HITL) o conexión de Tether MCP cuando la validación unitaria por defecto en el sandbox del navegador/JS no es técnicamente viable (ej. código TypeScript modular, dependencias npm externas, TSX, decoradores o runtimes nativos) y existe certeza de que Tether CLI no está activo. La respuesta manual del usuario proporciona comando confirmado, código de salida y consola, operando exactamente como una herramienta equivalente a Tether CLI.',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description:
              'Comando exacto de verificación unitaria o compilación que debe ejecutarse en el workspace local (ej. "npx vitest run tests/c7.test.ts" o "npx tsc --noEmit").',
          },
          reason: {
            type: 'string',
            description:
              'Explicación técnica concisa de por qué el sandbox por defecto del navegador/JS no es viable para validar este componente.',
          },
          componentId: {
            type: 'string',
            description: 'Identificador del componente en validación (ej. "c7").',
          },
          expectedOutcome: {
            type: 'string',
            description:
              'Resultado esperado en la salida para dar por superada la validación (ej. "0 errores TS y suite de pruebas en PASS").',
          },
        },
        required: ['command', 'reason'],
      },
    },
  }
}

export interface SandboxViabilityAssessment {
  unviable: boolean
  reason: string
  category?:
    | 'EXTERNAL_IMPORTS'
    | 'TS_TRANSPILATION_LIMIT'
    | 'ESM_OR_BUNDLER_RUNTIME'
    | 'SANDBOX_OPAQUE_ORIGIN_API'
    | 'SCOPE_COLLISION'
    | 'NATIVE_RUNTIME'
}

/**
 * Extrae paquetes externos (no relativos y no meramente `import type`) importados por archivos TS/JS.
 */
export function extractRuntimeExternalImports(files: GeneratedComponentFile[]): {
  packages: string[]
  importedSymbols: string[]
} {
  const packages = new Set<string>()
  const importedSymbols = new Set<string>()

  for (const f of files) {
    if (!/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(f.path)) continue
    if (isTestFilePath(f.path) || /\.d\.[a-z0-9]+$/i.test(f.path)) continue

    const lines = f.content.split(/\r?\n/)
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('import ') || /^import\s+type\b/.test(line)) continue

      const fromMatch = line.match(/\bfrom\s+['"]([^'"]+)['"]/)
      const spec = fromMatch?.[1]?.trim()
      if (!spec || spec.startsWith('.') || spec.startsWith('/')) continue
      if (/^(?:dom|html|browser|std)$/i.test(spec)) continue

      // Verificar si todos los especificadores dentro de `{ ... }` son `type ...`
      const namedBrace = line.match(/import\s+\{([^}]+)\}\s+from/)
      if (namedBrace?.[1]) {
        const parts = namedBrace[1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        if (parts.length > 0 && parts.every((p) => /^type\s+/.test(p))) {
          continue
        }
        for (const p of parts) {
          if (/^type\s+/.test(p)) continue
          const aliasParts = p.split(/\s+as\s+/)
          const localName = (aliasParts[1] || aliasParts[0] || '').trim()
          if (localName) importedSymbols.add(localName)
        }
      }

      const defaultImp = line.match(/^import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:,|from\b)/)
      if (defaultImp?.[1] && defaultImp[1] !== 'type') {
        importedSymbols.add(defaultImp[1])
      }

      const nsImp = line.match(/\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)/)
      if (nsImp?.[1]) {
        importedSymbols.add(nsImp[1])
      }

      packages.add(spec)
    }
  }

  return {
    packages: Array.from(packages),
    importedSymbols: Array.from(importedSymbols),
  }
}

/**
 * Determina si un fallo en el Sandbox del Navegador o Sandbox JS se debe a que la validación
 * unitaria NO es técnicamente realizable en dicho sandbox (ej. código TypeScript complejo/modular,
 * imports de paquetes npm/Node, TSX, decoradores, APIs bloqueadas por iframe con origen opaco o colisiones
 * al concatenar módulos TS sin bundler), diferenciándolo de un fallo funcional normal de aserción.
 */
export function detectSandboxUnviability(params: {
  files: GeneratedComponentFile[]
  sandboxOk: boolean
  sandboxError?: string
  sandboxLogs?: string[]
  runtime?: string
}): SandboxViabilityAssessment {
  if (params.sandboxOk) {
    return { unviable: false, reason: '' }
  }

  const implFiles = (params.files || []).filter(
    (f) => !isTestFilePath(f.path) && !/\.d\.[a-z0-9]+$/i.test(f.path),
  )
  const combinedError = `${params.sandboxError || ''}\n${(params.sandboxLogs || []).join('\n')}`.trim()
  const lowerErr = combinedError.toLowerCase()

  // 1. Runtimes nativos fuera de JS/TS cuando el script no es simulable en memoria
  const nonWebFile = implFiles.find((f) => /\.(go|cs|py|rs|java|kt|rb|php|zig|cpp|c)$/i.test(f.path))
  const normRuntime = (params.runtime || '').toLowerCase()
  if (nonWebFile || (normRuntime && !['node', 'typescript', 'javascript', 'web', 'browser', 'deno', 'bun', 'generic'].includes(normRuntime))) {
    return {
      unviable: true,
      category: 'NATIVE_RUNTIME',
      reason: `El componente está implementado sobre runtime nativo (${params.runtime || nonWebFile?.path || 'no-web'}) y no puede ejecutarse en el sandbox del navegador.`,
    }
  }

  // 2. Archivos TSX/JSX o decoradores TypeScript
  const hasTsxOrJsx = implFiles.some((f) => /\.(tsx|jsx)$/i.test(f.path))
  if (hasTsxOrJsx) {
    return {
      unviable: true,
      category: 'TS_TRANSPILATION_LIMIT',
      reason:
        'El componente emplea sintaxis TSX/JSX TypeScript que requiere transpilación real (Vite/esbuild/tsc) y no puede evaluarse directamente en el sandbox del navegador.',
    }
  }

  const hasDecorators = implFiles.some(
    (f) => /\.(ts|tsx)$/i.test(f.path) && /^\s*@[A-Za-z_$][A-Za-z0-9_$]*\s*(?:\(|$)/m.test(f.content),
  )
  if (hasDecorators && /unexpected token|invalid or unexpected token|syntaxerror/i.test(combinedError)) {
    return {
      unviable: true,
      category: 'TS_TRANSPILATION_LIMIT',
      reason:
        'El código TypeScript utiliza decoradores (@decorator) que requieren compilador TypeScript/bundler y no son soportados por el sandbox ligero del navegador.',
    }
  }

  // 3. Imports de paquetes externos de runtime (npm / node:) cuyos símbolos faltan en el sandbox
  const { packages, importedSymbols } = extractRuntimeExternalImports(implFiles)
  if (packages.length > 0) {
    const missingSym = importedSymbols.find((sym) =>
      new RegExp(`\\b${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b\\s+is\\s+not\\s+defined`, 'i').test(combinedError),
    )
    if (
      missingSym ||
      packages.some((p) => p.startsWith('node:')) ||
      /is not defined|cannot read properties of undefined|cannot find module|require is not defined/i.test(combinedError)
    ) {
      return {
        unviable: true,
        category: 'EXTERNAL_IMPORTS',
        reason: `El código TypeScript importa módulos/dependencias externas (${packages.slice(0, 4).join(', ')}) que requieren resolución de paquetes y bundler fuera del sandbox aislado del navegador.`,
      }
    }
  }

  // 4. Características de módulos ESM / bundler (import.meta, dynamic import, require, process)
  if (
    /cannot use 'import\.meta' outside a module|cannot use import statement outside a module|require is not defined|process is not defined|exports is not defined|__dirname is not defined/i.test(
      combinedError,
    )
  ) {
    return {
      unviable: true,
      category: 'ESM_OR_BUNDLER_RUNTIME',
      reason: `El componente requiere contexto de módulos ESM/Bundler o runtime Node (${params.sandboxError || 'módulos externos'}) no disponible en el sandbox del navegador.`,
    }
  }

  // 5. Restricciones de seguridad de `<iframe sandbox="allow-scripts">` con origen opaco ("null")
  if (
    /securityerror|failed to read the '(?:localstorage|sessionstorage|caches|cookie)'|access is denied for this document|indexeddb|serviceworker|origin 'null'/i.test(
      lowerErr,
    )
  ) {
    return {
      unviable: true,
      category: 'SANDBOX_OPAQUE_ORIGIN_API',
      reason: `El componente utiliza APIs del navegador restringidas en iframes con origen opaco sandbox="allow-scripts" (${params.sandboxError || 'SecurityError'}).`,
    }
  }

  // 6. Colisión de identificadores al concatenar múltiples módulos TypeScript (c1..c7) sin bundler ESM
  if (/identifier\s+['"][^'"]+['"]\s+has already been declared/i.test(combinedError)) {
    return {
      unviable: true,
      category: 'SCOPE_COLLISION',
      reason: `El proyecto modular TypeScript presenta ámbitos de módulo independientes que colisionan al evaluarse sin bundler en un único scope de sandbox (${params.sandboxError}).`,
    }
  }

  // 7. Errores de sintaxis residuales por construcciones TypeScript avanzadas tras el preprocesador ligero del navegador
  const hasTsFiles = implFiles.some((f) => /\.(ts|mts|cts)$/i.test(f.path))
  if (
    hasTsFiles &&
    /unexpected token\s+['"]?(?::|interface|type|enum|namespace|declare|abstract|readonly|public|private|protected|implements|as|satisfies|<|>)|unexpected reserved word|unexpected identifier/i.test(
      combinedError,
    )
  ) {
    return {
      unviable: true,
      category: 'TS_TRANSPILATION_LIMIT',
      reason: `El código emplea tipado/construcciones TypeScript que el preprocesador ligero del sandbox del navegador no puede transpilar directamente (${params.sandboxError}).`,
    }
  }

  return { unviable: false, reason: '' }
}

/**
 * Resuelve el comando CLI canónico para ejecutar la prueba unitaria o validación de tipos de un componente.
 */
export function resolveComponentUnitTestCommand(
  _compId: string,
  comp: ComponentNode,
  state: Partial<SDLCStateType>,
): string {
  const projectCtx = resolveComponentProjectContext(comp, {
    projects: state.projects || [],
    projectScaffold: state.projectScaffold ?? null,
  })
  const ownerProject = projectCtx.ownerProject
  const projectRootDir = projectCtx.projectRootDir
  const wrapIfScoped = (cmd: string): string =>
    projectRootDir
      ? wrapCommandInProjectDir(projectRootDir, cmd, ownerProject?.interpreter || 'bash')
      : cmd

  const pkgMgr = (
    ownerProject?.packageManager ||
    state.frameworkConfig?.packageManager ||
    state.projectScaffold?.packageManager ||
    'npx'
  ).toLowerCase()
  const execPrefix =
    pkgMgr === 'pnpm'
      ? 'pnpm exec'
      : pkgMgr === 'yarn'
        ? 'yarn'
        : pkgMgr === 'bun'
          ? 'bunx'
          : 'npx'

  const testFile = (comp.files || []).find((f) => isTestFilePath(f.path, projectCtx.testDir))
  const testFileArg = testFile ? toProjectRelativePath(testFile.path, projectRootDir) : ''

  const scaffoldTestCmd = (
    ownerProject?.testCmd ||
    state.projectScaffold?.lifecycle?.testCmd ||
    state.frameworkConfig?.testCommand ||
    ''
  ).trim()

  const runtime = (
    ownerProject?.runtime ||
    state.projectScaffold?.runtime ||
    state.frameworkConfig?.runtime ||
    ''
  ).toLowerCase()
  if (runtime === 'go' || comp.targetPath?.endsWith('.go')) {
    return wrapIfScoped(scaffoldTestCmd && scaffoldTestCmd !== 'test' ? scaffoldTestCmd : 'go test ./...')
  }
  if (runtime === 'csharp' || comp.targetPath?.endsWith('.cs')) {
    return wrapIfScoped(scaffoldTestCmd && scaffoldTestCmd !== 'test' ? scaffoldTestCmd : 'dotnet test')
  }
  if (runtime === 'python' || comp.targetPath?.endsWith('.py')) {
    return wrapIfScoped(
      testFileArg ? `pytest ${testFileArg}` : scaffoldTestCmd && scaffoldTestCmd !== 'test' ? scaffoldTestCmd : 'pytest',
    )
  }
  if (runtime === 'rust' || comp.targetPath?.endsWith('.rs')) {
    return wrapIfScoped(scaffoldTestCmd && scaffoldTestCmd !== 'test' ? scaffoldTestCmd : 'cargo test')
  }

  const unitRunner = (
    state.projectScaffold?.testing?.unitTestRunner ||
    state.frameworkConfig?.testRunner ||
    ''
  ).toLowerCase()
  const devDeps = {
    ...(state.projectScaffold?.dependencies?.devOrTest || {}),
    ...(state.declaredDevDependencies || {}),
  }
  const hasVitest =
    unitRunner.includes('vitest') ||
    scaffoldTestCmd.includes('vitest') ||
    'vitest' in devDeps ||
    Boolean(testFile?.content.includes("from 'vitest'") || testFile?.content.includes('from "vitest"'))
  const hasJest =
    unitRunner.includes('jest') || scaffoldTestCmd.includes('jest') || 'jest' in devDeps

  if (hasVitest) {
    return wrapIfScoped(testFileArg ? `${execPrefix} vitest run ${testFileArg}` : `${execPrefix} vitest run`)
  }
  if (hasJest) {
    return wrapIfScoped(testFileArg ? `${execPrefix} jest ${testFileArg}` : `${execPrefix} jest`)
  }

  if (scaffoldTestCmd && scaffoldTestCmd !== 'test') {
    return wrapIfScoped(scaffoldTestCmd)
  }

  return wrapIfScoped(`${execPrefix} tsc --noEmit`)
}

/**
 * Construye el mensaje Markdown claro de pausa HITL en Fase 3 solicitando conexión de Tether
 * o ejecución manual asistida con entrega de salida.
 */
export function buildAssistedUnitExecutionPromptMarkdown(params: {
  compId: string
  compName: string
  request: AssistedExecutionRequest
  verifiedCount: number
  totalCount: number
}): string {
  const { compId, compName, request, verifiedCount, totalCount } = params
  return (
    `### 🛠️ Fase 3: Asistencia Requerida en Verificación Unitaria — \`${compId}\`\n\n` +
    `La validación de prueba unitaria por el método por defecto en el **Sandbox del Navegador** **no es técnicamente viable** para el componente **${compName}** (\`${compId}\`), y se ha verificado con certeza que **Tether MCP no está activo** en este momento.\n\n` +
    `* **Componente en Verificación:** \`${compId}\` (${compName})\n` +
    `* **Progreso del Grafo Conservado:** **${verifiedCount} / ${totalCount}** componentes verificados (ningún avance previo se pierde).\n` +
    `* **Motivo de Inviabilidad en Sandbox:** ${request.reason}\n` +
    (request.sandboxError ? `* **Detalle Técnico del Sandbox:** \`${request.sandboxError.slice(0, 240)}\`\n` : '') +
    (request.shell ? `* **Intérprete / Shell Recomendado:** \`${request.shell}\`${request.workingDir ? ` (directorio: \`${request.workingDir}\`)` : ''}\n` : '') +
    (request.installCommand ? `* **1. Instalación Previa de Librerías Públicas:** \`${request.installCommand}\`\n` : '') +
    (request.buildCommand ? `* **${request.installCommand ? '2' : '1'}. Build / Compilación Obligatoria:** \`${request.buildCommand}\`\n` : '') +
    `* **${request.installCommand || request.buildCommand ? `${(request.installCommand ? 1 : 0) + (request.buildCommand ? 1 : 0) + 1}. Comando de Pruebas Unitarias` : 'Comando Solicitado'}:** \`${request.command}\`\n` +
    (request.expectedOutcome ? `* **Resultado Esperado:** ${request.expectedOutcome}\n` : '') +
    (request.userInstructions ? `\n#### 📋 Instrucciones de Ejecución\n${request.userInstructions}\n` : '') +
    `\n#### 🔀 Caminos Alternativos Disponibles\n` +
    `1. **Conectar Tether MCP (Método Alternativo Automático):** Activa y autoriza el daemon local de **Tether MCP** en Configuración y pulsa **Reanudar con Tether MCP** para que LocalLoop ejecute automáticamente las pruebas de \`${compId}\` y del resto de componentes del grafo.\n` +
    `2. **Ejecución Manual Asistida (Herramienta HITL):** Ejecuta manualmente el comando \`${request.command}\` en la terminal de tu workspace, confirma su ejecución y pega la salida obtenida en el panel inferior. LocalLoop procesará tu salida exactamente como una herramienta equivalente a Tether CLI (validándola con el auditor LLD y realimentando la corrección si hubiera errores).`
  )
}

/**
 * Serializa la respuesta del formulario HITL de Ejecución Manual Asistida en un mensaje estructurado legible en el chat.
 */
export function formatManualExecutionSubmissionPrompt(params: {
  command: string
  exitCode: number
  output: string
  componentId?: string
}): string {
  const cleanOut = params.output.trim() || '(Ejecución completada sin salida en consola)'
  return (
    `${MANUAL_EXECUTION_SUBMIT_MARKER}\n` +
    `**Confirmación de Ejecución Manual Asistida${params.componentId ? ` (\`${params.componentId}\`)` : ''}**\n` +
    `- Comando ejecutado: \`${params.command.trim()}\`\n` +
    `- Código de salida: \`${params.exitCode}\`\n` +
    `\`\`\`log\n${cleanOut}\n\`\`\``
  )
}

/**
 * Parsea la respuesta del usuario (tanto desde el widget estructurado HITL como desde texto libre en el chat)
 * convirtiéndola en `AssistedExecutionResponse` con la misma interfaz semántica que Tether CLI.
 */
export function parseAssistedExecutionUserResponse(
  rawPrompt: string,
  pendingRequest: AssistedExecutionRequest,
): AssistedExecutionResponse {
  const trimmed = (rawPrompt || '').trim()
  const now = new Date().toISOString()

  if (
    trimmed.includes(TETHER_CONNECTED_RETRY_MARKER) ||
    /^\s*(?:ya\s+(?:he\s+)?conectad[oa]\s+tether|tether\s+(?:conectado|activo|listo)|reanudar\s+con\s+tether|usar\s+tether)\b/i.test(
      trimmed,
    )
  ) {
    return {
      requestId: pendingRequest.requestId,
      mode: 'tether_connected',
      confirmed: true,
      command: pendingRequest.command,
      output: '',
      exitCode: 0,
      respondedAt: now,
    }
  }

  if (trimmed.includes(MANUAL_EXECUTION_SUBMIT_MARKER)) {
    const cmdMatch = trimmed.match(/-\s*Comando ejecutado:\s*`([^`]+)`/i)
    const codeMatch = trimmed.match(/-\s*Código de salida:\s*`(-?\d+)`/i)
    const fenceMatch = trimmed.match(/```(?:log|text|sh|bash|powershell)?\n([\s\S]*?)```/)
    const output = fenceMatch?.[1]?.trim() || trimmed
    const explicitExit = codeMatch?.[1] !== undefined ? Number(codeMatch[1]) : 0
    return {
      requestId: pendingRequest.requestId,
      mode: 'manual_output',
      confirmed: true,
      command: cmdMatch?.[1]?.trim() || pendingRequest.command,
      output,
      exitCode: Number.isFinite(explicitExit) ? explicitExit : 0,
      respondedAt: now,
    }
  }

  // Respuesta libre en el chat: extraer bloque cercado si existe o usar el mensaje completo como salida de terminal
  const fenceMatch = trimmed.match(/```(?:[a-zA-Z0-9_-]+)?\n([\s\S]*?)```/)
  const extractedOutput = fenceMatch?.[1]?.trim() || trimmed
  const explicitExitMatch = trimmed.match(/\b(?:exit\s*code|c[oó]digo\s+de\s+salida)\s*[:=]?\s*(-?\d+)/i)
  let inferredExitCode = explicitExitMatch?.[1] !== undefined ? Number(explicitExitMatch[1]) : 0
  if (inferredExitCode === 0 && detectStaticErrorSignals(extractedOutput, 0).hasErrors) {
    inferredExitCode = 1
  }

  return {
    requestId: pendingRequest.requestId,
    mode: 'manual_output',
    confirmed: true,
    command: pendingRequest.command,
    output: extractedOutput,
    exitCode: inferredExitCode,
    respondedAt: now,
  }
}
