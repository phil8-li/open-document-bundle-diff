// Frozen, independent BD-21 spreadsheet oracle generator for open-document-bundle-diff.
// Produces:
//   1. A deterministic 1,000,000-cell multi-sheet XLSX pair with row inserts, row deletes,
//      duplicate rows, deliberately reordered sharedStrings.xml, formulas (unchanged, shifted,
//      formula-only, cached-value-only, formula+value), and 80 exact injected cell edits.
//   2. 12 compact fast unit-test oracle cases (100-5,000 cells) covering tricky edge cases.
//
// All content is synthetic and redistributable under the repository MIT license.
import assert from 'node:assert/strict'
import {
  VOCAB,
  buildXlsxBuffer,
  colToLetter,
  createRng,
  escapeXml,
  makeRawZip,
  rels,
  sha256,
} from './oracle-helpers.js'

export const XLSX_ORACLE_SEED = 20261230

const S_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const TYPES_XML = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'

const nCell = (v) => ({ t: 'n', v })
const sCell = (v) => ({ t: 's', v })
const iCell = (v) => ({ t: 'inlineStr', v })
const bCell = (v) => ({ t: 'b', v })
const eCell = (v) => ({ t: 'e', v })
const fCell = (f, v, vt) => ({ t: 'f', f, v, ...(vt ? { vt } : {}) })

function buildStringPool() {
  const pool = []
  const seen = new Set()
  const push = (s) => {
    if (!seen.has(s)) {
      seen.add(s)
      pool.push(s)
    }
  }
  for (const h of [
    'record_id', 'code', 'primary', 'secondary', 'category', 'metric_a', 'metric_b',
    'metric_c', 'flag', 'summary', 'extra_1', 'extra_2', 'extra_3', 'extra_4',
    'extra_5', 'extra_6', 'extra_7', 'extra_8', 'extra_9', 'extra_10',
  ]) push(h)
  for (const s of VOCAB.stations) push(s)
  for (const c of VOCAB.conditions) push(c)
  for (const w of VOCAB.windDirs) push(w)
  for (const b of VOCAB.books) push(b)
  for (const p of VOCAB.plants) push(p)
  for (const pl of VOCAB.places) push(pl)
  // Fill to ~2,400 distinct synthetic strings for realistic sharedStrings.xml cardinality.
  for (let i = 0; i < 600; i += 1) {
    push(`${VOCAB.stations[i % VOCAB.stations.length]} #${100 + i}`)
    push(`${VOCAB.books[i % VOCAB.books.length]} Vol.${1 + (i % 9)}`)
    push(`${VOCAB.plants[i % VOCAB.plants.length]}-lot-${String(i).padStart(3, '0')}`)
    push(`${VOCAB.places[i % VOCAB.places.length]}-route-${String(i).padStart(3, '0')}`)
  }
  return pool
}

/**
 * Plan non-overlapping sorted 1-based row insertions, deletions, and duplicate blocks for a sheet.
 * `insertions`: array of `{ beforeRow, count }` (insert `count` rows immediately before `beforeRow`).
 * `deletions`: sorted array of 1-based `beforeRow` numbers to delete.
 */
function planSheetMutations(rows, spec) {
  const clamp = (frac, minRow, maxRow) => Math.max(minRow, Math.min(maxRow, Math.round(rows * frac)))
  const used = new Set([1, 2]) // Row 1 = header, Row 2 = anchor for $F$2
  const pickFree = (target) => {
    let r = Math.max(3, Math.min(rows - 2, target))
    while (used.has(r) || used.has(r - 1) || used.has(r + 1)) {
      r += 1
      if (r >= rows - 1) r = 3
    }
    return r
  }

  const insertions = []
  for (const [frac, count] of spec.insertFracs) {
    const at = pickFree(clamp(frac, 4, rows - 4))
    insertions.push({ beforeRow: at, count })
    // Reserve the surrounding window so edits at at-1 / at stay unambiguous.
    for (let k = -2; k <= 2; k += 1) used.add(at + k)
  }
  insertions.sort((a, b) => a.beforeRow - b.beforeRow)

  const deletions = []
  for (const [frac, count] of spec.deleteFracs) {
    const start = pickFree(clamp(frac, 6, rows - 6 - count))
    for (let k = 0; k < count; k += 1) {
      deletions.push(start + k)
      used.add(start + k)
    }
    used.add(start - 1)
    used.add(start + count)
  }
  deletions.sort((a, b) => a - b)

  // Duplicate blocks: blocks of 3 identical consecutive rows spaced cleanly away from edits/inserts/deletes.
  const dupRows = new Set()
  const dupGroups = []
  const step = Math.max(40, Math.floor(rows / 60))
  for (let start = 30; start + 4 < rows; start += step) {
    let conflict = false
    for (let k = -1; k <= 3; k += 1) {
      if (used.has(start + k)) { conflict = true; break }
    }
    if (conflict) continue
    const groupId = dupGroups.length % 12
    for (let k = 0; k < 3; k += 1) {
      dupRows.add(start + k)
      used.add(start + k)
    }
    dupGroups.push({ groupId, rows: [start, start + 1, start + 2] })
  }

  // Reserve a few rows for row-shifted formulas where the net row shift is strictly non-zero.
  const firstIns = insertions[0]?.beforeRow ?? 4
  const { map: previewMap } = computeRowMapping(rows, insertions, deletions)
  const shiftedFormulaRows = []
  for (let i = 0; i < 5; i += 1) {
    const target = clamp(0.15 + i * 0.12, firstIns + 4, rows - 10)
    let r = pickFree(target)
    let tries = 0
    while (previewMap[r] === r && tries < rows) {
      r = r + 1 >= rows - 2 ? firstIns + 4 : r + 1
      tries += 1
      if (used.has(r) || used.has(r - 1) || used.has(r + 1)) continue
      if (previewMap[r] > 0 && previewMap[r] !== r) break
    }
    if (previewMap[r] > 0 && previewMap[r] !== r && !used.has(r)) {
      shiftedFormulaRows.push(r)
      used.add(r)
    }
  }

  return { insertions, deletions, dupRows, dupGroups, shiftedFormulaRows, used }
}

/** Compute `beforeRow -> afterRow` map (1-based) and exact `insertedAfterRows` list. */
function computeRowMapping(beforeRows, insertions, deletions) {
  const insByBefore = new Map()
  for (const ins of insertions) insByBefore.set(ins.beforeRow, ins.count)
  const delSet = new Set(deletions)
  const map = new Int32Array(beforeRows + 1)
  const insertedAfterRows = []
  let afterR = 1
  for (let r = 1; r <= beforeRows; r += 1) {
    const insCount = insByBefore.get(r) ?? 0
    for (let k = 0; k < insCount; k += 1) {
      insertedAfterRows.push({ beforeAnchorRow: r, afterRow: afterR, offsetInBlock: k })
      afterR += 1
    }
    if (delSet.has(r)) {
      map[r] = -1
    } else {
      map[r] = afterR
      afterR += 1
    }
  }
  return { map, afterRows: afterR - 1, insertedAfterRows }
}

/**
 * Render one deterministic data row of a sheet as typed cell specs (0-based col array).
 * Col layout (10+ cols):
 *   0: unique record_id (shared string)
 *   1: station/category label (shared string)
 *   2: secondary tag (shared string)
 *   3: numeric integer
 *   4: numeric decimal
 *   5: numeric baseline (F2 is anchored for absolute formula)
 *   6: inline string note
 *   7: boolean
 *   8: error or numeric
 *   9: formula (for rows % 10 === 7) or numeric sum
 *   10..cols-1: deterministic numeric readings
 */
function buildRowCells(sheetIdx, rowNum, cols, pool, dupGroupId) {
  const key = dupGroupId !== null ? 900000 + sheetIdx * 100 + dupGroupId : sheetIdx * 100000 + rowNum
  const poolLen = pool.length - 20
  const pickStr = (offset) => pool[20 + Math.abs((key * 2654435761 + offset * 40503) % poolLen)]
  const cells = new Array(cols)
  cells[0] = dupGroupId !== null ? iCell(`DUP-S${sheetIdx + 1}-G${String(dupGroupId).padStart(2, '0')}`) : iCell(`S${sheetIdx + 1}-${String(rowNum).padStart(6, '0')}`)
  cells[1] = sCell(pickStr(1))
  cells[2] = sCell(pickStr(2))
  const a = 10 + (key % 400)
  const b = Number((1.5 + ((key * 7) % 190) / 10).toFixed(1))
  const c = 5 + ((key * 13) % 95)
  cells[3] = nCell(a)
  cells[4] = nCell(b)
  cells[5] = nCell(c)
  cells[6] = iCell(dupGroupId !== null ? `dup-note-${dupGroupId}` : `note-${sheetIdx + 1}-${rowNum % 50}`)
  cells[7] = bCell(key % 2 === 0)
  cells[8] = key % 97 === 0 ? eCell('#DIV/0!') : nCell((key * 3) % 1000)
  if (dupGroupId === null && rowNum > 2 && rowNum % 10 === 7) {
    // Absolute/constant formula so its expression stays identical across row shifts.
    const f2 = 5 + (((sheetIdx * 100000 + 2) * 13) % 95)
    cells[9] = fCell(`ABS(-${c})+$F$2`, c + f2)
  } else {
    cells[9] = nCell(Math.round(a + c))
  }
  for (let col = 10; col < cols; col += 1) {
    cells[col] = nCell(((key + col * 19) * 11) % 5000)
  }
  return cells
}

function buildHeaderCells(cols, pool) {
  return Array.from({ length: cols }, (_, c) => sCell(pool[c]))
}

function serializeCellFast(colLetter, rowNum, cell, sharedIndex) {
  switch (cell.t) {
    case 'n': return `<c r="${colLetter}${rowNum}"><v>${cell.v}</v></c>`
    case 's': return `<c r="${colLetter}${rowNum}" t="s"><v>${sharedIndex.get(cell.v)}</v></c>`
    case 'inlineStr': return `<c r="${colLetter}${rowNum}" t="inlineStr"><is><t>${escapeXml(cell.v)}</t></is></c>`
    case 'b': return `<c r="${colLetter}${rowNum}" t="b"><v>${cell.v ? 1 : 0}</v></c>`
    case 'e': return `<c r="${colLetter}${rowNum}" t="e"><v>${cell.v}</v></c>`
    case 'f': return `<c r="${colLetter}${rowNum}"><f>${escapeXml(cell.f)}</f><v>${cell.v}</v></c>`
    default: throw new Error(`unknown cell type ${cell.t}`)
  }
}

function describeCell(cell) {
  if (cell.t === 'f') return { type: 'formula', formula: cell.f, value: cell.v }
  if (cell.t === 's' || cell.t === 'inlineStr') return { type: cell.t === 's' ? 'string' : 'inlineString', value: cell.v }
  if (cell.t === 'b') return { type: 'boolean', value: Boolean(cell.v) }
  if (cell.t === 'e') return { type: 'error', value: cell.v }
  return { type: 'number', value: cell.v }
}

/**
 * Build the frozen 1,000,000-cell (or scaled) deterministic XLSX pair and ground-truth oracle.
 */
export function buildMillionCellOracle({
  seed = XLSX_ORACLE_SEED,
  totalCells = 1_000_000,
  deflateLevel = 1,
  includeBuffers = true,
} = {}) {
  const rng = createRng(seed)
  const scale = totalCells / 1_000_000
  const sheetSpecs = [
    {
      id: 1, name: 'WeatherLogs', cols: 20, baseRows: 20_000,
      insertFracs: [[0.0003, 1], [0.4, 2], [0.997, 1]], // +4 rows
      deleteFracs: [[0.001, 1], [0.402, 1], [0.6, 1], [0.9985, 1]], // -4 rows (net 0)
    },
    {
      id: 2, name: 'LibraryCatalog', cols: 10, baseRows: 20_000,
      insertFracs: [[0.0004, 2], [0.5, 3], [0.995, 1]], // +6 rows
      deleteFracs: [[0.003, 1], [0.75, 1]], // -2 rows (net +4)
    },
    {
      id: 3, name: 'GardenInventory', cols: 10, baseRows: 20_000,
      insertFracs: [[0.0005, 1], [0.7, 1]], // +2 rows
      deleteFracs: [[0.0015, 2], [0.45, 2], [0.9, 1], [0.998, 1]], // -6 rows (net -4)
    },
    {
      id: 4, name: 'TravelRoutes', cols: 10, baseRows: 20_000,
      insertFracs: [[0.0002, 1], [0.3, 2], [0.996, 1]], // +4 rows
      deleteFracs: [[0.001, 1], [0.302, 1], [0.65, 1], [0.999, 1]], // -4 rows (net 0)
    },
  ]

  const beforePool = buildStringPool()
  const newStrings = []
  for (let i = 0; i < 64; i += 1) {
    newStrings.push(`oracle-updated-label-${String(i).padStart(3, '0')}`)
  }
  const afterPool = rng.shuffle([...beforePool, ...newStrings])
  const beforeSharedIdx = new Map(beforePool.map((s, i) => [s, i]))
  const afterSharedIdx = new Map(afterPool.map((s, i) => [s, i]))

  const sheetPlans = sheetSpecs.map((spec, sheetIdx) => {
    const rows = Math.max(80, Math.round(spec.baseRows * scale))
    const plan = planSheetMutations(rows, spec)
    const mapping = computeRowMapping(rows, plan.insertions, plan.deletions)
    const delSet = new Set(plan.deletions)
    const dupGroupByRow = new Map()
    for (const g of plan.dupGroups) {
      for (const r of g.rows) dupGroupByRow.set(r, g.groupId)
    }

    // Pick 20 exact injected cell edits per sheet (80 total), including edits adjacent to insertions.
    const editRows = new Set()
    const pickEditRow = (preferred) => {
      let r = preferred
      while (
        r <= 2 || r >= rows || delSet.has(r) || plan.dupRows.has(r) ||
        plan.shiftedFormulaRows.includes(r) || editRows.has(r)
      ) {
        r += 1
        if (r >= rows) r = 3
      }
      editRows.add(r)
      return r
    }

    const firstInsRow = plan.insertions[0].beforeRow
    const midInsRow = plan.insertions[Math.min(1, plan.insertions.length - 1)].beforeRow
    const editSpecs = [
      // 5 numeric edits (2 immediately adjacent to first insertion, 1 after mid insertion)
      { kind: 'numeric', col: 3, row: pickEditRow(firstInsRow - 1), adjacentToInsert: true },
      { kind: 'numeric', col: 4, row: pickEditRow(firstInsRow), adjacentToInsert: true },
      { kind: 'numeric', col: 3, row: pickEditRow(midInsRow), adjacentToInsert: true },
      { kind: 'numeric', col: 5, row: pickEditRow(Math.round(rows * 0.22)) },
      { kind: 'numeric', col: spec.cols > 10 ? spec.cols - 1 : 3, row: pickEditRow(Math.round(rows * 0.88)) },
      // 4 shared-string edits (2 existing, 2 brand-new)
      { kind: 'shared-existing', col: 1, row: pickEditRow(Math.round(rows * 0.12)) },
      { kind: 'shared-existing', col: 2, row: pickEditRow(Math.round(rows * 0.34)) },
      { kind: 'shared-new', col: 1, row: pickEditRow(Math.round(rows * 0.56)), newIdx: sheetIdx * 4 + 0 },
      { kind: 'shared-new', col: 2, row: pickEditRow(Math.round(rows * 0.78)), newIdx: sheetIdx * 4 + 1 },
      // 3 formula + cached value edits
      { kind: 'formula-and-value', col: 9, row: pickEditRow(Math.round(rows * 0.18)) },
      { kind: 'formula-and-value', col: 9, row: pickEditRow(Math.round(rows * 0.48)) },
      { kind: 'formula-and-value', col: 9, row: pickEditRow(Math.round(rows * 0.82)) },
      // 2 formula-only edits (same cached value)
      { kind: 'formula-only', col: 9, row: pickEditRow(Math.round(rows * 0.28)) },
      { kind: 'formula-only', col: 9, row: pickEditRow(Math.round(rows * 0.68)) },
      // 2 cached-value-only edits (same formula)
      { kind: 'cached-value-only', col: 9, row: pickEditRow(Math.round(rows * 0.38)) },
      { kind: 'cached-value-only', col: 9, row: pickEditRow(Math.round(rows * 0.72)) },
      // 2 inline-string edits
      { kind: 'inline-string', col: 6, row: pickEditRow(Math.round(rows * 0.09)) },
      { kind: 'inline-string', col: 6, row: pickEditRow(Math.round(rows * 0.91)) },
      // 1 boolean flip
      { kind: 'boolean', col: 7, row: pickEditRow(Math.round(rows * 0.52)) },
      // 1 error value change
      { kind: 'error', col: 8, row: pickEditRow(Math.round(rows * 0.62)) },
    ]
    const editByRow = new Map(editSpecs.map((e) => [e.row, e]))
    return { spec, sheetIdx, rows, plan, mapping, delSet, dupGroupByRow, editSpecs, editByRow }
  })

  const groundTruth = {
    seed,
    requestedCells: totalCells,
    beforeTotalCells: 0,
    afterTotalCells: 0,
    sharedStringsBeforeCount: beforePool.length,
    sharedStringsAfterCount: afterPool.length,
    sharedStringsReordered: true,
    sheets: [],
    cellEdits: [],
    shiftedFormulas: [],
    insertedRowsCount: 0,
    deletedRowsCount: 0,
    unchangedCellCount: 0,
  }

  const beforeSheetBuffers = []
  const afterSheetBuffers = []

  for (const sp of sheetPlans) {
    const { spec, sheetIdx, rows, plan, mapping, delSet, dupGroupByRow, editByRow } = sp
    const colLetters = Array.from({ length: spec.cols }, (_, c) => colToLetter(c))
    const insByBefore = new Map(plan.insertions.map((i) => [i.beforeRow, i.count]))
    const shiftedSet = new Set(plan.shiftedFormulaRows)

    const beforeChunks = [Buffer.from(`<worksheet xmlns="${S_NS}"><sheetData>`)]
    const afterChunks = [Buffer.from(`<worksheet xmlns="${S_NS}"><sheetData>`)]
    let bBuf = []
    let aBuf = []
    const flushBefore = () => {
      if (bBuf.length > 0) {
        beforeChunks.push(Buffer.from(bBuf.join('')))
        bBuf = []
      }
    }
    const flushAfter = () => {
      if (aBuf.length > 0) {
        afterChunks.push(Buffer.from(aBuf.join('')))
        aBuf = []
      }
    }
    const pushRow = (buf, rowNum, cells, sIdx) => {
      let line = `<row r="${rowNum}">`
      for (let c = 0; c < cells.length; c += 1) {
        line += serializeCellFast(colLetters[c], rowNum, cells[c], sIdx)
      }
      line += '</row>'
      buf.push(line)
    }

    const sheetEdits = []
    const sheetShifted = []
    const sheetInserted = []
    const sheetDeleted = []
    let afterR = 1
    let unchangedFormulas = 0

    for (let r = 1; r <= rows; r += 1) {
      // Emit any inserted rows before `r`.
      const insCount = insByBefore.get(r) ?? 0
      for (let k = 0; k < insCount; k += 1) {
        const insCells = buildRowCells(sheetIdx, 500000 + r * 10 + k, spec.cols, beforePool, null)
        insCells[0] = iCell(`INS-S${sheetIdx + 1}-R${r}-${k}`)
        insCells[1] = sCell(newStrings[16 + sheetIdx * 8 + k])
        if (includeBuffers) pushRow(aBuf, afterR, insCells, afterSharedIdx)
        sheetInserted.push({ afterRow: afterR, beforeAnchorRow: r, recordId: insCells[0].v })
        afterR += 1
      }

      const dupId = dupGroupByRow.has(r) ? dupGroupByRow.get(r) : null
      const beforeCells = r === 1 ? buildHeaderCells(spec.cols, beforePool) : buildRowCells(sheetIdx, r, spec.cols, beforePool, dupId)
      let afterCells = beforeCells

      if (shiftedSet.has(r)) {
        const sum = beforeCells[3].v + beforeCells[5].v
        beforeCells[9] = fCell(`D${r}+F${r}`, sum)
        const clone = beforeCells.slice()
        clone[9] = fCell(`D${afterR}+F${afterR}`, sum)
        afterCells = clone
        const entry = {
          sheetId: String(spec.id),
          sheet: spec.name,
          beforeRef: `J${r}`,
          afterRef: `J${afterR}`,
          beforeRow: r,
          afterRow: afterR,
          col: 9,
          beforeFormula: beforeCells[9].f,
          afterFormula: clone[9].f,
          cachedValue: sum,
        }
        sheetShifted.push(entry)
        groundTruth.shiftedFormulas.push(entry)
      }

      const edit = editByRow.get(r)
      if (edit) {
        const clone = afterCells === beforeCells ? beforeCells.slice() : afterCells
        const c = edit.col
        if (edit.kind === 'numeric') {
          clone[c] = nCell(Number((beforeCells[c].v + 77).toFixed(1)))
        } else if (edit.kind === 'shared-existing') {
          const curIdx = beforeSharedIdx.get(beforeCells[c].v)
          const nextIdx = 20 + ((curIdx + 17) % (beforePool.length - 20))
          clone[c] = sCell(beforePool[nextIdx] === beforeCells[c].v ? beforePool[20 + ((nextIdx + 1) % (beforePool.length - 20))] : beforePool[nextIdx])
        } else if (edit.kind === 'shared-new') {
          clone[c] = sCell(newStrings[edit.newIdx])
        } else if (edit.kind === 'formula-and-value') {
          beforeCells[c] = fCell(`10+${r % 50}`, 10 + (r % 50))
          clone[c] = fCell(`25+${r % 50}`, 25 + (r % 50))
        } else if (edit.kind === 'formula-only') {
          const v = beforeCells[3].v + beforeCells[5].v
          beforeCells[c] = fCell(`${beforeCells[3].v}+${beforeCells[5].v}`, v)
          clone[c] = fCell(`SUM(${beforeCells[3].v},${beforeCells[5].v})`, v)
        } else if (edit.kind === 'cached-value-only') {
          const v = beforeCells[3].v + beforeCells[5].v
          beforeCells[c] = fCell(`SUM(${beforeCells[3].v},${beforeCells[5].v})`, v)
          clone[c] = fCell(`SUM(${beforeCells[3].v},${beforeCells[5].v})`, v + 9)
        } else if (edit.kind === 'inline-string') {
          clone[c] = iCell(`${beforeCells[c].v}-edited`)
        } else if (edit.kind === 'boolean') {
          clone[c] = bCell(!beforeCells[c].v)
        } else if (edit.kind === 'error') {
          beforeCells[c] = eCell('#DIV/0!')
          clone[c] = eCell('#N/A')
        }
        afterCells = clone
        const refBefore = `${colLetters[c]}${r}`
        const refAfter = `${colLetters[c]}${afterR}`
        const expectedKind =
          edit.kind === 'formula-and-value'
            ? 'valueAndFormula'
            : edit.kind === 'formula-only'
              ? 'formula'
              : 'value'
        const editEntry = {
          sheetId: String(spec.id),
          sheet: spec.name,
          beforeRef: refBefore,
          afterRef: refAfter,
          beforeRow: r,
          afterRow: afterR,
          col: c,
          colLetter: colLetters[c],
          kind: edit.kind,
          expectedKind,
          adjacentToInsert: Boolean(edit.adjacentToInsert),
          before: describeCell(beforeCells[c]),
          after: describeCell(afterCells[c]),
        }
        sheetEdits.push(editEntry)
        groundTruth.cellEdits.push(editEntry)
      } else if (!delSet.has(r) && !shiftedSet.has(r) && beforeCells[9].t === 'f') {
        unchangedFormulas += 1
      }

      if (includeBuffers) pushRow(bBuf, r, beforeCells, beforeSharedIdx)
      if (delSet.has(r)) {
        sheetDeleted.push({ beforeRow: r, recordId: beforeCells[0].v })
      } else {
        assert.equal(mapping.map[r], afterR)
        if (includeBuffers) pushRow(aBuf, afterR, afterCells, afterSharedIdx)
        afterR += 1
      }

      if (r % 2000 === 0) {
        flushBefore()
        flushAfter()
      }
    }
    flushBefore()
    flushAfter()
    beforeChunks.push(Buffer.from('</sheetData></worksheet>'))
    afterChunks.push(Buffer.from('</sheetData></worksheet>'))

    if (includeBuffers) {
      beforeSheetBuffers.push(Buffer.concat(beforeChunks))
      afterSheetBuffers.push(Buffer.concat(afterChunks))
    }

    const afterRows = afterR - 1
    const survivingRows = rows - sheetDeleted.length
    const sheetUnchanged = survivingRows * spec.cols - sheetEdits.length - sheetShifted.length
    groundTruth.beforeTotalCells += rows * spec.cols
    groundTruth.afterTotalCells += afterRows * spec.cols
    groundTruth.insertedRowsCount += sheetInserted.length
    groundTruth.deletedRowsCount += sheetDeleted.length
    groundTruth.unchangedCellCount += sheetUnchanged
    groundTruth.sheets.push({
      sheetId: String(spec.id),
      name: spec.name,
      cols: spec.cols,
      beforeRows: rows,
      afterRows,
      beforeCells: rows * spec.cols,
      afterCells: afterRows * spec.cols,
      insertedRows: sheetInserted,
      deletedRows: sheetDeleted,
      duplicateGroupCount: plan.dupGroups.length,
      duplicateRowCount: plan.dupRows.size,
      unchangedFormulaCount: unchangedFormulas,
      shiftedFormulaCount: sheetShifted.length,
      cellEditCount: sheetEdits.length,
      unchangedCellCount: sheetUnchanged,
    })
  }

  let beforeZip = null
  let afterZip = null
  if (includeBuffers) {
    const packWorkbook = (sheetBufs, pool) => {
      const workbookXml = `<workbook xmlns="${S_NS}" xmlns:r="${R_NS}"><sheets>${sheetPlans
        .map((sp, i) => `<sheet name="${sp.spec.name}" sheetId="${sp.spec.id}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`
      const workbookRels = rels([
        ...sheetPlans.map((_, i) => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]),
        ['rIdS', 'sharedStrings', 'sharedStrings.xml'],
      ])
      const sstXml = `<sst xmlns="${S_NS}" count="${pool.length}" uniqueCount="${pool.length}">${pool.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join('')}</sst>`
      const entries = [
        { name: '[Content_Types].xml', data: TYPES_XML },
        { name: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'xl/workbook.xml']]) },
        { name: 'xl/workbook.xml', data: workbookXml },
        { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
        { name: 'xl/sharedStrings.xml', data: sstXml },
        ...sheetBufs.map((buf, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: buf })),
      ]
      return makeRawZip(entries, { deflateLevel })
    }
    beforeZip = packWorkbook(beforeSheetBuffers, beforePool)
    afterZip = packWorkbook(afterSheetBuffers, afterPool)
  }

  return {
    groundTruth,
    before: beforeZip,
    after: afterZip,
    beforeSha256: beforeZip ? sha256(beforeZip) : null,
    afterSha256: afterZip ? sha256(afterZip) : null,
  }
}

/**
 * 12 fast unit-test oracle cases (100-5,000 cells) targeting tricky spreadsheet diff edge cases.
 */
export function buildSmallXlsxOracleCases() {
  const cases = []
  const add = (c) => cases.push(c)

  // 1. Single numeric cell edit (20x5 = 100 cells)
  {
    const mk = (val) => Array.from({ length: 20 }, (_, r) => [
      iCell(`R${r + 1}`), nCell(r === 9 ? val : r * 10), nCell(r + 1), nCell(r * 2), iCell('ok'),
    ])
    add({
      id: 'small-01-single-numeric',
      cells: 100,
      before: buildXlsxBuffer([{ id: 1, name: 'Grid', rows: mk(90) }]),
      after: buildXlsxBuffer([{ id: 1, name: 'Grid', rows: mk(999) }]),
      expectedEdits: [{ sheet: 'Grid', beforeRef: 'B10', afterRef: 'B10', before: 90, after: 999 }],
      expectedRowInserts: [],
      expectedRowDeletes: [],
      expectedSheetRenames: [],
      expectedSheetAdds: [],
      expectedSheetRemoves: [],
    })
  }

  // 2. Permuted shared strings, 0 real edits (50x4 = 200 cells)
  {
    const pool = ['harbor', 'ridge', 'valley', 'brook', 'lantern', 'pier', 'cove', 'terrace']
    const rev = [...pool].reverse()
    const rows = Array.from({ length: 50 }, (_, r) => [
      sCell(pool[r % pool.length]), sCell(pool[(r + 3) % pool.length]), nCell(r), sCell(pool[(r * 2) % pool.length]),
    ])
    add({
      id: 'small-02-shared-strings-permuted',
      cells: 200,
      before: buildXlsxBuffer([{ id: 1, name: 'Strings', rows }], pool),
      after: buildXlsxBuffer([{ id: 1, name: 'Strings', rows }], rev),
      expectedEdits: [],
      expectedRowInserts: [],
      expectedRowDeletes: [],
      expectedSheetRenames: [],
      expectedSheetAdds: [],
      expectedSheetRemoves: [],
    })
  }

  // 3. Duplicate rows + insertion + edit in same gap (25x4 = 100 cells)
  {
    const dup = () => [iCell('DUP'), nCell(1), iCell('same'), bCell(true)]
    const beforeRows = [
      [iCell('id'), iCell('val'), iCell('tag'), iCell('ok')],
      dup(), dup(), dup(),
      [iCell('GAP-A'), nCell(10), iCell('keep'), bCell(true)],
      [iCell('GAP-B'), nCell(20), iCell('edit-me'), bCell(false)],
      dup(), dup(), dup(),
      ...Array.from({ length: 16 }, (_, i) => [iCell(`TAIL-${i}`), nCell(100 + i), iCell('tail'), bCell(true)]),
    ]
    const afterRows = [
      beforeRows[0],
      dup(), dup(), dup(),
      [iCell('GAP-A'), nCell(10), iCell('keep'), bCell(true)],
      [iCell('GAP-NEW'), nCell(15), iCell('inserted'), bCell(true)],
      [iCell('GAP-B'), nCell(25), iCell('edit-me'), bCell(false)],
      dup(), dup(), dup(),
      ...beforeRows.slice(9),
    ]
    add({
      id: 'small-03-dup-rows-gap-insert-edit',
      cells: beforeRows.length * 4,
      before: buildXlsxBuffer([{ id: 1, name: 'Dups', rows: beforeRows }]),
      after: buildXlsxBuffer([{ id: 1, name: 'Dups', rows: afterRows }]),
      expectedEdits: [{ sheet: 'Dups', beforeRef: 'B6', afterRef: 'B7', before: 20, after: 25 }],
      expectedRowInserts: [{ sheet: 'Dups', afterRow: 6 }],
      expectedRowDeletes: [],
      expectedSheetRenames: [],
      expectedSheetAdds: [],
      expectedSheetRemoves: [],
    })
  }

  // 4. Row insert/delete + adjacent edits (100x5 = 500 cells)
  {
    const base = Array.from({ length: 100 }, (_, r) => [iCell(`ID-${r + 1}`), nCell(r + 1), nCell((r + 1) * 10), iCell(`m${r % 7}`), bCell(r % 2 === 0)])
    const after = base.map((row) => row.slice())
    after[0][1] = nCell(101) // right before insert at row 2
    after[1][1] = nCell(202) // right after insert at row 2
    after[49][2] = nCell(555) // right before insert at row 51
    after.splice(1, 0, [iCell('INS-TOP'), nCell(999), nCell(999), iCell('new'), bCell(true)])
    after.splice(51, 0, [iCell('INS-MID-1'), nCell(888), nCell(888), iCell('new'), bCell(false)], [iCell('INS-MID-2'), nCell(889), nCell(889), iCell('new'), bCell(true)])
    // Delete original row 80 (now index 79 + 3 = 82)
    after.splice(82, 1)
    add({
      id: 'small-04-row-insert-delete-adjacent',
      cells: 500,
      before: buildXlsxBuffer([{ id: 1, name: 'Events', rows: base }]),
      after: buildXlsxBuffer([{ id: 1, name: 'Events', rows: after }]),
      expectedEdits: [
        { sheet: 'Events', beforeRef: 'B1', afterRef: 'B1', before: 1, after: 101 },
        { sheet: 'Events', beforeRef: 'B2', afterRef: 'B3', before: 2, after: 202 },
        { sheet: 'Events', beforeRef: 'C50', afterRef: 'C51', before: 500, after: 555 },
      ],
      expectedRowInserts: [{ sheet: 'Events', afterRow: 2 }, { sheet: 'Events', afterRow: 52 }, { sheet: 'Events', afterRow: 53 }],
      expectedRowDeletes: [{ sheet: 'Events', beforeRow: 80 }],
      expectedSheetRenames: [],
      expectedSheetAdds: [],
      expectedSheetRemoves: [],
    })
  }

  // 5. Formula-only change (25x4 = 100 cells)
  {
    const mk = (expr) => Array.from({ length: 25 }, (_, r) => [
      iCell(`F${r + 1}`), nCell(5), nCell(10), r === 1 ? fCell(expr, 15) : fCell('B1+C1', 15),
    ])
    add({
      id: 'small-05-formula-only',
      cells: 100,
      before: buildXlsxBuffer([{ id: 1, name: 'Formulas', rows: mk('B2+C2') }]),
      after: buildXlsxBuffer([{ id: 1, name: 'Formulas', rows: mk('SUM(B2:C2)') }]),
      expectedEdits: [{ sheet: 'Formulas', beforeRef: 'D2', afterRef: 'D2', kind: 'formula-only', before: { f: 'B2+C2', v: 15 }, after: { f: 'SUM(B2:C2)', v: 15 } }],
      expectedRowInserts: [], expectedRowDeletes: [], expectedSheetRenames: [], expectedSheetAdds: [], expectedSheetRemoves: [],
    })
  }

  // 6. Cached-value-only change (25x4 = 100 cells)
  {
    const mk = (cached) => Array.from({ length: 25 }, (_, r) => [
      iCell(`C${r + 1}`), nCell(5), nCell(10), r === 2 ? fCell('SUM(B3:C3)', cached) : nCell(15),
    ])
    add({
      id: 'small-06-cached-value-only',
      cells: 100,
      before: buildXlsxBuffer([{ id: 1, name: 'Cached', rows: mk(15) }]),
      after: buildXlsxBuffer([{ id: 1, name: 'Cached', rows: mk(18) }]),
      expectedEdits: [{ sheet: 'Cached', beforeRef: 'D3', afterRef: 'D3', kind: 'cached-value-only', before: { f: 'SUM(B3:C3)', v: 15 }, after: { f: 'SUM(B3:C3)', v: 18 } }],
      expectedRowInserts: [], expectedRowDeletes: [], expectedSheetRenames: [], expectedSheetAdds: [], expectedSheetRemoves: [],
    })
  }

  // 7. Inline strings (25x4 = 100 cells)
  {
    const mk = (word) => Array.from({ length: 25 }, (_, r) => [
      iCell(`K${r}`), iCell(r === 4 ? word : 'unchanged'), iCell('alpha'), iCell('beta'),
    ])
    add({
      id: 'small-07-inline-strings',
      cells: 100,
      before: buildXlsxBuffer([{ id: 1, name: 'Inline', rows: mk('basil') }], [], { includeEmptySharedStrings: false }),
      after: buildXlsxBuffer([{ id: 1, name: 'Inline', rows: mk('rosemary') }], [], { includeEmptySharedStrings: false }),
      expectedEdits: [{ sheet: 'Inline', beforeRef: 'B5', afterRef: 'B5', before: 'basil', after: 'rosemary' }],
      expectedRowInserts: [], expectedRowDeletes: [], expectedSheetRenames: [], expectedSheetAdds: [], expectedSheetRemoves: [],
    })
  }

  // 8. Booleans and error values (25x4 = 100 cells)
  {
    const base = Array.from({ length: 25 }, (_, r) => [
      iCell(`B${r}`), bCell(r % 2 === 0), r % 5 === 0 ? eCell('#DIV/0!') : nCell(r), eCell('#VALUE!'),
    ])
    const after = base.map((row) => row.slice())
    after[0][1] = bCell(false)
    after[5][2] = eCell('#N/A')
    after[10][3] = eCell('#REF!')
    add({
      id: 'small-08-booleans-and-errors',
      cells: 100,
      before: buildXlsxBuffer([{ id: 1, name: 'Types', rows: base }]),
      after: buildXlsxBuffer([{ id: 1, name: 'Types', rows: after }]),
      expectedEdits: [
        { sheet: 'Types', beforeRef: 'B1', afterRef: 'B1', before: true, after: false },
        { sheet: 'Types', beforeRef: 'C6', afterRef: 'C6', before: '#DIV/0!', after: '#N/A', beforeType: 'error', afterType: 'error' },
        { sheet: 'Types', beforeRef: 'D11', afterRef: 'D11', before: '#VALUE!', after: '#REF!', beforeType: 'error', afterType: 'error' },
      ],
      expectedRowInserts: [], expectedRowDeletes: [], expectedSheetRenames: [], expectedSheetAdds: [], expectedSheetRemoves: [],
    })
  }

  // 9. Sparse empty cells
  {
    const beforeRows = [
      { 0: iCell('A1'), 3: nCell(10), 9: iCell('J1') },
      { 1: nCell(20), 25: iCell('Z10') },
      { 0: iCell('A20'), 5: nCell(30) },
    ]
    const afterRows = [
      { 0: iCell('A1'), 3: nCell(10), 9: iCell('J1') },
      { 1: nCell(20), 4: iCell('filled-E10') }, // Z10 cleared, E10 filled
      { 0: iCell('A20'), 5: nCell(30) },
    ]
    add({
      id: 'small-09-sparse-empty-cells',
      cells: 7,
      boundingCells: 520,
      before: buildXlsxBuffer([{ id: 1, name: 'Sparse', rows: beforeRows, rowNumbers: [1, 10, 20] }]),
      after: buildXlsxBuffer([{ id: 1, name: 'Sparse', rows: afterRows, rowNumbers: [1, 10, 20] }]),
      expectedEdits: [
        { sheet: 'Sparse', beforeRef: 'E10', afterRef: 'E10', before: null, after: 'filled-E10' },
        { sheet: 'Sparse', beforeRef: 'Z10', afterRef: 'Z10', before: 'Z10', after: null },
      ],
      expectedRowInserts: [], expectedRowDeletes: [], expectedSheetRenames: [], expectedSheetAdds: [], expectedSheetRemoves: [],
    })
  }

  // 10. Sheet rename (with and without edit)
  {
    const s1 = Array.from({ length: 15 }, (_, r) => [iCell(`S1-${r}`), nCell(r), nCell(r + 1), nCell(r + 2)])
    const s2b = Array.from({ length: 15 }, (_, r) => [iCell(`S2-${r}`), nCell(r), nCell(r + 1), nCell(r + 2)])
    const s2a = s2b.map((row, r) => (r === 3 ? [row[0], nCell(99), row[2], row[3]] : row))
    add({
      id: 'small-10-sheet-rename',
      cells: 120,
      before: buildXlsxBuffer([{ id: 1, name: 'Spring', rows: s1 }, { id: 2, name: 'Summer', rows: s2b }]),
      after: buildXlsxBuffer([{ id: 1, name: 'Spring2026', rows: s1 }, { id: 2, name: 'Summer2026', rows: s2a }]),
      expectedEdits: [{ sheet: 'Summer2026', beforeRef: 'B4', afterRef: 'B4', before: 3, after: 99 }],
      expectedRowInserts: [], expectedRowDeletes: [],
      expectedSheetRenames: [{ sheetId: '1', before: 'Spring', after: 'Spring2026' }, { sheetId: '2', before: 'Summer', after: 'Summer2026' }],
      expectedSheetAdds: [], expectedSheetRemoves: [],
    })
  }

  // 11. Sheet add and remove
  {
    const mk = (prefix) => Array.from({ length: 15 }, (_, r) => [iCell(`${prefix}-${r}`), nCell(r), nCell(r + 1), nCell(r + 2)])
    add({
      id: 'small-11-sheet-add-remove',
      cells: 120,
      before: buildXlsxBuffer([{ id: 1, name: 'Keep', rows: mk('K') }, { id: 2, name: 'Drop', rows: mk('D') }]),
      after: buildXlsxBuffer([{ id: 1, name: 'Keep', rows: mk('K') }, { id: 3, name: 'Added', rows: mk('A') }]),
      expectedEdits: [],
      expectedRowInserts: [], expectedRowDeletes: [],
      expectedSheetRenames: [],
      expectedSheetAdds: ['Added'],
      expectedSheetRemoves: ['Drop'],
    })
  }

  // 12. Medium 5,000-cell mixed (500 x 10) via buildMillionCellOracle scaled to 5,000
  {
    const med = buildMillionCellOracle({ seed: XLSX_ORACLE_SEED + 12, totalCells: 5000 })
    add({
      id: 'small-12-medium-5k-mixed',
      cells: med.groundTruth.beforeTotalCells,
      before: med.before,
      after: med.after,
      groundTruth: med.groundTruth,
      expectedEdits: med.groundTruth.cellEdits,
      expectedRowInserts: med.groundTruth.sheets.flatMap((s) => s.insertedRows.map((r) => ({ sheet: s.name, afterRow: r.afterRow }))),
      expectedRowDeletes: med.groundTruth.sheets.flatMap((s) => s.deletedRows.map((r) => ({ sheet: s.name, beforeRow: r.beforeRow }))),
      expectedSheetRenames: [], expectedSheetAdds: [], expectedSheetRemoves: [],
    })
  }

  // 13. Excel-shifted formulas + static same-text formulas after a row insertion
  {
    const base = Array.from({ length: 20 }, (_, i) => {
      const r = i + 1
      const b = r * 2
      const c = r * 3
      let d = nCell(b + c)
      if (r === 10) d = fCell('SUM(B10:C10)', b + c) // will shift to SUM(B11:C11), same cached -> unchanged
      else if (r === 12) d = fCell('SUM(B12:C12)', b + c) // will shift to SUM(B13:C13), cached +5 -> value change
      else if (r === 14) d = fCell('B14+C14', b + c) // text stays B14+C14 verbatim -> unchanged
      else if (r === 15) d = fCell('ABS(-5)+$B$1', 7) // absolute ref stays verbatim -> unchanged
      else if (r === 16) d = fCell('B16+C16', b + c) // edited to B17*C17 -> valueAndFormula change
      return [iCell(`F${r}`), nCell(b), nCell(c), d]
    })
    const after = base.map((row) => row.slice())
    // Insert 1 row before row 5 (shifts rows 5..20 -> 6..21).
    after[9][3] = fCell('SUM(B11:C11)', 50) // old r=10 -> new r=11, unchanged
    after[11][3] = fCell('SUM(B13:C13)', 65) // old r=12 -> new r=13, cached 60 -> 65 (value change)
    // old r=14 -> new r=15 keeps literal 'B14+C14'
    // old r=15 -> new r=16 keeps literal 'ABS(-5)+$B$1'
    after[15][3] = fCell('B17*C17', 32 * 48) // old r=16 -> new r=17, edited formula + value
    after.splice(4, 0, [iCell('INS-5'), nCell(1), nCell(1), nCell(2)])
    add({
      id: 'small-13-shifted-and-static-formulas',
      cells: 80,
      before: buildXlsxBuffer([{ id: 1, name: 'Shift', rows: base }]),
      after: buildXlsxBuffer([{ id: 1, name: 'Shift', rows: after }]),
      expectedEdits: [
        { sheet: 'Shift', beforeRef: 'D12', afterRef: 'D13', expectedKind: 'value', before: 60, after: 65, beforeFormula: 'SUM(B12:C12)', afterFormula: 'SUM(B13:C13)' },
        { sheet: 'Shift', beforeRef: 'D16', afterRef: 'D17', expectedKind: 'valueAndFormula', before: { f: 'B16+C16', v: 80 }, after: { f: 'B17*C17', v: 1536 } },
      ],
      expectedRowInserts: [{ sheet: 'Shift', afterRow: 5 }],
      expectedRowDeletes: [], expectedSheetRenames: [], expectedSheetAdds: [], expectedSheetRemoves: [],
    })
  }

  assert.equal(cases.length, 13)
  return cases
}

function cellFields(edit, side) {
  const cell = edit[side]
  const value = Object.hasOwn(edit, side + 'Value') ? edit[side + 'Value']
    : cell && typeof cell === 'object' ? (Object.hasOwn(cell, 'value') ? cell.value : cell.v) : cell
  const formula = Object.hasOwn(edit, side + 'Formula') ? edit[side + 'Formula'] : cell?.formula ?? cell?.f ?? null
  // Fixture cells describe storage. The public API types the cached value.
  const inferred = value === null ? 'empty' : typeof value === 'string' ? 'text' : typeof value
  const type = Object.hasOwn(edit, side + 'Type') ? edit[side + 'Type']
    : ['string', 'inlineString'].includes(cell?.type) ? 'text'
    : cell?.type === 'formula' ? inferred : cell?.type ?? inferred
  return { type, value, formula }
}

function editKind(edit) {
  if (['value', 'formula', 'valueAndFormula', 'added', 'removed'].includes(edit.kind)) return edit.kind
  if (edit.kind === 'cached-value-only') return 'value'
  if (edit.kind === 'formula-only') return 'formula'
  if (edit.kind === 'formula-and-value') return 'valueAndFormula'
  if (edit.before === null) return 'added'
  if (edit.after === null) return 'removed'
  return edit.expectedKind ?? edit.kind ?? 'value'
}

function sameEdit(actual, expected) {
  const flat = Object.hasOwn(actual, 'beforeValue') || Object.hasOwn(actual, 'afterValue')
  if (flat && (!actual.beforeType || !actual.afterType)) return false
  const kind = flat ? actual.kind : editKind(actual)
  if (kind !== editKind(expected)) return false
  return ['before', 'after'].every((side) => {
    const a = cellFields(actual, side)
    const b = cellFields(expected, side)
    return a.type === b.type && a.value === b.value && a.formula === b.formula
  })
}

/**
 * Score both coordinates, typed values and formulas against the ground truth.
 * Exact recall must be 1.0 and false positives on unchanged cells must be 0.
 * Excel-shifted formulas with unchanged cached values are NOT changes.
 */
export function scoreXlsxOracle(predicted, groundTruth, { allowShiftedFormulas = false } = {}) {
  const expectedByKey = new Map()
  for (const e of groundTruth.cellEdits) {
    expectedByKey.set(`${e.sheet}!${e.beforeRef}->${e.afterRef}`, e)
  }
  const shiftedKeys = new Set(
    (groundTruth.shiftedFormulas ?? []).map((s) => `${s.sheet}!${s.beforeRef}->${s.afterRef}`),
  )
  const matched = new Set()
  const falsePositives = []
  let shiftedReported = 0

  for (const p of predicted.cellEdits ?? []) {
    const key = `${p.sheet}!${p.beforeRef ?? p.ref}->${p.afterRef ?? p.ref}`
    if (!matched.has(key) && expectedByKey.has(key) && sameEdit(p, expectedByKey.get(key))) matched.add(key)
    else if (shiftedKeys.has(key)) {
      shiftedReported += 1
      if (!allowShiftedFormulas) falsePositives.push(p)
    } else {
      falsePositives.push(p)
    }
  }
  const missed = [...expectedByKey.entries()].filter(([k]) => !matched.has(k)).map(([, v]) => v)
  const recall = expectedByKey.size === 0 ? 1 : matched.size / expectedByKey.size
  return {
    passed: recall === 1 && falsePositives.length === 0,
    expectedEdits: expectedByKey.size,
    detectedEdits: matched.size,
    precision: matched.size / Math.max(1, matched.size + falsePositives.length),
    recall,
    falsePositivesCount: falsePositives.length,
    falsePositives: falsePositives.slice(0, 20),
    shiftedFormulasTotal: shiftedKeys.size,
    shiftedFormulasReported: shiftedReported,
    missed: missed.slice(0, 20),
  }
}
