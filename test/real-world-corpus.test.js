import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync, inflateSync } from 'node:zlib'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const CORPUS_DIR = path.join(ROOT, 'fixtures', 'real-world')
const FILES_DIR = path.join(CORPUS_DIR, 'files')
const MANIFEST_PATH = path.join(CORPUS_DIR, 'manifest.json')
const MAX_FILE_BYTES = 150 * 1024
const MAX_FOLDER_BYTES = Math.floor(2.5 * 1024 * 1024)

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))

const FORBIDDEN_PATTERNS = [
  { name: 'email', regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { name: 'mac_user_path', regex: /\/Users\//g },
  { name: 'linux_home_path', regex: /\/home\//g },
  { name: 'win_user_path', regex: /C:\\Users\\/gi },
  { name: 'corp_domain', regex: /corp\./gi },
  { name: 'confidential', regex: /confidential/gi },
]

function scanText(label, text, hits) {
  for (const { name, regex } of FORBIDDEN_PATTERNS) {
    regex.lastIndex = 0
    let match
    while ((match = regex.exec(text)) !== null) {
      const snippet = text.slice(Math.max(0, match.index - 20), Math.min(text.length, match.index + match[0].length + 20))
      hits.push(`${label} [${name}]: ${JSON.stringify(match[0])} in ${JSON.stringify(snippet)}`)
      if (hits.length >= 20) return
    }
  }
}

function unpackZipParts(buf) {
  // Parse ZIP End of Central Directory (best-effort; skips intentionally truncated/damaged entries safely).
  let eocd = -1
  const minPos = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return []
  const cdOffset = buf.readUInt32LE(eocd + 16)
  const cdCount = buf.readUInt16LE(eocd + 10)
  const parts = []
  let off = cdOffset
  for (let n = 0; n < cdCount && off + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break
    const method = buf.readUInt16LE(off + 10)
    const compSize = buf.readUInt32LE(off + 20)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const lfhOffset = buf.readUInt32LE(off + 42)
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8')
    off += 46 + nameLen + extraLen + commentLen
    if (lfhOffset + 30 > buf.length || buf.readUInt32LE(lfhOffset) !== 0x04034b50) continue
    const lfhNameLen = buf.readUInt16LE(lfhOffset + 26)
    const lfhExtraLen = buf.readUInt16LE(lfhOffset + 28)
    const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen
    const raw = buf.subarray(dataStart, dataStart + compSize)
    try {
      const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null
      if (data) parts.push({ name, data })
    } catch {
      // Intentionally damaged ZIP parts (e.g. RW-07) still get raw-scanned below.
      parts.push({ name, data: raw })
    }
  }
  return parts
}

function decompressPdfStreams(buf) {
  const streams = []
  const latin = buf.toString('latin1')
  const re = /stream\r?\n([\s\S]*?)\r?\n?endstream/g
  let m
  let idx = 0
  while ((m = re.exec(latin)) !== null) {
    const start = m.index + (latin[m.index + 6] === '\r' ? 8 : 7)
    const raw = buf.subarray(start, start + m[1].length)
    let decoded = null
    try {
      decoded = inflateSync(raw)
    } catch {
      try {
        decoded = inflateRawSync(raw)
      } catch {
        decoded = raw
      }
    }
    streams.push({ idx: idx++, data: decoded })
  }
  return streams
}

function scanBufferDeep(label, buf, hits, depth = 0) {
  if (depth > 4 || hits.length >= 20) return
  scanText(`${label}[utf8]`, buf.toString('utf8'), hits)
  scanText(`${label}[latin1]`, buf.toString('latin1'), hits)
  if (buf.length >= 4) {
    scanText(`${label}[utf16le]`, buf.toString('utf16le'), hits)
  }
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
    for (const part of unpackZipParts(buf)) {
      scanText(`${label}!name`, part.name, hits)
      scanBufferDeep(`${label}!${part.name}`, part.data, hits, depth + 1)
    }
  }
  if (buf.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
    for (const st of decompressPdfStreams(buf)) {
      scanText(`${label}[pdf-stream-${st.idx}:utf8]`, st.data.toString('utf8'), hits)
      scanText(`${label}[pdf-stream-${st.idx}:latin1]`, st.data.toString('latin1'), hits)
    }
  }
}

test('Real-world corpus manifest has exactly 30 entries (RW-01..RW-30) with required metadata', () => {
  assert.equal(manifest.entryCount, 30)
  assert.equal(manifest.entries.length, 30)
  const expectedIds = Array.from({ length: 30 }, (_, i) => `RW-${String(i + 1).padStart(2, '0')}`)
  assert.deepEqual(manifest.entries.map((e) => e.id), expectedIds)

  const categories = new Set()
  for (const entry of manifest.entries) {
    for (const field of ['id', 'title', 'category', 'source', 'license', 'program', 'programVersion', 'embeddedFonts', 'whatItTests']) {
      assert.equal(typeof entry[field], 'string', `${entry.id} missing string field ${field}`)
      assert.ok(entry[field].trim().length > 0, `${entry.id} empty field ${field}`)
    }
    assert.ok(Array.isArray(entry.files) && entry.files.length >= 1, `${entry.id} must list at least one file`)
    assert.ok(entry.expectedBehavior && typeof entry.expectedBehavior === 'object', `${entry.id} missing expectedBehavior`)
    categories.add(entry.category)
  }
  assert.deepEqual([...categories].sort(), ['docx', 'exports-archives', 'pdf', 'scans', 'xlsx-ods'])
})

test('Every listed corpus file exists, matches sha256/bytes, obeys size limits, and has no stray files', () => {
  const listedNames = new Set()
  let totalCorpusFileBytes = 0

  for (const entry of manifest.entries) {
    const filePaths = entry.files.map((f) => f.path)
    assert.deepEqual(Object.keys(entry.sha256).sort(), [...filePaths].sort(), `${entry.id} sha256 map mismatch`)
    assert.deepEqual(Object.keys(entry.bytes).sort(), [...filePaths].sort(), `${entry.id} bytes map mismatch`)

    for (const f of entry.files) {
      assert.ok(f.path.startsWith('files/'), `${entry.id} invalid relative path ${f.path}`)
      const base = f.path.slice('files/'.length)
      assert.ok(!base.includes('/') && !base.includes('..'), `${entry.id} nested or escaping path ${f.path}`)
      assert.ok(!listedNames.has(base), `Duplicate file listed across entries: ${base}`)
      listedNames.add(base)

      const full = path.join(CORPUS_DIR, f.path)
      assert.ok(existsSync(full), `${entry.id} missing file ${f.path}`)
      const data = readFileSync(full)
      const digest = createHash('sha256').update(data).digest('hex')
      assert.equal(data.length, f.bytes, `${entry.id} ${f.path} bytes mismatch`)
      assert.equal(data.length, entry.bytes[f.path], `${entry.id} ${f.path} bytes map mismatch`)
      assert.equal(digest, f.sha256, `${entry.id} ${f.path} sha256 mismatch`)
      assert.equal(digest, entry.sha256[f.path], `${entry.id} ${f.path} sha256 map mismatch`)
      assert.ok(data.length <= MAX_FILE_BYTES, `${entry.id} ${f.path} exceeds 150 KB (${data.length} B)`)
      totalCorpusFileBytes += data.length
    }
  }

  const diskNames = new Set(readdirSync(FILES_DIR).filter((n) => statSync(path.join(FILES_DIR, n)).isFile()))
  assert.deepEqual([...diskNames].sort(), [...listedNames].sort(), 'files/ directory does not match manifest.json')

  // Total fixtures/real-world/ folder size stays under 2.5 MB.
  const folderBytes = (dir) => {
    let sum = 0
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name)
      const st = statSync(p)
      sum += st.isDirectory() ? folderBytes(p) : st.size
    }
    return sum
  }
  const totalFolderBytes = folderBytes(CORPUS_DIR)
  assert.ok(totalCorpusFileBytes > 0 && totalFolderBytes <= MAX_FOLDER_BYTES, `fixtures/real-world/ too large (${totalFolderBytes} B)`)

  // Corpus stays outside package.json "files" and third-party notices cover all public files.
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.ok(!pkg.files.some((entry) => entry.includes('real-world')), 'fixtures/real-world/ must not be in package.json files')
  const notices = readFileSync(path.join(CORPUS_DIR, 'THIRD_PARTY_LICENSES.md'), 'utf8')
  for (const entry of manifest.entries) {
    if (entry.license.includes('Apache-2.0')) {
      for (const f of entry.files) {
        if (entry.license === 'Apache-2.0' || f.role === 'adobeForm') {
          assert.ok(notices.includes(f.path), `THIRD_PARTY_LICENSES.md must mention ${f.path}`)
        }
      }
    }
  }
})

test('Strict hygiene scan: zero private emails, local paths, or internal markers across raw bytes, ZIP parts, PDF streams, and metadata', () => {
  const hits = []
  for (const name of readdirSync(FILES_DIR).sort()) {
    const full = path.join(FILES_DIR, name)
    if (!statSync(full).isFile()) continue
    scanBufferDeep(`files/${name}`, readFileSync(full), hits)
  }
  for (const docName of ['manifest.json', 'README.md', 'THIRD_PARTY_LICENSES.md']) {
    scanText(docName, readFileSync(path.join(CORPUS_DIR, docName), 'utf8'), hits)
  }
  assert.deepEqual(hits, [], `Hygiene violations found:\n${hits.join('\n')}`)
})
