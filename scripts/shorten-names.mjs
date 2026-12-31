// Gives the variables of one module short names, for the demo bundle only. A variable gets the same new name everywhere
// in the module, and that name stands nowhere else in it, so scopes and shadowing stay as they are. Property names, strings
// and everything that is not surely a variable declared here keep their text.

const KEYWORDS = new Set(('break case catch class const continue debugger default delete do else export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static async await get set of enum implements interface package private protected public eval arguments undefined NaN Infinity').split(' '))
const GLOBALS = new Set([...Object.getOwnPropertyNames(globalThis), 'document', 'window', 'location', 'history', 'navigator', 'localStorage', 'matchMedia', 'requestAnimationFrame', 'getComputedStyle', 'exports', 'load'])
const BEFORE_REGEX = /^(?:return|case|throw|yield|await|typeof|void|delete|in|of|new|else|do)$/
const BEFORE_BLOCK = /^(?:else|do|try|finally|catch|static)$/
const DECLARES = /^(?:const|let|var)$/
const TOKEN = /(\s+|\/\/[^\n]*|\/\*[^]*?\*\/)|([A-Za-z_$][\w$]*)|((?:\d|\.\d)(?:[eE][+-]\d|[\w.])*)|('(?:\\[^]|[^'\\])*'|"(?:\\[^]|[^"\\])*")|(=>|\.\.\.|\?\.(?!\d)|\+\+|--|[=!]==?|<=|>=|\*\*|&&=?|\|\|=?|\?\?=?|[^])/y
const REGEX = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/y
const CHUNK = /(?:\\[^]|\$(?!\{)|[^\\`$])*(?:`|\$\{)/y

/** The parts of a script. `space` and `text` keep their place but have no meaning here. */
function tokenize(code) {
  const tokens = []
  // For each open brace, whether it is one of a template.
  const braces = []
  let last = null
  let at = 0
  const chunk = () => {
    CHUNK.lastIndex = at
    const [text] = CHUNK.exec(code) ?? (() => { throw new Error('unclosed template') })()
    at = CHUNK.lastIndex
    tokens.push({ type: 'text', text })
    if (text.endsWith('`')) last = { type: 'value', text: '`' }
    else {
      braces.push(true)
      last = { type: 'mark', text: '${' }
      tokens.push({ ...last, text: '', open: '${' })
    }
  }
  while (at < code.length) {
    if (code[at] === '/' && code[at + 1] !== '/' && code[at + 1] !== '*' && (!last || (last.type === 'mark' ? !/^(?:[)\]}]|\+\+|--)$/.test(last.text) : last.type === 'name' && BEFORE_REGEX.test(last.text)))) {
      REGEX.lastIndex = at
      const text = REGEX.exec(code)?.[0]
      if (!text) throw new Error('unclosed regular expression')
      at = REGEX.lastIndex
      last = { type: 'value', text }
      tokens.push(last)
      continue
    }
    TOKEN.lastIndex = at
    const [text, space, name, number, string] = TOKEN.exec(code)
    at = TOKEN.lastIndex
    if (space) tokens.push({ type: 'space', text })
    else if (text === '`') {
      tokens.push({ type: 'text', text })
      chunk()
    } else if (text === '}' && braces.pop()) {
      tokens.push({ type: 'mark', text, close: true })
      chunk()
    } else {
      if (text === '{') braces.push(false)
      last = { type: name ? 'name' : number || string ? 'value' : 'mark', text }
      tokens.push(last)
    }
  }
  return tokens
}

/** Marks each name as `use` of a variable, `short` for a property and a variable in one, or neither. Collects what is declared. */
function classify(tokens) {
  const real = tokens.filter((token) => token.type !== 'space' && token.type !== 'text')
  const declared = new Set()
  const kept = new Set()
  const top = { kind: 'block', binds: false, declares: false, choices: 0 }
  const frames = [top]
  let inClass = false
  const textAt = (n) => real[n]?.text ?? ''
  // The bracket that closes each one, so that `(a, b) =>` is known from its start.
  const closing = new Map()
  const waiting = []
  real.forEach(({ text, type, open }, n) => {
    if (type !== 'mark') return
    if (open || '([{'.includes(text)) waiting.push(n)
    else if (')]}'.includes(text)) closing.set(waiting.pop(), n)
  })
  const isKey = (n, frame) => {
    const before = textAt(n - 1)
    if (before === '{' || before === ',') return true
    return frame.kind === 'object' && ['get', 'set', 'async', '*'].includes(before) && ['{', ',', 'async'].includes(textAt(n - 2)) && textAt(n + 1) === '('
  }
  const isPlace = (n, frame) => ['(', '[', '{', ',', '...'].includes(textAt(n - 1)) || (frame.kind === 'object' && textAt(n - 1) === ':')
  const braceKind = (n, frame) => {
    const { text = ';', type } = real[n - 1] ?? {}
    if (inClass) return 'class'
    if (type === 'name') return BEFORE_BLOCK.test(text) ? 'block' : 'object'
    if (text === ':') return frame.kind !== 'block' || frame.wasChoice ? 'object' : 'block'
    return [';', '{', '}', ')', '=>'].includes(text) && !real[n - 1]?.open ? 'block' : 'object'
  }
  const parameters = (n, frame) => {
    if (textAt(closing.get(n) + 1) === '=>') return true
    const before = textAt(n - 1)
    if (before === 'function' || before === 'catch' || textAt(n - 2) === 'function' || (textAt(n - 2) === '*' && textAt(n - 3) === 'function')) return true
    return (frame.kind === 'class' || frame.kind === 'object') && textAt(closing.get(n) + 1) === '{'
  }
  real.forEach((token, n) => {
    const frame = frames.at(-1)
    const { text, type } = token
    if (type === 'mark') {
      if (token.open) frames.push({ kind: 'group', binds: false, declares: false, choices: 0 })
      else if (text === '(' || text === '[' || text === '{') {
        const declares = DECLARES.test(textAt(n - 1))
        const binds = declares || (text === '(' ? parameters(n, frame) : frame.binds && isPlace(n, frame))
        const kind = text === '{' ? braceKind(n, frame) : 'group'
        if (kind === 'class') inClass = false
        if (declares) frame.declares = true
        frames.push({ kind, binds: binds && kind !== 'block', declares: false, choices: 0 })
      } else if (text === ')' || text === ']' || text === '}') frames.pop()
      else if (text === '?') frame.choices += 1
      else if (text === ':') {
        frame.wasChoice = frame.choices > 0
        if (frame.choices > 0) frame.choices -= 1
      } else if (text === ';') Object.assign(frame, { declares: false, choices: 0 })
      return
    }
    if (type !== 'name') return
    const [before, after] = [textAt(n - 1), textAt(n + 1)]
    if (before === '.' || before === '?.' || before === '#') return
    if (text === 'class') inClass = true
    if (KEYWORDS.has(text)) return
    // The names of methods and fields. A value beside a field could be a variable, so its name stays too.
    if (frame.kind === 'class') {
      kept.add(text)
      return
    }
    if (frame.kind === 'object' && isKey(n, frame)) {
      if (after === ':' || after === '(') return
      if (![',', '}', '='].includes(after)) throw new Error('unknown object form')
      token.short = true
    }
    token.use = true
    const starts = DECLARES.test(before) || before === 'function' || before === 'class' || (before === '*' && textAt(n - 2) === 'function')
    if (DECLARES.test(before)) frame.declares = true
    if (starts || after === '=>' || (frame.binds && isPlace(n, frame)) || (frame.declares && before === ',')) declared.add(text)
  })
  return { declared, kept }
}

const FIRST = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ$_'
const NEXT = `${FIRST}0123456789`
function* shortNames(taken) {
  for (const a of FIRST) if (!taken.has(a)) yield a
  for (const a of FIRST) for (const b of NEXT) if (!taken.has(a + b)) yield a + b
}

export function shortenNames(code) {
  const tokens = tokenize(code)
  const { declared, kept } = classify(tokens)
  const uses = new Map()
  const taken = new Set([...KEYWORDS, ...GLOBALS])
  for (const { type, text, use, short } of tokens) {
    if (type !== 'name') continue
    taken.add(text)
    if (!use || !declared.has(text) || kept.has(text) || GLOBALS.has(text)) continue
    const known = uses.get(text) ?? { count: 0, shorts: 0 }
    uses.set(text, { count: known.count + 1, shorts: known.shorts + (short ? 1 : 0) })
  }
  const names = new Map()
  const free = shortNames(taken)
  let next = free.next().value
  for (const [name, { count, shorts }] of [...uses].sort(([a, x], [b, y]) => y.count * b.length - x.count * a.length || (a < b ? -1 : 1))) {
    if (!next) break
    // `{ name }` becomes `{ name: x }`, which is longer.
    if ((count - shorts) * (name.length - next.length) <= shorts * (next.length + 1)) continue
    names.set(name, next)
    next = free.next().value
  }
  return tokens.map(({ text, use, short }) => {
    const name = use && names.get(text)
    return !name ? text : short ? `${text}:${name}` : name
  }).join('')
}
