export const COVERAGE_TARGET_PERCENT = 85
export const COVERAGE_HARD_FLOOR_PERCENT = 75

export interface FileCoverageEntry {
  filePath: string
  linesCovered: number
  linesTotal: number
  linePercent: number
}

export interface CoverageWaiverApproval {
  filePath: string
  approvedPercent: number
  justification: string
  approvedAt: string
}

export interface CoverageGateEvaluation {
  status: 'PASS' | 'REQUIRES_HITL_WAIVER' | 'HARD_FAIL' | 'NO_COVERAGE_DATA'
  targetPercent: number
  hardFloorPercent: number
  overallLinePercent: number
  files: FileCoverageEntry[]
  belowTargetFiles: FileCoverageEntry[]
  belowFloorFiles: FileCoverageEntry[]
  waiverEligible: boolean
  summary: string
}

function roundPercent(val: number): number {
  return Math.round(val * 100) / 100
}

function normPath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

/**
 * Parsea formato LCOV estándar (vitest/jest/c8/istanbul/cargo-llvm-cov/flutter/lcov).
 */
export function parseLcovCoverage(lcovText: string): FileCoverageEntry[] {
  const entries: FileCoverageEntry[] = []
  let currentFile = ''
  let lf = 0
  let lh = 0
  let daTotal = 0
  let daHit = 0

  const flush = () => {
    if (!currentFile) return
    const total = lf > 0 ? lf : daTotal
    const covered = lf > 0 ? lh : daHit
    const pct = total > 0 ? roundPercent((covered / total) * 100) : 100
    entries.push({
      filePath: normPath(currentFile),
      linesCovered: covered,
      linesTotal: total,
      linePercent: pct,
    })
    currentFile = ''
    lf = 0
    lh = 0
    daTotal = 0
    daHit = 0
  }

  for (const rawLine of (lcovText || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith('SF:')) {
      flush()
      currentFile = line.slice(3).trim()
    } else if (line.startsWith('LF:')) {
      lf = Number.parseInt(line.slice(3), 10) || 0
    } else if (line.startsWith('LH:')) {
      lh = Number.parseInt(line.slice(3), 10) || 0
    } else if (line.startsWith('DA:')) {
      const parts = line.slice(3).split(',')
      if (parts.length >= 2) {
        daTotal++
        if ((Number.parseInt(parts[1], 10) || 0) > 0) daHit++
      }
    } else if (line === 'end_of_record') {
      flush()
    }
  }
  flush()
  return entries
}

/**
 * Parsea `coverage-summary.json` de Istanbul / Vitest / Jest.
 */
export function parseCoverageSummaryJson(jsonText: string): FileCoverageEntry[] {
  try {
    const parsed = JSON.parse(jsonText) as Record<string, any>
    if (!parsed || typeof parsed !== 'object') return []
    const entries: FileCoverageEntry[] = []
    for (const [key, val] of Object.entries(parsed)) {
      if (key === 'total' || !val || typeof val !== 'object') continue
      const lines = val.lines
      if (!lines || typeof lines !== 'object') continue
      const total = Number(lines.total ?? 0)
      const covered = Number(lines.covered ?? 0)
      const pct =
        typeof lines.pct === 'number'
          ? roundPercent(lines.pct)
          : total > 0
            ? roundPercent((covered / total) * 100)
            : 100
      entries.push({
        filePath: normPath(key),
        linesCovered: covered,
        linesTotal: total,
        linePercent: pct,
      })
    }
    return entries
  } catch {
    return []
  }
}

/**
 * Parsea tablas de texto de cobertura (Vitest/Jest v8/istanbul, pytest-cov, go tool cover -func).
 */
export function parseTextTableCoverage(rawOutput: string): FileCoverageEntry[] {
  const entriesByPath = new Map<string, FileCoverageEntry>()
  const lines = (rawOutput || '').split(/\r?\n/)

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue

    // 1. Vitest / Jest table: "src/domain/order.ts | 92.3 | 85.0 | 100 | 91.5 |"
    const vitestMatch = line.match(
      /^([a-zA-Z0-9_.\-/\\]+\.[a-zA-Z0-9]{1,8})\s*\|\s*(\d+(?:\.\d+)?)\s*\|\s*(\d+(?:\.\d+)?)\s*\|\s*(\d+(?:\.\d+)?)\s*\|\s*(\d+(?:\.\d+)?)/,
    )
    if (vitestMatch) {
      const fp = normPath(vitestMatch[1])
      const linePct = roundPercent(Number.parseFloat(vitestMatch[5]))
      entriesByPath.set(fp, {
        filePath: fp,
        linesCovered: Math.round(linePct),
        linesTotal: 100,
        linePercent: linePct,
      })
      continue
    }

    // 2. pytest-cov: "src/app/service.py    45    4    91%"
    const pytestMatch = line.match(
      /^([a-zA-Z0-9_.\-/\\]+\.py)\s+(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)%/,
    )
    if (pytestMatch) {
      const fp = normPath(pytestMatch[1])
      const total = Number.parseInt(pytestMatch[2], 10)
      const missed = Number.parseInt(pytestMatch[3], 10)
      const covered = Math.max(0, total - missed)
      const pct = roundPercent(Number.parseFloat(pytestMatch[4]))
      entriesByPath.set(fp, {
        filePath: fp,
        linesCovered: covered,
        linesTotal: total,
        linePercent: pct,
      })
      continue
    }

    // 3. go tool cover -func: "github.com/org/pkg/service.go:42:  Handle  88.9%"
    const goMatch = line.match(
      /^([a-zA-Z0-9_.\-/\\]+\.go):\d+:\s+\S+\s+(\d+(?:\.\d+)?)%/,
    )
    if (goMatch) {
      const fp = normPath(goMatch[1])
      const pct = Number.parseFloat(goMatch[2])
      const prev = entriesByPath.get(fp)
      if (!prev) {
        entriesByPath.set(fp, {
          filePath: fp,
          linesCovered: Math.round(pct),
          linesTotal: 100,
          linePercent: roundPercent(pct),
        })
      } else {
        const nextTotal = prev.linesTotal + 100
        const nextCov = prev.linesCovered + Math.round(pct)
        entriesByPath.set(fp, {
          filePath: fp,
          linesCovered: nextCov,
          linesTotal: nextTotal,
          linePercent: roundPercent((nextCov / nextTotal) * 100),
        })
      }
    }
  }

  return Array.from(entriesByPath.values())
}

/**
 * Autodetecta el formato de salida de cobertura (JSON summary, LCOV o tabla CLI) y extrae cobertura por fichero.
 */
export function parseCoverageOutput(rawOutput: string): FileCoverageEntry[] {
  const trimmed = (rawOutput || '').trim()
  if (!trimmed) return []
  if (trimmed.startsWith('{') && trimmed.includes('"lines"')) {
    const jsonEntries = parseCoverageSummaryJson(trimmed)
    if (jsonEntries.length > 0) return jsonEntries
  }
  if (trimmed.includes('SF:') && (trimmed.includes('LF:') || trimmed.includes('DA:'))) {
    const lcovEntries = parseLcovCoverage(trimmed)
    if (lcovEntries.length > 0) return lcovEntries
  }
  return parseTextTableCoverage(trimmed)
}

/**
 * Evalúa el Guardrail de calidad de cobertura de líneas por fichero:
 * - Objetivo estándar: > 85% por cada fichero.
 * - Zona de dispensa HITL (casos complejos justificados): >= 75% y <= 85%.
 * - Suelo duro infranqueable: < 75% => HARD_FAIL sin posibilidad de dispensa.
 */
export function evaluatePerFileCoverage(
  files: FileCoverageEntry[],
  options?: {
    targetPercent?: number
    hardFloorPercent?: number
    approvedWaivers?: Record<string, CoverageWaiverApproval>
  },
): CoverageGateEvaluation {
  const targetPercent = options?.targetPercent ?? COVERAGE_TARGET_PERCENT
  const hardFloorPercent = options?.hardFloorPercent ?? COVERAGE_HARD_FLOOR_PERCENT
  const approvedWaivers = options?.approvedWaivers || {}

  if (!files || files.length === 0) {
    return {
      status: 'NO_COVERAGE_DATA',
      targetPercent,
      hardFloorPercent,
      overallLinePercent: 0,
      files: [],
      belowTargetFiles: [],
      belowFloorFiles: [],
      waiverEligible: false,
      summary:
        'No se detectaron métricas de cobertura por fichero. El guardrail de calidad exige ejecutar pruebas con cobertura (>85% por fichero).',
    }
  }

  const totalLines = files.reduce((acc, f) => acc + Math.max(0, f.linesTotal), 0)
  const coveredLines = files.reduce((acc, f) => acc + Math.max(0, f.linesCovered), 0)
  const overallLinePercent =
    totalLines > 0
      ? roundPercent((coveredLines / totalLines) * 100)
      : roundPercent(files.reduce((acc, f) => acc + f.linePercent, 0) / files.length)

  const belowFloorFiles: FileCoverageEntry[] = []
  const belowTargetFiles: FileCoverageEntry[] = []

  for (const f of files) {
    if (f.linePercent < hardFloorPercent) {
      belowFloorFiles.push(f)
    } else if (f.linePercent <= targetPercent) {
      const waiver = approvedWaivers[f.filePath]
      const waived =
        Boolean(waiver) &&
        waiver.approvedPercent >= hardFloorPercent &&
        f.linePercent >= waiver.approvedPercent
      if (!waived) {
        belowTargetFiles.push(f)
      }
    }
  }

  if (belowFloorFiles.length > 0) {
    return {
      status: 'HARD_FAIL',
      targetPercent,
      hardFloorPercent,
      overallLinePercent,
      files,
      belowTargetFiles,
      belowFloorFiles,
      waiverEligible: false,
      summary:
        `HARD FAIL de cobertura (< ${hardFloorPercent}% suelo mínimo): ` +
        belowFloorFiles.map((f) => `${f.filePath} (${f.linePercent}%)`).join(', ') +
        '. No es dispensable por HITL; se deben añadir pruebas automatizadas.',
    }
  }

  if (belowTargetFiles.length > 0) {
    return {
      status: 'REQUIRES_HITL_WAIVER',
      targetPercent,
      hardFloorPercent,
      overallLinePercent,
      files,
      belowTargetFiles,
      belowFloorFiles: [],
      waiverEligible: true,
      summary:
        `Cobertura por debajo del objetivo (>${targetPercent}%) pero sobre el suelo mínimo (${hardFloorPercent}%): ` +
        belowTargetFiles.map((f) => `${f.filePath} (${f.linePercent}%)`).join(', ') +
        '. Requiere justificación de complejidad y aprobación en ciclo HITL o añadir más pruebas.',
    }
  }

  return {
    status: 'PASS',
    targetPercent,
    hardFloorPercent,
    overallLinePercent,
    files,
    belowTargetFiles: [],
    belowFloorFiles: [],
    waiverEligible: false,
    summary: `Guardrail de cobertura superado: ${files.length} fichero(s) verificados con cobertura global del ${overallLinePercent}% (todos >${targetPercent}% o con dispensa HITL >=${hardFloorPercent}%).`,
  }
}
