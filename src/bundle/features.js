import { compareCodeUnits } from '../validation.js'

// Integration bridge: the reorganization and spreadsheet readers have independent branches.
export const compareXlsxCells = null
export const movedPages = {}

const MAX_ALTERNATIVES = 20

export function proposeBundleReorganization(before, after) {
  const candidates = []
  const left = Map.groupBy(before.documents, (d) => d.content)
  const right = Map.groupBy(after.documents, (d) => d.content)
  const paths = (side) => new Set(side.documents.map((d) => d.path))
  const a = paths(before)
  const b = paths(after)
  for (const [key, group] of left) {
    const other = right.get(key) ?? []
    const x = group.filter((d) => !b.has(d.path))
    const y = other.filter((d) => !a.has(d.path))
    if (x.length === 0 || y.length === 0) continue
    const ambiguous = group.length > 1 || other.length > 1
    const beforeSample = ambiguous ? group.map((d) => d.path).sort(compareCodeUnits).slice(0, MAX_ALTERNATIVES + 1) : []
    const afterSample = ambiguous ? other.map((d) => d.path).sort(compareCodeUnits).slice(0, MAX_ALTERNATIVES + 1) : []
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const alternatives = ambiguous ? {
        before: beforeSample.filter((p) => p !== x[i].path).slice(0, MAX_ALTERNATIVES),
        after: afterSample.filter((p) => p !== y[i].path).slice(0, MAX_ALTERNATIVES),
      } : null
      candidates.push({ kind: 'renamed', before: [x[i].path], after: [y[i].path], similarity: 1, ambiguous,
        ambiguity: ambiguous ? { reason: 'identicalCopies', explanation: 'Other files have the same bytes.', alternatives } : null })
    }
  }
  return { candidates }
}
