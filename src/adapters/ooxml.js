import { createHash } from 'node:crypto'
import { ByteBudget, UnsupportedContent, buildManifest, sha256 } from './common.js'
import { decodeXml, localName, skipElements, xmlEvents } from './xml.js'
import { openZip } from './zip.js'

const invalid = () => new Error('invalid office document')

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
const MEDIA_PART = /(?:^|\/)media\/[^/]+$/i
const RELATIONSHIP_PART = /(^|\/)_rels\/([^/]*)\.rels$/i

const attributeOf = (attributes, wanted) => {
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

function partKey(name) {
  try {
    return decodeURIComponent(name).toLowerCase()
  } catch {
    return name.toLowerCase()
  }
}

class OfficePackage {
  constructor(bytes, limits) {
    this.entries = openZip(bytes, limits, new ByteBudget(limits))
    this.contents = new Map()
    if (!this.find('[Content_Types].xml')) throw invalid()
  }

  // Part names ignore case and may be percent-encoded. Always look a part up here, never in `entries`.
  find(target) {
    if (this.entries.has(target)) return target
    this.names ??= Map.groupBy(this.entries.keys(), partKey)
    const names = this.names.get(partKey(target)) ?? []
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

  relationships(source) {
    const slash = source.lastIndexOf('/') + 1
    const name = this.find(`${source.slice(0, slash)}_rels/${source.slice(slash)}.rels`)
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
      if (part === undefined) unsupported.add('missingPart', target)
      else if (typed && !kindByPart.has(part)) kindByPart.set(part, typed)
    }
  }
  for (const name of pkg.entries.keys()) if (MEDIA_PART.test(name) && !kindByPart.has(name)) kindByPart.set(name, 'image')
  for (const [name, kind] of kindByPart) unsupported.add(kind, name)
}

function* stableEvents(events) {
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
const WORD_TEXT_TYPE = /\/(?:header|footer|footnotes|endnotes|comments)$/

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
  // moveFrom text also appears at its destination. Fallback repeats the content of Choice.
  const events = skipElements(pkg.events(part), new Set(['Fallback']))
  let movedAway = 0
  for (const event of events) {
    if (event.type === 'text') {
      if (inText && open.length > 0 && movedAway === 0) open.at(-1).text += event.text
      continue
    }
    if (prefix === null) prefix = wordPrefix(event.attributes)
    const opening = event.type === 'open'
    // Equations and symbol-font characters are text on the page that `text` leaves out.
    if (opening && /^(?:oMath|sym)$/.test(localName(event.name))) skippedText += 1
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
    } else if (name === 'moveFrom') {
      movedAway += opening ? 1 : -1
      if (opening) trackedChanges += 1
    } else if (opening) {
      if (name === 'ins' || name === 'del' || name === 'moveTo') trackedChanges += 1
      const current = open.at(-1)
      if (current && name === 'pStyle') current.style = attributeOf(event.attributes, 'val') ?? null
      if (current && movedAway === 0 && name === 'tab') current.text += '\t'
      if (current && movedAway === 0 && (name === 'br' || name === 'cr')) current.text += '\n'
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
    const isWordXml = /^word\/[^/]+\.xml$/.test(name) || name === main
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
