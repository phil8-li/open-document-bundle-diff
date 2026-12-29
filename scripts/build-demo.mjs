// Packs demo/app.js and the browser-safe core into one classic script, so demo/index.html also
// works when opened directly from disk, where browsers block module imports.
//   node scripts/build-demo.mjs            write demo/app.bundle.js
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

// The core must stay portable on its own. Only the document readers and bundle
// engine may use these browser substitutes; never shim files or child processes.
const aliases = new Map([
  ['node:buffer', 'demo/shims/buffer.js'],
  ['node:zlib', 'demo/shims/zlib.js'],
  ['node:crypto', 'demo/shims/crypto.js'],
  ['src/adapters/inflate.js', 'demo/shims/inflate.js'],
])

const toBindings = (names) => names.trim().replace(/,$/, '').replace(/\s+as\s+/g, ': ').replace(/\s+/g, ' ')
const splitExports = (names) => names.split(',').map((n) => n.trim()).filter(Boolean).map((n) => n.split(/\s+as\s+/))

// Strip non-license comments and redundant whitespace while keeping line breaks
// where automatic semicolon insertion needs them. Only used for the demo bundle;
// `buildBundle('browser.js')` stays uncompacted.
export function compact(code) {
  const out = []
  const n = code.length
  let i = 0
  let prev = ''
  const regexAllowed = () =>
    prev === '' || '([{:;,=!?&|+-*%^~<>'.includes(prev) ||
    /^(?:return|case|throw|yield|await|typeof|void|delete|in|of|new|else|do)$/.test(prev)
  const braceStack = []
  const readTemplateChunk = () => {
    const start = i
    while (i < n) {
      if (code[i] === '\\') { i += 2; continue }
      if (code[i] === '`') { i += 1; out.push(code.slice(start, i)); prev = '`'; return }
      if (code[i] === '$' && code[i + 1] === '{') {
        i += 2; out.push(code.slice(start, i)); prev = '{'; braceStack.push(true); return
      }
      i += 1
    }
    out.push(code.slice(start, i))
  }
  while (i < n) {
    const ch = code[i]
    if (ch === "'" || ch === '"') {
      let j = i + 1
      while (j < n && code[j] !== ch) { if (code[j] === '\\') j += 1; j += 1 }
      j = Math.min(n, j + 1)
      out.push(code.slice(i, j))
      prev = ch
      i = j
      continue
    }
    if (ch === '`') { out.push('`'); i += 1; readTemplateChunk(); continue }
    if (ch === '}' && braceStack.length && braceStack.at(-1) === true) {
      braceStack.pop(); out.push('}'); i += 1; readTemplateChunk(); continue
    }
    if (ch === '{') { braceStack.push(false); out.push('{'); prev = '{'; i += 1; continue }
    if (ch === '}') { if (braceStack.length) braceStack.pop(); out.push('}'); prev = '}'; i += 1; continue }
    if (ch === '/') {
      if (code[i + 1] === '/') {
        const nl = code.indexOf('\n', i + 2)
        const c = nl < 0 ? code.slice(i) : code.slice(i, nl)
        if (/copyright|license/i.test(c)) out.push(c)
        i = nl < 0 ? n : nl
        continue
      }
      if (code[i + 1] === '*') {
        const end = code.indexOf('*/', i + 2)
        const c = end < 0 ? code.slice(i) : code.slice(i, end + 2)
        if (/copyright|license/i.test(c)) out.push(c)
        else if (c.includes('\n')) out.push('\n')
        else if (out.length && /[\w$]/.test(out.at(-1).at(-1))) out.push(' ')
        i = end < 0 ? n : end + 2
        continue
      }
      if (regexAllowed()) {
        let j = i + 1
        let inClass = false
        while (j < n) {
          if (code[j] === '\\') { j += 2; continue }
          if (code[j] === '[') inClass = true
          else if (code[j] === ']') inClass = false
          else if (code[j] === '/' && !inClass) { j += 1; break }
          j += 1
        }
        while (j < n && /[a-z]/i.test(code[j])) j += 1
        out.push(code.slice(i, j))
        prev = ')'
        i = j
        continue
      }
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      let hasNl = false
      while (i < n && (code[i] === ' ' || code[i] === '\t' || code[i] === '\r' || code[i] === '\n')) {
        if (code[i] === '\n') hasNl = true
        i += 1
      }
      const next = code[i] ?? ''
      const last = out.length ? out.at(-1).at(-1) : ''
      if (hasNl) {
        const afterLineComment = out.length && out.at(-1).startsWith('//')
        if (afterLineComment || (last && !'\n{;,([:=?&|'.includes(last) && !')]})'.includes(next))) out.push('\n')
      } else {
        const need =
          (/[\w$]/.test(last) && /[\w$]/.test(next)) ||
          (/\d/.test(last) && next === '.') ||
          (last === '+' && next === '+') || (last === '-' && next === '-') ||
          (last === '/' && (next === '/' || next === '*'))
        if (need) out.push(' ')
      }
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1
      while (j < n && /[\w$]/.test(code[j])) j += 1
      const w = code.slice(i, j)
      out.push(w)
      prev = w
      i = j
      continue
    }
    out.push(ch)
    prev = ch
    i += 1
  }
  return out.join('') + '\n'
}

/** Handles only the import and export forms this repository uses, and fails on any other. */
export function buildBundle(entry = 'demo/app.js') {
  const modules = new Map()

  function add(file) {
    if (modules.has(file)) return
    modules.set(file, null)
    const exported = []
    const reader = /^src\/(?:adapters(?:\.js$|\/)|bundle\/)/.test(file)
    const resolve = (specifier) => {
      const local = specifier.startsWith('.')
      const name = local ? path.posix.join(path.posix.dirname(file), specifier) : specifier
      const alias = reader && aliases.get(name)
      if (!local && !alias) throw new Error(`${file} imports ${specifier}, which browsers cannot load`)
      const target = alias || name
      add(target)
      return JSON.stringify(target)
    }
    const source = readFileSync(path.join(root, file), 'utf8')
    let bytes = ''
    if (reader && /\bBuffer\b/.test(source) && !/^import \{[^}]*\bBuffer\b[^}]*\} from 'node:buffer'/m.test(source)) {
      add('demo/shims/buffer.js')
      bytes = 'const { Buffer } = load("demo/shims/buffer.js")\n'
    }
    const code = (bytes + source)
      .replace(/^import \* as (\w+) from '([^']+)'$/gm, (_, name, from) => `const ${name} = load(${resolve(from)})`)
      .replace(/^import \{([^}]*)\} from '([^']+)'$/gm, (_, names, from) => `const { ${toBindings(names)} } = load(${resolve(from)})`)
      .replace(/^export \{([^}]*)\} from '([^']+)'$/gm, (_, names, from) => `{ const m = load(${resolve(from)}); ${splitExports(names).map(([local, pub = local]) => `exports.${pub} = m.${local}`).join('; ')} }`)
      .replace(/^export \* from '([^']+)'$/gm, (_, from) => `Object.assign(exports, load(${resolve(from)}))`)
      .replace(/^export \{([^}]*)\}$/gm, (_, names) => {
        exported.push(...splitExports(names).map(([local, pub = local]) => (pub === local ? local : `${pub}: ${local}`)))
        return ''
      })
      .replace(/^export ((?:async )?(?:function\*?|class|const) )(\w+)/gm, (_, keyword, name) => {
        exported.push(name)
        return keyword + name
      })
    if (/^(?:import|export)\b/m.test(code)) throw new Error(`${file} uses an import or export form the bundler does not handle`)
    const body = entry === 'browser.js' ? code : compact(code)
    modules.set(file, `${body}${exported.length > 0 ? `Object.assign(exports, { ${exported.join(', ')} })\n` : ''}`)
  }

  add(entry)
  const body = [...modules].map(([file, code]) => `${JSON.stringify(file)}: (exports, load) => {\n${code}},`).join('\n')
  return `// Generated by scripts/build-demo.mjs. Edit demo/app.js, then run npm run build:demo.
;(() => {
'use strict'
const cache = {}
const load = (name) => {
  if (!cache[name]) modules[name]((cache[name] = {}), load)
  return cache[name]
}
const modules = {
${body}
}
load(${JSON.stringify(entry)})
})()
`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const code = buildBundle()
  writeFileSync(path.join(root, 'demo/app.bundle.js'), code)
  console.log(`demo/app.bundle.js: ${code.length} characters`)
}
