// Integration bridge: the reorganization and spreadsheet readers have independent branches.
export const compareXlsxCells = null
export const movedPages = {}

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
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const ambiguous = group.length > 1 || other.length > 1
      const alternatives = { before: group.filter((d) => d !== x[i]).map((d) => d.path), after: other.filter((d) => d !== y[i]).map((d) => d.path) }
      candidates.push({ kind: 'renamed', before: [x[i].path], after: [y[i].path], similarity: 1, ambiguous,
        ambiguity: ambiguous ? { reason: 'identicalCopies', explanation: 'Other files have the same bytes.', alternatives } : null })
    }
  }
  return { candidates }
}
