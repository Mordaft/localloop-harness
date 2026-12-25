/**
 * Marcadores y formateadores puros de interacciones Human-in-the-Loop (HITL) compartidos
 * entre la interfaz de usuario (`workspace.ts`) y los nodos del grafo SDLC.
 * Sin dependencias de runtime hacia LangGraph, MCP ni el motor de ejecución SDLC.
 */

export const PHASE1_DIRECT_APPROVAL_MARKER = '[LOCALLOOP_PHASE1_APPROVE]'
export const TETHER_CONNECTED_RETRY_MARKER = '[LOCALLOOP_TETHER_CONNECTED_RETRY]'
export const MANUAL_EXECUTION_SUBMIT_MARKER = '[LOCALLOOP_ASSISTED_EXECUTION_RESULT]'
export const PHASE2_HITL_ACCEPT_DEBT_MARKER = '[FASE2_GATEKEEPER_ACEPTAR_DEUDA]'
export const PHASE2_HITL_INSTRUCTIONS_MARKER = '[FASE2_GATEKEEPER_INSTRUCCIONES]'
export const PHASE2_HITL_REVALIDATE_MARKER = '[FASE2_GATEKEEPER_REVALIDAR]'

/**
 * Formatea la respuesta del usuario en el HITL de Fase 2.2 (Gatekeeper) en un mensaje estructurado
 * que `session-runner.ts` puede parsear de forma determinista.
 */
export function formatPhase2GatekeeperHitlSubmission(params: {
  decision: 'accept_with_debt' | 'provide_instructions' | 'revalidate'
  componentId: string
  origin?: 'phase2_1_design' | 'phase2_2_coordination'
  instructionsByConflict?: Array<{ conflictId: string; point: string; instruction: string }>
  generalNotes?: string
}): string {
  if (params.decision === 'revalidate') {
    const notes = params.generalNotes?.trim()
    const decisionLine =
      params.origin === 'phase2_1_design'
        ? 'Decisión: Reintentar el diseño técnico de Fase 2.1 para generar/validar el contrato JSON del componente.'
        : 'Decisión: Re-ejecutar la validación determinista de Fase 2.2 sobre los contratos actuales en disco.'
    return [
      `${PHASE2_HITL_REVALIDATE_MARKER} Componente: \`${params.componentId}\``,
      decisionLine,
      ...(notes ? [`Notas adicionales: ${notes}`] : []),
    ].join('\n')
  }

  if (params.decision === 'accept_with_debt') {
    const notes = params.generalNotes?.trim()
    return [
      `${PHASE2_HITL_ACCEPT_DEBT_MARKER} Componente: \`${params.componentId}\``,
      'Decisión: Aceptar el diseño anotando los puntos pendientes como deuda técnica formal.',
      ...(notes ? [`Notas adicionales: ${notes}`] : []),
    ].join('\n')
  }

  const lines = [
    `${PHASE2_HITL_INSTRUCTIONS_MARKER} Componente: \`${params.componentId}\``,
    'Decisión: Aplicar instrucciones humanas por punto conflictivo y actualizar el diseño en Fase 2.1.',
  ]
  for (const item of params.instructionsByConflict || []) {
    const instr = item.instruction.trim()
    if (!instr) continue
    lines.push(`- [${item.conflictId}] (${item.point}): ${instr}`)
  }
  if (params.generalNotes?.trim()) {
    lines.push(`Notas adicionales: ${params.generalNotes.trim()}`)
  }
  return lines.join('\n')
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
