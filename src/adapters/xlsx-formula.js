// Linear-time tokenizer for Excel formulas. Formulas are never evaluated.

export const MAX_COL = 16384
export const MAX_ROW = 1_048_576

const isDigit = (ch) => ch >= 48 && ch <= 57
const isLetter = (ch) => (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122)
const isIdentChar = (ch) => isLetter(ch) || isDigit(ch) || ch === 95 || ch === 46 || ch >= 0x80
const isSheetStart = (ch) => isLetter(ch) || ch === 95 || ch === 92 || ch >= 0x80
const isSheetChar = (ch) => isIdentChar(ch) || ch === 92
const isRefFollower = (ch) => isIdentChar(ch) || ch === 40 || ch === 91

export function colToNumber(text, start = 0, end = text.length) {
  const len = end - start
  if (len < 1 || len > 3) return 0
  let col = 0
  for (let i = start; i < end; i += 1) {
    const ch = text.charCodeAt(i)
    const digit = ch >= 65 && ch <= 90 ? ch - 64 : ch >= 97 && ch <= 122 ? ch - 96 : 0
    if (digit === 0) return 0
    col = col * 26 + digit
  }
  return col <= MAX_COL ? col : 0
}

export function numberToCol(col) {
  let n = col
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function readDigits(text, start) {
  const len = text.length
  if (start >= len || text.charCodeAt(start) === 48 || !isDigit(text.charCodeAt(start))) return null
  let at = start
  let value = 0
  while (at < len && isDigit(text.charCodeAt(at))) {
    value = value * 10 + (text.charCodeAt(at) - 48)
    at += 1
    if (value > MAX_ROW) return null
  }
  return { value, end: at }
}

function tryReadRef(text, start, sheet, rawSheet, fullStart) {
  const len = text.length
  let at = start
  const firstAbs = at < len && text.charCodeAt(at) === 36
  if (firstAbs) at += 1
  if (at >= len) return null

  const ch = text.charCodeAt(at)
  if (isDigit(ch)) {
    const r1 = readDigits(text, at)
    if (!r1 || r1.end >= len || text.charCodeAt(r1.end) !== 58) return null
    let p = r1.end + 1
    const r2Abs = p < len && text.charCodeAt(p) === 36
    if (r2Abs) p += 1
    const r2 = readDigits(text, p)
    if (!r2) return null
    if (r2.end < len && isRefFollower(text.charCodeAt(r2.end))) return null
    return {
      end: r2.end,
      token: { type: 'rowRange', sheet, rawSheet, r1Abs: firstAbs, r1: r1.value, r2Abs, r2: r2.value, text: text.slice(fullStart, r2.end) },
    }
  }

  if (!isLetter(ch)) return null
  const cStart = at
  while (at < len && at - cStart < 3 && isLetter(text.charCodeAt(at))) at += 1
  if (at < len && isLetter(text.charCodeAt(at))) return null
  const col = colToNumber(text, cStart, at)
  if (col === 0) return null

  if (at < len && text.charCodeAt(at) === 58) {
    let p = at + 1
    const c2Abs = p < len && text.charCodeAt(p) === 36
    if (c2Abs) p += 1
    const c2Start = p
    while (p < len && p - c2Start < 3 && isLetter(text.charCodeAt(p))) p += 1
    if (p > c2Start && (p >= len || !isRefFollower(text.charCodeAt(p)))) {
      const col2 = colToNumber(text, c2Start, p)
      if (col2 > 0) {
        return {
          end: p,
          token: { type: 'colRange', sheet, rawSheet, c1Abs: firstAbs, c1: col, c2Abs, c2: col2, text: text.slice(fullStart, p) },
        }
      }
    }
  }

  const rowAbs = at < len && text.charCodeAt(at) === 36
  if (rowAbs) at += 1
  const row = readDigits(text, at)
  if (!row) return null
  if (row.end < len && isRefFollower(text.charCodeAt(row.end))) return null
  return {
    end: row.end,
    token: { type: 'cell', sheet, rawSheet, colAbs: firstAbs, col, rowAbs, row: row.value, text: text.slice(fullStart, row.end) },
  }
}

const isColon = (token) => token !== undefined && token.type === 'raw' && token.text === ':'

function pushRaw(tokens, text) {
  if (text.length === 0) return
  if (text !== ':' && tokens.length > 0 && tokens[tokens.length - 1].type === 'raw' && tokens[tokens.length - 1].text !== ':') {
    tokens[tokens.length - 1].text += text
  } else {
    tokens.push({ type: 'raw', text })
  }
}

/** Tokenizes a formula into references and raw fragments. Concatenating `.text` yields the input. */
export function parseFormula(text) {
  const tokens = []
  const len = text.length
  let at = 0

  while (at < len) {
    const ch = text.charCodeAt(at)
    if (ch === 34) {
      const start = at
      at += 1
      while (at < len) {
        if (text.charCodeAt(at) === 34) {
          at += 1
          if (at < len && text.charCodeAt(at) === 34) at += 1
          else break
        } else {
          at += 1
        }
      }
      pushRaw(tokens, text.slice(start, at))
      continue
    }
    if (ch === 39) {
      const start = at
      at += 1
      let unquoted = ''
      let closed = false
      while (at < len) {
        const c = text.charCodeAt(at)
        if (c === 39) {
          if (at + 1 < len && text.charCodeAt(at + 1) === 39) {
            unquoted += "'"
            at += 2
          } else {
            at += 1
            closed = true
            break
          }
        } else {
          unquoted += text[at]
          at += 1
        }
      }
      if (closed && at < len && text.charCodeAt(at) === 33) {
        const bangEnd = at + 1
        const ref = tryReadRef(text, bangEnd, unquoted, text.slice(start, bangEnd), start)
        if (ref) {
          tokens.push(ref.token)
          at = ref.end
          continue
        }
        pushRaw(tokens, text.slice(start, bangEnd))
        at = bangEnd
        continue
      }
      pushRaw(tokens, text.slice(start, at))
      continue
    }
    if (ch === 91) {
      const start = at
      let depth = 1
      at += 1
      while (at < len && depth > 0) {
        const c = text.charCodeAt(at)
        if (c === 39 && at + 1 < len) at += 2
        else if (c === 91) {
          depth += 1
          at += 1
        } else if (c === 93) {
          depth -= 1
          at += 1
        } else {
          at += 1
        }
      }
      // Unquoted external workbook reference, e.g. [1]Sheet1!A1 or [1]Sheet1:Sheet3!A1.
      if (depth === 0 && at < len && isSheetStart(text.charCodeAt(at))) {
        let p = at + 1
        while (p < len && isSheetChar(text.charCodeAt(p))) p += 1
        let sheetEnd = p
        if (p < len && text.charCodeAt(p) === 58 && p + 1 < len && isSheetStart(text.charCodeAt(p + 1))) {
          let q = p + 2
          while (q < len && isSheetChar(text.charCodeAt(q))) q += 1
          if (q < len && text.charCodeAt(q) === 33) sheetEnd = q
        }
        if (sheetEnd < len && text.charCodeAt(sheetEnd) === 33) {
          const sheetName = text.slice(start, sheetEnd)
          const rawSheet = text.slice(start, sheetEnd + 1)
          const ref = tryReadRef(text, sheetEnd + 1, sheetName, rawSheet, start)
          if (ref) {
            tokens.push(ref.token)
            at = ref.end
            continue
          }
          pushRaw(tokens, rawSheet)
          at = sheetEnd + 1
          continue
        }
      }
      pushRaw(tokens, text.slice(start, at))
      continue
    }
    if (ch === 35) {
      // Dynamic-array spill operator immediately after a cell reference, e.g. A1#+B1.
      const prev = tokens.length > 0 ? tokens[tokens.length - 1] : null
      if (prev && prev.type === 'cell') {
        pushRaw(tokens, '#')
        at += 1
        continue
      }
      const errMatch = /^#(?:REF!|DIV\/0!|VALUE!|NAME\?|N\/A|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA|FIELD!|CONNECT!|BLOCKED!|UNKNOWN!)/i.exec(text.slice(at, at + 14))
      if (errMatch) {
        pushRaw(tokens, errMatch[0])
        at += errMatch[0].length
      } else {
        pushRaw(tokens, '#')
        at += 1
      }
      continue
    }
    if (ch === 58) {
      tokens.push({ type: 'raw', text: ':' })
      at += 1
      continue
    }
    if (isDigit(ch)) {
      const ref = tryReadRef(text, at, null, '', at)
      if (ref) {
        tokens.push(ref.token)
        at = ref.end
        continue
      }
      const start = at
      while (at < len && isDigit(text.charCodeAt(at))) at += 1
      if (at < len && text.charCodeAt(at) === 46) {
        at += 1
        while (at < len && isDigit(text.charCodeAt(at))) at += 1
      }
      if (at < len && (text.charCodeAt(at) === 69 || text.charCodeAt(at) === 101)) {
        let p = at + 1
        if (p < len && (text.charCodeAt(p) === 43 || text.charCodeAt(p) === 45)) p += 1
        if (p < len && isDigit(text.charCodeAt(p))) {
          at = p
          while (at < len && isDigit(text.charCodeAt(at))) at += 1
        }
      }
      pushRaw(tokens, text.slice(start, at))
      continue
    }
    if (ch === 36) {
      const ref = tryReadRef(text, at, null, '', at)
      if (ref) {
        tokens.push(ref.token)
        at = ref.end
        continue
      }
      pushRaw(tokens, '$')
      at += 1
      continue
    }
    if (isSheetStart(ch)) {
      const start = at
      let p = at + 1
      while (p < len && isSheetChar(text.charCodeAt(p))) p += 1
      let sheetEnd = p
      if (p < len && text.charCodeAt(p) === 58 && p + 1 < len && isSheetStart(text.charCodeAt(p + 1))) {
        let q = p + 2
        while (q < len && isSheetChar(text.charCodeAt(q))) q += 1
        if (q < len && text.charCodeAt(q) === 33) sheetEnd = q
      }
      if (sheetEnd < len && text.charCodeAt(sheetEnd) === 33) {
        const sheetName = text.slice(start, sheetEnd)
        const rawSheet = text.slice(start, sheetEnd + 1)
        const ref = tryReadRef(text, sheetEnd + 1, sheetName, rawSheet, start)
        if (ref) {
          tokens.push(ref.token)
          at = ref.end
          continue
        }
        pushRaw(tokens, rawSheet)
        at = sheetEnd + 1
        continue
      }
      const ref = tryReadRef(text, at, null, '', at)
      if (ref) {
        tokens.push(ref.token)
        at = ref.end
        continue
      }
      pushRaw(tokens, text.slice(start, p))
      at = p
      continue
    }
    const start = at
    at += 1
    while (at < len) {
      const c = text.charCodeAt(at)
      if (c === 34 || c === 39 || c === 91 || c === 35 || c === 58 || c === 36 || isDigit(c) || isSheetStart(c)) break
      at += 1
    }
    pushRaw(tokens, text.slice(start, at))
  }
  return tokens
}

/** True when the cells at `i` and `i + 2` are the two ends of one range, such as `B2:D9` or `Log!B2:Log!D9`. */
function isCellRange(tokens, i) {
  const from = tokens[i]
  const to = tokens[i + 2]
  if (from.type !== 'cell' || !isColon(tokens[i + 1]) || to === undefined || to.type !== 'cell') return false
  return to.sheet === null || (from.sheet !== null && from.sheet.toLowerCase() === to.sheet.toLowerCase())
}

/**
 * Replaces every row number and sheet name in a reference with a mark. With `columns`, columns are written by their
 * place on the axis that both workbooks share, so a moved column gives the same text: `columnOf(sheet, col)`, and
 * `rangeOf(sheet, from, to)` for both ends of a range at once, or `null` when no column moved on that sheet.
 */
export function formulaSkeleton(tokens, columns = null) {
  let out = ''
  let sheet = null
  const range = (fromAbs, from, toAbs, to) => {
    const swap = from > to
    const ends = columns === null ? null : columns.rangeOf(sheet, swap ? to : from, swap ? from : to)
    return ends === null ? [fromAbs, from, toAbs, to] : swap ? [toAbs, ends[0], fromAbs, ends[1]] : [fromAbs, ends[0], toAbs, ends[1]]
  }
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]
    if (t.type === 'raw') {
      out += t.text
      continue
    }
    const afterColon = i > 1 && isColon(tokens[i - 1]) && tokens[i - 2].type !== 'raw'
    sheet = t.sheet !== null ? t.sheet : afterColon ? sheet : null
    if (t.sheet !== null) out += '!'
    if (t.type === 'cell' && columns !== null && isCellRange(tokens, i)) {
      const to = tokens[i + 2]
      const [fromAbs, first, toAbs, last] = range(t.colAbs, t.col, to.colAbs, to.col)
      out += (fromAbs ? '$' : '') + numberToCol(first) + (t.rowAbs ? '$' : '') + '#:' + (to.sheet !== null ? '!' : '') + (toAbs ? '$' : '') + numberToCol(last) + (to.rowAbs ? '$' : '') + '#'
      i += 2
    } else if (t.type === 'cell') {
      out += (t.colAbs ? '$' : '') + numberToCol(columns === null ? t.col : columns.columnOf(sheet, t.col)) + (t.rowAbs ? '$' : '') + '#'
    } else if (t.type === 'rowRange') {
      out += (t.r1Abs ? '$' : '') + '#:' + (t.r2Abs ? '$' : '') + '#'
    } else {
      const [fromAbs, first, toAbs, last] = range(t.c1Abs, t.c1, t.c2Abs, t.c2)
      out += (fromAbs ? '$' : '') + numberToCol(first) + ':' + (toAbs ? '$' : '') + numberToCol(last)
    }
  }
  return out
}

/** The formula without any reference: what stays when both rows and columns move. */
export function formulaShape(tokens) {
  let out = ''
  for (let i = 0; i < tokens.length; i += 1) out += tokens[i].type === 'raw' ? tokens[i].text : '\u0001'
  return out
}

/** Shifts relative references in a parsed formula, returning `#REF!` when a reference leaves the grid. */
export function expandFormula(tokens, dRow, dCol) {
  if (dRow === 0 && dCol === 0) {
    let out = ''
    for (let i = 0; i < tokens.length; i += 1) out += tokens[i].text
    return out
  }
  let out = ''
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]
    if (t.type === 'raw') {
      out += t.text
    } else if (t.type === 'cell') {
      const nr = t.rowAbs ? t.row : t.row + dRow
      const nc = t.colAbs ? t.col : t.col + dCol
      if (nr < 1 || nr > MAX_ROW || nc < 1 || nc > MAX_COL) out += '#REF!'
      else out += t.rawSheet + (t.colAbs ? '$' : '') + numberToCol(nc) + (t.rowAbs ? '$' : '') + nr
    } else if (t.type === 'rowRange') {
      const nr1 = t.r1Abs ? t.r1 : t.r1 + dRow
      const nr2 = t.r2Abs ? t.r2 : t.r2 + dRow
      if (nr1 < 1 || nr1 > MAX_ROW || nr2 < 1 || nr2 > MAX_ROW) out += '#REF!'
      else out += t.rawSheet + (t.r1Abs ? '$' : '') + nr1 + ':' + (t.r2Abs ? '$' : '') + nr2
    } else {
      const nc1 = t.c1Abs ? t.c1 : t.c1 + dCol
      const nc2 = t.c2Abs ? t.c2 : t.c2 + dCol
      if (nc1 < 1 || nc1 > MAX_COL || nc2 < 1 || nc2 > MAX_COL) out += '#REF!'
      else out += t.rawSheet + (t.c1Abs ? '$' : '') + numberToCol(nc1) + ':' + (t.c2Abs ? '$' : '') + numberToCol(nc2)
    }
  }
  return out
}

/** Bounds of relative row shifts for a shared-formula master, so same-column slaves can reuse its skeleton. */
export function relativeRowBounds(tokens) {
  let min = MAX_ROW + 1
  let max = 0
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]
    if (t.type === 'cell' && !t.rowAbs) {
      if (t.row < min) min = t.row
      if (t.row > max) max = t.row
    } else if (t.type === 'rowRange') {
      if (!t.r1Abs) {
        if (t.r1 < min) min = t.r1
        if (t.r1 > max) max = t.r1
      }
      if (!t.r2Abs) {
        if (t.r2 < min) min = t.r2
        if (t.r2 > max) max = t.r2
      }
    }
  }
  return { min, max }
}

function matchSheet(context, effB, effA) {
  if ((effB === null) !== (effA === null)) return null
  const target = context.sheet(effB)
  if (!target) return null
  if (effB !== null && (target.name === null || target.name.toLowerCase() !== effA.toLowerCase())) return null
  return target
}

/** Zero-allocation skeleton for simple formulas; falls back to `parseFormula` when quotes, brackets, errors or sheets appear. */
export function formulaSkeletonText(text) {
  const len = text.length
  let out = ''
  let plainStart = 0
  let at = 0
  while (at < len) {
    const ch = text.charCodeAt(at)
    if (ch === 34 || ch === 39 || ch === 91 || ch === 35 || ch === 33) return formulaSkeleton(parseFormula(text))
    if (isDigit(ch)) {
      let p = at
      while (p < len && isDigit(text.charCodeAt(p))) p += 1
      if (p < len && text.charCodeAt(p) === 58) return formulaSkeleton(parseFormula(text))
      if (p < len && text.charCodeAt(p) === 46) {
        p += 1
        while (p < len && isDigit(text.charCodeAt(p))) p += 1
      }
      if (p < len && (text.charCodeAt(p) === 69 || text.charCodeAt(p) === 101)) {
        let q = p + 1
        if (q < len && (text.charCodeAt(q) === 43 || text.charCodeAt(q) === 45)) q += 1
        if (q < len && isDigit(text.charCodeAt(q))) {
          p = q
          while (p < len && isDigit(text.charCodeAt(p))) p += 1
        }
      }
      at = p
      continue
    }
    if (ch === 36 || isSheetStart(ch)) {
      let p = at
      const colAbs = ch === 36
      if (colAbs) p += 1
      if (p < len && isLetter(text.charCodeAt(p))) {
        const cStart = p
        while (p < len && p - cStart < 3 && isLetter(text.charCodeAt(p))) p += 1
        const cEnd = p
        if (p < len && !isLetter(text.charCodeAt(p))) {
          const afterCol = text.charCodeAt(p)
          if (afterCol === 33 || afterCol === 58) return formulaSkeleton(parseFormula(text))
          const rowAbs = afterCol === 36
          if (rowAbs) p += 1
          const rStart = p
          if (p < len && text.charCodeAt(p) !== 48 && isDigit(text.charCodeAt(p))) {
            let row = 0
            while (p < len && isDigit(text.charCodeAt(p))) {
              row = row * 10 + (text.charCodeAt(p) - 48)
              p += 1
              if (row > MAX_ROW) break
            }
            if (row <= MAX_ROW && (p >= len || !isRefFollower(text.charCodeAt(p)))) {
              const col = colToNumber(text, cStart, cEnd)
              if (col > 0) {
                if (at > plainStart) out += text.slice(plainStart, at)
                out += (colAbs ? '$' : '') + numberToCol(col) + (rowAbs ? '$' : '') + '#'
                plainStart = p
                at = p
                continue
              }
            }
          }
        }
      } else if (colAbs && p < len && isDigit(text.charCodeAt(p))) {
        return formulaSkeleton(parseFormula(text))
      }
      if (colAbs) {
        at += 1
      } else {
        at += 1
        while (at < len && isSheetChar(text.charCodeAt(at))) at += 1
        if (at < len && text.charCodeAt(at) === 33) return formulaSkeleton(parseFormula(text))
      }
      continue
    }
    at += 1
  }
  return plainStart === 0 ? text : out + text.slice(plainStart)
}

function sameSimpleFormula(before, after, matches) {
  if (before.includes('!') || after.includes('!')) return -1
  const bl = before.length
  const al = after.length
  let i = 0
  let j = 0
  while (i < bl && j < al) {
    const bc = before.charCodeAt(i)
    const ac = after.charCodeAt(j)
    if (bc === 34 || bc === 39 || bc === 91 || bc === 35 || bc === 33 || ac === 34 || ac === 39 || ac === 91 || ac === 35 || ac === 33) {
      return -1
    }
    if (bc === 36 || bc === 46 || isSheetStart(bc) || ac === 36 || ac === 46 || isSheetStart(ac)) {
      if (bc !== ac) {
        const bu = bc >= 97 && bc <= 122 ? bc - 32 : bc
        const au = ac >= 97 && ac <= 122 ? ac - 32 : ac
        if (bu !== au) return 0
      }
      let bi = i
      let aj = j
      const colAbs = bc === 36
      if (colAbs) { bi += 1; aj += 1 }
      const bcs = bi
      while (bi < bl && isLetter(before.charCodeAt(bi))) bi += 1
      const acs = aj
      while (aj < al && isLetter(after.charCodeAt(aj))) aj += 1
      if (bi - bcs !== aj - acs) return -1
      for (let k = 0; k < bi - bcs; k += 1) {
        const c1 = before.charCodeAt(bcs + k)
        const c2 = after.charCodeAt(acs + k)
        const u1 = c1 >= 97 && c1 <= 122 ? c1 - 32 : c1
        const u2 = c2 >= 97 && c2 <= 122 ? c2 - 32 : c2
        if (u1 !== u2) return 0
      }
      if (bi > bcs && bi - bcs <= 3 && bi < bl && aj < al) {
        const bNext = before.charCodeAt(bi)
        const aNext = after.charCodeAt(aj)
        if (bNext === 33 || aNext === 33 || bNext === 58 || aNext === 58) return -1
        const bRowAbs = bNext === 36
        const aRowAbs = aNext === 36
        if (bRowAbs === aRowAbs) {
          let brp = bRowAbs ? bi + 1 : bi
          let arp = aRowAbs ? aj + 1 : aj
          if (brp < bl && arp < al && before.charCodeAt(brp) !== 48 && after.charCodeAt(arp) !== 48 && isDigit(before.charCodeAt(brp)) && isDigit(after.charCodeAt(arp))) {
            let bRow = 0
            while (brp < bl && isDigit(before.charCodeAt(brp))) { bRow = bRow * 10 + (before.charCodeAt(brp) - 48); brp += 1; if (bRow > MAX_ROW) break }
            let aRow = 0
            while (arp < al && isDigit(after.charCodeAt(arp))) { aRow = aRow * 10 + (after.charCodeAt(arp) - 48); arp += 1; if (aRow > MAX_ROW) break }
            const bEndOk = brp >= bl || !isRefFollower(before.charCodeAt(brp))
            const aEndOk = arp >= al || !isRefFollower(after.charCodeAt(arp))
            if (bRow <= MAX_ROW && aRow <= MAX_ROW && bEndOk && aEndOk && colToNumber(before, bcs, bi) > 0) {
              if (!matches(bRow, aRow)) return 0
              i = brp
              j = arp
              continue
            }
          }
        }
      }
      if (colAbs) {
        if ((bi < bl && isDigit(before.charCodeAt(bi))) || (aj < al && isDigit(after.charCodeAt(aj)))) return -1
        i += 1
        j += 1
      } else {
        while (bi < bl && isIdentChar(before.charCodeAt(bi))) bi += 1
        while (aj < al && isIdentChar(after.charCodeAt(aj))) aj += 1
        if (bi === i || aj === j) return -1
        if (bi - i !== aj - j || before.slice(i, bi) !== after.slice(j, aj)) return 0
        i = bi
        j = aj
      }
      continue
    }
    if (isDigit(bc) && bc === ac) {
      let bi = i
      let aj = j
      while (bi < bl && isDigit(before.charCodeAt(bi))) bi += 1
      while (aj < al && isDigit(after.charCodeAt(aj))) aj += 1
      const bn = bi < bl ? before.charCodeAt(bi) : 0
      const an = aj < al ? after.charCodeAt(aj) : 0
      if (bn === 58 || an === 58 || bn === 46 || an === 46 || bn === 69 || bn === 101 || an === 69 || an === 101) return -1
      if (bi - i !== aj - j || before.slice(i, bi) !== after.slice(j, aj)) return 0
      i = bi
      j = aj
      continue
    }
    if (bc !== ac) return isDigit(bc) || isDigit(ac) ? -1 : 0
    i += 1
    j += 1
  }
  return i === bl && j === al ? 1 : 0
}

const sameColumn = (target, x, y) => (target.matchesCol ? target.matchesCol(x, y) : x === y)

const sameRowEnds = (target, b1, b2, a1, a2) =>
  b1.rowAbs === a1.rowAbs && b2.rowAbs === a2.rowAbs && target.matches(b1.row, a1.row) && target.matches(b2.row, a2.row)

/**
 * Compares both ends of a column range at once: columns `b1:b2` before and `a1:a2` after, with their `$` marks. Where
 * columns moved, a range written from right to left is the same as one from left to right.
 */
function sameColumnRange(target, b1, b1Abs, b2, b2Abs, a1, a1Abs, a2, a2Abs) {
  if (!target.matchesRange) return b1Abs === a1Abs && b2Abs === a2Abs && sameColumn(target, b1, a1) && sameColumn(target, b2, a2)
  const bSwap = b1 > b2
  const aSwap = a1 > a2 || (a1 === a2 && bSwap)
  if ((bSwap ? b2Abs : b1Abs) !== (aSwap ? a2Abs : a1Abs) || (bSwap ? b1Abs : b2Abs) !== (aSwap ? a1Abs : a2Abs)) return false
  return target.matchesRange(bSwap ? b2 : b1, bSwap ? b1 : b2, aSwap ? a2 : a1, aSwap ? a1 : a2)
}

/**
 * True when `before` and `after` are equal, or differ only in references that moved with their row, column or renamed
 * sheet. `context.columns` is set when a column moved on any sheet. The short comparison below knows rows only.
 */
export function sameFormula(before, after, context) {
  if (before === after) return true
  if (!context.columns) {
    const fast = sameSimpleFormula(before, after, context.sheet(null).matches)
    if (fast !== -1) return fast === 1
  }
  const bt = parseFormula(before)
  const at = parseFormula(after)
  if (bt.length !== at.length) return false
  let hasPrev = false
  let prevBSheet = null
  let prevASheet = null
  let afterColon = false
  for (let i = 0; i < bt.length; i += 1) {
    const b = bt[i]
    const a = at[i]
    if (b.type !== a.type) return false
    if (b.type === 'raw') {
      if (b.text !== a.text) return false
      if (b.text === ':' && hasPrev) {
        afterColon = true
      } else {
        hasPrev = false
        prevBSheet = null
        prevASheet = null
        afterColon = false
      }
      continue
    }
    if ((b.sheet === null) !== (a.sheet === null)) return false
    const effB = b.sheet !== null ? b.sheet : afterColon ? prevBSheet : null
    const effA = a.sheet !== null ? a.sheet : afterColon ? prevASheet : null
    const target = matchSheet(context, effB, effA)
    if (!target) return false
    if (b.type === 'cell' && target.matchesRange && isCellRange(bt, i) && isCellRange(at, i)) {
      const b2 = bt[i + 2]
      const a2 = at[i + 2]
      if ((b2.sheet === null) !== (a2.sheet === null)) return false
      if (!sameRowEnds(target, b, b2, a, a2) && !sameRowEnds(target, b, b2, a2, a)) return false
      if (!sameColumnRange(target, b.col, b.colAbs, b2.col, b2.colAbs, a.col, a.colAbs, a2.col, a2.colAbs)) return false
      i += 2
    } else if (b.type === 'cell') {
      if (b.colAbs !== a.colAbs || b.rowAbs !== a.rowAbs) return false
      if (!sameColumn(target, b.col, a.col) || !target.matches(b.row, a.row)) return false
    } else if (b.type === 'rowRange') {
      if (b.r1Abs !== a.r1Abs || b.r2Abs !== a.r2Abs) return false
      if (!target.matches(b.r1, a.r1) || !target.matches(b.r2, a.r2)) return false
    } else if (!sameColumnRange(target, b.c1, b.c1Abs, b.c2, b.c2Abs, a.c1, a.c1Abs, a.c2, a.c2Abs)) {
      return false
    }
    hasPrev = true
    prevBSheet = effB
    prevASheet = effA
    afterColon = false
  }
  return true
}
