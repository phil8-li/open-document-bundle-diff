import { compare, comparePdfPages } from '../../index.js'
import { ByteBudget, parseAdapterLimits, sha256 } from '../adapters/common.js'
import { extractXlsxText } from '../adapters/ooxml.js'
import { extractDocument, extractPdfParts, isPasswordProtected } from '../adapters/read.js'
import { openZip } from '../adapters/zip.js'
import { compareCodeUnits, isNonEmptyString, isPlainObject } from '../validation.js'
import { compareXlsxCells, movedPages, proposeBundleReorganization } from './features.js'
import { validateXlsxCells } from '../adapters/xlsx-cells.js'
import { compareNotes } from './notes.js'
import { comparePdfNotes } from './pdf-notes.js'
import { otherSheetChanges, otherWordChanges } from './office-rest.js'
import { hasOtherRtfChanges, isRtf, readRtf } from './rtf.js'
import { changedSentences, indexNumbering, stripNumberingPair } from './sentences.js'
import { bundleError, parseLimits } from './source.js'

const invalid = () => new Error('invalid options')
const extension = (path) => /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? ''
const directory = (path) => path.slice(0, path.lastIndexOf('/') + 1)
const officeOrPdf = (ext) => ['pdf', 'docx', 'xlsx'].includes(ext)
const textExtension = (ext) => /^(?:txt|md|csv|tsv|json|jsonl|yaml|yml|xml|html|log)$/.test(ext)
const byPath = (a, b) => compareCodeUnits(a.beforePath ?? a.afterPath, b.beforePath ?? b.afterPath)
const large = (err) => err?.message?.startsWith('document exceeds ')
const reportLists = ['changed', 'added', 'removed', 'renamed', 'unread', 'unchanged']
const MAX_ALTERNATIVES = 20

function parseIds(ids) {
  if (!isPlainObject(ids)) throw invalid()
  const map = new Map(Object.entries(ids))
  if (new Set(map.values()).size !== map.size) throw invalid()
  for (const [path, id] of map) if (!path || !isNonEmptyString(id)) throw invalid()
  return map
}

export function parseBundleOptions(options = {}) {
  if (!isPlainObject(options)) throw invalid()
  const { ids = { before: {}, after: {} }, includeUnchanged = false, suggest = true, maxTextChanges = 1000, alignColumns = true,
    pdfText = 'builtin', limits, signal, onProgress, ...rest } = options
  if (Object.keys(rest).length || typeof includeUnchanged !== 'boolean' || typeof suggest !== 'boolean' || typeof alignColumns !== 'boolean'
    || !Number.isSafeInteger(maxTextChanges) || maxTextChanges < 0
    || (!['builtin', 'none'].includes(pdfText) && typeof pdfText !== 'function')
    || (signal !== undefined && !(signal instanceof AbortSignal))
    || (onProgress !== undefined && typeof onProgress !== 'function')
    || !isPlainObject(ids) || Object.keys(ids).some((k) => k !== 'before' && k !== 'after')) throw invalid()
  const before = parseIds(ids.before)
  const after = parseIds(ids.after)
  signal?.throwIfAborted()
  return { before, after, hasIds: options.ids !== undefined, includeUnchanged, suggest, maxTextChanges, alignColumns, pdfText, limits: parseLimits(limits), signal, onProgress }
}

// A failed directory listing can hide moves anywhere. A listed link only
// obscures its own subtree, even when its filename was skipped.
function coverage(source) {
  const links = new Set(source.skipped)
  for (const entry of source.entries) if (entry.problem === 'symlink') links.add(entry.path)
  return { ...source, listingFailed: source.unlisted.some((path) => !links.has(path)) }
}

// Ignore differing wrappers only when both listings share a relative path.
function commonRoot({ entries, kind, listingFailed, rootDirectories = [] }) {
  if (!['zip', 'folder'].includes(kind) || listingFailed) return null
  const name = entries[0]?.path.split('/')[0]
  if (rootDirectories.some((dir) => dir !== name)) return null
  return name && entries.every(({ path }) => path.startsWith(`${name}/`)) ? name : null
}
const relative = (path, root) => root ? path.slice(root.length + 1) : path
function bestRoots(left, right, opts) {
  const a = commonRoot(left)
  const b = commonRoot(right)
  if (opts.hasIds || !a || !b || a === b) return [null, null]
  const paths = new Set(left.entries.map(({ path }) => relative(path, a)))
  return right.entries.some(({ path }) => paths.has(relative(path, b))) ? [a, b] : [null, null]
}

function prepare(source, root, ids, limits) {
  const { name, kind, entries, unlisted, skipped } = source
  const info = { name, kind, files: entries.length, complete: !unlisted.length, root, skipped: [...skipped].sort(compareCodeUnits) }
  const files = new Map()
  let total = 0
  for (const entry of entries) {
    const path = relative(entry.path, root)
    total += entry.size
    if (total > limits.maxTotalBytes || entry.path.split('/').length - 1 > limits.maxDepth) throw bundleError('LIMIT_EXCEEDED')
    if (files.has(path)) throw bundleError('DUPLICATE_PATH')
    const problem = entry.problem ?? (entry.size > limits.maxFileBytes ? 'tooLarge' : null)
    const id = ids.get(entry.path)
    const ext = extension(path)
    const format = officeOrPdf(ext) ? ext : textExtension(ext) ? 'text' : 'other'
    files.set(path, { path, entry, ext, id, problem, format, key: null, paired: false, text: null })
  }
  const hidden = new Set(unlisted.filter((path) => !root || path.startsWith(root + '/')).map((path) => relative(path, root)))
  function obscures(path) {
    if (source.listingFailed || hidden.has(path)) return true
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
      if (hidden.has(path.slice(0, i))) return true
    }
    return false
  }
  return { info, files, obscures }
}

// Hash first without retaining a bundle's bytes. Check the hash on reread, too:
// a file replaced while comparing cannot safely be assigned its old identity.
async function readBytes(file) {
  if (file.problem) return null
  try {
    const bytes = await file.entry.read()
    if (bytes.length !== file.entry.size) throw bundleError('damaged')
    const key = sha256(bytes)
    if (file.key !== null && key !== file.key) throw bundleError('damaged')
    file.key = key
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  } catch (error) {
    file.problem = ['symlink', 'tooLarge', 'encrypted', 'unsupportedCompression', 'notPermitted'].includes(error?.code)
      ? error.code : 'damaged'
    return null
  }
}

function decodedText(bytes, utf8Only = false) {
  const encoding = utf8Only ? 'utf-8' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be'
    : bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8'
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
    // After a failed document probe or in a named text file, allow quoted ZIP record signatures. Elsewhere they mean binary data.
    const plain = utf8Only ? text.replace(/PK(?:\x03\x04|\x05\x06|\x07\x08|\x01\x02)/g, '') : text
    if (!/[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f]/.test(plain)) return text
  } catch { /* Not a text encoding we know. */ }
  return null
}

function readPdfPages(bytes, options) {
  const settings = { ...options, fontKeys: 'glyphs', normalizeOffsets: true, pdfText: 'builtin' }
  try {
    return extractPdfParts(bytes, { ...settings, annotations: true })
  } catch (error) {
    // Too many notes or fields to list. The pages themselves can still be compared.
    if (!/^document exceeds (?:annotation|form field) limit$/.test(error.message)) throw error
    return extractPdfParts(bytes, settings)
  }
}

async function readPdf(bytes, options, pdfText) {
  const doc = readPdfPages(bytes, options)
  if (doc.unsupportedContent.some((u) => u.kind === 'encrypted')) return { format: 'pdf', problem: 'encrypted' }
  const { pages, complete } = doc.pageSet
  if (!complete || pages.some((p) => p.content === null)) return { format: 'pdf', problem: 'damaged' }
  const statuses = doc.textStatus.pages
  if (typeof pdfText === 'function') {
    // Run the callback only after checking encryption and document limits. The
    // scanner's statuses still distinguish blank pages from image-only pages.
    try {
      const supplied = await pdfText(Buffer.from(bytes))
      if (!Array.isArray(supplied) || supplied.length !== pages.length) throw invalid()
      pages.forEach((page, i) => {
        const value = supplied[i]
        if (value !== null && (typeof value !== 'string' || !value.isWellFormed())) throw invalid()
        if (value?.trim()) {
          statuses[i] = 'text'
          page.text = value
          page.extractor = pdfText.extractorName ?? 'custom'
        } else if (statuses[i] === 'text') {
          statuses[i] = 'undecoded'
          page.text = null
          page.extractor = null
        }
      })
    } catch { return { format: 'pdf', problem: 'extractorFailed' } }
  }
  const reason = statuses.includes('image') ? 'scanned' : 'textNotDecoded'
  if ((pdfText === 'none' || !statuses.includes('text')) && statuses.some((s) => s !== 'blank')) {
    const unreadPages = pages.filter((_, i) => statuses[i] !== 'blank').map((p) => p.index + 1)
    return { format: 'pdf', problem: reason, unreadPages }
  }
  const unreadPages = pages.filter((p, i) => p.text === null && statuses[i] !== 'blank').map((p) => p.index + 1)
  const partial = unreadPages.length ? reason : null
  return { format: 'pdf', doc, unreadPages, partial, text: pages.map((p) => p.text ?? '').join('\n') }
}

// Every OpenDocument file names its kind in a part of its own.
function isOpenDocument(bytes, limits) {
  try {
    const parsed = parseAdapterLimits(limits)
    const entry = openZip(bytes, parsed, new ByteBudget(parsed)).get('mimetype')
    return entry?.size < 256 && entry.read().toString('latin1').startsWith('application/vnd.oasis.opendocument.')
  } catch {
    return false
  }
}

function identifyRtf(bytes) {
  const doc = readRtf(bytes)
  if (!doc) return { format: 'text', problem: 'damaged' }
  return doc.unknownEncoding ? { format: 'text', problem: 'unknownEncoding' } : { format: 'text', doc, text: doc.text }
}

async function identify(bytes, version, opts) {
  const options = { scope: 'bundle', bundle: 'file', version, limits: opts.limits.document }
  if (isPasswordProtected(bytes)) return { problem: 'encrypted' }
  const rtf = isRtf(bytes)
  const zip = bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50
  const pdf = !zip && bytes.subarray(0, 1024).includes('%PDF-')
  try {
    if (rtf) return identifyRtf(bytes)
    if (pdf) return await readPdf(bytes, options, opts.pdfText)
    if (zip) {
      const doc = extractDocument(bytes, options)
      const format = doc.provenance.format
      if (!doc.complete) return { format, problem: 'damaged' }
      if (format === 'xlsx') await validateXlsxCells(bytes, { limits: options.limits, signal: opts.signal })
      return { format, doc, text: doc.paragraphs?.map((p) => p.text).join('\n') ?? null }
    }
    const text = decodedText(bytes)
    return text === null ? { format: 'other' } : { format: 'text', text }
  } catch (error) {
    if (large(error)) return { problem: 'tooLarge' }
    if (zip && (error.message === 'unsupported document format' || !bytes.includes('[Content_Types].xml'))) {
      return isOpenDocument(bytes, opts.limits.document) ? { format: 'other', problem: 'unsupportedFormat' } : { format: 'other' }
    }
    if (rtf) return { format: 'text', problem: 'damaged' }
    return pdf ? { format: 'pdf', problem: 'damaged' } : { problem: 'damaged' }
  }
}

// Resolve extension hints once per pair so that reversing a rename cannot
// change the result. A declared document takes priority over a text fallback.
function resolveFormat(result, bytes, extensions) {
  if (result.problem === 'unsupportedFormat') return result
  // Prose can start like an RTF file too.
  if (isRtf(bytes) && result.problem === 'damaged' && extensions.includes('rtf')) return result
  const declared = extensions.filter(officeOrPdf).sort()
  if (declared.length && (!result.problem || result.problem === 'damaged')) {
    return declared.includes(result.format) ? result : { format: declared[0], problem: 'damaged' }
  }
  const failedProbe = result.problem === 'damaged' ||
    (result.format === 'other' && bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50)
  const namedText = result.format === 'other' && extensions.some(textExtension)
  if ((failedProbe && !extensions.includes('zip')) || namedText) {
    const text = decodedText(bytes, true)
    if (text !== null) return { format: 'text', text }
  }
  if (result.format === 'other' && extensions.some(textExtension)) return { format: 'text', problem: 'unknownEncoding' }
  if (result.format === 'other' && extensions.some((ext) => /^od[tsp]$/.test(ext))) return { ...result, partial: 'unsupportedFormat' }
  return result
}

async function readFile(file, version, opts, sameAs, peer) {
  if (file.problem) return
  const bytes = sameAs ? null : await readBytes(file)
  if (file.problem) return
  const result = sameAs ?? resolveFormat(await identify(bytes, version, opts), bytes, peer ? [file.ext, peer.ext] : [file.ext])
  Object.assign(file, result)
  return result
}

function details(coverage = 'content') {
  return { textChanges: [], textChangesOmitted: 0, aligned: true, coverage }
}

function addText(out, a, b, lines, opts, beforeAt, afterAt, cancelMoves = false) {
  if (a === b) return false
  const limit = opts.maxTextChanges - out.textChanges.length
  const diff = changedSentences(a, b, { lines, limit, cancelMoves })
  out.aligned &&= diff.aligned
  out.textChangesOmitted += diff.textChangesOmitted
  for (const row of diff.textChanges) {
    if (row.beforeAt && beforeAt) row.beforeAt = beforeAt(row.beforeAt.line)
    if (row.afterAt && afterAt) row.afterAt = afterAt(row.afterAt.line)
    out.textChanges.push(row)
  }
  return diff.textChanges.length + diff.textChangesOmitted > 0
}

function pagesNotRead(a, b) {
  if (a?.unreadPages?.length || b?.unreadPages?.length) return { unreadPages: { before: a?.unreadPages ?? [], after: b?.unreadPages ?? [] } }
  return {}
}

/** What else changed on a page with other text. A picture or a link that only moved along with the text does not count. */
function changedBeside(one, two) {
  return ['images', 'links'].filter((kind) => typeof one?.[kind] === 'string' && typeof two?.[kind] === 'string' && one[kind] !== two[kind])
}

function pdfDiff(a, b, opts) {
  const left = a.doc.pageSet
  const right = b.doc.pageSet
  const { layoutChanges, contentChanges } = comparePdfPages(left, right, { matchEdited: true, ...movedPages })
  const notes = comparePdfNotes(a.doc, b.doc, [...layoutChanges, ...contentChanges])
  if (!layoutChanges.length && !contentChanges.length && !notes.annotations.length && !notes.formFields.length) return null
  const out = { ...details(), pages: [], ...pagesNotRead(a, b) }
  const leftNum = left.complete && right.complete ? indexNumbering(left) : null
  const rightNum = leftNum ? indexNumbering(right) : null
  const [unreadLeft, unreadRight] = [new Set(a.unreadPages), new Set(b.unreadPages)]
  for (const row of [...layoutChanges, ...contentChanges]) {
    const { beforeIndex: i, afterIndex: j, ambiguous } = row
    const beforePage = i === null ? null : i + 1
    const afterPage = j === null ? null : j + 1
    let kind = row.kind
    if (kind === 'replaced') {
      const rawX = left.pages[i].text ?? ''
      const rawY = right.pages[j].text ?? ''
      if (row.numberingOnly) {
        kind = 'renumbered'
      } else if (rawX === rawY && notes.explains(i, j)) {
        kind = 'annotations'
      } else if (unreadLeft.has(beforePage) || unreadRight.has(afterPage)) {
        // The change can be in the text, so nothing may be said about its kind.
        kind = 'textNotRead'
      } else {
        const [x, y] = leftNum ? stripNumberingPair(leftNum, i, rightNum, j, rawX, rawY) : [rawX, rawY]
        kind = addText(out, x, y, 'page', opts, () => ({ page: beforePage }), () => ({ page: afterPage }), true)
          ? 'edited' : 'otherContent'
      }
    } else if (kind.startsWith('unknown')) kind = 'unknown'
    const alsoChanged = kind === 'edited' || kind === 'renumbered' ? changedBeside(a.doc.pageParts[i], b.doc.pageParts[j]) : []
    out.pages.push({ kind, beforePage, afterPage, moved: kind === 'moved' || Boolean(row.moved), ambiguous, ...(alsoChanged.length && { alsoChanged }) })
  }
  for (const key of ['annotations', 'formFields']) {
    if (!notes[key].length) continue
    out[key] = notes[key].slice(0, opts.maxTextChanges)
    out[key] = out[key].map(key === 'annotations' ? clipNote : clipField)
    out.textChangesOmitted += notes[key].length - out[key].length
  }
  return out
}

function wordPart(paragraphs = []) {
  const positions = []
  for (const { index, text } of paragraphs) {
    positions.push(index + 1)
    for (const _ of text.matchAll(/\r\n?|\n/g)) positions.push(index + 1)
  }
  return { text: paragraphs.map((p) => p.text).join('\n'), positions }
}

// Sheets are paired by name, like their cells.
function pairedSheets(before, after, changes) {
  const renamed = new Map(changes.filter((s) => s.kind === 'renamed').map((s) => [s.afterName, s.beforeName]))
  const byName = new Map(before.sheets.map((sheet) => [sheet.name.toLowerCase(), sheet]))
  const contentOf = ({ items }, { sheetId }) => items.find(({ id }) => id === `sheet:${sheetId}`)?.content
  return after.sheets.flatMap((sheet) => {
    const match = byName.get((renamed.get(sheet.name) ?? sheet.name).toLowerCase())
    return match ? [{ before: match, after: sheet, changed: contentOf(before, match) !== contentOf(after, sheet) }] : []
  })
}

const volatile = new Set(['part:docProps/core.xml', 'part:docProps/app.xml', 'part:[Content_Types].xml'])
async function officeDiff(a, b, opts) {
  const changes = compare(a.doc, b.doc).changes.filter((c) => !volatile.has(c.id))
  if (!changes.length) return null
  const out = details()
  const other = new Set(changes.filter((c) => c.id.startsWith('part:')).map((c) => c.id.slice(5)))
  const mixed = []
  const [left, right] = [await readBytes(a), await readBytes(b)]
  if (!left || !right) return null
  const limits = parseAdapterLimits(opts.limits.document)
  if (a.format === 'docx') {
    const [before, after] = [a, b].map(({ doc }) => Map.groupBy(doc.paragraphs, (p) => p.part))
    const edited = []
    for (const part of [...other].sort(compareCodeUnits)) {
      const x = wordPart(before.get(part))
      const y = wordPart(after.get(part))
      const at = (side) => (line) => ({ part, paragraph: side.positions[line - 1] })
      if (addText(out, x.text, y.text, 'hard', opts, at(x), at(y))) edited.push(part)
    }
    const rest = otherWordChanges(left, right, edited, limits)
    for (const part of edited) {
      if (rest.has(part)) mixed.push({ part, sheetName: null, aspects: rest.get(part) })
      else other.delete(part)
    }
  } else {
    const touched = new Set()
    if (compareXlsxCells) {
      const diff = await compareXlsxCells(left, right, { limits: opts.limits.document, signal: opts.signal, alignColumns: opts.alignColumns })
      const { cells, rows, sheets, columns = [], changesOmitted } = diff
      Object.assign(out, { cells, rows, sheets, ...(columns.length && { columns }), cellChangesOmitted: changesOmitted })
      for (const list of [cells, rows, sheets, columns]) for (const row of list) touched.add(row.sheetId)
      if (sheets.some((s) => s.kind === 'notAligned')) out.aligned = false
      const pairs = pairedSheets(a.doc, b.doc, sheets)
      const rest = otherSheetChanges(left, right, pairs.filter(({ changed, after }) => changed && touched.has(after.sheetId)), diff, limits)
      for (const { after, aspects } of rest) {
        if (!aspects.length) continue
        mixed.push({ part: after.part, sheetName: after.name, aspects })
        other.add(after.part)
      }
      if (other.size) {
        const placesOf = new Map(rest.map(({ after, mapRow, mapColumn }) => [after, { mapRow, mapColumn }]))
        const same = (place) => place
        const { notes, parts } = compareNotes(left, right, pairs.map((pair) => ({ ...pair, ...(placesOf.get(pair.after) ?? { mapRow: same, mapColumn: same }) })), limits)
        for (const part of parts) other.delete(part)
        if (notes.length) out.notes = notes.slice(0, opts.maxTextChanges).map(clipNote)
        out.textChangesOmitted += notes.length - (out.notes?.length ?? 0)
      }
    }
    const parts = new Map([...a.doc.sheets, ...b.doc.sheets].map((s) => [s.sheetId, s.part]))
    for (const { id } of changes) {
      if (id.startsWith('sheet:') && !touched.has(id.slice(6))) other.add(parts.get(id.slice(6)))
    }
  }
  if (other.size) out.otherParts = [...other].sort(compareCodeUnits)
  if (mixed.length) out.mixedParts = mixed
  return out
}

function clipLine(chars, markStart, markEnd) {
  let start = 0
  let end = chars.length
  if (end > 500) {
    start = Math.min(end - 498, Math.max(0, markStart - 249))
    end = start + 498
  }
  const prefix = start > 0 ? '…' : ''
  const text = prefix + chars.slice(start, end).join('') + (end < chars.length ? '…' : '')
  const offset = start - prefix.length
  const s = Math.max(markStart, start)
  const e = Math.min(markEnd, end)
  return { text, marks: s < e ? [{ start: s - offset, end: e - offset }] : [] }
}

// Clip a long note around its first change.
function clipNote(note) {
  if ((note.before?.length ?? 0) <= 500 && (note.after?.length ?? 0) <= 500) return note
  const [x, y] = [[...(note.before ?? '')], [...(note.after ?? '')]]
  let same = 0
  while (same < x.length && same < y.length && x[same] === y[same]) same += 1
  const clip = (chars, text) => text === null ? null : clipLine(chars, same, same).text
  return { ...note, before: clip(x, note.before), after: clip(y, note.after) }
}

function clipField(field) {
  const { before, after } = clipNote({ before: field.beforeValue, after: field.afterValue })
  return { ...field, beforeValue: before, afterValue: after }
}

const unixText = (text) => text.replace(/\r\n?/g, '\n')
function lineEndings(text) {
  const kinds = new Set(text.match(/\r\n|\r|\n/g))
  if (kinds.size > 1) return 'mixed'
  return kinds.has('\r\n') ? 'CRLF' : kinds.has('\n') ? 'LF' : kinds.has('\r') ? 'CR' : null
}

function addExactLineChanges(out, beforeText, afterText, opts) {
  const left = unixText(beforeText).split('\n')
  const right = unixText(afterText).split('\n')
  let head = 0
  while (head < left.length && head < right.length && left[head] === right[head]) head += 1
  let aTail = left.length
  let bTail = right.length
  while (aTail > head && bTail > head && left[aTail - 1] === right[bTail - 1]) {
    aTail -= 1
    bTail -= 1
  }
  const pairs = []
  const aMid = aTail - head
  const bMid = bTail - head
  for (let i = 0; i < Math.max(aMid, bMid); i += 1) {
    const hasA = i < aMid
    const hasB = i < bMid
    if (hasA && hasB && left[head + i] === right[head + i]) continue
    pairs.push([hasA ? head + i : null, hasB ? head + i : null])
  }
  const limit = Math.max(0, opts.maxTextChanges - out.textChanges.length)
  for (const [ai, bi] of pairs.slice(0, limit)) {
    if (ai !== null && bi !== null) {
      const aChars = [...left[ai]]
      const bChars = [...right[bi]]
      let prefix = 0
      while (prefix < aChars.length && prefix < bChars.length && aChars[prefix] === bChars[prefix]) prefix += 1
      let aEnd = aChars.length
      let bEnd = bChars.length
      while (aEnd > prefix && bEnd > prefix && aChars[aEnd - 1] === bChars[bEnd - 1]) {
        aEnd -= 1
        bEnd -= 1
      }
      const x = clipLine(aChars, prefix, aEnd)
      const y = clipLine(bChars, prefix, bEnd)
      out.textChanges.push({
        before: x.text, after: y.text,
        beforeAt: { line: ai + 1 }, afterAt: { line: bi + 1 },
        marks: { before: x.marks, after: y.marks },
      })
    } else if (ai !== null) {
      const aChars = [...left[ai]]
      const x = clipLine(aChars, 0, aChars.length)
      out.textChanges.push({
        before: x.text, after: null,
        beforeAt: { line: ai + 1 }, afterAt: null,
        marks: { before: x.marks, after: [] },
      })
    } else {
      const bChars = [...right[bi]]
      const y = clipLine(bChars, 0, bChars.length)
      out.textChanges.push({
        before: null, after: y.text,
        beforeAt: null, afterAt: { line: bi + 1 },
        marks: { before: [], after: y.marks },
      })
    }
  }
  out.textChangesOmitted += Math.max(0, pairs.length - limit)
}

async function compareContent(a, b, opts) {
  if (a.key === b.key) return null
  if (a.format !== b.format || a.format === 'other') return details('bytes')
  if (a.format === 'pdf') return pdfDiff(a, b, opts)
  if (a.format !== 'text') return officeDiff(a, b, opts)
  const out = details()
  const soft = [a.ext, b.ext].every((ext) => ['md', 'txt', ''].includes(ext))
  const strict = [a.ext, b.ext].some((ext) => ['py', 'yaml', 'yml', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'html'].includes(ext))
  let changed = addText(out, a.text, b.text, soft ? 'soft' : 'hard', opts)
  const sameLines = unixText(a.text) === unixText(b.text)
  if (!changed && strict && !sameLines) {
    addExactLineChanges(out, a.text, b.text, opts)
    changed = true
  }
  // An RTF file has settings instead of line endings.
  if (a.doc && b.doc) {
    if (hasOtherRtfChanges(a.doc, b.doc)) out.formattingChanged = changed = true
  } else if (!a.doc && !b.doc) {
    const [before, after] = [lineEndings(a.text), lineEndings(b.text)]
    if ((sameLines && a.text !== b.text) || (before && after && before !== after)) {
      out.lineEndings = { before, after }
      changed = true
    }
  } else {
    // Only one of the two is RTF, so the settings came or went along with it.
    out.formattingChanged = changed = true
  }
  return changed ? out : null
}

function capAmbiguity(ambiguity) {
  if (!ambiguity?.alternatives) return ambiguity ?? null
  const { before, after } = ambiguity.alternatives
  if (before.length <= MAX_ALTERNATIVES && after.length <= MAX_ALTERNATIVES) return ambiguity
  return { ...ambiguity, alternatives: { before: before.slice(0, MAX_ALTERNATIVES), after: after.slice(0, MAX_ALTERNATIVES) } }
}

function base(a, b, basis) {
  return { beforePath: a?.path ?? null, afterPath: b?.path ?? null, format: b?.format ?? a.format,
    identity: { basis, inferred: basis !== 'id' } }
}

function unread(report, a, b, basis) {
  const before = a?.problem ?? a?.partial
  const after = b?.problem ?? b?.partial
  const sameBytes = a?.key && b?.key ? a.key === b.key : null
  for (const reason of new Set([before, after])) {
    if (!reason) continue
    const side = before === reason ? (after === reason ? 'both' : 'before') : 'after'
    const pages = pagesNotRead(before === reason ? a : null, after === reason ? b : null)
    report.unread.push({ ...base(a, b, basis), reason, side, sameBytes, ...pages })
  }
}

async function classify(report, a, b, basis, opts, candidate) {
  let diff = null
  if (!a.problem && !b.problem) {
    try {
      diff = await compareContent(a, b, opts)
    } catch (error) {
      opts.signal?.throwIfAborted()
      // A finer-grained reader may discover damage that the part keys did not.
      a.problem = b.problem = large(error) ? 'tooLarge' : 'damaged'
    }
  }
  const sameBytes = a.key !== null && a.key === b.key
  const unreadContent = a.problem || b.problem || a.partial || b.partial
  if (unreadContent) {
    unread(report, a, b, basis)
    if (!diff && (a.path === b.path || (!sameBytes && basis !== 'id'))) return
  }
  const entry = base(a, b, basis)
  if (a.path !== b.path) {
    report.renamed.push({ ...entry, moved: directory(a.path) !== directory(b.path),
      contentChanged: diff ? true : unreadContent && !sameBytes ? null : false,
      similarity: candidate?.similarity ?? (a.key && a.key === b.key ? 1 : 0), ambiguous: candidate?.ambiguous ?? false,
      ambiguity: capAmbiguity(candidate?.ambiguity), candidateId: candidate?.candidateId ?? null,
      requiresConfirmation: entry.identity.inferred, details: diff })
  } else if (diff) {
    report.changed.push({ ...entry, details: diff })
    a.changed = b.changed = true
  } else {
    report.unchangedCount++
    report.unchanged?.push({ ...entry, sameBytes: a.key === b.key })
  }
}

// The exact pass includes all copies (even those that stayed put). For the second
// pass only unpaired files and changed same-path pairs can contribute text.
function proposals(left, right, exact) {
  function side({ info, files }) {
    const documents = []
    for (const file of files.values()) {
      if (file.id || !file.key || file.problem || (!exact && file.paired && !file.changed)) continue
      documents.push({ path: file.path, content: file.key, text: exact ? null : file.text })
    }
    return { complete: info.complete, documents }
  }
  return proposeBundleReorganization(side(left), side(right)).candidates
}

function pairFiles(left, right) {
  const pairs = []
  function pair(a, b, basis, candidate) {
    if (!a || !b || a.paired || b.paired) return
    a.paired = b.paired = true
    pairs.push({ a, b, basis, candidate })
  }
  const byId = new Map()
  for (const file of right.files.values()) if (file.id) byId.set(file.id, file)
  for (const file of left.files.values()) {
    const match = right.files.get(file.path)
    if (file.id) pair(file, byId.get(file.id), 'id')
    else if (!match?.id) pair(file, match, 'path')
  }
  for (const candidate of proposals(left, right, true)) {
    const a = left.files.get(candidate.before[0])
    const b = right.files.get(candidate.after[0])
    if (a.key === b.key) pair(a, b, 'sameBytes', candidate)
  }
  return pairs
}

async function hydrateXlsxText(side, opts) {
  for (const file of side.files.values()) {
    opts.signal?.throwIfAborted()
    if (file.id || file.problem || file.format !== 'xlsx' || file.text !== null) continue
    if (file.paired && !file.changed) continue
    const bytes = await readBytes(file)
    if (file.problem || !bytes) continue
    try {
      file.text = extractXlsxText(bytes, opts.limits.document)
    } catch {
      file.text = null
    }
  }
}

async function suggest(report, left, right, opts) {
  await hydrateXlsxText(left, opts)
  await hydrateXlsxText(right, opts)
  for (const candidate of proposals(left, right, false)) {
    opts.signal?.throwIfAborted()
    const before = candidate.before.map((path) => left.files.get(path))
    const after = candidate.after.map((path) => right.files.get(path))
    if (candidate.kind === 'split' || candidate.kind === 'merged') {
      report.suggestions.push(candidate)
      for (const file of [...before, ...after]) file.suggestion = candidate
    } else {
      const [a] = before
      const [b] = after
      if (a.paired || b.paired) continue
      a.paired = b.paired = true
      await classify(report, a, b, 'similarText', opts, candidate)
    }
  }
}

function single(report, file, before, opposite) {
  const [a, b] = before ? [file, null] : [null, file]
  const basis = file.id ? 'id' : 'none'
  if (file.problem || file.partial) return unread(report, a, b, basis)
  const entry = base(a, b, basis)
  const absent = before ? 'after' : 'before'
  if (opposite.obscures(file.path)) {
    report.unread.push({ ...entry, side: absent, reason: 'folderNotListed', sameBytes: null })
  } else {
    report[before ? 'removed' : 'added'].push({ ...entry, ambiguous: file.suggestion?.ambiguous ?? false,
      suggestedBy: file.suggestion?.candidateId ?? null })
  }
}

export async function compareSources(before, after, opts) {
  const { limits, signal, onProgress } = opts
  signal?.throwIfAborted()
  for (const source of [before, after]) {
    if (!Array.isArray(source?.entries) || !Array.isArray(source.unlisted) || !Array.isArray(source.skipped)) {
      throw new Error('invalid bundle source')
    }
    if (source.entries.length > limits.maxEntries) throw bundleError('LIMIT_EXCEEDED')
  }
  before = coverage(before)
  after = coverage(after)
  const [x, y] = bestRoots(before, after, opts)
  const left = prepare(before, x, opts.before, limits)
  const right = prepare(after, y, opts.after, limits)
  const report = {
    schema: 'open-document-bundle-diff/bundle-report@1', before: left.info, after: right.info,
    complete: left.info.complete && right.info.complete, changed: [], added: [], removed: [], renamed: [], unread: [],
    unchangedCount: 0, ...(opts.includeUnchanged && { unchanged: [] }), suggestions: [],
  }
  const total = left.info.files + right.info.files
  let done = 0
  async function progress() {
    await onProgress?.(done, total)
    signal?.throwIfAborted()
  }
  await progress()
  for (const side of [left, right]) {
    for (const file of side.files.values()) {
      await readBytes(file)
      if (typeof window !== 'undefined') await new Promise((resolve) => setTimeout(resolve, 0))
      signal?.throwIfAborted()
    }
  }

  // The reorganization search bounds its input to 50M characters. Don't retain
  // extra text (or parsed document objects) once it cannot use them.
  let remaining = opts.suggest ? 50_000_000 : -1
  function release(file) {
    if (!file.paired && !file.id || file.changed && !file.id) remaining -= file.text?.length ?? 0
    if (file.paired || file.id || remaining < 0 || file.problem) file.doc = null
    if ((file.paired && !file.changed) || file.id || remaining < 0 || file.problem) file.text = null
  }
  async function load(file, version, sameAs, peer) {
    const result = await readFile(file, version, opts, sameAs, peer)
    done++
    await progress()
    return result
  }
  for (const { a, b, basis, candidate } of pairFiles(left, right)) {
    const equal = a.key !== null && a.key === b.key
    const result = await load(a, 'before', undefined, equal ? b : undefined)
    await load(b, 'after', equal ? result : undefined)
    await classify(report, a, b, basis, opts, candidate)
    release(a)
    release(b)
  }
  for (const [side, version] of [[left, 'before'], [right, 'after']]) {
    for (const file of side.files.values()) {
      if (file.paired) continue
      await load(file, version)
      release(file)
    }
  }
  if (remaining >= 0) await suggest(report, left, right, opts)
  for (const side of [left, right]) {
    for (const file of side.files.values()) if (!file.paired) single(report, file, side === left, side === left ? right : left)
  }
  signal?.throwIfAborted()
  for (const key of reportLists) report[key]?.sort(byPath)
  report.complete &&= report.unread.length === 0
  return report
}

export async function compareBundles(before, after, options) {
  return compareSources(before, after, parseBundleOptions(options))
}
