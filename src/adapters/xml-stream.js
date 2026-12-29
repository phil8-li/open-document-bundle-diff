// Streaming XML reader for large Office parts. Rejects every declaration (DTD/ENTITY),
// checks tag nesting up to 256, and refuses a single tag or text over 4 million characters.

const MAX_DEPTH = 256
const MAX_TEXT = 4_000_000
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

const DATA = 0
const COMMENT = 1
const CDATA = 2
const PI = 3
const TAG = 4

const invalid = () => new Error('invalid xml')
const tooLong = () => new Error('document exceeds text limit')
// Detaches slices >= 13 chars so V8 SlicedString/ConsString cannot pin 64 KB decoded chunks across boundaries.
const detach = (text) => (text.length < 13 ? text : Buffer.from(text, 'utf8').toString('utf8'))

const internShortName = (buf, start, end) => {
  const n = end - start
  if (n === 1) {
    const ch = buf.charCodeAt(start)
    if (ch === 99) return 'c'
    if (ch === 118) return 'v'
    if (ch === 102) return 'f'
    if (ch === 116) return 't'
    if (ch === 114) return 'r'
    if (ch === 115) return 's'
  } else if (n === 2) {
    const c0 = buf.charCodeAt(start)
    const c1 = buf.charCodeAt(start + 1)
    if (c0 === 105 && c1 === 115) return 'is'
    if (c0 === 115 && c1 === 105) return 'si'
  } else if (n === 3) {
    if (buf.charCodeAt(start) === 114 && buf.charCodeAt(start + 1) === 111 && buf.charCodeAt(start + 2) === 119) return 'row'
  }
  return buf.slice(start, end)
}

const isWs = (ch) => ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 11
const isNameChar = (ch) =>
  ch > 32 && ch !== 47 && ch !== 62 && ch !== 61 && ch !== 60 && ch !== 34 && ch !== 39 && ch !== 38

function decodeText(text) {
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

const encodingOf = (b0, b1) =>
  b0 === 0xff && b1 === 0xfe ? 'utf-16le' : b0 === 0xfe && b1 === 0xff ? 'utf-16be' : 'utf-8'

function createAttrBag() {
  const keys = new Array(16).fill('')
  const vals = new Array(16).fill('')
  let overflow = null
  const bag = {
    size: 0,
    clear() {
      if (overflow) {
        overflow = null
      } else {
        for (let i = 0; i < bag.size; i += 1) {
          keys[i] = ''
          vals[i] = ''
        }
      }
      bag.size = 0
    },
    has(name) {
      if (overflow) return overflow.has(name)
      for (let i = 0; i < bag.size; i += 1) if (keys[i] === name) return true
      return false
    },
    get(name) {
      if (overflow) return overflow.get(name)
      for (let i = 0; i < bag.size; i += 1) if (keys[i] === name) return vals[i]
      return undefined
    },
    set(name, value) {
      if (overflow) {
        overflow.set(name, value)
        bag.size = overflow.size
        return
      }
      const n = bag.size
      if (n === 16) {
        overflow = new Map()
        for (let i = 0; i < 16; i += 1) {
          overflow.set(keys[i], vals[i])
          keys[i] = ''
          vals[i] = ''
        }
        overflow.set(name, value)
        bag.size = overflow.size
        return
      }
      keys[n] = name
      vals[n] = value
      bag.size = n + 1
    },
  }
  return bag
}

/** Creates a push-based XML parser. `attributes` passed to `onOpen` is reused across calls. */
export function createXmlParser(handlers) {
  const { onOpen, onClose, onText } = handlers
  const stack = []
  const attrs = createAttrBag()
  let decoder = null
  let firstByte = -1
  let carry = ''
  let mode = DATA
  let modeLen = 0
  let textLen = 0
  let rootSeen = false
  let tagParts = []
  let tagLen = 0
  let tagQuote = 0

  function parseCompleteTag(src, start, end) {
    if (end - start > MAX_TEXT) throw tooLong()
    let p = start + 1
    if (p >= end) throw invalid()
    if (src.charCodeAt(p) === 47) {
      p += 1
      const nStart = p
      while (p < end && isNameChar(src.charCodeAt(p))) p += 1
      if (p === nStart) throw invalid()
      const name = internShortName(src, nStart, p)
      while (p < end && isWs(src.charCodeAt(p))) p += 1
      if (p !== end - 1 || src.charCodeAt(p) !== 62) throw invalid()
      if (stack.length === 0 || stack.pop() !== name) throw invalid()
      textLen = 0
      onClose(name)
      return
    }
    const nStart = p
    while (p < end && isNameChar(src.charCodeAt(p))) p += 1
    if (p === nStart) throw invalid()
    const name = internShortName(src, nStart, p)
    if (attrs.size > 0) attrs.clear()
    let selfClose = false
    while (true) {
      const wsStart = p
      while (p < end && isWs(src.charCodeAt(p))) p += 1
      if (p >= end) throw invalid()
      const ch = src.charCodeAt(p)
      if (ch === 62) {
        if (p !== end - 1) throw invalid()
        break
      }
      if (ch === 47) {
        if (p !== end - 2 || src.charCodeAt(p + 1) !== 62) throw invalid()
        selfClose = true
        break
      }
      if (p === wsStart) throw invalid()
      const aStart = p
      while (p < end && isNameChar(src.charCodeAt(p))) p += 1
      if (p === aStart || p >= end) throw invalid()
      const aName = internShortName(src, aStart, p)
      while (p < end && isWs(src.charCodeAt(p))) p += 1
      if (p >= end || src.charCodeAt(p) !== 61) throw invalid()
      p += 1
      while (p < end && isWs(src.charCodeAt(p))) p += 1
      if (p >= end) throw invalid()
      const quote = src.charCodeAt(p)
      if (quote !== 34 && quote !== 39) throw invalid()
      const vStart = p + 1
      const vEnd = src.indexOf(quote === 34 ? '"' : "'", vStart)
      if (vEnd === -1 || vEnd >= end) throw invalid()
      const rawVal = src.slice(vStart, vEnd)
      if (rawVal.includes('<')) throw invalid()
      if (attrs.has(aName)) throw invalid()
      attrs.set(aName, rawVal.includes('&') ? decodeText(rawVal) : rawVal)
      p = vEnd + 1
    }
    if (stack.length === 0 && rootSeen) throw invalid()
    if (stack.length + 1 > MAX_DEPTH) throw new Error('document exceeds nesting limit')
    rootSeen = true
    textLen = 0
    onOpen(name, attrs)
    if (selfClose) onClose(name)
    else stack.push(detach(name))
  }

  function consume(text, final) {
    const buf = carry ? carry + text : text
    carry = ''
    const len = buf.length
    let at = 0

    while (at < len) {
      if (mode === COMMENT) {
        const end = buf.indexOf('-->', at)
        if (end === -1) {
          const keep = final ? 0 : Math.min(2, len - at)
          modeLen += len - at - keep
          if (modeLen + keep > MAX_TEXT) throw tooLong()
          if (final) throw invalid()
          carry = detach(buf.slice(len - keep))
          return
        }
        modeLen += end - at
        if (modeLen > MAX_TEXT) throw tooLong()
        at = end + 3
        mode = DATA
        continue
      }
      if (mode === CDATA) {
        const end = buf.indexOf(']]>', at)
        if (end === -1) {
          const keep = final ? 0 : Math.min(2, len - at)
          const raw = buf.slice(at, len - keep)
          textLen += raw.length
          if (textLen + keep > MAX_TEXT) throw tooLong()
          if (raw.length > 0) onText(raw)
          if (final) throw invalid()
          carry = detach(buf.slice(len - keep))
          return
        }
        const raw = buf.slice(at, end)
        textLen += raw.length
        if (textLen > MAX_TEXT) throw tooLong()
        if (raw.length > 0) onText(raw)
        at = end + 3
        mode = DATA
        continue
      }
      if (mode === TAG) {
        const scanStart = at
        let foundEnd = -1
        while (at < len) {
          if (tagQuote !== 0) {
            const qEnd = buf.indexOf(tagQuote === 34 ? '"' : "'", at)
            if (qEnd === -1) {
              if (buf.indexOf('<', at) !== -1) throw invalid()
              at = len
              break
            }
            const lt = buf.indexOf('<', at)
            if (lt !== -1 && lt < qEnd) throw invalid()
            tagQuote = 0
            at = qEnd + 1
            continue
          }
          const ch = buf.charCodeAt(at)
          if (ch === 34 || ch === 39) {
            tagQuote = ch
            at += 1
          } else if (ch === 60) {
            throw invalid()
          } else if (ch === 62) {
            foundEnd = at + 1
            at = foundEnd
            break
          } else {
            at += 1
          }
        }
        const slice = buf.slice(scanStart, at)
        tagLen += slice.length
        if (tagLen > MAX_TEXT) throw tooLong()
        if (foundEnd === -1) {
          if (final) throw invalid()
          if (slice.length > 0) tagParts.push(detach(slice))
          return
        }
        tagParts.push(slice)
        const fullTag = tagParts.join('')
        tagParts = []
        tagLen = 0
        tagQuote = 0
        mode = DATA
        parseCompleteTag(fullTag, 0, fullTag.length)
        continue
      }
      if (mode === PI) {
        const end = buf.indexOf('?>', at)
        if (end === -1) {
          const keep = final ? 0 : 1
          modeLen += len - at - keep
          if (modeLen + keep > MAX_TEXT) throw tooLong()
          if (final) throw invalid()
          carry = detach(buf.slice(len - keep))
          return
        }
        modeLen += end - at
        if (modeLen > MAX_TEXT) throw tooLong()
        at = end + 2
        mode = DATA
        continue
      }

      if (buf.charCodeAt(at) !== 60) {
        const next = buf.indexOf('<', at)
        let end = next === -1 ? len : next
        if (!final && next === -1) {
          const amp = buf.lastIndexOf('&', len - 1)
          if (amp >= at && amp >= len - 14 && buf.indexOf(';', amp + 1) === -1) end = amp
        }
        const raw = buf.slice(at, end)
        textLen += raw.length
        if (textLen > MAX_TEXT) throw tooLong()
        if (stack.length > 0) {
          if (raw.length > 0) onText(raw.includes('&') ? decodeText(raw) : raw)
        } else if (raw.trim().length > 0) {
          throw invalid()
        }
        at = end
        if (at < len && next === -1) {
          carry = detach(buf.slice(at))
          return
        }
        continue
      }

      if (at + 1 === len) {
        if (final) throw invalid()
        carry = '<'
        return
      }
      const c1 = buf.charCodeAt(at + 1)
      if (c1 === 33) {
        const rem = len - at
        if (rem >= 4 && buf.charCodeAt(at + 2) === 45 && buf.charCodeAt(at + 3) === 45) {
          at += 4
          mode = COMMENT
          modeLen = 0
          continue
        }
        if (rem >= 9 && buf.startsWith('<![CDATA[', at)) {
          if (stack.length === 0) throw invalid()
          at += 9
          mode = CDATA
          continue
        }
        if (!final) {
          const tail = buf.slice(at)
          if ((rem < 4 && '<!--'.startsWith(tail)) || (rem < 9 && '<![CDATA['.startsWith(tail))) {
            carry = tail
            return
          }
        }
        throw new Error('unsupported xml declaration')
      }
      if (c1 === 63) {
        at += 2
        mode = PI
        modeLen = 0
        continue
      }
      textLen = 0
      if (c1 === 47) {
        const tagStart = at
        at += 2
        const nStart = at
        while (at < len && isNameChar(buf.charCodeAt(at))) at += 1
        if (at === len && !final) {
          if (len - tagStart > MAX_TEXT) throw tooLong()
          tagParts = [detach(buf.slice(tagStart))]
          tagLen = len - tagStart
          tagQuote = 0
          mode = TAG
          return
        }
        if (at === nStart) throw invalid()
        const name = internShortName(buf, nStart, at)
        while (at < len && isWs(buf.charCodeAt(at))) at += 1
        if (at === len && !final) {
          if (len - tagStart > MAX_TEXT) throw tooLong()
          tagParts = [detach(buf.slice(tagStart))]
          tagLen = len - tagStart
          tagQuote = 0
          mode = TAG
          return
        }
        if (at === len || buf.charCodeAt(at) !== 62) throw invalid()
        at += 1
        if (at - tagStart > MAX_TEXT) throw tooLong()
        if (stack.length === 0 || stack.pop() !== name) throw invalid()
        onClose(name)
        continue
      }

      const tagStart = at
      at += 1
      const nStart = at
      while (at < len && isNameChar(buf.charCodeAt(at))) at += 1
      if (at === len && !final) {
        if (len - tagStart > MAX_TEXT) throw tooLong()
        tagParts = [detach(buf.slice(tagStart))]
        tagLen = len - tagStart
        tagQuote = 0
        mode = TAG
        return
      }
      if (at === nStart) throw invalid()
      const name = internShortName(buf, nStart, at)
      if (attrs.size > 0) attrs.clear()
      let selfClose = false
      let incomplete = false
      let openQuote = 0
      while (true) {
        const wsStart = at
        while (at < len && isWs(buf.charCodeAt(at))) at += 1
        if (at === len) {
          if (final) throw invalid()
          incomplete = true
          break
        }
        const ch = buf.charCodeAt(at)
        if (ch === 62) {
          at += 1
          break
        }
        if (ch === 47) {
          if (at + 1 === len) {
            if (final) throw invalid()
            incomplete = true
            break
          }
          if (buf.charCodeAt(at + 1) !== 62) throw invalid()
          selfClose = true
          at += 2
          break
        }
        if (at === wsStart) throw invalid()
        const aStart = at
        while (at < len && isNameChar(buf.charCodeAt(at))) at += 1
        if (at === len) {
          if (final) throw invalid()
          incomplete = true
          break
        }
        if (at === aStart) throw invalid()
        const aName = internShortName(buf, aStart, at)
        while (at < len && isWs(buf.charCodeAt(at))) at += 1
        if (at === len) {
          if (final) throw invalid()
          incomplete = true
          break
        }
        if (buf.charCodeAt(at) !== 61) throw invalid()
        at += 1
        while (at < len && isWs(buf.charCodeAt(at))) at += 1
        if (at === len) {
          if (final) throw invalid()
          incomplete = true
          break
        }
        const quote = buf.charCodeAt(at)
        if (quote !== 34 && quote !== 39) throw invalid()
        const vStart = at + 1
        const vEnd = buf.indexOf(quote === 34 ? '"' : "'", vStart)
        if (vEnd === -1) {
          if (buf.indexOf('<', vStart) !== -1) throw invalid()
          if (final) throw invalid()
          incomplete = true
          openQuote = quote
          break
        }
        const rawVal = buf.slice(vStart, vEnd)
        if (rawVal.includes('<')) throw invalid()
        if (attrs.has(aName)) throw invalid()
        attrs.set(aName, rawVal.includes('&') ? decodeText(rawVal) : rawVal)
        at = vEnd + 1
      }
      if (incomplete) {
        if (len - tagStart > MAX_TEXT) throw tooLong()
        tagParts = [detach(buf.slice(tagStart))]
        tagLen = len - tagStart
        tagQuote = openQuote
        mode = TAG
        return
      }
      if (at - tagStart > MAX_TEXT) throw tooLong()
      if (stack.length === 0 && rootSeen) throw invalid()
      if (stack.length + 1 > MAX_DEPTH) throw new Error('document exceeds nesting limit')
      rootSeen = true
      onOpen(name, attrs)
      if (selfClose) {
        onClose(name)
      } else {
        stack.push(detach(name))
      }
    }
  }

  return {
    pushBytes(chunk) {
      if (chunk.length === 0) return
      let bytes = chunk
      if (!decoder) {
        if (firstByte === -1 && chunk.length === 1) {
          firstByte = chunk[0]
          return
        }
        if (firstByte !== -1) {
          bytes = new Uint8Array(1 + chunk.length)
          bytes[0] = firstByte
          bytes.set(chunk, 1)
          firstByte = -1
        }
        decoder = new TextDecoder(encodingOf(bytes[0], bytes[1]), { fatal: true })
      }
      let text
      try {
        text = decoder.decode(bytes, { stream: true })
      } catch {
        throw invalid()
      }
      if (text.length > 0) consume(text, false)
    },
    end() {
      let text = ''
      try {
        if (!decoder) {
          if (firstByte !== -1) {
            decoder = new TextDecoder('utf-8', { fatal: true })
            text = decoder.decode(new Uint8Array([firstByte]))
          }
        } else {
          text = decoder.decode()
        }
      } catch {
        throw invalid()
      }
      if (text.length > 0 || carry.length > 0) consume(text, true)
      if (mode !== DATA || carry.length > 0 || stack.length > 0 || !rootSeen) throw invalid()
    },
  }
}

export async function parseXmlStream(chunks, handlers) {
  const parser = createXmlParser(handlers)
  for await (const chunk of chunks) parser.pushBytes(chunk)
  parser.end()
}
