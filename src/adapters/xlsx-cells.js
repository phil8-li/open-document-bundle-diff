import { hash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { isUint8Array } from '../bytes.js'
import { isPlainObject } from '../validation.js'
import { parseOptions } from './common.js'
import { inflateRawChunks } from './inflate.js'
import { OfficePackage, attributeOf } from './ooxml.js'
import { FLAG_FORMULA, FLAG_ONE_CELL, FLAG_SMALL, MAX_GAP_CELLS, MAX_GAP_PAIRS, alignRows, getBit, pairRows, releaseArray } from './xlsx-align.js'
import { alignColumns as alignSheetColumns, createColumnSketch, cutHeader, matchesColumn, matchesRange, otherColumn, referenceColumn, referenceRange, runOf, sharedColumn } from './xlsx-columns.js'
import { MAX_COL, MAX_ROW, colToNumber, expandFormula, formulaShape, formulaSkeleton, formulaSkeletonText, numberToCol, parseFormula, relativeRowBounds, sameFormula } from './xlsx-formula.js'
import { localName } from './xml.js'
import { createXmlParser } from './xml-stream.js'

const CFB_SIGNATURE = Buffer.from('d0cf11e0a1b11ae1', 'hex')
const ENCRYPTED_STREAM = Buffer.from('EncryptedPackage', 'utf16le')
const DEFAULT_MAX_CELLS = 2_000_000
const DEFAULT_MAX_CHANGES = 100_000
const CHUNK_BYTES = 64 * 1024
const MAX_TEXT = 4_000_000
const MAX_ROW_DISPLAY_CELLS = 50
const OPTION_KEYS = new Set(['alignColumns', 'limits', 'maxChanges', 'signal'])
const VALID_CELL_TYPES = new Set(['n', 's', 'inlineStr', 'str', 'b', 'e', 'd'])
const WORKSHEET_REL = /\/worksheet$/i
const NON_WORKSHEET_REL = /\/(?:chartsheet|dialogsheet|xlMacrosheet|macrosheet)$/i
const XML_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
const KEEP_SUMMARY_ROW_LIMIT = 100_000

const invalidDoc = () => new Error('invalid office document')
const invalidZip = () => new Error('invalid zip archive')
const tooLong = () => new Error('document exceeds text limit')
const detach = (text) => (text === null || text.length < 13 ? text : Buffer.from(text, 'utf8').toString('utf8'))

const isPasswordProtected = (bytes) => bytes.subarray(0, 8).equals(CFB_SIGNATURE) && bytes.includes(ENCRYPTED_STREAM)
const isAbortSignal = (value) =>
  typeof value === 'object' &&
  value !== null &&
  typeof value.aborted === 'boolean' &&
  typeof value.throwIfAborted === 'function' &&
  typeof value.addEventListener === 'function'

const setBit = (bits, i) => {
  bits[i >>> 5] |= 1 << (i & 31)
}

function parseCompareOptions(options) {
  if (options === undefined) {
    return { limits: parseOptions({ scope: '_', bundle: '_', version: '_', limits: { maxCells: DEFAULT_MAX_CELLS } }).limits, maxChanges: DEFAULT_MAX_CHANGES, signal: null, alignColumns: false }
  }
  if (!isPlainObject(options)) throw new Error('invalid options')
  for (const key of Object.keys(options)) if (!OPTION_KEYS.has(key)) throw new Error('invalid options')
  const { limits = {}, maxChanges = DEFAULT_MAX_CHANGES, signal = null, alignColumns = false } = options
  if (typeof alignColumns !== 'boolean') throw new Error('invalid options')
  if (!Number.isSafeInteger(maxChanges) || maxChanges <= 0) throw new Error('invalid options')
  if (signal !== null && !isAbortSignal(signal)) throw new Error('invalid options')
  if (!isPlainObject(limits)) throw new Error('invalid options')
  const merged = Object.hasOwn(limits, 'maxCells') ? limits : { maxCells: DEFAULT_MAX_CELLS, ...limits }
  const parsed = parseOptions({ scope: '_', bundle: '_', version: '_', limits: merged })
  return { limits: parsed.limits, maxChanges, signal, alignColumns }
}

/** Wraps caller bytes without copying them; callers must not mutate them until the promise settles. */
function asBufferView(input, limits) {
  if (!isUint8Array(input)) throw new Error('invalid document input')
  if (input.byteLength > limits.maxBytes) throw new Error('document exceeds maxBytes')
  return Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
}

function openWorkbook(bytes, limits) {
  const pkg = new OfficePackage(bytes, limits)
  const workbook = pkg.mainPart()
  const events = [...pkg.events(workbook)]
  const root = events[0]
  if (!root || root.type !== 'open') throw invalidDoc()
  const rootName = localName(root.name)
  if (rootName === 'document') throw new Error('unexpected document format')
  if (rootName !== 'workbook') throw new Error('unsupported document format')

  const relationships = pkg.relationships(workbook)
  const partOf = ({ target }) => {
    const part = target === null ? undefined : pkg.find(target)
    if (!part) throw invalidDoc()
    return part
  }
  const ofType = (suffix) => [...relationships.values()].find((rel) => !rel.external && rel.type.endsWith(suffix))
  const stringsLink = ofType('/sharedStrings')
  const chainLink = ofType('/calcChain')
  const stringsPart = stringsLink && partOf(stringsLink)
  const stringsEntry = stringsPart ? pkg.entries.get(stringsPart) : null
  if (stringsPart && !stringsEntry) throw invalidDoc()

  const sheets = []
  const sheetIds = new Set()
  const sheetNames = new Set()
  const covered = new Set([stringsPart, chainLink?.target && pkg.find(chainLink.target)])
  let sheetCount = 0
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event.type !== 'open' || localName(event.name) !== 'sheet') continue
    if (sheetCount === limits.maxSheets) throw new Error('document exceeds maxSheets')
    sheetCount += 1
    const name = event.attributes.get('name')
    const sheetId = event.attributes.get('sheetId')
    const state = event.attributes.get('state') ?? 'visible'
    const relationship = relationships.get(attributeOf(event.attributes, 'id'))
    if (!name?.trim() || !sheetId || !relationship || relationship.external) throw invalidDoc()
    const lowerName = name.toLowerCase()
    const part = partOf(relationship)
    if (sheetIds.has(sheetId) || sheetNames.has(lowerName) || covered.has(part)) throw invalidDoc()
    const entry = pkg.entries.get(part)
    if (!entry) throw invalidDoc()
    sheetIds.add(sheetId)
    sheetNames.add(lowerName)
    covered.add(part)
    // Chart, dialog and macro sheets hold no worksheet grid; bundle reports still track them under otherParts.
    if (NON_WORKSHEET_REL.test(relationship.type)) continue
    if (!WORKSHEET_REL.test(relationship.type)) throw invalidDoc()
    sheets.push({ index: sheets.length, sheetId, name, state, part, entry, totalCells: 0, cellsCounted: false, columns: null })
  }
  return { sheets, stringsEntry }
}

/** Streams a ZIP entry in bounded chunks and checks uncompressed byte count and CRC-32 at the end. */
async function* streamEntry(entry, signal) {
  let crc = 0
  let total = 0
  if (entry.method === 0) {
    let yieldAt = 0
    for (let at = 0; at < entry.raw.length; at += CHUNK_BYTES) {
      signal?.throwIfAborted()
      const chunk = entry.raw.subarray(at, Math.min(entry.raw.length, at + CHUNK_BYTES))
      crc = crc32(chunk, crc)
      total += chunk.length
      yield chunk
      yieldAt += 1
      if (signal && (yieldAt & 7) === 0) await new Promise((resolve) => setTimeout(resolve, 0))
    }
  } else {
    try {
      for await (const chunk of inflateRawChunks(entry.raw, { size: entry.size })) {
        signal?.throwIfAborted()
        crc = crc32(chunk, crc)
        total += chunk.length
        if (total > entry.size) throw invalidZip()
        yield chunk
      }
    } catch (error) {
      if (signal?.aborted) throw error
      if (error instanceof Error && error.message === 'invalid zip archive') throw error
      throw invalidZip()
    }
  }
  if (total !== entry.size || crc !== entry.crc) throw invalidZip()
}

const encoder = new TextEncoder()
const u32Hex = (n) => (n >>> 0).toString(16).padStart(8, '0')
const hexDigit = (c) => (c <= 57 ? c - 48 : (c | 32) - 87)
const hexU32 = (s, o) =>
  ((hexDigit(s.charCodeAt(o)) << 28) |
    (hexDigit(s.charCodeAt(o + 1)) << 24) |
    (hexDigit(s.charCodeAt(o + 2)) << 20) |
    (hexDigit(s.charCodeAt(o + 3)) << 16) |
    (hexDigit(s.charCodeAt(o + 4)) << 12) |
    (hexDigit(s.charCodeAt(o + 5)) << 8) |
    (hexDigit(s.charCodeAt(o + 6)) << 4) |
    hexDigit(s.charCodeAt(o + 7))) >>>
  0

const hashBytesInto = (bytes, target, off, words) => {
  const hex = hash('sha256', bytes, 'hex')
  for (let i = 0; i < words; i += 1) target[off + i] = hexU32(hex, i * 8)
}

function createByteWriter(initial = 4096) {
  let bytes = new Uint8Array(initial)
  let view = new DataView(bytes.buffer)
  let len = 0
  const ensure = (extra) => {
    const need = len + extra
    if (need <= bytes.length) return
    let next = bytes.length
    while (next < need) next = next < 1_048_576 ? next * 2 : next + 1_048_576
    const grown = new Uint8Array(next)
    grown.set(bytes.subarray(0, len))
    bytes = grown
    view = new DataView(bytes.buffer)
  }
  return {
    get bytes() { return bytes },
    get length() { return len },
    reset() {
      len = 0
      if (bytes.length > 262_144) {
        bytes = new Uint8Array(initial)
        view = new DataView(bytes.buffer)
      }
    },
    u8(v) { ensure(1); bytes[len] = v; len += 1 },
    u32(v) { ensure(4); view.setUint32(len, v, true); len += 4 },
    f64(v) { ensure(8); view.setFloat64(len, v, true); len += 8 },
    utf8(text) {
      if (text.length === 0) return 0
      ensure(text.length * 3)
      const { written } = encoder.encodeInto(text, bytes.subarray(len))
      len += written
      return written
    },
    utf8Prefixed(text) {
      ensure(4 + text.length * 3)
      const pos = len
      const { written } = encoder.encodeInto(text, bytes.subarray(pos + 4))
      view.setUint32(pos, written, true)
      len = pos + 4 + written
    },
    reserve(n) {
      ensure(n)
      const pos = len
      len += n
      return pos
    },
    writeU32At(pos, v) { view.setUint32(pos, v, true) },
  }
}

const hashHex128 = (text, scratch) => {
  if (!scratch) return hash('sha256', text, 'hex').slice(0, 32)
  scratch.reset()
  const n = scratch.utf8(text)
  return hash('sha256', scratch.bytes.subarray(0, n), 'hex').slice(0, 32)
}
const hashTextInto = (text, scratch, target, off, words) => {
  scratch.reset()
  const n = scratch.utf8(text)
  hashBytesInto(scratch.bytes.subarray(0, n), target, off, words)
}
const stringKeyHex = (strings, index) => {
  const off = index * 4
  const h = strings.hashes
  return u32Hex(h[off]) + u32Hex(h[off + 1]) + u32Hex(h[off + 2]) + u32Hex(h[off + 3])
}

/** Pass 0: streams sharedStrings.xml and keeps only a 128-bit hash per string (excluding phonetic `rPh`). */
async function readSharedStringHashes(entry, signal) {
  if (!entry) return { count: 0, hashes: new Uint32Array(0) }
  let cap = Math.max(64, Math.min(262_144, Math.floor(entry.size / 16) + 16))
  const maxBytes = Math.max(cap * 16, Math.min(64 * 1024 * 1024, Math.ceil(entry.size / 9) * 16 + 1024))
  let buf = new ArrayBuffer(cap * 16, { maxByteLength: maxBytes })
  let hashes = new Uint32Array(buf)
  const scratch = createByteWriter(4096)
  let count = 0
  let inSi = false
  let inText = false
  let skipDepth = 0
  let current = ''

  const parser = createXmlParser({
    onOpen(name) {
      const local = localName(name)
      if (!inSi) {
        if (local === 'si') {
          inSi = true
          inText = false
          skipDepth = 0
          current = ''
        }
        return
      }
      if (skipDepth > 0) {
        skipDepth += 1
        return
      }
      if (local === 'rPh' || local === 'phoneticPr') {
        skipDepth = 1
        return
      }
      if (local === 't') inText = true
    },
    onClose(name) {
      if (!inSi) return
      const local = localName(name)
      if (skipDepth > 0) {
        skipDepth -= 1
        return
      }
      if (local === 't') {
        inText = false
      } else if (local === 'si') {
        if (count === cap) {
          cap = Math.ceil(cap * 1.5)
          if (cap * 16 <= buf.maxByteLength) {
            buf.resize(cap * 16)
          } else {
            const nextBuf = new ArrayBuffer(cap * 16, { maxByteLength: cap * 32 })
            const next = new Uint32Array(nextBuf)
            next.set(hashes)
            buf.resize(0)
            buf = nextBuf
            hashes = next
          }
        }
        hashTextInto(current, scratch, hashes, count * 4, 4)
        count += 1
        inSi = false
        current = ''
      }
    },
    onText(text) {
      if (!inText) return
      if (current.length + text.length > MAX_TEXT) throw tooLong()
      current += text
    },
  })

  for await (const chunk of streamEntry(entry, signal)) parser.pushBytes(chunk)
  parser.end()
  if (count * 16 < buf.byteLength) buf.resize(count * 16)
  return { count, hashes }
}

/** Pass 3: streams sharedStrings.xml once and fills only the string indices referenced by listed changes. */
async function fillSharedStrings(entry, needed, signal) {
  if (!entry || needed.size === 0) return
  let index = 0
  let remaining = needed.size
  let inSi = false
  let inText = false
  let skipDepth = 0
  let wanted = false
  let current = ''

  const parser = createXmlParser({
    onOpen(name) {
      const local = localName(name)
      if (!inSi) {
        if (local === 'si') {
          inSi = true
          inText = false
          skipDepth = 0
          wanted = needed.has(index)
          current = ''
        }
        return
      }
      if (!wanted) return
      if (skipDepth > 0) {
        skipDepth += 1
        return
      }
      if (local === 'rPh' || local === 'phoneticPr') {
        skipDepth = 1
        return
      }
      if (local === 't') inText = true
    },
    onClose(name) {
      if (!inSi) return
      const local = localName(name)
      if (wanted && skipDepth > 0) {
        skipDepth -= 1
        return
      }
      if (wanted && local === 't') {
        inText = false
      } else if (local === 'si') {
        if (wanted) {
          const targets = needed.get(index)
          const value = detach(current)
          for (let i = 0; i < targets.length; i += 1) {
            const [obj, prop] = targets[i]
            obj[prop] = value
          }
          needed.delete(index)
          remaining -= 1
        }
        index += 1
        inSi = false
        wanted = false
        current = ''
      }
    },
    onText(text) {
      if (!wanted || !inText) return
      if (current.length + text.length > MAX_TEXT) throw tooLong()
      current += text
    },
  })

  for await (const chunk of streamEntry(entry, signal)) parser.pushBytes(chunk)
  parser.end()
  if (remaining > 0) throw invalidDoc()
}

function parseCellRef(ref) {
  let split = 0
  while (split < ref.length && split < 3) {
    const ch = ref.charCodeAt(split)
    if ((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122)) split += 1
    else break
  }
  if (split === 0 || split === ref.length) throw invalidDoc()
  const col = colToNumber(ref, 0, split)
  if (col === 0) throw invalidDoc()
  if (ref.charCodeAt(split) === 48) throw invalidDoc()
  let row = 0
  for (let i = split; i < ref.length; i += 1) {
    const d = ref.charCodeAt(i) - 48
    if (d < 0 || d > 9) throw invalidDoc()
    row = row * 10 + d
    if (row > MAX_ROW) throw invalidDoc()
  }
  if (row === 0) throw invalidDoc()
  return { col, row }
}

function parseRowNumber(raw) {
  if (!raw || raw.charCodeAt(0) === 48) throw invalidDoc()
  let row = 0
  for (let i = 0; i < raw.length; i += 1) {
    const d = raw.charCodeAt(i) - 48
    if (d < 0 || d > 9) throw invalidDoc()
    row = row * 10 + d
    if (row > MAX_ROW) throw invalidDoc()
  }
  if (row === 0) throw invalidDoc()
  return row
}

function parseSharedIndex(raw, count) {
  if (raw.length === 0) return -1
  let idx = 0
  for (let i = 0; i < raw.length; i += 1) {
    const d = raw.charCodeAt(i) - 48
    if (d < 0 || d > 9) throw invalidDoc()
    idx = idx * 10 + d
    if (idx >= count) throw invalidDoc()
  }
  return idx
}

const cellKeyString = (col, typeTag, valKey, skel) => `${col}:${typeTag}:${valKey.length}:${valKey}:${skel.length}:${skel}`
const cellRefString = (col, row) => `${numberToCol(col)}${row}`
/** The place of an empty cell. A column pushed past the last one of a sheet has none. */
const partnerRef = (col, row) => (col > MAX_COL ? null : cellRefString(col, row))

/**
 * Creates XML handlers for one worksheet pass. Shared formulas are always tracked even on skipped rows.
 * `columns` is `null`, or `{ axis, columnOf, rangeOf }` once a column moved in the workbook. Then rows are hashed and
 * compared by shared column, and cells of added or removed columns are left out of both.
 */
function makeSheetHandlers({ strings, budget, formulaBudget, mode, wantRow, onRow, columns = null }) {
  // mode: 'columns' (column sketch), 'hash' (Pass 1), 'keys' (Pass 1.5),
  // 'full' (Pass 2; wantRow returns 0 skip, 1 formulasOnly, 2 full)
  const wholeSheet = mode === 'hash' || mode === 'columns'
  const axis = columns === null ? null : columns.axis
  const skeletonOf = (tokens) => (mode === 'columns' ? formulaShape(tokens) : formulaSkeleton(tokens, columns))
  const skeletonOfText = (text) => (mode === 'columns' || columns !== null ? skeletonOf(parseFormula(text)) : formulaSkeletonText(text))
  const sharedFormulas = new Map()
  // Only cache short strings (<= 12 chars) so V8 SlicedString cannot pin 64 KB XML chunks.
  const shortInlineHash = mode === 'full' ? null : new Map()
  const scratch = mode === 'full' ? null : createByteWriter(4096)
  const rowWriter = mode === 'hash' ? createByteWriter(4096) : null
  const tmpHash = wholeSheet ? new Uint32Array(4) : null
  const numberBits = mode === 'columns' ? new DataView(new ArrayBuffer(8)) : null
  const cellEnds = mode === 'hash' ? [] : null
  let maxSharedLen = 0
  let depth = 0
  let sheetDataDepth = 0
  let inRow = false
  let inCell = false
  let childMode = 0 // 0 none, 1 v, 2 f, 3 is
  let inIsText = false
  let isSkipDepth = 0

  let prevRowNum = 0
  let curRowNum = 0
  let rowIndex = 0
  let captureMode = wholeSheet ? 2 : 0 // 0 skip, 1 formulasOnly, 2 full
  let implicitCol = 0
  let prevCol = 0
  let rowNonEmpty = 0
  let rowUnsorted = false
  let rowHasFormula = false
  const rowCols = []
  const rowKeys = []
  const rowCells = []
  // Column sketch only: 64-bit content hashes, formula hashes, values, shared-string indices and text marks of the row.
  const rowA = []
  const rowB = []
  const rowFormulas = []
  const rowValues = []
  const rowStrings = []
  const rowIsText = []

  let cellCol = 0
  let cellAttrType = ''
  let hasV = false
  let vText = ''
  let hasF = false
  let fType = ''
  let fSi = ''
  let fHasRef = false
  let fText = ''
  let hasIs = false
  let isText = ''

  const inlineHashHexFor = (text) => {
    if (text.length > 12) return hashHex128(text, scratch)
    let cached = shortInlineHash.get(text)
    if (cached === undefined) {
      if (shortInlineHash.size >= 256) shortInlineHash.clear()
      cached = hashHex128(text, scratch)
      shortInlineHash.set(text, cached)
    }
    return cached
  }
  const inlineHashWordsInto = (text, target) => {
    if (text.length > 12) {
      hashTextInto(text, scratch, target, 0, 4)
      return
    }
    let cached = shortInlineHash.get(text)
    if (cached === undefined) {
      if (shortInlineHash.size >= 256) shortInlineHash.clear()
      cached = new Uint32Array(4)
      hashTextInto(text, scratch, cached, 0, 4)
      shortInlineHash.set(text, cached)
    }
    target[0] = cached[0]
    target[1] = cached[1]
    target[2] = cached[2]
    target[3] = cached[3]
  }

  const chargeFormula = (chars) => {
    if (!formulaBudget || chars <= 0) return
    formulaBudget.remaining -= chars
    if (formulaBudget.remaining < 0) throw new Error('document exceeds maxUncompressedBytes')
  }

  function finishCell() {
    let formula = null
    let skeleton = ''
    let cellSkelHash = null
    let cellSkelHex = ''
    let isFormula = false
    if (hasF) {
      if (fType === 'shared') {
        if (!fSi) throw invalidDoc()
        if (fHasRef) {
          const clean = detach(fText.startsWith('=') ? fText.slice(1) : fText)
          const tokens = parseFormula(clean)
          const bounds = relativeRowBounds(tokens)
          let skel = ''
          let skelHash = null
          let skelHex = ''
          if (mode !== 'full') {
            skel = skeletonOf(tokens)
            skelHash = new Uint32Array(4)
            hashTextInto(skel, scratch, skelHash, 0, 4)
            if (mode === 'keys') skelHex = u32Hex(skelHash[0]) + u32Hex(skelHash[1]) + u32Hex(skelHash[2]) + u32Hex(skelHash[3])
          }
          sharedFormulas.set(fSi, { row: curRowNum, col: cellCol, tokens, textLen: clean.length, skelHash, skelHex, minRel: bounds.min, maxRel: bounds.max })
          if (clean.length > maxSharedLen) maxSharedLen = clean.length
          formula = clean
          skeleton = skel
          cellSkelHash = skelHash
          cellSkelHex = skelHex
          isFormula = true
        } else {
          const master = sharedFormulas.get(fSi)
          if (!master) throw invalidDoc()
          isFormula = true
          const dRow = curRowNum - master.row
          const dCol = cellCol - master.col
          if (mode === 'full' && captureMode > 0) {
            chargeFormula(master.textLen)
            formula = expandFormula(master.tokens, dRow, dCol)
            if (formula.length > master.textLen) chargeFormula(formula.length - master.textLen)
          } else if (captureMode > 0) {
            if (mode === 'columns' || (dCol === 0 && (master.maxRel === 0 || (master.minRel + dRow >= 1 && master.maxRel + dRow <= MAX_ROW)))) {
              cellSkelHash = master.skelHash
              cellSkelHex = master.skelHex
            } else {
              chargeFormula(master.textLen)
              const expanded = expandFormula(master.tokens, dRow, dCol)
              if (expanded.length > master.textLen) chargeFormula(expanded.length - master.textLen)
              skeleton = skeletonOfText(expanded)
            }
          }
        }
      } else if (fText.length > 0) {
        isFormula = true
        if (captureMode > 0) {
          const clean = fText.startsWith('=') ? fText.slice(1) : fText
          if (mode === 'full') formula = detach(clean)
          else if (mode === 'columns') skeleton = clean
          else skeleton = skeletonOfText(clean)
        }
      }
    }

    const t = cellAttrType
    let hasValue = false
    let type = 'empty'
    let typeTag = '0'
    let value = null
    let sIdx = -1
    let valKey = ''

    const wantValue = captureMode === 2 || (captureMode === 1 && isFormula)
    let typeCode = 0
    if (t === '' || t === 'n') {
      if (hasV && vText.length > 0) {
        const needsTrim = vText.charCodeAt(0) <= 32 || vText.charCodeAt(vText.length - 1) <= 32
        const rawNum = needsTrim ? vText.trim() : vText
        if (rawNum.length > 0) {
          hasValue = true
          if (wantValue || wholeSheet) {
            if (!XML_NUMBER.test(rawNum)) throw invalidDoc()
            const num = Number(rawNum)
            if (!Number.isFinite(num)) throw invalidDoc()
            const norm = num === 0 ? 0 : num
            type = 'number'
            typeTag = 'n'
            typeCode = 1
            value = norm
            if (mode === 'keys' && wantValue) valKey = String(norm)
          }
        }
      }
    } else if (t === 's') {
      if (hasV && vText.length > 0) {
        hasValue = true
        if (wantValue || wholeSheet) {
          const idx = parseSharedIndex(vText, strings.count)
          if (idx >= 0) {
            type = 'text'
            typeTag = 't'
            typeCode = 2
            sIdx = idx
            if (mode === 'keys' && wantValue) valKey = stringKeyHex(strings, idx)
          }
        }
      }
    } else if (t === 'inlineStr') {
      if (hasIs) {
        hasValue = true
        if (wantValue) {
          type = 'text'
          typeTag = 't'
          typeCode = 2
          if (mode === 'full') value = detach(isText)
          else if (mode === 'keys') valKey = inlineHashHexFor(isText)
          else value = isText
        }
      }
    } else if (t === 'str') {
      if (hasV) {
        hasValue = true
        if (wantValue) {
          type = 'text'
          typeTag = 't'
          typeCode = 2
          if (mode === 'full') value = detach(vText)
          else if (mode === 'keys') valKey = inlineHashHexFor(vText)
          else value = vText
        }
      }
    } else if (t === 'b') {
      if (hasV && vText.length > 0) {
        hasValue = true
        if (wantValue || wholeSheet) {
          if (vText === '1' || vText === 'true') value = true
          else if (vText === '0' || vText === 'false') value = false
          else throw invalidDoc()
          type = 'boolean'
          typeTag = 'b'
          typeCode = 3
          if (mode === 'keys' && wantValue) valKey = value ? '1' : '0'
        }
      }
    } else if (t === 'e') {
      if (hasV && vText.length > 0) {
        hasValue = true
        if (wantValue) {
          type = 'error'
          typeTag = 'e'
          typeCode = 4
          if (mode === 'full') value = detach(vText)
          else if (mode === 'keys') valKey = vText
          else value = vText
        }
      }
    } else if (t === 'd') {
      if (hasV && vText.length > 0) {
        hasValue = true
        if (wantValue) {
          type = 'date'
          typeTag = 'd'
          typeCode = 5
          if (mode === 'full') value = detach(vText)
          else if (mode === 'keys') valKey = vText
          else value = vText
        }
      }
    }

    if (!hasValue && !isFormula) return
    if (cellCol <= prevCol) rowUnsorted = true
    prevCol = cellCol
    let col = cellCol // shared column
    let other = cellCol // column on the other side, or 0
    if (axis !== null) {
      const run = runOf(axis, cellCol)
      col = sharedColumn(axis, run, cellCol)
      other = otherColumn(axis, run, cellCol)
      if (other === 0) {
        // Kept for the display of whole rows only. The column has its own entry.
        if (mode === 'full' && captureMode === 2) rowCells.push({ col: cellCol, shared: col, other, type, value, sIdx, valKey: '', formula })
        return
      }
    }
    rowNonEmpty += 1
    if (isFormula) rowHasFormula = true
    if (!wantValue) return

    if (mode === 'columns') {
      // A formula is known by its text without references. That text also stands in for a result that was not saved.
      if (isFormula) {
        if (cellSkelHash !== null) tmpHash.set(cellSkelHash)
        else hashTextInto(skeletonOfText(skeleton), scratch, tmpHash, 0, 2)
      }
      rowFormulas.push(isFormula ? (tmpHash[0] | 1) >>> 0 : 0)
      if (typeCode === 1) {
        numberBits.setFloat64(0, value)
        tmpHash[0] = numberBits.getUint32(0)
        tmpHash[1] = numberBits.getUint32(4)
      } else if (typeCode === 2) {
        if (sIdx >= 0) {
          tmpHash[0] = strings.hashes[sIdx * 4]
          tmpHash[1] = strings.hashes[sIdx * 4 + 1]
        } else {
          inlineHashWordsInto(value, tmpHash)
        }
      } else if (typeCode === 3) {
        tmpHash[0] = value ? 1 : 0
        tmpHash[1] = 0
      } else if (typeCode !== 0) {
        hashTextInto(value, scratch, tmpHash, 0, 2)
      }
      rowCols.push(cellCol)
      rowA.push(tmpHash[0])
      rowB.push((tmpHash[1] ^ Math.imul(typeCode + 1, 0x9e3779b1)) >>> 0)
      rowValues.push(value)
      rowStrings.push(sIdx)
      rowIsText.push(typeCode === 2)
    } else if (mode === 'hash') {
      rowWriter.u32(col)
      rowWriter.u8(typeCode)
      if (typeCode === 1) {
        rowWriter.f64(value)
      } else if (typeCode === 2) {
        if (sIdx >= 0) {
          const off = sIdx * 4
          const h = strings.hashes
          rowWriter.u32(h[off])
          rowWriter.u32(h[off + 1])
          rowWriter.u32(h[off + 2])
          rowWriter.u32(h[off + 3])
        } else {
          inlineHashWordsInto(value, tmpHash)
          rowWriter.u32(tmpHash[0])
          rowWriter.u32(tmpHash[1])
          rowWriter.u32(tmpHash[2])
          rowWriter.u32(tmpHash[3])
        }
      } else if (typeCode === 3) {
        rowWriter.u8(value ? 1 : 0)
      } else if (typeCode === 4 || typeCode === 5) {
        rowWriter.utf8Prefixed(value)
      }
      if (isFormula) {
        rowWriter.u8(1)
        const sh = cellSkelHash ?? (hashTextInto(skeleton, scratch, tmpHash, 0, 4), tmpHash)
        rowWriter.u32(sh[0])
        rowWriter.u32(sh[1])
        rowWriter.u32(sh[2])
        rowWriter.u32(sh[3])
      } else {
        rowWriter.u8(0)
      }
      rowCols.push(col)
      cellEnds.push(rowWriter.length)
    } else if (mode === 'full') {
      rowCells.push({ col: cellCol, shared: col, other, type, value, sIdx, valKey: '', formula })
    } else {
      const skelKey = isFormula ? (cellSkelHex || hashHex128(skeleton, scratch)) : ''
      rowCols.push(col)
      rowKeys.push(cellKeyString(col, typeTag, valKey, skelKey))
    }
  }

  function finishRow() {
    if (rowNonEmpty === 0) return
    if (captureMode > 0) {
      if (mode === 'columns') {
        if (!onRow(curRowNum, rowCols.length, rowCols, rowA, rowB, rowFormulas, rowValues, rowStrings, rowIsText)) throw invalidDoc()
      } else if (mode === 'hash') {
        const n = rowCols.length
        const totalBytes = rowWriter.length
        if (rowUnsorted && n > 1) {
          const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => rowCols[a] - rowCols[b])
          const sorted = new Uint8Array(totalBytes)
          const src = rowWriter.bytes
          let pos = 0
          let firstEnd = 0
          for (let i = 0; i < n; i += 1) {
            const idx = order[i]
            if (i > 0 && rowCols[idx] === rowCols[order[i - 1]]) throw invalidDoc()
            const start = idx === 0 ? 0 : cellEnds[idx - 1]
            const end = cellEnds[idx]
            sorted.set(src.subarray(start, end), pos)
            pos += end - start
            if (i === 0) firstEnd = pos
          }
          onRow(rowIndex, curRowNum, sorted, firstEnd, pos, n, rowHasFormula)
        } else {
          onRow(rowIndex, curRowNum, rowWriter.bytes, cellEnds[0], totalBytes, n, rowHasFormula)
        }
        rowWriter.reset()
        rowCols.length = 0
        cellEnds.length = 0
      } else if (mode === 'full') {
        if (rowUnsorted && rowCells.length > 1) {
          rowCells.sort((a, b) => a.col - b.col)
          for (let i = 1; i < rowCells.length; i += 1) {
            if (rowCells[i].col === rowCells[i - 1].col) throw invalidDoc()
          }
        }
        onRow({ index: rowIndex, rowNum: curRowNum, totalCells: rowNonEmpty, cells: rowCells.slice() })
        rowCells.length = 0
      } else {
        const n = rowCols.length
        if (rowUnsorted && n > 1) {
          const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => rowCols[a] - rowCols[b])
          const sCols = new Array(n)
          const sKeys = new Array(n)
          for (let i = 0; i < n; i += 1) {
            sCols[i] = rowCols[order[i]]
            sKeys[i] = rowKeys[order[i]]
            if (i > 0 && sCols[i] === sCols[i - 1]) throw invalidDoc()
          }
          for (let i = 0; i < n; i += 1) {
            rowCols[i] = sCols[i]
            rowKeys[i] = sKeys[i]
          }
        }
        const cols = new Int32Array(n)
        const keys = new Array(n)
        for (let i = 0; i < n; i += 1) {
          cols[i] = rowCols[i]
          keys[i] = detach(rowKeys[i])
        }
        onRow({ index: rowIndex, rowNum: curRowNum, cols, keys })
        rowCols.length = 0
        rowKeys.length = 0
      }
    }
    rowIndex += 1
  }

  return {
    getMaxSharedLen() { return maxSharedLen },
    onOpen(name, attrs) {
      depth += 1
      const local = localName(name)
      if (depth === 1 && local !== 'worksheet') throw invalidDoc()
      if (sheetDataDepth === 0) {
        if (local === 'sheetData') sheetDataDepth = depth
        return
      }
      if (!inRow) {
        if (depth === sheetDataDepth + 1 && local === 'row') {
          const rAttr = attrs.get('r')
          curRowNum = rAttr !== undefined ? parseRowNumber(rAttr) : prevRowNum + 1
          if (curRowNum <= prevRowNum || curRowNum > MAX_ROW) throw invalidDoc()
          prevRowNum = curRowNum
          inRow = true
          implicitCol = 0
          prevCol = 0
          rowNonEmpty = 0
          rowUnsorted = false
          rowHasFormula = false
          rowCols.length = 0
          rowKeys.length = 0
          rowCells.length = 0
          if (mode === 'columns') rowA.length = rowB.length = rowFormulas.length = rowValues.length = rowStrings.length = rowIsText.length = 0
          if (rowWriter) { rowWriter.reset(); cellEnds.length = 0 }
          captureMode = wholeSheet ? 2 : Number(wantRow(rowIndex))
        }
        return
      }
      if (!inCell) {
        if (depth === sheetDataDepth + 2 && local === 'c') {
          if (budget) {
            budget.remaining -= 1
            if (budget.remaining < 0) throw new Error('document exceeds maxCells')
          }
          const ref = attrs.get('r')
          if (ref !== undefined) {
            const parsed = parseCellRef(ref)
            if (parsed.row !== curRowNum) throw invalidDoc()
            cellCol = parsed.col
          } else {
            cellCol = implicitCol + 1
            if (cellCol > MAX_COL) throw invalidDoc()
          }
          implicitCol = cellCol
          const t = attrs.get('t') ?? ''
          if (t !== '' && !VALID_CELL_TYPES.has(t)) throw invalidDoc()
          cellAttrType = t
          inCell = true
          childMode = 0
          hasV = false
          vText = ''
          hasF = false
          fType = ''
          fSi = ''
          fHasRef = false
          fText = ''
          hasIs = false
          isText = ''
          inIsText = false
          isSkipDepth = 0
        }
        return
      }
      if (childMode === 0 && depth === sheetDataDepth + 3) {
        if (local === 'v') {
          childMode = 1
          hasV = true
        } else if (local === 'f') {
          childMode = 2
          hasF = true
          fType = attrs.get('t') ?? ''
          fSi = attrs.get('si') ?? ''
          fHasRef = attrs.has('ref')
        } else if (local === 'is') {
          childMode = 3
          hasIs = true
        }
      } else if (childMode === 3) {
        if (isSkipDepth > 0) {
          isSkipDepth += 1
        } else if (local === 'rPh' || local === 'phoneticPr') {
          isSkipDepth = 1
        } else if (local === 't') {
          inIsText = true
        }
      }
    },
    onClose(name) {
      const local = localName(name)
      if (childMode === 3) {
        if (depth === sheetDataDepth + 3) {
          childMode = 0
          inIsText = false
          isSkipDepth = 0
        } else if (isSkipDepth > 0) {
          isSkipDepth -= 1
        } else if (local === 't') {
          inIsText = false
        }
      } else if ((childMode === 1 || childMode === 2) && depth === sheetDataDepth + 3) {
        childMode = 0
      } else if (inCell && depth === sheetDataDepth + 2) {
        finishCell()
        inCell = false
      } else if (inRow && depth === sheetDataDepth + 1) {
        finishRow()
        inRow = false
      } else if (sheetDataDepth > 0 && depth === sheetDataDepth) {
        sheetDataDepth = 0
      }
      depth -= 1
    },
    onText(text) {
      if (childMode === 1) {
        if (vText.length + text.length > MAX_TEXT) throw tooLong()
        vText += text
      } else if (childMode === 2) {
        if (fText.length + text.length > MAX_TEXT) throw tooLong()
        fText += text
      } else if (childMode === 3 && inIsText) {
        if (isText.length + text.length > MAX_TEXT) throw tooLong()
        isText += text
      }
    },
  }
}

/** Streams a worksheet into one fixed-size sketch per column (`alignColumns` only). */
async function scanColumns(entry, strings, budget, signal) {
  const sketch = createColumnSketch()
  const parser = createXmlParser(makeSheetHandlers({ strings, budget, formulaBudget: null, mode: 'columns', wantRow: null, onRow: sketch.addRow }))
  for await (const chunk of streamEntry(entry, signal)) parser.pushBytes(chunk)
  parser.end()
  return sketch.finish()
}

/** Pass 1: streams a worksheet into in-place resizable typed arrays (lazy rowNum/cellCount/key/rest for dense narrow sheets). */
async function scanSheetSummary(entry, strings, budget, formulaBudget, signal, columns = null) {
  let cap = Math.max(64, Math.min(65_536, Math.floor(entry.size / 64) + 16))
  let count = 0
  let totalCells = 0
  let hasFormula = false
  const whBuf = new ArrayBuffer(cap * 16, { maxByteLength: MAX_ROW * 16 })
  const flBuf = new ArrayBuffer(cap, { maxByteLength: MAX_ROW })
  const whole = new Uint32Array(whBuf)
  const flags = new Uint8Array(flBuf)
  let rnBuf = null
  let rowNum = null
  let ccBuf = null
  let cellCount = null
  let kyBuf = null
  let key = null
  let rsBuf = null
  let rest = null

  const ensureRowNum = () => {
    rnBuf = new ArrayBuffer(cap * 4, { maxByteLength: MAX_ROW * 4 })
    rowNum = new Uint32Array(rnBuf)
    for (let i = 0; i < count; i += 1) rowNum[i] = i + 1
  }
  const ensureCellCount = () => {
    ccBuf = new ArrayBuffer(cap * 2, { maxByteLength: MAX_ROW * 2 })
    cellCount = new Uint16Array(ccBuf)
    for (let i = 0; i < count; i += 1) cellCount[i] = 1
  }
  const ensureKey = () => {
    kyBuf = new ArrayBuffer(cap * 8, { maxByteLength: MAX_ROW * 8 })
    key = new Uint32Array(kyBuf)
    for (let i = 0; i < count; i += 1) {
      key[i * 2] = whole[i * 4]
      key[i * 2 + 1] = whole[i * 4 + 1]
    }
  }
  const ensureRest = () => {
    rsBuf = new ArrayBuffer(cap * 8, { maxByteLength: MAX_ROW * 8 })
    rest = new Uint32Array(rsBuf)
  }
  const grow = () => {
    cap = Math.min(MAX_ROW, Math.max(cap + 16, Math.ceil(cap * 1.5)))
    whBuf.resize(cap * 16)
    flBuf.resize(cap)
    if (rnBuf) rnBuf.resize(cap * 4)
    if (ccBuf) ccBuf.resize(cap * 2)
    if (kyBuf) kyBuf.resize(cap * 8)
    if (rsBuf) rsBuf.resize(cap * 8)
  }

  const parser = createXmlParser(
    makeSheetHandlers({
      strings,
      budget,
      formulaBudget,
      mode: 'hash',
      wantRow: null,
      columns,
      onRow(idx, rNum, rowBytes, firstEnd, totalBytes, n, rowHasFormula) {
        if (count === cap) grow()
        if (rowNum) rowNum[count] = rNum
        else if (rNum !== count + 1) { ensureRowNum(); rowNum[count] = rNum }
        if (cellCount) cellCount[count] = n
        else if (n !== 1) { ensureCellCount(); cellCount[count] = n }
        totalCells += n
        let f = 0
        if (rowHasFormula) {
          f |= FLAG_FORMULA
          hasFormula = true
        }
        if (n <= 2) f |= FLAG_SMALL
        if (n === 1) f |= FLAG_ONE_CELL
        flags[count] = f

        if (n === 1) {
          hashBytesInto(rowBytes.subarray(0, totalBytes), whole, count * 4, 4)
          if (key) {
            key[count * 2] = whole[count * 4]
            key[count * 2 + 1] = whole[count * 4 + 1]
          }
        } else {
          if (!key) ensureKey()
          if (n >= 3 && !rest) ensureRest()
          hashBytesInto(rowBytes.subarray(0, firstEnd), key, count * 2, 2)
          if (rest && n >= 3) hashBytesInto(rowBytes.subarray(firstEnd, totalBytes), rest, count * 2, 2)
          hashBytesInto(rowBytes.subarray(0, totalBytes), whole, count * 4, 4)
        }
        count += 1
      },
    }),
  )

  for await (const chunk of streamEntry(entry, signal)) parser.pushBytes(chunk)
  parser.end()

  whBuf.resize(count * 16)
  flBuf.resize(count)
  if (rnBuf) rnBuf.resize(count * 4)
  if (ccBuf) ccBuf.resize(count * 2)
  if (kyBuf) kyBuf.resize(count * 8)
  if (rsBuf) rsBuf.resize(count * 8)
  return { count, rowNum, whole, key, rest, flags, cellCount, totalCells, hasFormula }
}

const rowNumAt = (rn, i) => (rn ? rn[i] : i + 1)
const cellCountAt = (cc, i) => (cc ? cc[i] : 1)

function releaseSummary(summary) {
  if (!summary) return
  releaseArray(summary.rowNum)
  releaseArray(summary.whole)
  releaseArray(summary.key)
  releaseArray(summary.rest)
  releaseArray(summary.flags)
  releaseArray(summary.cellCount)
}

/** Builds a sorted 64-bit row-hash multiset for matching renamed sheets without keeping full summaries. */
function rowHashFingerprint(summary) {
  const n = summary.count
  const out = new BigUint64Array(n)
  const w = summary.whole
  for (let i = 0; i < n; i += 1) {
    out[i] = (BigInt(w[i * 4]) << 32n) | BigInt(w[i * 4 + 1])
  }
  out.sort()
  return out
}

function multisetOverlap(a, b) {
  const na = a.length
  const nb = b.length
  if (na === 0 || nb === 0) return { common: 0, ratio: 0 }
  let i = 0
  let j = 0
  let common = 0
  while (i < na && j < nb) {
    if (a[i] === b[j]) {
      common += 1
      i += 1
      j += 1
    } else if (a[i] < b[j]) {
      i += 1
    } else {
      j += 1
    }
  }
  return { common, ratio: common / (na > nb ? na : nb) }
}

async function pairSheets(before, after, bStrings, aStrings, bBudget, aBudget, bFormulaBudget, aFormulaBudget, signal) {
  const bUsed = new Uint8Array(before.sheets.length)
  const aUsed = new Uint8Array(after.sheets.length)
  const pairs = []

  // (1) Equal name and ID.
  for (let j = 0; j < after.sheets.length; j += 1) {
    const a = after.sheets[j]
    const i = before.sheets.findIndex((b, idx) => !bUsed[idx] && b.name === a.name && b.sheetId === a.sheetId)
    if (i !== -1) {
      bUsed[i] = 1
      aUsed[j] = 1
      pairs.push({ before: before.sheets[i], after: a, renamed: false, bSummary: null, aSummary: null })
    }
  }
  // (2) Equal name.
  for (let j = 0; j < after.sheets.length; j += 1) {
    if (aUsed[j]) continue
    const a = after.sheets[j]
    const i = before.sheets.findIndex((b, idx) => !bUsed[idx] && b.name === a.name)
    if (i !== -1) {
      bUsed[i] = 1
      aUsed[j] = 1
      pairs.push({ before: before.sheets[i], after: a, renamed: false, bSummary: null, aSummary: null })
    }
  }

  // Scan all remaining sheets once to validate, count cells, and compute row fingerprints.
  const bFree = []
  const aFree = []
  let keptRows = 0
  for (let i = 0; i < before.sheets.length; i += 1) {
    if (bUsed[i]) continue
    const sheet = before.sheets[i]
    const summary = await scanSheetSummary(sheet.entry, bStrings, bBudget, bFormulaBudget, signal)
    sheet.totalCells = summary.totalCells
    sheet.cellsCounted = true
    const fp = rowHashFingerprint(summary)
    let kept = null
    if (keptRows + summary.count <= KEEP_SUMMARY_ROW_LIMIT) {
      kept = summary
      keptRows += summary.count
    } else {
      releaseSummary(summary)
    }
    bFree.push({ sheet, fp, summary: kept, paired: false })
  }
  for (let j = 0; j < after.sheets.length; j += 1) {
    if (aUsed[j]) continue
    const sheet = after.sheets[j]
    const summary = await scanSheetSummary(sheet.entry, aStrings, aBudget, aFormulaBudget, signal)
    sheet.totalCells = summary.totalCells
    sheet.cellsCounted = true
    const fp = rowHashFingerprint(summary)
    let kept = null
    if (keptRows + summary.count <= KEEP_SUMMARY_ROW_LIMIT) {
      kept = summary
      keptRows += summary.count
    } else {
      releaseSummary(summary)
    }
    aFree.push({ sheet, fp, summary: kept, paired: false })
  }

  if (bFree.length > 0 && aFree.length > 0) {
    const overlaps = new Map()
    const bHasHalf = new Set()
    const aHasHalf = new Set()
    for (let i = 0; i < bFree.length; i += 1) {
      signal?.throwIfAborted()
      const bLen = bFree[i].fp.length
      if (bLen === 0) continue
      for (let j = 0; j < aFree.length; j += 1) {
        const aLen = aFree[j].fp.length
        if (aLen === 0) continue
        if ((bLen < aLen ? bLen : aLen) * 2 < (bLen > aLen ? bLen : aLen)) continue
        const ov = multisetOverlap(bFree[i].fp, aFree[j].fp)
        if (ov.ratio >= 0.5) {
          overlaps.set(`${i}:${j}`, ov)
          bHasHalf.add(i)
          aHasHalf.add(j)
        }
      }
    }

    // (3) Equal ID when neither name exists on the other side, unless a strong row-overlap match points elsewhere.
    for (let j = 0; j < aFree.length; j += 1) {
      if (aFree[j].paired) continue
      const i = bFree.findIndex((b) => !b.paired && b.sheet.sheetId === aFree[j].sheet.sheetId)
      if (i === -1) continue
      const ov = overlaps.get(`${i}:${j}`)
      if (!ov && (bHasHalf.has(i) || aHasHalf.has(j))) continue
      bFree[i].paired = true
      aFree[j].paired = true
      pairs.push({ before: bFree[i].sheet, after: aFree[j].sheet, renamed: true, bSummary: bFree[i].summary, aSummary: aFree[j].summary })
    }

    // (4) Of the rest, pair the sheets sharing at least half of their rows.
    const candidates = []
    for (const [key, ov] of overlaps) {
      const sep = key.indexOf(':')
      const i = Number(key.slice(0, sep))
      const j = Number(key.slice(sep + 1))
      if (!bFree[i].paired && !aFree[j].paired) candidates.push({ i, j, ratio: ov.ratio, common: ov.common })
    }
    candidates.sort((x, y) => y.ratio - x.ratio || y.common - x.common || aFree[x.j].sheet.index - aFree[y.j].sheet.index || bFree[x.i].sheet.index - bFree[y.i].sheet.index)
    for (const c of candidates) {
      if (bFree[c.i].paired || aFree[c.j].paired) continue
      bFree[c.i].paired = true
      aFree[c.j].paired = true
      pairs.push({ before: bFree[c.i].sheet, after: aFree[c.j].sheet, renamed: true, bSummary: bFree[c.i].summary, aSummary: aFree[c.j].summary })
    }
  }

  pairs.sort((x, y) => x.after.index - y.after.index)
  const added = []
  const removed = []
  for (const x of aFree) {
    if (!x.paired) {
      releaseSummary(x.summary)
      added.push(x.sheet)
    }
  }
  for (const x of bFree) {
    if (!x.paired) {
      releaseSummary(x.summary)
      removed.push(x.sheet)
    }
  }
  return { pairs, added, removed }
}

/** Streams captured rows one 64 KB XML chunk at a time (sub-sliced when large shared formulas are active). */
function createRowReader(sheet, strings, formulaBudget, signal, mode, wantRow) {
  const { entry, columns } = sheet
  async function* batches() {
    let batch = []
    const handlers = makeSheetHandlers({
      strings,
      budget: null,
      formulaBudget,
      mode,
      wantRow,
      columns,
      onRow(row) {
        batch.push(row)
      },
    })
    const parser = createXmlParser(handlers)
    for await (const chunk of streamEntry(entry, signal)) {
      const maxShared = handlers.getMaxSharedLen()
      if (maxShared <= 1024) {
        parser.pushBytes(chunk)
        if (batch.length > 0) {
          yield batch
          batch = []
        }
      } else {
        const step = Math.max(128, Math.min(CHUNK_BYTES, Math.floor((256 * 1024) / maxShared) * 32))
        for (let at = 0; at < chunk.length; at += step) {
          parser.pushBytes(chunk.subarray(at, Math.min(chunk.length, at + step)))
          if (batch.length > 0) {
            yield batch
            batch = []
          }
        }
      }
    }
    parser.end()
    if (batch.length > 0) yield batch
  }

  const iter = batches()
  let buf = []
  let pos = 0
  let finished = false

  async function next() {
    while (pos >= buf.length) {
      if (finished) return null
      const step = await iter.next()
      if (step.done) {
        finished = true
        buf = []
        pos = 0
        return null
      }
      buf = step.value
      pos = 0
    }
    const row = buf[pos]
    buf[pos] = null
    pos += 1
    return row
  }

  async function close() {
    if (!finished) {
      finished = true
      await iter.return()
    }
  }

  return { next, close }
}

/** True when two rows matched by first cell also share at least one other cell (same col, value and skeleton). */
function hasOtherEqualCell(bRow, aRow) {
  let i = 1
  let j = 1
  const bc = bRow.cols
  const ac = aRow.cols
  while (i < bc.length && j < ac.length) {
    if (bc[i] === ac[j]) {
      if (bRow.keys[i] === aRow.keys[j]) return true
      i += 1
      j += 1
    } else if (bc[i] < ac[j]) {
      i += 1
    } else {
      j += 1
    }
  }
  return false
}

function sumCounts(counts, from, to) {
  if (!counts) return to - from
  let sum = 0
  for (let i = from; i < to; i += 1) sum += counts[i]
  return sum
}

function makeRangePredicate(ranges) {
  let cursor = 0
  return (idx) => {
    while (cursor < ranges.length && idx >= ranges[cursor][1]) cursor += 1
    return cursor < ranges.length && idx >= ranges[cursor][0]
  }
}

function pushOp(ops, kind, b0, b1, a0, a1) {
  if (b0 === b1 && a0 === a1) return
  const last = ops.length > 0 ? ops[ops.length - 1] : null
  if (last && last.kind === kind && last.b1 === b0 && last.a1 === a0) {
    last.b1 = b1
    last.a1 = a1
  } else {
    ops.push({ kind, b0, b1, a0, a1 })
  }
}

/** Pass 1.5: verifies tentative key-part anchors and runs DP gap pairing, keeping at most one gap in memory. */
async function resolveAlignment(plan, bSheet, aSheet, bSummary, aSummary, bStrings, aStrings, bFormulaBudget, aFormulaBudget, signal) {
  const isFirm = (op) => op.kind === 'equal' || op.kind === 'rest' || op.kind === 'keySmall'
  const regions = []
  let rStart = 0
  const bRanges = []
  const aRanges = []
  const addRange = (list, from, to) => {
    if (from >= to) return
    if (list.length > 0 && list[list.length - 1][1] === from) list[list.length - 1][1] = to
    else list.push([from, to])
  }

  for (let i = 0; i <= plan.ops.length; i += 1) {
    if (i < plan.ops.length && !isFirm(plan.ops[i])) continue
    if (i > rStart) {
      const slice = plan.ops.slice(rStart, i)
      const hasKeyVerify = slice.some((op) => op.kind === 'keyVerify')
      const b0 = slice[0].b0
      const b1 = slice[slice.length - 1].b1
      const a0 = slice[0].a0
      const a1 = slice[slice.length - 1].a1
      const p = b1 - b0
      const q = a1 - a0
      const singleCellPair = p === 1 && q === 1 && (bSummary.flags[b0] & FLAG_ONE_CELL) && (aSummary.flags[a0] & FLAG_ONE_CELL)
      if (!hasKeyVerify && (p === 0 || q === 0 || singleCellPair || p * q > MAX_GAP_PAIRS || sumCounts(bSummary.cellCount, b0, b1) + sumCounts(aSummary.cellCount, a0, a1) > MAX_GAP_CELLS)) {
        regions.push({ type: 'trivial', slice, b0, b1, a0, a1 })
      } else {
        regions.push({ type: 'stream', slice, b0, b1, a0, a1 })
        for (const op of slice) {
          addRange(bRanges, op.b0, op.b1)
          addRange(aRanges, op.a0, op.a1)
        }
      }
    }
    if (i < plan.ops.length) regions.push({ type: 'firm', op: plan.ops[i] })
    rStart = i + 1
  }

  const resolved = []
  let notAligned = false
  const needStream = bRanges.length > 0 && aRanges.length > 0
  let bReader = null
  let aReader = null
  const bNeed = needStream ? makeRangePredicate(bRanges) : null
  const aNeed = needStream ? makeRangePredicate(aRanges) : null

  if (needStream) {
    bReader = createRowReader(bSheet, bStrings, bFormulaBudget, signal, 'keys', (idx) => (bNeed(idx) ? 2 : 0))
    aReader = createRowReader(aSheet, aStrings, aFormulaBudget, signal, 'keys', (idx) => (aNeed(idx) ? 2 : 0))
  }

  let nextBRow = null
  let nextARow = null
  const takeB = async (idx) => {
    while (true) {
      const row = nextBRow ?? (await bReader.next())
      nextBRow = null
      if (!row || row.index === idx) return row
      if (row.index > idx) {
        nextBRow = row
        return null
      }
    }
  }
  const takeA = async (idx) => {
    while (true) {
      const row = nextARow ?? (await aReader.next())
      nextARow = null
      if (!row || row.index === idx) return row
      if (row.index > idx) {
        nextARow = row
        return null
      }
    }
  }

  let pb0 = 0
  let pb1 = 0
  let pa0 = 0
  let pa1 = 0
  let pbRows = []
  let paRows = []
  let pendingCells = 0
  let overflow = false

  const resetPending = (nb, na) => {
    pb0 = nb
    pb1 = nb
    pa0 = na
    pa1 = na
    pbRows.length = 0
    paRows.length = 0
    pendingCells = 0
    overflow = false
  }
  const checkOverflow = () => {
    if (overflow) return
    if ((pb1 - pb0) * (pa1 - pa0) > MAX_GAP_PAIRS || pendingCells > MAX_GAP_CELLS) {
      overflow = true
      pbRows.length = 0
      paRows.length = 0
    }
  }
  const flushPending = () => {
    const p = pb1 - pb0
    const q = pa1 - pa0
    if (p === 0 && q === 0) return
    if (p === 0) {
      pushOp(resolved, 'inserted', pb0, pb0, pa0, pa1)
    } else if (q === 0) {
      pushOp(resolved, 'removed', pb0, pb1, pa0, pa0)
    } else if (!overflow && p * q <= MAX_GAP_PAIRS && pendingCells <= MAX_GAP_CELLS) {
      const pairs = pairRows(pbRows, paRows, [], true)
      let cb = 0
      let ca = 0
      for (let k = 0; k < pairs.length; k += 1) {
        const [i, j, basis] = pairs[k]
        if (i > cb) pushOp(resolved, 'removed', pb0 + cb, pb0 + i, pa0 + ca, pa0 + ca)
        if (j > ca) pushOp(resolved, 'inserted', pb0 + i, pb0 + i, pa0 + ca, pa0 + j)
        pushOp(resolved, basis, pb0 + i, pb0 + i + 1, pa0 + j, pa0 + j + 1)
        cb = i + 1
        ca = j + 1
      }
      if (p > cb) pushOp(resolved, 'removed', pb0 + cb, pb1, pa0 + ca, pa0 + ca)
      if (q > ca) pushOp(resolved, 'inserted', pb1, pb1, pa0 + ca, pa1)
    } else if (p === q) {
      pushOp(resolved, 'samePosition', pb0, pb1, pa0, pa1)
    } else {
      notAligned = true
      pushOp(resolved, 'removed', pb0, pb1, pa0, pa0)
      pushOp(resolved, 'inserted', pb1, pb1, pa0, pa1)
    }
    resetPending(pb1, pa1)
  }

  try {
    for (let r = 0; r < regions.length; r += 1) {
      const reg = regions[r]
      if (reg.type === 'firm') {
        const kind = reg.op.kind === 'equal' ? 'equal' : 'sameRow'
        pushOp(resolved, kind, reg.op.b0, reg.op.b1, reg.op.a0, reg.op.a1)
        continue
      }
      if (reg.type === 'trivial') {
        const p = reg.b1 - reg.b0
        const q = reg.a1 - reg.a0
        if (p === 0) pushOp(resolved, 'inserted', reg.b0, reg.b0, reg.a0, reg.a1)
        else if (q === 0) pushOp(resolved, 'removed', reg.b0, reg.b1, reg.a0, reg.a0)
        else if (p === q) pushOp(resolved, 'samePosition', reg.b0, reg.b1, reg.a0, reg.a1)
        else {
          notAligned = true
          pushOp(resolved, 'removed', reg.b0, reg.b1, reg.a0, reg.a0)
          pushOp(resolved, 'inserted', reg.b1, reg.b1, reg.a0, reg.a1)
        }
        continue
      }
      resetPending(reg.b0, reg.a0)
      for (const op of reg.slice) {
        if (op.kind === 'keyVerify') {
          const len = op.b1 - op.b0
          for (let k = 0; k < len; k += 1) {
            const bi = op.b0 + k
            const aj = op.a0 + k
            const bRow = await takeB(bi)
            const aRow = await takeA(aj)
            if (bRow && aRow && hasOtherEqualCell(bRow, aRow)) {
              flushPending()
              pushOp(resolved, 'sameRow', bi, bi + 1, aj, aj + 1)
              resetPending(bi + 1, aj + 1)
            } else {
              pb1 = bi + 1
              pa1 = aj + 1
              pendingCells += cellCountAt(bSummary.cellCount, bi) + cellCountAt(aSummary.cellCount, aj)
              checkOverflow()
              if (!overflow) {
                pbRows.push(bRow)
                paRows.push(aRow)
              }
            }
          }
        } else {
          for (let bi = op.b0; bi < op.b1; bi += 1) {
            const row = await takeB(bi)
            pb1 = bi + 1
            pendingCells += cellCountAt(bSummary.cellCount, bi)
            checkOverflow()
            if (!overflow) pbRows.push(row)
          }
          for (let aj = op.a0; aj < op.a1; aj += 1) {
            const row = await takeA(aj)
            pa1 = aj + 1
            pendingCells += cellCountAt(aSummary.cellCount, aj)
            checkOverflow()
            if (!overflow) paRows.push(row)
          }
        }
      }
      flushPending()
    }
    // Drain to EOF so CRC/size and tail XML are verified on Pass 1.5.
    if (bReader) while ((await bReader.next()) !== null) {}
    if (aReader) while ((await aReader.next()) !== null) {}
  } finally {
    if (bReader) await bReader.close()
    if (aReader) await aReader.close()
  }

  return { resolved, notAligned }
}

/** Pairs globally unique removed + inserted rows as single `moved` operations and returns the row alignment map. */
function finalizeSheetPlan(resolved, notAligned, plan, bSummary, aSummary, bSheet, aSheet, renamed, columnMap) {
  const movedBefore = new Map() // bi -> aj
  const movedAfter = new Map() // aj -> bi
  if (plan.bUniqueMove.size > 0) {
    const insertedRanges = []
    for (const op of resolved) if (op.kind === 'inserted') insertedRanges.push([op.a0, op.a1])
    const isInserted = (aj) => {
      let lo = 0
      let hi = insertedRanges.length - 1
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        if (aj < insertedRanges[mid][0]) hi = mid - 1
        else if (aj >= insertedRanges[mid][1]) lo = mid + 1
        else return true
      }
      return false
    }
    for (const op of resolved) {
      if (op.kind !== 'removed') continue
      for (let bi = op.b0; bi < op.b1; bi += 1) {
        const aj = plan.bUniqueMove.get(bi)
        if (aj !== undefined && isInserted(aj)) {
          movedBefore.set(bi, aj)
          movedAfter.set(aj, bi)
        }
      }
    }
  }

  const finalOps = movedBefore.size === 0 ? resolved : []
  if (movedBefore.size > 0) {
    for (const op of resolved) {
      if (op.kind === 'removed') {
        let start = op.b0
        for (let bi = op.b0; bi < op.b1; bi += 1) {
          if (movedBefore.has(bi)) {
            if (bi > start) pushOp(finalOps, 'removed', start, bi, op.a0, op.a0)
            start = bi + 1
          }
        }
        if (op.b1 > start) pushOp(finalOps, 'removed', start, op.b1, op.a0, op.a0)
      } else if (op.kind === 'inserted') {
        let start = op.a0
        for (let aj = op.a0; aj < op.a1; aj += 1) {
          if (movedAfter.has(aj)) {
            if (aj > start) pushOp(finalOps, 'inserted', op.b0, op.b0, start, aj)
            const bi = movedAfter.get(aj)
            finalOps.push({ kind: 'moved', b0: bi, b1: bi + 1, a0: aj, a1: aj + 1 })
            start = aj + 1
          }
        }
        if (op.a1 > start) pushOp(finalOps, 'inserted', op.b0, op.b0, start, op.a1)
      } else {
        pushOp(finalOps, op.kind, op.b0, op.b1, op.a0, op.a1)
      }
    }
  }

  // Convert index runs to 1-based Excel row-number triples [bRow, aRow, len] for sameFormula.
  const runTriples = []
  let skippedUnchanged = 0
  let needsPass2 = false
  const bFormulaBits = new Uint32Array((bSummary.count + 31) >>> 5)
  const aFormulaBits = new Uint32Array((aSummary.count + 31) >>> 5)
  const bRN = bSummary.rowNum
  const aRN = aSummary.rowNum
  const bFl = bSummary.flags
  const aFl = aSummary.flags
  const bCC = bSummary.cellCount
  const aCC = aSummary.cellCount
  const movedRowMap = new Map()
  const movedMeta = new Map() // aj -> { bRowNum, aRowNum, cellCount, hasFormula }

  for (let i = 0; i < bSummary.count; i += 1) if (bFl[i] & FLAG_FORMULA) setBit(bFormulaBits, i)
  for (let j = 0; j < aSummary.count; j += 1) if (aFl[j] & FLAG_FORMULA) setBit(aFormulaBits, j)

  const addRun = (br, ar) => {
    const n = runTriples.length
    if (n >= 3 && runTriples[n - 3] + runTriples[n - 1] === br && runTriples[n - 2] + runTriples[n - 1] === ar) {
      runTriples[n - 1] += 1
    } else {
      runTriples.push(br, ar, 1)
    }
  }

  for (const op of finalOps) {
    if (op.kind === 'equal') {
      const len = op.b1 - op.b0
      for (let k = 0; k < len; k += 1) {
        const bi = op.b0 + k
        const aj = op.a0 + k
        addRun(rowNumAt(bRN, bi), rowNumAt(aRN, aj))
        if ((bFl[bi] & FLAG_FORMULA) || (aFl[aj] & FLAG_FORMULA)) needsPass2 = true
        else skippedUnchanged += cellCountAt(bCC, bi)
      }
    } else if (op.kind === 'sameRow' || op.kind === 'samePosition') {
      needsPass2 = true
      const len = op.b1 - op.b0
      for (let k = 0; k < len; k += 1) addRun(rowNumAt(bRN, op.b0 + k), rowNumAt(aRN, op.a0 + k))
    } else if (op.kind === 'moved') {
      needsPass2 = true
      const bi = op.b0
      const aj = op.a0
      const hf = Boolean((bFl[bi] & FLAG_FORMULA) || (aFl[aj] & FLAG_FORMULA))
      const br = rowNumAt(bRN, bi)
      const ar = rowNumAt(aRN, aj)
      movedRowMap.set(br, ar)
      movedMeta.set(aj, { bRowNum: br, aRowNum: ar, cellCount: cellCountAt(aCC, aj), hasFormula: hf })
    } else {
      needsPass2 = true
    }
  }

  const sheetMap = {
    afterName: aSheet.name,
    runs: Int32Array.from(runTriples),
    moved: movedRowMap,
    ambiguousSpans: plan.ambiguousSpans,
    columns: columnMap,
  }

  return {
    bSheet,
    aSheet,
    renamed,
    notAligned,
    ops: finalOps,
    bAmbigBits: plan.bAmbigBits,
    aAmbigBits: plan.aAmbigBits,
    bFormulaBits,
    aFormulaBits,
    movedBefore,
    movedAfter,
    movedMeta,
    skippedUnchanged,
    needsPass2,
    sheetMap,
  }
}

function matchesSheetRow(sheetMap, x, y) {
  if (sheetMap.moved.size > 0) {
    const target = sheetMap.moved.get(x)
    if (target !== undefined) return y === target
  }
  const spans = sheetMap.ambiguousSpans
  if (spans.length > 0) {
    let lo = 0
    let hi = spans.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const s = spans[mid]
      if (x < s.bLo) hi = mid - 1
      else if (x > s.bHi) lo = mid + 1
      else if (s.bRows !== null) {
        let rLo = 0
        let rHi = s.bRows.length - 1
        let k = -1
        while (rLo <= rHi) {
          const rMid = (rLo + rHi) >>> 1
          if (s.bRows[rMid] < x) rLo = rMid + 1
          else if (s.bRows[rMid] > x) rHi = rMid - 1
          else { k = rMid; break }
        }
        if (k === -1) break
        const diff = s.aRows.length - s.bRows.length
        const jLo = Math.max(0, k + (diff < 0 ? diff : 0))
        const jHi = Math.min(s.aRows.length - 1, k + (diff > 0 ? diff : 0))
        let aLo = jLo
        let aHi = jHi
        while (aLo <= aHi) {
          const aMid = (aLo + aHi) >>> 1
          if (s.aRows[aMid] < y) aLo = aMid + 1
          else if (s.aRows[aMid] > y) aHi = aMid - 1
          else return true
        }
        return false
      } else return y >= x + s.minShift && y <= x + s.maxShift
    }
  }
  const runs = sheetMap.runs
  const n = runs.length / 3
  if (n === 0) return y === x
  let lo = 0
  let hi = n - 1
  let idx = -1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (runs[mid * 3] <= x) {
      idx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (idx >= 0) {
    const br = runs[idx * 3]
    const ar = runs[idx * 3 + 1]
    const len = runs[idx * 3 + 2]
    if (x < br + len) return y === x + (ar - br)
    if (y === x + (ar - br)) return true
  }
  if (idx + 1 < n) {
    const br = runs[(idx + 1) * 3]
    const ar = runs[(idx + 1) * 3 + 1]
    if (y === x + (ar - br)) return true
  }
  return false
}

function makeFormulaContext(currentMap, mapByBeforeName, columnsMoved) {
  const matchers = (name, map) => ({
    name,
    matches: (x, y) => matchesSheetRow(map, x, y),
    matchesCol: map.columns === null ? null : (x, y) => matchesColumn(map.columns, x, y),
    matchesRange: map.columns === null ? null : (x1, x2, y1, y2) => matchesRange(map.columns, x1, x2, y1, y2),
  })
  const self = matchers(null, currentMap)
  const cache = new Map()
  return {
    columns: columnsMoved,
    sheet(name) {
      if (name === null) return self
      if (name.startsWith('[')) return { name, matches: (x, y) => x === y }
      const key = name.toLowerCase()
      let entry = cache.get(key)
      if (!entry) {
        const target = mapByBeforeName.get(key)
        entry = target ? matchers(target.afterName, target) : { name, matches: (x, y) => x === y }
        cache.set(key, entry)
      }
      return entry
    },
  }
}

function sameCellValue(b, a, bStrings, aStrings) {
  if (b.type !== a.type) return false
  if (b.type !== 'text') return b.value === a.value
  if (b.sIdx < 0 && a.sIdx < 0) return b.value === a.value
  if (b.sIdx >= 0 && a.sIdx >= 0) {
    const bo = b.sIdx * 4
    const ao = a.sIdx * 4
    const bh = bStrings.hashes
    const ah = aStrings.hashes
    return bh[bo] === ah[ao] && bh[bo + 1] === ah[ao + 1] && bh[bo + 2] === ah[ao + 2] && bh[bo + 3] === ah[ao + 3]
  }
  const bKey = b.sIdx >= 0 ? stringKeyHex(bStrings, b.sIdx) : (b.valKey || (b.valKey = hashHex128(b.value)))
  const aKey = a.sIdx >= 0 ? stringKeyHex(aStrings, a.sIdx) : (a.valKey || (a.valKey = hashHex128(a.value)))
  return bKey === aKey
}

function registerString(needed, index, obj, prop) {
  if (index < 0) return
  let list = needed.get(index)
  if (!list) {
    list = []
    needed.set(index, list)
  }
  list.push([obj, prop])
}

function buildDisplayCells(row, needed) {
  const limit = Math.min(MAX_ROW_DISPLAY_CELLS, row.cells.length)
  const out = new Array(limit)
  for (let i = 0; i < limit; i += 1) {
    const c = row.cells[i]
    const item = { col: c.col, value: c.sIdx >= 0 ? null : c.value, formula: c.formula }
    if (c.sIdx >= 0) registerString(needed, c.sIdx, item, 'value')
    out[i] = item
  }
  return out
}

/** Pass 2: walks one aligned sheet pair forward to emit row and cell changes while keeping one row per side. */
async function emitSheetDiff(plan, bStrings, aStrings, bFormulaBudget, aFormulaBudget, mapByBeforeName, columnsMoved, out, maxChanges, neededBefore, neededAfter, signal) {
  const { bSheet, aSheet, ops, bAmbigBits, aAmbigBits, bFormulaBits, aFormulaBits, movedBefore, movedAfter, movedMeta, sheetMap } = plan
  const context = makeFormulaContext(sheetMap, mapByBeforeName, columnsMoved)
  const cellsStart = out.cells.length
  let rowQuota = maxChanges - out.rows.length
  let omittedRows = 0

  // Decide ahead of time which row indices must be captured (1 = formulasOnly on equal rows, 2 = full).
  const bWantSet = new Set()
  const aWantSet = new Set()
  const movedNeedsDisplay = new Set()
  const bFormulaOnlyRanges = []
  const aFormulaOnlyRanges = []
  const bFullRanges = []
  const aFullRanges = []
  const pushRange = (list, from, to) => {
    if (from >= to) return
    if (list.length > 0 && list[list.length - 1][1] === from) list[list.length - 1][1] = to
    else list.push([from, to])
  }

  for (const op of ops) {
    if (op.kind === 'equal') {
      const len = op.b1 - op.b0
      for (let k = 0; k < len; k += 1) {
        const bi = op.b0 + k
        const aj = op.a0 + k
        if (getBit(bFormulaBits, bi) || getBit(aFormulaBits, aj)) {
          pushRange(bFormulaOnlyRanges, bi, bi + 1)
          pushRange(aFormulaOnlyRanges, aj, aj + 1)
        }
      }
    } else if (op.kind === 'sameRow' || op.kind === 'samePosition') {
      pushRange(bFullRanges, op.b0, op.b1)
      pushRange(aFullRanges, op.a0, op.a1)
    } else if (op.kind === 'removed') {
      const take = Math.max(0, Math.min(rowQuota, op.b1 - op.b0))
      if (take > 0) {
        pushRange(bFullRanges, op.b0, op.b0 + take)
        rowQuota -= take
      }
      omittedRows += op.b1 - op.b0 - take
    } else if (op.kind === 'inserted') {
      const take = Math.max(0, Math.min(rowQuota, op.a1 - op.a0))
      if (take > 0) {
        pushRange(aFullRanges, op.a0, op.a0 + take)
        rowQuota -= take
      }
      omittedRows += op.a1 - op.a0 - take
    } else if (op.kind === 'moved') {
      const meta = movedMeta.get(op.a0)
      if (rowQuota > 0) {
        aWantSet.add(op.a0)
        movedNeedsDisplay.add(op.a0)
        rowQuota -= 1
      } else {
        omittedRows += 1
      }
      if (meta.hasFormula) {
        bWantSet.add(op.b0)
        aWantSet.add(op.a0)
      }
    }
  }
  out.changesOmitted += omittedRows

  const bFullPred = makeRangePredicate(bFullRanges)
  const aFullPred = makeRangePredicate(aFullRanges)
  const bFormPred = makeRangePredicate(bFormulaOnlyRanges)
  const aFormPred = makeRangePredicate(aFormulaOnlyRanges)
  const bWant = (idx) => (bFullPred(idx) || bWantSet.has(idx) ? 2 : bFormPred(idx) ? 1 : 0)
  const aWant = (idx) => (aFullPred(idx) || aWantSet.has(idx) ? 2 : aFormPred(idx) ? 1 : 0)
  const needB = bFullRanges.length > 0 || bFormulaOnlyRanges.length > 0 || bWantSet.size > 0
  const needA = aFullRanges.length > 0 || aFormulaOnlyRanges.length > 0 || aWantSet.size > 0
  const bReader = needB ? createRowReader(bSheet, bStrings, bFormulaBudget, signal, 'full', bWant) : null
  const aReader = needA ? createRowReader(aSheet, aStrings, aFormulaBudget, signal, 'full', aWant) : null

  const stashB = new Map()
  const stashA = new Map()
  const comparedMoved = new Set()
  let peekB = null
  let peekA = null
  let hadMovedCellChange = false

  const emitCellChange = (change, bSIdx, aSIdx) => {
    if (out.cells.length < maxChanges) {
      if (bSIdx >= 0) registerString(neededBefore, bSIdx, change, 'beforeValue')
      if (aSIdx >= 0) registerString(neededAfter, aSIdx, change, 'afterValue')
      out.cells.push(change)
    } else {
      out.changesOmitted += 1
    }
  }

  const compareRowPair = (bRow, aRow, basis, isMoved) => {
    const bc = bRow.cells
    const ac = aRow.cells
    let i = 0
    let j = 0
    while (true) {
      while (i < bc.length && bc[i].other === 0) i += 1
      while (j < ac.length && ac[j].other === 0) j += 1
      if (i >= bc.length && j >= ac.length) break
      if (j >= ac.length || (i < bc.length && bc[i].shared < ac[j].shared)) {
        const b = bc[i]
        i += 1
        if (isMoved) hadMovedCellChange = true
        emitCellChange(
          {
            kind: 'removed',
            sheetId: aSheet.sheetId,
            sheetName: aSheet.name,
            beforeSheetName: bSheet.name,
            beforeRef: cellRefString(b.col, bRow.rowNum),
            afterRef: partnerRef(b.other, aRow.rowNum),
            row: aRow.rowNum,
            col: b.other > MAX_COL ? b.col : b.other, // without a place after, its own column
            beforeValue: b.sIdx >= 0 ? null : b.value,
            afterValue: null,
            beforeType: b.type,
            afterType: 'empty',
            beforeFormula: b.formula,
            afterFormula: null,
            basis,
          },
          b.sIdx,
          -1,
        )
      } else if (i >= bc.length || ac[j].shared < bc[i].shared) {
        const a = ac[j]
        j += 1
        if (isMoved) hadMovedCellChange = true
        emitCellChange(
          {
            kind: 'added',
            sheetId: aSheet.sheetId,
            sheetName: aSheet.name,
            beforeSheetName: bSheet.name,
            beforeRef: partnerRef(a.other, bRow.rowNum),
            afterRef: cellRefString(a.col, aRow.rowNum),
            row: aRow.rowNum,
            col: a.col,
            beforeValue: null,
            afterValue: a.sIdx >= 0 ? null : a.value,
            beforeType: 'empty',
            afterType: a.type,
            beforeFormula: null,
            afterFormula: a.formula,
            basis,
          },
          -1,
          a.sIdx,
        )
      } else {
        const b = bc[i]
        const a = ac[j]
        i += 1
        j += 1
        const valSame = sameCellValue(b, a, bStrings, aStrings)
        const formSame =
          (b.formula === null && a.formula === null) ||
          (b.formula !== null && a.formula !== null && sameFormula(b.formula, a.formula, context))
        if (valSame && formSame) {
          out.stats.unchangedCells += 1
          continue
        }
        if (isMoved) hadMovedCellChange = true
        emitCellChange(
          {
            kind: !valSame && !formSame ? 'valueAndFormula' : !valSame ? 'value' : 'formula',
            sheetId: aSheet.sheetId,
            sheetName: aSheet.name,
            beforeSheetName: bSheet.name,
            beforeRef: cellRefString(b.col, bRow.rowNum),
            afterRef: cellRefString(a.col, aRow.rowNum),
            row: aRow.rowNum,
            col: a.col,
            beforeValue: b.sIdx >= 0 ? null : b.value,
            afterValue: a.sIdx >= 0 ? null : a.value,
            beforeType: b.type,
            afterType: a.type,
            beforeFormula: b.formula,
            afterFormula: a.formula,
            basis,
          },
          b.sIdx,
          a.sIdx,
        )
      }
    }
  }

  const tryCompareMoved = (bi, aj) => {
    if (comparedMoved.has(aj)) return
    const bRow = stashB.get(bi)
    const aRow = stashA.get(aj)
    if (!bRow || !aRow) return
    comparedMoved.add(aj)
    stashB.delete(bi)
    if (!movedNeedsDisplay.has(aj)) stashA.delete(aj)
    compareRowPair(bRow, aRow, 'sameRow', true)
  }

  const nextB = async (idx) => {
    if (stashB.has(idx)) {
      const row = stashB.get(idx)
      stashB.delete(idx)
      return row
    }
    while (true) {
      const row = peekB ?? (await bReader.next())
      peekB = null
      if (!row) return null
      if (row.index === idx) return row
      if (movedBefore.has(row.index) && bWantSet.has(row.index)) {
        stashB.set(row.index, row)
        tryCompareMoved(row.index, movedBefore.get(row.index))
        continue
      }
      if (row.index > idx) {
        peekB = row
        return null
      }
    }
  }

  const nextA = async (idx) => {
    if (stashA.has(idx)) return stashA.get(idx)
    while (true) {
      const row = peekA ?? (await aReader.next())
      peekA = null
      if (!row) return null
      if (row.index === idx) return row
      if (movedAfter.has(row.index) && aWantSet.has(row.index)) {
        stashA.set(row.index, row)
        tryCompareMoved(movedAfter.get(row.index), row.index)
        continue
      }
      if (row.index > idx) {
        peekA = row
        return null
      }
    }
  }

  try {
    let rowsLeft = maxChanges - out.rows.length
    for (const op of ops) {
      if (op.kind === 'equal') {
        const len = op.b1 - op.b0
        for (let k = 0; k < len; k += 1) {
          const bi = op.b0 + k
          const aj = op.a0 + k
          if (!getBit(bFormulaBits, bi) && !getBit(aFormulaBits, aj)) continue
          const bRow = await nextB(bi)
          const aRow = await nextA(aj)
          // Only formula cells were captured; all other cells in this equal row are unchanged.
          out.stats.unchangedCells += bRow.totalCells - bRow.cells.length
          compareRowPair(bRow, aRow, 'sameRow', false)
        }
      } else if (op.kind === 'sameRow' || op.kind === 'samePosition') {
        const len = op.b1 - op.b0
        for (let k = 0; k < len; k += 1) {
          const bRow = await nextB(op.b0 + k)
          const aRow = await nextA(op.a0 + k)
          compareRowPair(bRow, aRow, op.kind, false)
        }
      } else if (op.kind === 'removed') {
        const take = Math.max(0, Math.min(rowsLeft, op.b1 - op.b0))
        for (let k = 0; k < take; k += 1) {
          const bi = op.b0 + k
          const bRow = await nextB(bi)
          out.rows.push({
            kind: 'removed',
            sheetId: aSheet.sheetId,
            sheetName: aSheet.name,
            beforeRow: bRow.rowNum,
            afterRow: null,
            cellCount: bRow.cells.length,
            cells: buildDisplayCells(bRow, neededBefore),
            ambiguous: getBit(bAmbigBits, bi),
          })
          rowsLeft -= 1
        }
      } else if (op.kind === 'inserted') {
        const take = Math.max(0, Math.min(rowsLeft, op.a1 - op.a0))
        for (let k = 0; k < take; k += 1) {
          const aj = op.a0 + k
          const aRow = await nextA(aj)
          out.rows.push({
            kind: 'inserted',
            sheetId: aSheet.sheetId,
            sheetName: aSheet.name,
            beforeRow: null,
            afterRow: aRow.rowNum,
            cellCount: aRow.cells.length,
            cells: buildDisplayCells(aRow, neededAfter),
            ambiguous: getBit(aAmbigBits, aj),
          })
          rowsLeft -= 1
        }
      } else if (op.kind === 'moved') {
        const bi = op.b0
        const aj = op.a0
        const meta = movedMeta.get(aj)
        if (!meta.hasFormula) out.stats.unchangedCells += meta.cellCount
        const needDisplay = rowsLeft > 0
        let aRow = null
        if (needDisplay || meta.hasFormula) {
          aRow = await nextA(aj)
          if (meta.hasFormula && !comparedMoved.has(aj)) {
            stashA.set(aj, aRow)
            tryCompareMoved(bi, aj)
          }
        }
        if (needDisplay) {
          out.rows.push({
            kind: 'moved',
            sheetId: aSheet.sheetId,
            sheetName: aSheet.name,
            beforeRow: meta.bRowNum,
            afterRow: meta.aRowNum,
            cellCount: aRow.cells.length,
            cells: buildDisplayCells(aRow, neededAfter),
            ambiguous: false,
          })
          movedNeedsDisplay.delete(aj)
          if (!meta.hasFormula || comparedMoved.has(aj)) stashA.delete(aj)
          rowsLeft -= 1
        }
      }
    }

    // Drain remaining rows so moved-up formula rows and end-of-stream CRCs are checked.
    if (bReader) {
      while (true) {
        const row = peekB ?? (await bReader.next())
        peekB = null
        if (!row) break
        if (movedBefore.has(row.index) && bWantSet.has(row.index)) {
          stashB.set(row.index, row)
          tryCompareMoved(row.index, movedBefore.get(row.index))
        }
      }
    }
    if (aReader) {
      while (true) {
        const row = peekA ?? (await aReader.next())
        peekA = null
        if (!row) break
        if (movedAfter.has(row.index) && aWantSet.has(row.index)) {
          stashA.set(row.index, row)
          tryCompareMoved(movedAfter.get(row.index), row.index)
        }
      }
    }
  } finally {
    if (bReader) await bReader.close()
    if (aReader) await aReader.close()
  }

  if (hadMovedCellChange && out.cells.length - cellsStart > 1) {
    const slice = out.cells.slice(cellsStart).sort((a, b) => a.row - b.row || a.col - b.col)
    for (let i = 0; i < slice.length; i += 1) out.cells[cellsStart + i] = slice[i]
  }
}

// Validate each input independently, including workbooks that never reach alignment.
export async function validateXlsxCells(bytes, options) {
  const { limits, signal } = parseCompareOptions(options)
  const book = openWorkbook(asBufferView(bytes, limits), limits)
  const strings = await readSharedStringHashes(book.stringsEntry, signal)
  const cells = { remaining: limits.maxCells }
  const formulas = { remaining: limits.maxUncompressedBytes }
  for (const sheet of book.sheets) await scanSheetSummary(sheet.entry, strings, cells, formulas, signal)
}

/**
 * Finds added and removed columns of every sheet pair before any row is hashed, since a formula may refer to any sheet.
 * Lists them in `out.columns` and returns whether a column moved.
 */
async function alignAllColumns(pairs, bStrings, aStrings, bBudget, aBudget, out, maxChanges, neededBefore, neededAfter, signal) {
  const beforeAxes = new Map()
  const afterAxes = new Map()
  for (const pair of pairs) {
    signal?.throwIfAborted()
    const { before, after } = pair
    const bSketch = await scanColumns(before.entry, bStrings, before.cellsCounted ? null : bBudget, signal)
    const aSketch = await scanColumns(after.entry, aStrings, after.cellsCounted ? null : aBudget, signal)
    before.cellsCounted = true
    after.cellsCounted = true
    before.totalCells = bSketch.cells
    after.totalCells = aSketch.cells
    const map = alignSheetColumns(bSketch, aSketch)
    if (map === null) continue
    for (const entry of map.entries) {
      if (out.columns.length === maxChanges) {
        out.changesOmitted += 1
        continue
      }
      const change = {
        kind: entry.kind,
        sheetId: after.sheetId,
        sheetName: after.name,
        beforeCol: entry.before === 0 ? null : numberToCol(entry.before),
        afterCol: entry.after === 0 ? null : numberToCol(entry.after),
        header: entry.header.text,
        cellCount: entry.cells,
        ambiguous: entry.ambiguous,
      }
      registerString(entry.kind === 'removed' ? neededBefore : neededAfter, entry.header.string, change, 'header')
      out.columns.push(change)
    }
    map.entries = null
    pair.columnMap = map
    beforeAxes.set(before.name.toLowerCase(), map.before)
    afterAxes.set(after.name.toLowerCase(), map.after)
  }
  if (beforeAxes.size === 0) return false

  const columnsOf = (own, axes) => {
    const axisOf = (sheet) => (sheet === null ? own : axes.get(sheet.toLowerCase()))
    return {
      axis: own ?? null,
      columnOf(sheet, col) {
        const axis = axisOf(sheet)
        return axis ? referenceColumn(axis, col) : col
      },
      rangeOf(sheet, from, to) {
        const axis = axisOf(sheet)
        return axis ? referenceRange(axis, from, to) : null
      },
    }
  }
  for (const pair of pairs) {
    pair.before.columns = columnsOf(pair.columnMap?.before, beforeAxes)
    pair.after.columns = columnsOf(pair.columnMap?.after, afterAxes)
    // Hashed by the columns of their own side while sheets were paired.
    releaseSummary(pair.bSummary)
    releaseSummary(pair.aSummary)
    pair.bSummary = null
    pair.aSummary = null
  }
  return true
}

/** Compares two XLSX/XLSM workbooks cell by cell using bounded streaming passes without evaluating formulas. */
export async function compareXlsxCells(before, after, options) {
  const { limits, maxChanges, signal, alignColumns } = parseCompareOptions(options)
  signal?.throwIfAborted()

  const beforeBytes = asBufferView(before, limits)
  const afterBytes = asBufferView(after, limits)
  if (isPasswordProtected(beforeBytes) || isPasswordProtected(afterBytes)) {
    throw new Error('unsupported encrypted document')
  }

  const beforeBook = openWorkbook(beforeBytes, limits)
  const afterBook = openWorkbook(afterBytes, limits)
  signal?.throwIfAborted()

  // Pass 0: hash shared string tables.
  let bStrings = await readSharedStringHashes(beforeBook.stringsEntry, signal)
  let aStrings = await readSharedStringHashes(afterBook.stringsEntry, signal)

  const bBudget = { remaining: limits.maxCells }
  const aBudget = { remaining: limits.maxCells }
  const bFormulaBudget = { remaining: limits.maxUncompressedBytes }
  const aFormulaBudget = { remaining: limits.maxUncompressedBytes }
  const { pairs, added, removed } = await pairSheets(beforeBook, afterBook, bStrings, aStrings, bBudget, aBudget, bFormulaBudget, aFormulaBudget, signal)

  const out = {
    sheets: [],
    rows: [],
    cells: [],
    changesOmitted: 0,
    stats: { beforeCells: 0, afterCells: 0, unchangedCells: 0 },
  }
  if (alignColumns) out.columns = []
  for (const sheet of added) out.stats.afterCells += sheet.totalCells
  for (const sheet of removed) out.stats.beforeCells += sheet.totalCells

  const neededBefore = new Map()
  const neededAfter = new Map()
  const columnsMoved = alignColumns && (await alignAllColumns(pairs, bStrings, aStrings, bBudget, aBudget, out, maxChanges, neededBefore, neededAfter, signal))

  // Pass 1 + Pass 1.5: align one sheet pair at a time and release its row-hash arrays right away.
  const plans = []
  const mapByBeforeName = new Map()
  for (const pair of pairs) {
    signal?.throwIfAborted()
    const bSummary = pair.bSummary ?? (await scanSheetSummary(pair.before.entry, bStrings, pair.before.cellsCounted ? null : bBudget, bFormulaBudget, signal, pair.before.columns))
    const aSummary = pair.aSummary ?? (await scanSheetSummary(pair.after.entry, aStrings, pair.after.cellsCounted ? null : aBudget, aFormulaBudget, signal, pair.after.columns))
    pair.before.cellsCounted = true
    pair.after.cellsCounted = true
    pair.bSummary = null
    pair.aSummary = null
    // Summaries leave out added and removed columns. The column pass counted every cell.
    if (!alignColumns) {
      pair.before.totalCells = bSummary.totalCells
      pair.after.totalCells = aSummary.totalCells
    }
    out.stats.beforeCells += pair.before.totalCells
    out.stats.afterCells += pair.after.totalCells

    const rawPlan = alignRows(bSummary, aSummary, signal)
    const { resolved, notAligned } = await resolveAlignment(rawPlan, pair.before, pair.after, bSummary, aSummary, bStrings, aStrings, bFormulaBudget, aFormulaBudget, signal)
    const sheetPlan = finalizeSheetPlan(resolved, notAligned, rawPlan, bSummary, aSummary, pair.before, pair.after, pair.renamed, pair.columnMap ?? null)
    releaseSummary(bSummary)
    releaseSummary(aSummary)
    plans.push(sheetPlan)
    mapByBeforeName.set(pair.before.name.toLowerCase(), sheetPlan.sheetMap)
  }

  // Record sheet-level changes in later-workbook order, then removed sheets.
  const planByAfter = new Map(plans.map((p) => [p.aSheet.index, p]))
  const addedSet = new Set(added.map((s) => s.index))
  for (const aSheet of afterBook.sheets) {
    if (addedSet.has(aSheet.index)) {
      out.sheets.push({ kind: 'added', beforeName: null, afterName: aSheet.name, sheetId: aSheet.sheetId, cellCount: aSheet.totalCells })
      continue
    }
    const plan = planByAfter.get(aSheet.index)
    if (!plan) continue
    if (plan.renamed) {
      out.sheets.push({ kind: 'renamed', beforeName: plan.bSheet.name, afterName: aSheet.name, sheetId: aSheet.sheetId, cellCount: aSheet.totalCells })
    }
    if (plan.notAligned) {
      out.sheets.push({ kind: 'notAligned', beforeName: plan.bSheet.name, afterName: aSheet.name, sheetId: aSheet.sheetId, cellCount: aSheet.totalCells })
    }
  }
  for (const bSheet of removed) {
    out.sheets.push({ kind: 'removed', beforeName: bSheet.name, afterName: null, sheetId: bSheet.sheetId, cellCount: bSheet.totalCells })
  }

  // Pass 2: walk each paired sheet with changes or formulas.
  for (let i = 0; i < plans.length; i += 1) {
    const plan = plans[i]
    out.stats.unchangedCells += plan.skippedUnchanged
    if (plan.needsPass2) {
      await emitSheetDiff(plan, bStrings, aStrings, bFormulaBudget, aFormulaBudget, mapByBeforeName, columnsMoved, out, maxChanges, neededBefore, neededAfter, signal)
    }
    plan.ops = null
    plan.bAmbigBits = null
    plan.aAmbigBits = null
    plan.bFormulaBits = null
    plan.aFormulaBits = null
    plan.movedBefore = null
    plan.movedAfter = null
    plan.movedMeta = null
  }
  plans.length = 0
  mapByBeforeName.clear()
  releaseArray(bStrings.hashes)
  releaseArray(aStrings.hashes)
  bStrings = null
  aStrings = null

  // Pass 3: stream shared strings once more for listed changes only.
  await fillSharedStrings(beforeBook.stringsEntry, neededBefore, signal)
  await fillSharedStrings(afterBook.stringsEntry, neededAfter, signal)
  if (alignColumns) for (const change of out.columns) if (change.header !== null) change.header = cutHeader(change.header)

  return out
}
