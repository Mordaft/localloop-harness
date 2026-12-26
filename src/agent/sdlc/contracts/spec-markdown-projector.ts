import type {
  ComponentFixSpec,
  ComponentTechnicalSpec,
  DesignCoordinationReportJson,
  SpecFunctionBehavior,
} from './technical-spec-schema'

function formatBehaviorBullets(behavior: SpecFunctionBehavior | undefined, indent = '    '): string[] {
  if (!behavior) return []
  const lines: string[] = []
  if (behavior.purpose) {
    const feats = behavior.implementsFeatures?.length ? ` [${behavior.implementsFeatures.join(', ')}]` : ''
    lines.push(`${indent}- *Qué hace${feats}:* ${behavior.purpose}`)
  }
  if (behavior.usedDataEntities?.length) {
    lines.push(
      `${indent}- *Entidades usadas:* ${behavior.usedDataEntities.map((u) => `\`${u.entityName}\` (\`${u.role}\`, ${u.usage})`).join('; ')}`,
    )
  }
  if (behavior.behaviorSteps?.length) {
    lines.push(`${indent}- *Flujo:* ${behavior.behaviorSteps.join(' → ')}`)
  }
  if (behavior.validations?.length) {
    lines.push(`${indent}- *Validaciones:* ${behavior.validations.join('; ')}`)
  }
  if (behavior.failureModes?.length) {
    lines.push(
      `${indent}- *Errores:* ${behavior.failureModes.map((fm) => `${fm.condition} ⇒ \`${fm.mechanism}\` \`${fm.errorTypeOrCode}\``).join('; ')}`,
    )
  }
  if (behavior.sideEffects?.length) {
    lines.push(`${indent}- *Efectos secundarios:* ${behavior.sideEffects.join('; ')}`)
  }
  if (behavior.mappingRules?.length) {
    lines.push(`${indent}- *Reglas de mapeo:* ${behavior.mappingRules.join('; ')}`)
  }
  if (behavior.collaboratorCalls?.length) {
    lines.push(
      `${indent}- *Colaboradores:* ${behavior.collaboratorCalls.map((c) => `\`${c.target}\` (${c.when}${c.onFailure ? `; fallo: ${c.onFailure}` : ''})`).join('; ')}`,
    )
  }
  return lines
}

/**
 * Proyección determinista (0 LLM) de `<compId>.spec.json` a Markdown legible para el chat/UI y Fase 6.
 * La única fuente de verdad sigue siendo el fichero JSON en disco.
 */
export function renderComponentSpecToMarkdown(
  spec: ComponentTechnicalSpec,
  specFilePath: string,
): string {
  const depsText =
    spec.dependsOnComponents.length > 0
      ? spec.dependsOnComponents.map((d) => `\`${d}\``).join(', ')
      : 'Ninguna (Raíz)'

  const filesRows = spec.files
    .map((f) => {
      const exportsStr =
        f.exports.length > 0
          ? f.exports
              .map((e) => `\`${e.kind} ${e.name}\`${e.dataRole ? ` (${e.dataRole})` : ''}`)
              .join(', ')
          : '—'
      const importsStr =
        f.imports.length > 0
          ? f.imports
              .map((i) => `\`${i.from}\` (${i.symbols.map((s) => s.name).join(', ')})`)
              .join('; ')
          : '—'
      return `| \`${f.path}\` | \`${f.kind}\` / \`${f.layer}\` | ${exportsStr} | ${importsStr} | ${f.responsibility} |`
    })
    .join('\n')

  const contractsSection = spec.files
    .filter((f) => f.exports.length > 0 || (f.businessConstants && f.businessConstants.length > 0))
    .map((f) => {
      const lines: string[] = [`- **\`${f.path}\`**:`]
      if (f.businessConstants && f.businessConstants.length > 0) {
        lines.push(
          `  - *Constantes de negocio:* ${f.businessConstants.map((c) => `\`${c.name}\` = \`${c.valueOrRule}\` (${c.purpose})`).join('; ')}`,
        )
      }
      for (const e of f.exports) {
        const roleTag = e.dataRole ? ` [rol: \`${e.dataRole}\`]` : ''
        const descTag = e.description ? ` — ${e.description}` : ''
        lines.push(`  - \`${e.kind} ${e.name}\`${roleTag}: \`${e.signature}\`${descTag}`)
        if (e.storageContract) {
          lines.push(
            `    - *Persistencia:* store=\`${e.storageContract.storeKeyOrTable}\`, PK=\`${e.storageContract.primaryKey}\`${e.storageContract.uniqueKeys?.length ? `, unique=[${e.storageContract.uniqueKeys.join(', ')}]` : ''}, vacío=${e.storageContract.emptyStateBehavior}`,
          )
        }
        if (e.stateLifecycle) {
          lines.push(
            `    - *Ciclo de vida:* estados=[${e.stateLifecycle.states.join(', ')}] | transiciones: ${e.stateLifecycle.transitions.join('; ')}`,
          )
        }
        if (e.fields && e.fields.length > 0) {
          lines.push(
            `    - *Campos:* ${e.fields.map((fl) => `\`${fl.name}${fl.required === false ? '?' : ''}: ${fl.type}\`${fl.description ? ` (${fl.description}${fl.constraints ? `; ${fl.constraints}` : ''})` : ''}`).join('; ')}`,
          )
        }
        if (e.methods && e.methods.length > 0) {
          for (const m of e.methods) {
            const sig = `${m.async ? 'async ' : ''}${m.name}(${(m.params || []).map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ')}): ${m.returnType}`
            lines.push(`    - Método \`${sig}\`:`)
            lines.push(...formatBehaviorBullets(m, '      '))
          }
        }
        if (e.functionBehavior) {
          lines.push(...formatBehaviorBullets(e.functionBehavior, '    '))
        }
      }
      return lines.join('\n')
    })
    .join('\n')

  const uiSection =
    spec.uiComponents && spec.uiComponents.length > 0
      ? `\n\n#### 4. Catálogo de Componentes UI\n` +
        `| Componente | Fichero | ViewModel | Propósito | Estados | Eventos | Bindings / Selectores |\n` +
        `| :--- | :--- | :--- | :--- | :--- | :--- | :--- |\n` +
        spec.uiComponents
          .map(
            (ui) =>
              `| \`${ui.componentName}\` | \`${ui.filePath}\` | ${ui.viewModelType ? `\`${ui.viewModelType}\`` : '—'} | ${ui.purpose} | ${ui.states.join(', ') || '—'} | ${ui.events.map((e) => e.name).join(', ') || '—'} | ${[...(ui.dataBindings || []), ...(ui.testSelectors || [])].join('; ') || '—'} |`,
          )
          .join('\n')
      : ''

  return (
    `### 📐 Fase 2.1: Contrato Técnico Determinista (JSON v${spec.schemaVersion}) — \`${spec.componentId}\`\n\n` +
    `- **Proyecto:** \`${spec.projectId}\` (\`${spec.projectRootDir}\`)\n` +
    `- **Estándar Arquitectónico:** \`${spec.archStandard}\`\n` +
    `- **Enfoque:** ${spec.summary.approachName}\n` +
    `- **Dependencias Fin-Inicio:** ${depsText}\n` +
    `- **Contrato JSON en Disco:** \`${specFilePath}\`\n\n` +
    `#### 1. Propósito e Invariantes\n${spec.summary.purpose}\n` +
    (spec.summary.invariants.length > 0
      ? `\n${spec.summary.invariants.map((i) => `- ${i}`).join('\n')}\n`
      : '') +
    (spec.summary.sharedConventions && spec.summary.sharedConventions.length > 0
      ? `\n**Convenciones compartidas:**\n${spec.summary.sharedConventions.map((c) => `- **${c.name}:** ${c.rule}${c.canonicalValues && c.canonicalValues.length > 0 ? ` (\`${c.canonicalValues.join('`, `')}\`)` : ''}`).join('\n')}\n`
      : '') +
    `\n#### 2. Inventario Cerrado de Ficheros (${spec.files.length})\n` +
    `| Fichero | Tipo / Capa | Exports | Imports | Responsabilidad |\n` +
    `| :--- | :--- | :--- | :--- | :--- |\n` +
    `${filesRows}\n\n` +
    `#### 3. Contratos, Roles de Datos y Comportamiento de Métodos\n${contractsSection || '- Sin símbolos exportados.'}` +
    uiSection
  )
}

export function renderFixSpecToMarkdown(
  fixSpec: ComponentFixSpec,
  fixSpecFilePath: string,
): string {
  const patchesMd = fixSpec.filePatches
    .map(
      (p) =>
        `- **\`${p.filePath}\`**\n` +
        `  - Defectos: ${p.defects.join('; ')}\n` +
        `  - Cambios requeridos: ${p.changesRequired.join('; ')}`,
    )
    .join('\n')

  return (
    `### 🛠️ Fase 2.1: Contrato de Remediación (JSON) — \`${fixSpec.componentId}\` (Ciclo #${fixSpec.cycleNumber})\n\n` +
    `- **Contrato Base Preservado:** \`${fixSpec.baseSpecPath}\`\n` +
    `- **Contrato Fix en Disco:** \`${fixSpecFilePath}\`\n` +
    `- **Motivo:** ${fixSpec.reason}\n` +
    `- **Ficheros Objetivo:** ${fixSpec.targetFiles.map((f) => `\`${f}\``).join(', ')}\n\n` +
    `#### Parches Planificados\n${patchesMd}`
  )
}

export function renderCoordinationReportToMarkdown(
  report: DesignCoordinationReportJson,
  reportFilePath: string,
): string {
  const verdictBadge =
    report.verdict === 'APPROVED'
      ? '✅ **CONTRATOS JSON VERIFICADOS Y APROBADOS**'
      : '🛑 **PAUSA HITL REQUERIDA — VIOLACIONES DETERMINISTAS SIN RESOLVER**'

  const matrixSection =
    report.contractMatrix.length > 0
      ? `\n\n#### Matriz de Contratos Inter-Componentes (${report.contractMatrix.length})\n` +
        `| Consumidor | Proveedor | Símbolos | Estado |\n` +
        `| :--- | :--- | :--- | :--- |\n` +
        report.contractMatrix
          .map(
            (r) =>
              `| \`${r.consumerComponentId}\` (\`${r.consumerFilePath}\`) | \`${r.providerComponentId}\` (\`${r.providerFilePath}\`) | ${r.symbols.map((s) => `\`${s}\``).join(', ')} | ${r.status === 'VALID' ? '✅ VALID' : '❌ BROKEN'} |`,
          )
          .join('\n')
      : ''

  const issuesAfter = report.staticValidationAfter.issues
  const issuesSection =
    issuesAfter.length > 0
      ? `\n\n#### Hallazgos del Validador Determinista (${report.staticValidationAfter.errorCount} errores, ${report.staticValidationAfter.warningCount} avisos)\n` +
        `| ID | Severidad | Código | Componente | Fichero | Detalle |\n` +
        `| :--- | :--- | :--- | :--- | :--- | :--- |\n` +
        issuesAfter
          .map(
            (i) =>
              `| \`${i.id}\` | ${i.severity === 'ERROR' ? '❌ ERROR' : '⚠️ WARN'} | \`${i.code}\` | \`${i.componentId}\` | ${i.filePath ? `\`${i.filePath}\`` : '—'} | ${i.message} |`,
          )
          .join('\n')
      : ''

  return (
    `### 🧭 Fase 2.2: Acta Determinista de Coordinación de Contratos${report.isRemediation ? ` (Remediación Ciclo #${report.cycleNumber ?? 1})` : ''}\n\n` +
    `- **Componentes coordinados (${report.coordinatedComponentIds.length}):** ${report.coordinatedComponentIds.map((c) => `\`${c}\``).join(' → ')}\n` +
    `- **Veredicto:** ${verdictBadge}\n` +
    `- **Errores deterministas:** ${report.staticValidationBefore.errorCount} (antes) → ${report.staticValidationAfter.errorCount} (después)\n` +
    `- **Contratos actualizados:** ${report.updatedSpecPaths.length > 0 ? report.updatedSpecPaths.map((p) => `\`${p}\``).join(', ') : 'Ninguno'}\n` +
    `- **Acta JSON en disco:** \`${reportFilePath}\`` +
    matrixSection +
    issuesSection +
    (report.semanticNotes ? `\n\n#### Notas de Coordinación\n${report.semanticNotes}` : '')
  )
}
