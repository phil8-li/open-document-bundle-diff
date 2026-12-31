import { attributeOf, OfficePackage, stableEvents } from '../adapters/ooxml.js'
import { colToNumber, MAX_COL, numberToCol } from '../adapters/xlsx-formula.js'
import { localName, skipElements } from '../adapters/xml.js'
import { compareText, readWords } from '../text.js'
import { compareCodeUnits } from '../validation.js'

// What else changed in an Office part that has reported text or cell changes. Without it, an edited word would hide a
// tracked deletion, and an edited cell would hide a merged range, in the same part.

const sorted = (aspects) => [...aspects].sort(compareCodeUnits)
const same = (one, two) => one.length === two.length && one.every((value, n) => value === two[n])

// --- Word ---------------------------------------------------------------

const TRACKED = new Set(['ins', 'del', 'moveFrom', 'moveTo'])
const WRAPPERS = new Set([...TRACKED, 'hyperlink', 'smartTag', 'sdt', 'sdtContent', 'fldSimple', 'customXml', 'dir', 'bdo', 'AlternateContent', 'Choice'])
// Word gives these a new number when it saves.
const NUMBERED = /^(?:ins|del|moveFrom|moveTo|cellIns|cellDel|cellMerge|bookmarkStart|.*Change|move(?:From|To)RangeStart)$/
const CHARACTERS = new Map([['tab', '\t'], ['ptab', '\t'], ['br', '\n'], ['cr', '\n'], ['noBreakHyphen', '-']])

/** Splits a text part into its paragraphs and `structure`, all markup around them. */
function readTextPart(pkg, part) {
  const structure = []
  const paragraphs = []
  const open = []
  const current = []
  let prefix = null
  let inText = null
  const add = (paragraph, text, shown) => {
    const [tracked, plain] = [true, false].map((kind) => paragraph.wraps.filter((wrap) => wrap.tracked === kind).map((wrap) => wrap.token).join())
    const format = plain + (paragraph.run?.format ?? '')
    const last = paragraph.items.at(-1)
    if (last && last.object === undefined && last.tracked === tracked && last.format === format && last.shown === shown) last.text += text
    else paragraph.items.push({ tracked, format, text, shown })
  }
  for (const event of stableEvents(skipElements(pkg.events(part), new Set(['Fallback'])))) {
    const paragraph = current.at(-1)
    if (event === 0) {
      open.pop()?.()
      continue
    }
    if (typeof event === 'string') {
      if (!paragraph) {
        if (event.trim()) structure.push(event)
      } else if (paragraph.collect) paragraph.collect(event)
      else if (inText) add(paragraph, event, inText === 't' && paragraph.gone === 0)
      continue
    }
    const [name, ...attributes] = event
    if (prefix === null) {
      const [space] = attributes.find(([key, value]) => /^xmlns(?::|$)/.test(key) && /\/wordprocessingml\//.test(value)) ?? ['xmlns']
      prefix = space === 'xmlns' ? '' : `${space.slice(6)}:`
      // Which namespaces the root declares says nothing about the content.
      open.push(null)
      continue
    }
    const local = name.startsWith(prefix) ? name.slice(prefix.length) : null
    if (local === 'bookmarkEnd' || (local === 'bookmarkStart' && attributes.some(([, value]) => value === '_GoBack'))) {
      open.push(null)
      continue
    }
    const token = JSON.stringify([name, ...(NUMBERED.test(local ?? '') ? attributes.filter(([key]) => localName(key) !== 'id') : attributes)])
    const collectInto = (write) => {
      paragraph.collect = write
      open.push(() => { paragraph.collect = null })
    }
    if (local === 'p') {
      const started = { slot: structure.length, props: '', items: [], wraps: [], run: null, gone: 0, collect: null }
      paragraphs.push(started)
      current.push(started)
      open.push(() => current.pop())
    } else if (!paragraph) {
      structure.push(token)
      open.push(() => structure.push('/'))
    } else if (paragraph.collect) {
      paragraph.collect(token)
      open.push(() => paragraph.collect?.('/'))
    } else if (local === 'pPr') collectInto((text) => { paragraph.props += text })
    else if (local === 'r') {
      paragraph.run = { format: '' }
      open.push(() => { paragraph.run = null })
    } else if (local === 'rPr' && paragraph.run) {
      const { run } = paragraph
      collectInto((text) => { run.format += text })
    } else if (local === 't' || local === 'delText') {
      inText = local
      open.push(() => { inText = null })
    } else if (WRAPPERS.has(localName(name))) {
      const gone = local === 'del' || local === 'moveFrom' ? 1 : 0
      paragraph.wraps.push({ token, tracked: TRACKED.has(local) })
      paragraph.gone += gone
      open.push(() => {
        paragraph.wraps.pop()
        paragraph.gone -= gone
      })
    } else {
      if (CHARACTERS.has(local)) add(paragraph, CHARACTERS.get(local), paragraph.gone === 0)
      if (CHARACTERS.has(local) && !attributes.length) open.push(null)
      else {
        const item = { object: token }
        paragraph.items.push(item)
        collectInto((text) => { item.object += text })
      }
    }
  }
  for (const paragraph of paragraphs) paragraph.text = paragraph.items.map((item) => item.shown ? item.text : '').join('')
  return { structure, paragraphs }
}

// Word splits a run whenever it likes, so neighbors with the same settings count as one.
function collapse(entries) {
  const out = []
  for (const [key, text] of entries) {
    if (out.length && out.at(-1)[0] === key) out.at(-1)[1] += text
    else out.push([key, text])
  }
  return JSON.stringify(out)
}

/** `exact`: the paragraphs have the same text, so the place of each setting counts too. */
function views({ props, items }, exact) {
  let place = 0
  const objects = []
  for (const item of items) {
    if (item.object !== undefined) objects.push(exact ? `${place} ${item.object}` : item.object)
    else if (item.shown) place += item.text.length
  }
  const texts = items.filter((item) => item.object === undefined)
  return {
    trackedChanges: collapse(texts.filter((item) => item.tracked || !item.shown).map((item) => [item.tracked + item.shown, exact || !item.shown ? item.text : ''])),
    formatting: props + collapse(texts.filter((item) => item.shown).map((item) => [item.format, exact ? item.text : ''])),
    objects: objects.join('\n'),
  }
}

/** Whether a word that both versions of a paragraph have looks different. */
function wordsRestyled(p, q) {
  const [left, right] = [p, q].map(({ items, text }) => {
    const formats = []
    for (const item of items) if (item.shown) for (const _ of item.text) formats.push(item.format)
    const { starts } = readWords(text)
    return starts.map((start) => ({ start, format: formats[start] }))
  })
  const { hunks } = compareText(p.text, q.text)
  const keep = (words, side) => {
    let n = 0
    return words.filter(({ start }) => {
      while (n < hunks.length && hunks[n][side].end <= start) n += 1
      return !(n < hunks.length && hunks[n][side].start <= start)
    })
  }
  const [one, two] = [keep(left, 'before'), keep(right, 'after')]
  return one.some((word, n) => word.format !== two[n]?.format)
}

const looseViews = (paragraph) => paragraph.loose ??= views(paragraph, false)

/** `known`: aspects that need not be looked for word by word, because they are reported already. */
function paragraphChanges(p, q, known) {
  const exact = p.text === q.text
  const [one, two] = exact ? [views(p, true), views(q, true)] : [{ ...looseViews(p) }, { ...looseViews(q) }]
  // An empty paragraph has no words that could have a format.
  if (!exact && (!p.text || !q.text)) [one.formatting, two.formatting] = [p.props, q.props]
  const found = Object.keys(one).filter((aspect) => one[aspect] !== two[aspect])
  if (!exact && !found.length && !known.has('formatting') && wordsRestyled(p, q)) found.push('formatting')
  return found
}

/** Lines up two lists by equal keys. Gives the pairs and the lists between them. */
function align(xs, ys, keyOf) {
  const ids = new Map()
  const [a, b] = [xs, ys].map((list) => list.map((value) => {
    const key = keyOf(value)
    if (!ids.has(key)) ids.set(key, ids.size.toString(36).padStart(7, '0'))
    return ids.get(key)
  }).join(' '))
  const indexOf = (point) => Math.ceil(point / 8)
  const pairs = []
  const gaps = []
  let [i, j] = [0, 0]
  const take = (to) => { while (i < to) pairs.push([xs[i++], ys[j++]]) }
  for (const { before, after } of compareText(a, b).hunks) {
    take(indexOf(before.start))
    gaps.push([xs.slice(i, indexOf(before.end)), ys.slice(j, indexOf(after.end))])
    i = indexOf(before.end)
    j = indexOf(after.end)
  }
  take(xs.length)
  return { pairs, gaps }
}

// Two paragraphs can only be without other changes if they share one of these: `words` if both have words, `empty` if only
// the one that is found has none, and `any` if the one that is looked for has none.
function looksOf(paragraph) {
  const { trackedChanges, formatting, objects } = looseViews(paragraph)
  const key = (kind, format) => JSON.stringify([kind, trackedChanges, format, objects])
  return { words: key('words', formatting), empty: key('empty', paragraph.props), any: key('any', paragraph.props) }
}

/**
 * Finds the first of `many` that differs from a paragraph in its words only. Looks at those that look alike, not at all
 * of them, and only goes forward. `tries` bounds the work if they look alike but have their formats on other words.
 */
function forwardSearch(many, isAlike) {
  const places = new Map()
  many.forEach((paragraph, k) => {
    const looks = looksOf(paragraph)
    for (const key of [paragraph.text ? looks.words : looks.empty, looks.any]) {
      if (!places.has(key)) places.set(key, { at: 0, list: [] })
      places.get(key).list.push(k)
    }
  })
  let tries = 4 * many.length
  return (one, from, to) => {
    const looks = looksOf(one)
    let found = -1
    for (const key of one.text ? [looks.words, looks.empty] : [looks.any]) {
      const place = places.get(key)
      if (!place) continue
      while (place.list[place.at] < from) place.at += 1
      for (let n = place.at; n < place.list.length && tries > 0; n += 1) {
        const k = place.list[n]
        if (k > to || (found !== -1 && k > found)) break
        tries -= 1
        if (isAlike(one, many[k])) {
          found = k
          break
        }
      }
    }
    return found
  }
}

function compareParagraphs(xs, ys, aspects) {
  const alone = [[], []]
  const note = (p, q) => { for (const aspect of paragraphChanges(p, q, aspects)) aspects.add(aspect) }
  for (const [a, b] of align(xs, ys, ({ props, items }) => JSON.stringify([props, items])).gaps) {
    const byText = align(a, b, ({ text }) => text)
    for (const [p, q] of byText.pairs) note(p, q)
    for (const gap of byText.gaps) {
      const few = gap[0].length <= gap[1].length ? 0 : 1
      const many = gap[1 - few]
      const pair = (one, other) => few ? [other, one] : [one, other]
      const find = gap[few].length && forwardSearch(many, (one, other) => !paragraphChanges(...pair(one, other), aspects).length)
      let next = 0
      const skipTo = (k) => { while (next < k) alone[1 - few].push(many[next++]) }
      gap[few].forEach((one, n) => {
        const k = find(one, next, many.length - (gap[few].length - n))
        if (k === -1) note(...pair(one, many[next]))
        else skipTo(k)
        next += 1
      })
      skipTo(many.length)
    }
  }
  // A paragraph that is new or gone is reported with its text. Say so if there is more in it.
  for (const paragraph of alone.flat()) {
    if (paragraph.items.some((item) => item.object !== undefined)) aspects.add('objects')
    if (paragraph.items.some((item) => item.object === undefined && (item.tracked || !item.shown))) aspects.add('trackedChanges')
  }
  return alone
}

/** `trackedChanges`, `formatting`, `objects` or `structure`, for each of `parts` that changed in more than its text. */
export function otherWordChanges(before, after, parts, limits) {
  const [left, right] = [before, after].map((bytes) => new OfficePackage(bytes, limits))
  const found = new Map()
  for (const part of parts) {
    const [one, two] = [left, right].map((pkg) => pkg.entries.has(part) ? readTextPart(pkg, part) : { structure: [], paragraphs: [] })
    const aspects = new Set()
    if (!same(one.structure, two.structure)) {
      aspects.add('structure')
      compareParagraphs(one.paragraphs, two.paragraphs, aspects)
    } else {
      const slots = [one, two].map(({ paragraphs }) => Map.groupBy(paragraphs, ({ slot }) => slot))
      const [gone, come] = [new Map(), new Map()]
      for (const slot of new Set([...slots[0].keys(), ...slots[1].keys()])) {
        const alone = compareParagraphs(slots[0].get(slot) ?? [], slots[1].get(slot) ?? [], aspects)
        for (const [texts, list] of [[gone, alone[0]], [come, alone[1]]]) for (const { text } of list) if (text) texts.set(text, slot)
      }
      // The same text in another cell can read as no change.
      for (const [text, slot] of gone) if (come.has(text) && come.get(text) !== slot) aspects.add('structure')
    }
    if (aspects.size) found.set(part, sorted(aspects))
  }
  return found
}

// --- Excel --------------------------------------------------------------

const SHEET_PARTS = new Map(Object.entries({
  mergeCells: 'mergedCells', conditionalFormatting: 'conditionalFormatting', conditionalFormattings: 'conditionalFormatting',
  dataValidations: 'dataValidation', autoFilter: 'filter', sortState: 'filter', sheetProtection: 'protection', protectedRanges: 'protection',
  cols: 'columnWidths', sheetFormatPr: 'columnWidths', sheetViews: 'view', hyperlinks: 'hyperlinks',
  drawing: 'objects', picture: 'objects', oleObjects: 'objects', controls: 'objects', tableParts: 'tables',
  pageMargins: 'pageLayout', pageSetup: 'pageLayout', headerFooter: 'pageLayout', printOptions: 'pageLayout', rowBreaks: 'pageLayout', colBreaks: 'pageLayout',
}))
// Settings that name cells. Their ranges must move along with the rows.
const WITH_RANGES = new Set(['mergedCells', 'conditionalFormatting', 'dataValidation', 'filter', 'protection', 'hyperlinks', 'other'])
// The size of the grid follows from the cells, notes are compared on their own, and Excel lists its own hints.
const NOT_SETTINGS = new Set(['dimension', 'legacyDrawing', 'ignoredErrors'])

const linkOf = (pkg, source, suffix) => {
  const link = [...pkg.relationships(source).values()].find((rel) => !rel.external && rel.target !== null && rel.type.endsWith(suffix))
  return link && pkg.find(link.target)
}

/** One text for each cell style, whatever its number is. */
function readStyles(pkg, workbook) {
  const part = linkOf(pkg, workbook, '/styles')
  if (!part) return (index) => String(index ?? 0)
  const lists = { fonts: [], fills: [], borders: [], numFmts: [], cellXfs: [] }
  const path = []
  for (const event of stableEvents(pkg.events(part))) {
    const list = lists[path[1]]
    if (event === 0) {
      path.pop()
      if (list && path.length > 2) list.at(-1).push('/')
    } else if (typeof event === 'string') {
      if (list && path.length > 2 && event.trim()) list.at(-1).push(event)
    } else {
      path.push(localName(event[0]))
      if (path.length === 3) lists[path[1]]?.push([event])
      else if (path.length > 3) lists[path[1]]?.at(-1).push(event)
    }
  }
  const formats = new Map(lists.numFmts.map(([event]) => [attributeOf(event.slice(1), 'numFmtId'), attributeOf(event.slice(1), 'formatCode')]))
  const styles = lists.cellXfs.map(([[, ...attributes], ...inner]) => {
    const of = (name) => attributeOf(attributes, name)
    const rest = attributes.filter(([name]) => !/^(?:apply.*|xfId|numFmtId|fontId|fillId|borderId)$/.test(name))
    return JSON.stringify([formats.get(of('numFmtId')) ?? of('numFmtId') ?? '0', lists.fonts[of('fontId') ?? 0], lists.fills[of('fillId') ?? 0],
      lists.borders[of('borderId') ?? 0], rest, inner])
  })
  return (index) => styles[index ?? 0] ?? String(index ?? 0)
}

/** The formatting inside a text: null for a plain one. */
class RichText {
  constructor() {
    this.markup = ''
    this.pieces = []
  }

  add(event) {
    if (typeof event === 'string') this.pieces.push(event)
    else if (event !== 0 && localName(event[0]) !== 't') {
      this.markup += JSON.stringify(event)
      this.pieces.push('')
    }
  }

  get look() {
    return this.markup ? { markup: this.markup, pieces: JSON.stringify(this.pieces), text: this.pieces.join('') } : null
  }
}

function readSharedLooks(pkg, workbook) {
  const part = linkOf(pkg, workbook, '/sharedStrings')
  const looks = []
  let depth = 0
  let rich = null
  if (part) for (const event of stableEvents(pkg.events(part))) {
    if (event === 0) {
      depth -= 1
      if (depth === 1 && rich) looks.push(rich.look)
      if (depth === 1) rich = null
    } else if (typeof event === 'string') rich?.add(event)
    else {
      depth += 1
      if (depth === 2 && localName(event[0]) === 'si') rich = new RichText()
      else rich?.add(event)
    }
  }
  return looks
}

const columnOf = (ref) => [.../^[A-Z]*/i.exec(ref)[0].toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0)

/** The settings of a sheet by kind, and the look of its rows and cells without their values. */
function readSheetLook(pkg, part, styles, strings) {
  const settings = new Map()
  const rows = new Map()
  const usual = styles(0)
  const path = []
  let kind = null
  let row = null
  let cell = null
  let column = 0
  let last = 0
  for (const event of stableEvents(pkg.events(part))) {
    if (event === 0) {
      const name = path.pop()
      if (name === 'c' && cell) {
        const look = cell.type === 's' && cell.value ? strings[Number(cell.value)] ?? null : cell.rich?.look ?? null
        const style = cell.style === usual ? '' : cell.style
        row.filled ||= cell.filled
        // Only cells that tell something: values are compared elsewhere.
        if (style || look || cell.extra || cell.filled) row.cells.push([cell.column, cell.filled, style + cell.extra, look])
        cell = null
      } else if (path.length > 0 && kind) settings.get(kind).push('/')
      if (path.length === 1 || (path[1] === 'extLst' && path.length <= 3)) kind = null
      continue
    }
    if (typeof event === 'string') {
      if (cell) {
        if (path.at(-1) === 'v') cell.value += event
        if (['v', 'f', 't'].includes(path.at(-1)) && event) cell.filled = true
        cell.rich?.add(event)
      } else if (kind && event.trim()) settings.get(kind).push(event)
      continue
    }
    const name = localName(event[0])
    const attributes = event.slice(1)
    path.push(name)
    if (path[1] === 'sheetData') {
      if (name === 'row' && path.length === 3) {
        last = Number(attributeOf(attributes, 'r') ?? last + 1)
        const tall = attributes.some(([key]) => key === 'customHeight')
        const layout = attributes.filter(([key]) => !/^(?:r|spans|s|customFormat|.*dyDescent)$/.test(key) && (key !== 'ht' || tall))
        const style = attributeOf(attributes, 's')
        row = { number: last, filled: false, cells: [], layout: JSON.stringify(layout), style: style === undefined || styles(style) === usual ? '' : styles(style) }
        rows.set(last, row)
        column = 0
      } else if (name === 'c' && row) {
        const ref = attributeOf(attributes, 'r')
        column = ref ? columnOf(ref) : column + 1
        const extra = attributes.filter(([key]) => key === 'cm' || key === 'vm')
        cell = { column, type: attributeOf(attributes, 't'), style: styles(attributeOf(attributes, 's')), extra: extra.length ? JSON.stringify(extra) : '', value: '', filled: false, rich: null }
      } else if (cell && name === 'is') cell.rich = new RichText()
      else if (cell && name === 'f') cell.filled = true
      else cell?.rich?.add(event)
      continue
    }
    if (path.length === 2) kind = NOT_SETTINGS.has(name) || name === 'extLst' ? null : SHEET_PARTS.get(name) ?? 'other'
    if (path[1] === 'extLst' && path.length === 4) kind = SHEET_PARTS.get(name) ?? 'other'
    if (kind) {
      if (!settings.has(kind)) settings.set(kind, [])
      settings.get(kind).push(JSON.stringify(event))
    }
  }
  return { settings, rows: [...rows.values()].sort((a, b) => a.number - b.number) }
}

/** Where each row of the earlier sheet stands in the later one, or null if the rows don't add up. */
function mapRows(before, after, changes) {
  const [gone, come, moved] = [new Set(), new Set(), new Map()]
  for (const { kind, beforeRow, afterRow } of changes) {
    if (kind === 'moved') moved.set(beforeRow, afterRow)
    else if (kind === 'removed') gone.add(beforeRow)
    else come.add(afterRow)
  }
  const targets = new Set(moved.values())
  const from = before.filter((row) => row.filled && !gone.has(row.number) && !moved.has(row.number)).map((row) => row.number)
  const to = after.filter((row) => row.filled && !come.has(row.number) && !targets.has(row.number)).map((row) => row.number)
  if (from.length !== to.length) return null
  /** `end`: the row ends a range, so a removed row stands for the one before it. */
  const map = (number, end = false) => {
    if (moved.has(number)) return moved.get(number)
    let [low, high] = [0, from.length]
    while (low < high) {
      const middle = (low + high) >>> 1
      if (from[middle] < number) low = middle + 1
      else high = middle
    }
    if (from[low] === number) return to[low]
    if (gone.has(number)) return end ? to[low - 1] ?? number : to[low] ?? number
    return low > 0 ? number + to[low - 1] - from[low - 1] : number
  }
  const pairs = new Map([...from.map((row, n) => [row, to[n]]), ...moved])
  const taken = new Set(pairs.values())
  /** Null if the row is gone. An empty row is gone if a row with values stands in its place. */
  const find = (number) => {
    if (gone.has(number)) return null
    const target = map(number)
    return !pairs.has(number) && taken.has(target) ? null : target
  }
  return { map, find, gone, come, pairs }
}

/** Where each column of the earlier sheet stands in the later one. Added and removed columns are listed, the others keep their order. */
function mapColumns(changes) {
  const [gone, come] = ['beforeCol', 'afterCol'].map((side) => changes.map((change) => change[side]).filter((name) => name !== null).map((name) => colToNumber(name)).sort((a, b) => a - b))
  const [isGone, isCome] = [new Set(gone), new Set(come)]
  /** `end`: the column ends a range, so a removed column stands for the one before it. */
  const known = []
  const map = (column, end = false) => {
    if (isGone.has(column)) {
      let next = column
      while (isGone.has(next)) next += end ? -1 : 1
      return next < 1 ? column : map(next)
    }
    if (known[column] === undefined) {
      let target = column - gone.filter((other) => other < column).length
      for (const other of come) if (other <= target) target += 1
      known[column] = target
    }
    return known[column]
  }
  return { moved: changes.length > 0, gone: isGone, come: isCome, map, find: (column) => isGone.has(column) ? null : map(column), keep: (column) => isCome.has(column) ? null : column }
}

const REFERENCE = /(?<![A-Za-z0-9_.])(:?)(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/g
const shifted = (text, rows, columns) => text.replace(REFERENCE, (_, colon, fixed, column, mark, row) => {
  const isEnd = colon === ':'
  return `${colon}${fixed}${columns.moved ? numberToCol(columns.map(colToNumber(column), isEnd)) : column}${mark}${rows.map(Number(row), isEnd)}`
})

/** A filter counts its columns from the start of its range. */
function shiftFilter(tokens, columns) {
  let start = null
  return tokens.map((token) => {
    const event = token === '/' || token[0] !== '[' ? null : JSON.parse(token)
    if (event === null) return token
    if (localName(event[0]) === 'autoFilter') start = columnOf(attributeOf(event.slice(1), 'ref') ?? '')
    if (localName(event[0]) !== 'filterColumn' || !start) return token
    return JSON.stringify([event[0], ...event.slice(1).map(([key, value]) => key === 'colId' ? [key, `${columns.map(start + Number(value)) - columns.map(start)}`] : [key, value])])
  })
}

/** The settings of each column that was there before and still is, by its later place, then the settings of the whole sheet. */
function columnSettings(tokens, placeOf, limit) {
  const wide = []
  const sheet = []
  for (const token of tokens) {
    const event = token === '/' ? null : JSON.parse(token)
    if (event === null || localName(event[0]) === 'cols') continue
    const attributes = event.slice(1)
    if (localName(event[0]) !== 'col') {
      sheet.push(token)
      continue
    }
    const [from, to] = ['min', 'max'].map((key) => Number(attributeOf(attributes, key)))
    const look = JSON.stringify(attributes.filter(([key]) => key !== 'min' && key !== 'max'))
    for (let column = Math.max(1, from); column <= Math.min(to, MAX_COL); column += 1) {
      const place = placeOf(column)
      if (place !== null && place <= limit) wide[place] = look
    }
  }
  return [...Array.from(wide, (look) => look ?? ''), ...sheet]
}

function cellsRestyled(one, two, columns) {
  const kept = ({ cells }, placeOf) => new Map(cells.map((cell) => [placeOf(cell[0]), cell]).filter(([place]) => place !== null))
  const [left, right] = [kept(one, columns.find), kept(two, columns.keep)]
  const none = [0, false, '', null]
  for (const column of new Set([...left.keys(), ...right.keys()])) {
    const [, hasLeft, x, richX] = left.get(column) ?? none
    const [, hasRight, y, richY] = right.get(column) ?? none
    // A value that is new or gone brings or takes its own look, and is reported.
    if (hasLeft !== hasRight) continue
    if (x !== y || richX?.markup !== richY?.markup) return true
    if (richX?.text === richY?.text && richX?.pieces !== richY?.pieces) return true
  }
  return false
}

function rowChanges(before, after, rows, columns, aspects) {
  const compareRow = (one, two) => {
    if (one.layout !== two.layout) aspects.add('rowLayout')
    if (one.style !== two.style || cellsRestyled(one, two, columns)) aspects.add('cellFormatting')
  }
  const plain = { layout: '[]', style: '', cells: [] }
  const [left, right] = [before, after].map((list) => new Map(list.map((row) => [row.number, row])))
  const seen = new Set()
  for (const row of before) {
    if (rows.gone.has(row.number)) {
      seen.add(rows.map(row.number))
      continue
    }
    const target = rows.pairs.get(row.number) ?? rows.map(row.number)
    if (rows.come.has(target)) continue
    seen.add(target)
    compareRow(row, right.get(target) ?? plain)
  }
  for (const row of after) if (!row.filled && !seen.has(row.number) && !left.get(row.number)?.filled) compareRow(plain, row)
}

/**
 * Compares what surrounds the cells of paired sheets. `pairs` holds `{ before, after }` as listed in the manifests.
 * `diff` is the result of `compareXlsxCells`. Gives the aspects of each changed sheet and maps of its rows and columns,
 * which give null for one that is gone.
 */
export function otherSheetChanges(before, after, pairs, diff, limits) {
  const books = [before, after].map((bytes) => {
    const pkg = new OfficePackage(bytes, limits)
    const workbook = pkg.mainPart()
    return { pkg, styles: readStyles(pkg, workbook), strings: readSharedLooks(pkg, workbook) }
  })
  return pairs.map((pair) => {
    const [one, two] = [pair.before, pair.after].map(({ part }, n) => readSheetLook(books[n].pkg, part, books[n].styles, books[n].strings))
    const aspects = new Set()
    const lost = diff.sheets.some((sheet) => sheet.kind === 'notAligned' && sheet.sheetId === pair.after.sheetId)
    const columns = mapColumns((diff.columns ?? []).filter((column) => column.sheetId === pair.after.sheetId))
    // A row with values in an added or a removed column only is not listed as a row.
    for (const [look, others] of columns.moved ? [[one, columns.gone], [two, columns.come]] : []) {
      for (const row of look.rows) row.filled = row.cells.some(([column, filled]) => filled && !others.has(column))
    }
    const rows = lost ? null : mapRows(one.rows, two.rows, diff.rows.filter((row) => row.sheetId === pair.after.sheetId))
    if (rows) rowChanges(one.rows, two.rows, rows, columns, aspects)
    else aspects.add('notCompared')
    for (const kind of new Set([...one.settings.keys(), ...two.settings.keys()])) {
      const [x, y] = [one.settings.get(kind) ?? [], two.settings.get(kind) ?? []]
      if (kind === 'columnWidths' && columns.moved) {
        // The last columns of the grid fall off, or are new, on one side only.
        const limit = MAX_COL - columns.gone.size - columns.come.size
        if (!same(columnSettings(x, columns.find, limit), columnSettings(y, columns.keep, limit))) aspects.add(kind)
        continue
      }
      const own = kind === 'filter' && columns.moved ? shiftFilter(x, columns) : x
      const expected = rows && WITH_RANGES.has(kind) ? own.map((token) => shifted(token, rows, columns)) : own
      if (!same(expected, y)) aspects.add(kind)
    }
    return { ...pair, aspects: sorted(aspects), mapRow: rows?.find ?? ((row) => row), mapColumn: columns.find }
  })
}
