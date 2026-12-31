import { createHash } from 'node:crypto'
import { ByteBudget, UnsupportedContent, buildManifest, sha256 } from './common.js'
import { decodeXml, localName, skimXml, skipElements, xmlEvents } from './xml.js'
import { openZip } from './zip.js'

const invalid = () => new Error('invalid office document')
const OPENDOCUMENT_MIME_PREFIX = 'application/vnd.oasis.opendocument.'

// Word and Excel rewrite these on every save. Leaving them in would make unchanged parts look edited.
const VOLATILE_ELEMENTS = new Set(['proofErr', 'lastRenderedPageBreak', 'rsids', 'selection'])
const VOLATILE_ATTRIBUTE = /^(?:rsid\w*|paraId|textId|uid|tabSelected|topLeftCell)$/

const UNSUPPORTED_BY_TYPE = [
  [/\/vbaProject$/i, 'macro'],
  [/\/xlMacrosheet$/i, 'macro'],
  [/\/(?:oleObject|package|aFChunk)$/i, 'embeddedObject'],
  [/\/(?:control|activeXControlBinary)$/i, 'activeX'],
  [/\/(?:chart|chartsheet|chartEx)$/i, 'chart'],
  [/\/digital-signature\//i, 'signature'],
  [/\/(?:connections|queryTable)$/i, 'externalLink'],
  [/\/(?:diagramData|pivotTable|pivotCacheDefinition|pivotCacheRecords)$/i, 'textNotExtracted'],
  [/\/(?:audio|media|video)$/i, 'richMedia'],
  [/\/image$/i, 'image'],
]
const UNSUPPORTED_BY_NAME = [
  [/(?:^|\/)vbaProject\.bin$/i, 'macro'],
  [/(?:^|\/)embeddings\//i, 'embeddedObject'],
  [/(?:^|\/)activeX\//i, 'activeX'],
  [/(?:^|\/)charts\/chart[^/]*\.xml$/i, 'chart'],
  [/^_xmlsignatures\//i, 'signature'],
  [/(?:^|\/)externalLinks\/[^/]+\.xml$/i, 'externalLink'],
]
// Pictures, sound and video that no relationship names.
const MEDIA_PART = /(?:^|\/)media\/./i
const RELATIONSHIP_PART = /(^|\/)_rels\/([^/]*)\.rels$/i
// Attributes in this namespace hold the ID of a relationship, whatever their name is.
const ID_NAMESPACE = /xmlns:([^\s=:]+)\s*=\s*["']http:\/\/(?:schemas\.openxmlformats\.org\/officeDocument\/2006|purl\.oclc\.org\/ooxml\/officeDocument)\/relationships["']/g

export const attributeOf = (attributes, wanted) => {
  for (const [name, value] of attributes) if (localName(name) === wanted) return value
  return undefined
}

function resolveTarget(source, target) {
  const segments = target.startsWith('/') ? [] : source.split('/').slice(0, -1)
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0) throw invalid()
      segments.pop()
    } else {
      segments.push(segment)
    }
  }
  return segments.join('/')
}

function decodeName(name) {
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

const partKey = (name) => decodeName(name).toLowerCase()

export class OfficePackage {
  constructor(bytes, limits) {
    this.entries = openZip(bytes, limits, new ByteBudget(limits))
    this.contents = new Map()
    if (!this.find('[Content_Types].xml')) {
      const mimeEntry = this.entries.get('mimetype')
      if (mimeEntry && mimeEntry.size <= 256) {
        const mime = mimeEntry.read().toString('utf8').trim()
        if (mime.startsWith(OPENDOCUMENT_MIME_PREFIX)) throw new Error('unsupported document format')
      }
      throw invalid()
    }
  }

  matches(target) {
    this.names ??= Map.groupBy(this.entries.keys(), partKey)
    return this.names.get(partKey(target)) ?? []
  }

  // Part names ignore case and may be percent-encoded. Always look a part up here, never in `entries`.
  find(target) {
    if (this.entries.has(target)) return target
    const names = this.matches(target)
    if (names.length > 1) throw invalid()
    return names[0]
  }

  read(name) {
    if (!this.contents.has(name)) {
      const entry = this.entries.get(name)
      if (!entry) throw invalid()
      this.contents.set(name, entry.read())
    }
    return this.contents.get(name)
  }

  events(name) {
    return xmlEvents(decodeXml(this.read(name)))
  }

  relationshipPart(source) {
    const slash = source.lastIndexOf('/') + 1
    const name = `${source.slice(0, slash)}_rels/${source.slice(slash)}.rels`
    return { name, part: this.find(name) }
  }

  /** The parts that the package says it holds, besides those that relationships lead to. */
  declaredParts() {
    const names = []
    for (const event of this.events(this.find('[Content_Types].xml'))) {
      const name = event.type === 'open' && localName(event.name) === 'Override' ? event.attributes.get('PartName') : undefined
      if (name) names.push(name.replace(/^\//, ''))
    }
    return names
  }

  /** Whether a part refers to a relationship that no part describes. */
  hasOpenLink(source) {
    if (!/\.xml$/i.test(source)) return false
    const text = skimXml(this.read(source))
    const prefixes = [...text.matchAll(ID_NAMESPACE)].map((match) => match[1])
    if (prefixes.length === 0) return false
    const known = this.relationships(source)
    const isOpen = (name, id) => id !== '' && prefixes.includes(name.split(':')[0]) && name.includes(':') && !known.has(id)
    // Reading a large sheet as XML takes long, so do it only if something in it looks like an unknown ID.
    if (![...text.matchAll(/\s([^\s=<>"':]+:[^\s=<>"':]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].some(([, name, one, two]) => isOpen(name, one ?? two))) return false
    for (const event of this.events(source)) if (event.type === 'open' && [...event.attributes].some(([name, id]) => isOpen(name, id))) return true
    return false
  }

  relationships(source) {
    const { part: name } = this.relationshipPart(source)
    const list = new Map()
    if (!name) return list
    for (const event of this.events(name)) {
      if (event.type !== 'open' || localName(event.name) !== 'Relationship') continue
      const { attributes } = event
      const id = attributes.get('Id')
      const type = attributes.get('Type')
      const target = attributes.get('Target')
      if (!id || !type || target === undefined || list.has(id)) throw invalid()
      const external = attributes.get('TargetMode') === 'External'
      const path = target.split('#')[0]
      list.set(id, { type, external, target: external || path === '' ? null : resolveTarget(source, path) })
    }
    return list
  }

  mainPart() {
    const main = [...this.relationships('').values()].filter((rel) => /\/officeDocument$/.test(rel.type))
    const part = main.length === 1 && main[0].target !== null ? this.find(main[0].target) : undefined
    if (!part) throw invalid()
    return part
  }
}

function reportUnsupported(pkg, unsupported) {
  const kindByPart = new Map()
  const lost = new Set()
  for (const name of pkg.entries.keys()) {
    const kind = UNSUPPORTED_BY_NAME.find(([pattern]) => pattern.test(name))?.[1]
    if (kind) kindByPart.set(name, kind)
    if (!RELATIONSHIP_PART.test(name)) continue

    const source = name.replace(RELATIONSHIP_PART, '$1$2')
    for (const { type, external, target } of pkg.relationships(source).values()) {
      // Never followed. The address itself stays in the .rels part and is not copied out.
      if (external) unsupported.add('externalLink', name)
      const typed = UNSUPPORTED_BY_TYPE.find(([pattern]) => pattern.test(type))?.[1]
      if (external || target === null) continue
      // A listed part that is not in the file was lost. It must not look like a removal.
      const part = pkg.find(target)
      if (part === undefined) {
        unsupported.add('missingPart', target)
        lost.add(partKey(target))
      } else if (typed && !kindByPart.has(part)) kindByPart.set(part, typed)
    }
  }
  for (const name of pkg.declaredParts()) {
    if (pkg.matches(name).length > 0 || lost.has(partKey(name))) continue
    unsupported.add('missingPart', decodeName(name))
    lost.add(partKey(name))
  }
  for (const source of pkg.entries.keys()) {
    // Its relationships are lost, and what they led to may be lost with them.
    const { name, part } = pkg.hasOpenLink(source) ? pkg.relationshipPart(source) : {}
    if (name && !lost.has(partKey(name))) unsupported.add('missingPart', part ?? name)
  }
  for (const name of pkg.entries.keys()) if (MEDIA_PART.test(name) && !kindByPart.has(name)) kindByPart.set(name, 'image')
  for (const [name, kind] of kindByPart) unsupported.add(kind, name)
}

export function* stableEvents(events) {
  for (const event of skipElements(events, VOLATILE_ELEMENTS)) {
    if (event.type !== 'open') {
      yield event.type === 'text' ? event.text : 0
      continue
    }
    const kept = [...event.attributes].filter(([name]) => !VOLATILE_ATTRIBUTE.test(localName(name)))
    yield [event.name, ...kept.sort((a, b) => (a[0] < b[0] ? -1 : 1))]
  }
}

function hashEvents(events) {
  const hash = createHash('sha256')
  let text = ''
  for (const event of events) {
    text += `${JSON.stringify(event)}\n`
    if (text.length > 65536) {
      hash.update(text)
      text = ''
    }
  }
  return hash.update(text).digest('hex')
}

const partItem = (name, content) => ({ id: `part:${name}`, label: name, content: `sha256:${content}` })

// --- Word ---------------------------------------------------------------

const WORD_TEXT_PART = /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/i
const WORD_TEXT_TYPE = /\/(?:header|footer|footnotes|endnotes|comments)$/i
// Fallback repeats the content of Choice. The others hold formatting: tab stops, and what a tracked change replaced.
const NOT_TEXT = new Set(['Fallback', 'tabs', 'pPrChange'])
// Elements of a run that stand for a character, as python-docx reads them.
const CHARACTERS = new Map([['tab', '\t'], ['ptab', '\t'], ['br', '\n'], ['cr', '\n'], ['noBreakHyphen', '-']])
// Equations, symbol-font characters, and page numbers and dates that Word fills in: seen on the page, but not in `text`.
const SKIPPED_TEXT = /^(?:oMath|sym|pgNum|(?:day|month|year)(?:Short|Long))$/

function wordPrefix(attributes) {
  for (const [name, value] of attributes) {
    if (/\/wordprocessingml\//.test(value) && /^xmlns(?::|$)/.test(name)) {
      return name === 'xmlns' ? '' : `${name.slice(6)}:`
    }
  }
  throw invalid()
}

function readParagraphs(pkg, part, unsupported) {
  const paragraphs = []
  const open = []
  let prefix = null
  let trackedChanges = 0
  let skippedText = 0
  let inText = false
  // How many deletions and moves away this place is inside of. Moved text also appears at its destination.
  let gone = 0
  for (const event of skipElements(pkg.events(part), NOT_TEXT)) {
    if (event.type === 'text') {
      if (inText && open.length > 0 && gone === 0) open.at(-1).text += event.text
      continue
    }
    if (prefix === null) prefix = wordPrefix(event.attributes)
    const opening = event.type === 'open'
    if (opening && SKIPPED_TEXT.test(localName(event.name))) skippedText += 1
    if (!event.name.startsWith(prefix)) continue
    const name = event.name.slice(prefix.length)
    if (name === 'p') {
      if (opening) {
        const paragraph = {
          part,
          index: paragraphs.length,
          paragraphId: attributeOf(event.attributes, 'paraId') ?? null,
          style: null,
          text: '',
        }
        paragraphs.push(paragraph)
        open.push(paragraph)
      } else {
        open.pop()
      }
    } else if (name === 't') {
      inText = opening
    } else if (name === 'moveFrom' || name === 'del') {
      gone += opening ? 1 : -1
      if (opening) trackedChanges += 1
    } else if (opening) {
      if (name === 'ins' || name === 'moveTo') trackedChanges += 1
      const current = open.at(-1)
      if (current && name === 'pStyle') current.style = attributeOf(event.attributes, 'val') ?? null
      if (current && gone === 0) current.text += CHARACTERS.get(name) ?? ''
    }
  }
  unsupported.add('trackedChange', part, trackedChanges)
  unsupported.add('textNotExtracted', part, skippedText)
  return paragraphs
}

export function readDocx(bytes, opts) {
  const pkg = new OfficePackage(bytes, opts.limits)
  const main = pkg.mainPart()
  const unsupported = new UnsupportedContent()
  reportUnsupported(pkg, unsupported)

  // A part can have any name, so what the document says about it counts too.
  const textParts = new Set([main])
  for (const { type, target } of pkg.relationships(main).values()) {
    if (target !== null && WORD_TEXT_TYPE.test(type)) textParts.add(pkg.find(target))
  }
  const items = []
  const paragraphs = []
  for (const name of pkg.entries.keys()) {
    const isWordXml = /^word\/[^/]+\.xml$/i.test(name) || textParts.has(name)
    items.push(partItem(name, isWordXml ? hashEvents(stableEvents(pkg.events(name))) : sha256(pkg.read(name))))
    if (textParts.has(name) || WORD_TEXT_PART.test(name)) paragraphs.push(...readParagraphs(pkg, name, unsupported))
  }
  return buildManifest({ bytes, format: 'docx', opts, items, unsupported, paragraphs })
}

// --- Excel --------------------------------------------------------------

function readSharedStrings(pkg, name) {
  const strings = []
  let current = null
  let depth = 0
  for (const event of xmlEvents(decodeXml(pkg.read(name)))) {
    if (event.type === 'open') {
      if (!current && localName(event.name) === 'si') current = []
      if (current) depth += 1
    }
    // Keep markup as well as text, so a formatting change inside a cell still counts.
    if (current && event.type === 'open') current.push([event.name, ...event.attributes])
    if (current && event.type === 'text') current.push(event.text)
    if (current && event.type === 'close') {
      depth -= 1
      if (depth === 0) {
        // A hash, so one long string used by many cells is not hashed again for each cell.
        strings.push(sha256(JSON.stringify(current)))
        current = null
      }
    }
  }
  return strings
}

function readSheet(pkg, part, strings, budget) {
  const counts = { cellCount: 0, formulaCount: 0 }
  let sharedCell = false
  let inValue = false

  function* resolved() {
    for (const event of pkg.events(part)) {
      const name = event.type === 'text' ? null : localName(event.name)
      if (event.type === 'open') {
        if (name === 'c') {
          counts.cellCount += 1
          budget.cells -= 1
          if (budget.cells < 0) throw new Error('document exceeds maxCells')
          sharedCell = event.attributes.get('t') === 's'
        } else if (name === 'f') {
          counts.formulaCount += 1
        }
        inValue = name === 'v'
      } else if (event.type === 'close') {
        inValue = false
      } else if (sharedCell && inValue) {
        // The position in the shared table changes on save, so hash the string itself.
        const index = Number(event.text)
        if (!/^\d+$/.test(event.text) || index >= strings.length) throw invalid()
        yield { type: 'text', text: strings[index] }
        continue
      }
      yield event
    }
  }
  const content = hashEvents(stableEvents(resolved()))
  return { content, ...counts }
}

export function readXlsx(bytes, opts) {
  const { limits } = opts
  const pkg = new OfficePackage(bytes, limits)
  const workbook = pkg.mainPart()
  const unsupported = new UnsupportedContent()
  reportUnsupported(pkg, unsupported)

  const relationships = pkg.relationships(workbook)
  const partOf = ({ target }) => {
    const part = target === null ? undefined : pkg.find(target)
    if (!part) throw invalid()
    return part
  }
  const ofType = (suffix) => [...relationships.values()].find((rel) => !rel.external && rel.type.endsWith(suffix))
  const [stringsLink, chainLink] = [ofType('/sharedStrings'), ofType('/calcChain')]
  const stringsPart = stringsLink && partOf(stringsLink)
  const strings = stringsPart ? readSharedStrings(pkg, stringsPart) : []

  const sheets = []
  const items = []
  const covered = new Set([stringsPart, chainLink?.target && pkg.find(chainLink.target)])
  const budget = { cells: limits.maxCells }
  for (const event of pkg.events(workbook)) {
    if (event.type !== 'open' || localName(event.name) !== 'sheet') continue
    if (sheets.length === limits.maxSheets) throw new Error('document exceeds maxSheets')
    const name = event.attributes.get('name')
    const sheetId = event.attributes.get('sheetId')
    const state = event.attributes.get('state') ?? 'visible'
    const relationship = relationships.get(attributeOf(event.attributes, 'id'))
    if (!name?.trim() || !sheetId || !relationship || relationship.external) throw invalid()
    const part = partOf(relationship)
    if (sheets.some((sheet) => sheet.sheetId === sheetId) || covered.has(part)) throw invalid()
    covered.add(part)
    const { content, cellCount, formulaCount } = readSheet(pkg, part, strings, budget)
    // Formulas are compared as text with their saved results. They are never recalculated.
    unsupported.add('formula', part, formulaCount)
    sheets.push({ sheetId, name, state, part, cellCount, formulaCount })
    items.push({ id: `sheet:${sheetId}`, label: name, content: `sha256:${content}` })
  }
  for (const name of pkg.entries.keys()) {
    if (!covered.has(name)) items.push(partItem(name, sha256(pkg.read(name))))
  }
  return buildManifest({ bytes, format: 'xlsx', opts, items, unsupported, sheets })
}

/** Which Office format a ZIP holds, judged by the root element of its main part. */
export function detectOfficeFormat(bytes, limits) {
  const pkg = new OfficePackage(bytes, limits)
  const [root] = pkg.events(pkg.mainPart())
  if (root && localName(root.name) === 'document') return 'docx'
  if (root && localName(root.name) === 'workbook') return 'xlsx'
  throw new Error('unsupported document format')
}

/** Bounded plain-text summary of an Excel workbook for reorganization matching. */
export function extractXlsxText(bytes, limits, { maxChars = 65536, maxCells = 4000 } = {}) {
  const pkg = new OfficePackage(bytes, limits)
  const workbook = pkg.mainPart()
  const relationships = pkg.relationships(workbook)
  const stringsLink = [...relationships.values()].find((rel) => !rel.external && rel.type.endsWith('/sharedStrings'))
  const stringsPart = stringsLink?.target ? pkg.find(stringsLink.target) : undefined
  const strings = []
  if (stringsPart) {
    let inSi = false
    let inT = false
    let skipPh = 0
    let current = ''
    for (const event of pkg.events(stringsPart)) {
      const name = event.type === 'text' ? null : localName(event.name)
      if (event.type === 'open') {
        if (name === 'si') { inSi = true; current = '' }
        else if (inSi && name === 'rPh') skipPh += 1
        else if (inSi && skipPh === 0 && name === 't') inT = true
      } else if (event.type === 'close') {
        if (name === 't') inT = false
        else if (name === 'rPh' && skipPh > 0) skipPh -= 1
        else if (name === 'si' && inSi) { strings.push(current); inSi = false }
      } else if (inT && skipPh === 0) {
        current += event.text
      }
    }
  }
  const out = []
  let chars = 0
  let cells = 0
  const push = (piece) => {
    if (!piece) return false
    if (chars + piece.length + 1 > maxChars) {
      const room = maxChars - chars
      if (room > 0) out.push(piece.slice(0, room))
      chars = maxChars
      return false
    }
    out.push(piece)
    chars += piece.length + 1
    return true
  }
  for (const event of pkg.events(workbook)) {
    if (event.type !== 'open' || localName(event.name) !== 'sheet') continue
    const sheetName = event.attributes.get('name')
    const rel = relationships.get(attributeOf(event.attributes, 'id'))
    const part = rel && !rel.external && rel.target ? pkg.find(rel.target) : undefined
    if (!sheetName || !part || !push(sheetName)) continue
    let type = ''
    let inV = false
    let inT = false
    let inF = false
    let skipPh = 0
    let val = ''
    let formula = ''
    for (const ev of pkg.events(part)) {
      const name = ev.type === 'text' ? null : localName(ev.name)
      if (ev.type === 'open') {
        if (name === 'c') { type = ev.attributes.get('t') ?? ''; val = ''; formula = '' }
        else if (name === 'rPh') skipPh += 1
        else if (name === 'v') inV = true
        else if (name === 't' && skipPh === 0) inT = true
        else if (name === 'f') inF = true
      } else if (ev.type === 'close') {
        if (name === 'v') inV = false
        else if (name === 't') inT = false
        else if (name === 'f') inF = false
        else if (name === 'rPh' && skipPh > 0) skipPh -= 1
        else if (name === 'c') {
          let text = val
          if (type === 's' && /^\d+$/.test(val)) text = strings[Number(val)] ?? ''
          else if (type === 'b') text = val === '1' ? 'TRUE' : 'FALSE'
          if (text || formula) {
            cells += 1
            if (text && !push(text)) return out.join(' ')
            if (formula && !push(formula)) return out.join(' ')
            if (cells >= maxCells) return out.join(' ')
          }
        }
      } else if (inV || (inT && skipPh === 0)) {
        val += ev.text
      } else if (inF) {
        formula += ev.text
      }
    }
  }
  return out.join(' ')
}
