// A small XML reader for Office parts. It has no DTD or entity support, so entity expansion and
// external entity attacks are not possible: any declaration is rejected.

const MAX_DEPTH = 256
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

const invalid = () => new Error('invalid xml')

const encodingOf = (bytes) =>
  bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'

/** The text of a part to look for markup in, quickly and without a check. Letters outside ASCII may come out wrong. */
export function skimXml(bytes) {
  const encoding = encodingOf(bytes)
  return encoding === 'utf-8' ? bytes.toString('latin1') : new TextDecoder(encoding).decode(bytes)
}

export function decodeXml(bytes) {
  try {
    return new TextDecoder(encodingOf(bytes), { fatal: true }).decode(bytes)
  } catch {
    throw invalid()
  }
}

function decodeText(text) {
  if (!text.includes('&')) return text
  return text.replace(/&([^;&]{0,12});?/g, (match, name) => {
    if (!match.endsWith(';')) throw invalid()
    if (Object.hasOwn(ENTITIES, name)) return ENTITIES[name]
    const digits = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(name)
    if (!digits) throw invalid()
    const code = digits[1] ? parseInt(digits[1], 16) : Number(digits[2])
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code < 0xe000)) throw invalid()
    return String.fromCodePoint(code)
  })
}

const NAME = /[^\s/>=<"'&]+/y
const ATTRIBUTE = /\s+([^\s/>=<"'&]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y
const TAG_END = /\s*(\/?)>/y

function matchAt(pattern, text, at) {
  pattern.lastIndex = at
  return pattern.exec(text)
}

/** Yields `{ type: 'open', name, attributes }`, `{ type: 'close', name }` and `{ type: 'text', text }`. */
export function* xmlEvents(text) {
  const stack = []
  let at = 0
  let rootSeen = false
  while (at < text.length) {
    if (text[at] !== '<') {
      const next = text.indexOf('<', at)
      const end = next === -1 ? text.length : next
      const raw = text.slice(at, end)
      at = end
      if (stack.length > 0) yield { type: 'text', text: decodeText(raw) }
      else if (raw.trim()) throw invalid()
      continue
    }
    if (text.startsWith('<!--', at)) {
      const end = text.indexOf('-->', at + 4)
      if (end === -1) throw invalid()
      at = end + 3
      continue
    }
    if (text.startsWith('<![CDATA[', at)) {
      const end = text.indexOf(']]>', at)
      if (end === -1 || stack.length === 0) throw invalid()
      yield { type: 'text', text: text.slice(at + 9, end) }
      at = end + 3
      continue
    }
    if (text[at + 1] === '?') {
      const end = text.indexOf('?>', at)
      if (end === -1) throw invalid()
      at = end + 2
      continue
    }
    if (text[at + 1] === '!') throw new Error('unsupported xml declaration')
    if (text[at + 1] === '/') {
      const name = matchAt(NAME, text, at + 2)?.[0]
      const end = matchAt(TAG_END, text, at + 2 + (name?.length ?? 0))
      if (!name || !end || end[1] || stack.pop() !== name) throw invalid()
      at = TAG_END.lastIndex
      yield { type: 'close', name }
      continue
    }

    const name = matchAt(NAME, text, at + 1)?.[0]
    if (!name || (stack.length === 0 && rootSeen)) throw invalid()
    rootSeen = true
    at += 1 + name.length
    const attributes = new Map()
    for (let attribute; (attribute = matchAt(ATTRIBUTE, text, at)); at = ATTRIBUTE.lastIndex) {
      if (attributes.has(attribute[1])) throw invalid()
      attributes.set(attribute[1], decodeText(attribute[2] ?? attribute[3]))
    }
    const end = matchAt(TAG_END, text, at)
    if (!end) throw invalid()
    at = TAG_END.lastIndex
    yield { type: 'open', name, attributes }
    if (end[1]) {
      yield { type: 'close', name }
    } else {
      stack.push(name)
      if (stack.length > MAX_DEPTH) throw new Error('document exceeds nesting limit')
    }
  }
  if (stack.length > 0 || !rootSeen) throw invalid()
}

export const localName = (name) => name.slice(name.indexOf(':') + 1)

/** Drops every subtree whose local element name is in `names`. */
export function* skipElements(events, names) {
  let depth = 0
  for (const event of events) {
    if (depth > 0) {
      if (event.type === 'open') depth += 1
      else if (event.type === 'close') depth -= 1
      continue
    }
    if (event.type === 'open' && names.has(localName(event.name))) {
      depth = 1
      continue
    }
    yield event
  }
}
