import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { compare, comparePdfPages } from '../index.js'
import { compareXlsxCells, extractDocument, extractPdf } from '../src/adapters.js'
import { compareBundles, openZipBundle } from '../src/bundle.js'
import { buildAllArtifacts, checkArtifacts, tinyPdf } from '../fixtures/reorg/generate.mjs'
import {
  buildOraclePredictions as predictReorg, loadExpected, scoreReorg, verifyFrozenReorg,
} from '../fixtures/reorg/evaluate.mjs'
import {
  buildAcceptanceCorpus, buildOraclePredictions, loadFrozenAcceptance, scoreAcceptancePredictions,
  verifyRegeneratedAcceptance,
} from './acceptance-bundle-oracle.js'
import { fingerprint } from './container-fingerprint.js'
import { buildDocxBuffer, buildXlsxBuffer, buildXrefPdf, docxFiles, makePdf, makeRawZip, sha256, wPara } from './oracle-helpers.js'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

test('both regeneration commands work with a different compressor in a fresh process', () => {
  const run = (...args) => execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' })
  const preload = ['--import', './test/other-deflate.js']
  const probe = ['--input-type=module', '-e', `
    import { deflateRawSync, deflateSync } from 'node:zlib'
    const data = 'Reading notes for the winter garden. '.repeat(200)
    for (const compress of [deflateRawSync, deflateSync]) console.log(compress(data).toString('hex'))
  `]
  const normal = run(...probe).trim().split('\n')
  const alternate = run(...preload, ...probe).trim().split('\n')
  assert.notEqual(alternate[0], normal[0], 'deflateRawSync did not change')
  assert.notEqual(alternate[1], normal[1], 'deflateSync did not change')
  assert.equal(JSON.parse(run(...preload, 'test/acceptance-bundle-oracle.js', '--verify')).verified, true)
  assert.match(run(...preload, 'fixtures/reorg/generate.mjs', '--check'), /Verified 150 files/)
})

const prose = 'Follow the trail along the river to the old quarry. Cross the bridge and continue uphill into the pines. Look for the lighthouse on the far headland.'
const docx = (text, deflateLevel, rsid) => makeRawZip(
  Object.entries(docxFiles(wPara(text, { rsid }))).map(([name, data]) => ({ name, data })), { deflateLevel },
)
const xlsx = (v, deflateLevel) => buildXlsxBuffer([{ id: 1, name: 'Log', rows: [[{ t: 'n', v }]] }], [], { deflateLevel })
const pdf = (text, level) => buildXrefPdf([{ text }, { text: 'End of the walking route.' }], { level })
const options = (version) => ({ scope: 'oracle', bundle: 'resave', version })

// One hand-authored expectation for the whole report, not just the presence of a match.
async function checkBundle(name, before, after, status, newName = name) {
  const zip = (name, data) => openZipBundle(makeRawZip([{ name, data }]))
  const report = await compareBundles(zip(name, before), zip(newName, after))
  assert.deepEqual(report.added, [])
  assert.deepEqual(report.removed, [])
  assert.deepEqual(report.unread, [])
  assert.equal(report.unchangedCount, status === 'unchanged' ? 1 : 0)
  assert.deepEqual(report.changed.map((c) => [c.beforePath, c.afterPath]), status === 'changed' ? [[name, name]] : [])
  assert.deepEqual(report.renamed.map((r) => [r.beforePath, r.afterPath, r.moved, r.contentChanged]),
    status === 'renamed' ? [[name, newName, true, false]] : [])
}

for (const [format, save] of [
  ['docx', (level) => docx(prose, level)],
  ['xlsx', (level) => xlsx(12, level)],
  ['pdf', (level) => pdf(prose, level)],
]) {
  test(`${format}: levels 0, 1, 6 and 9 preserve the fingerprint and report no content changes`, async () => {
    const before = save(0)
    const original = fingerprint(before)
    assert.ok(original.deflated)
    for (const level of [1, 6, 9]) {
      const after = save(level)
      assert.ok(!before.equals(after))
      assert.deepEqual(fingerprint(after), original)
      if (format === 'pdf') {
        const b = extractPdf(before, options('1'))
        const a = extractPdf(after, options('2'))
        assert.ok(b.complete && a.complete)
        const diff = comparePdfPages(b.pageSet, a.pageSet)
        assert.deepEqual([diff.contentChanges, diff.layoutChanges], [[], []])
      } else {
        const diff = compare(extractDocument(before, options('1')), extractDocument(after, options('2')))
        assert.deepEqual(diff, { complete: true, changes: [] })
        if (format === 'xlsx') {
          const { sheets, rows, cells, changesOmitted } = await compareXlsxCells(before, after)
          assert.deepEqual([sheets, rows, cells, changesOmitted], [[], [], [], 0])
        }
      }
      await checkBundle(`route.${format}`, before, after, 'unchanged')
    }
  })
}

test('PDF fingerprints retain stream delimiters, wrong offsets and wrong lengths', () => {
  // makePdf has no xref table, so changing a delimiter does not invalidate any offsets.
  const simple = makePdf([{ text: prose }])
  const withXref = pdf(prose)
  for (const [bytes, pattern, replacement] of [
    [simple, /\nstream\n/, '\nstream\r\n'],
    [withXref, /startxref\n\d+/, 'startxref\n0'],
    [withXref, /\d{10} 00000 n/, '0000000000 00000 n'],
    [withXref, /\/Length \d+/, '/Length 1'],
    [simple, /\/Length /, '/Length 0'],
    [simple, /\/Length \d+/, '/Length ok'],
    [withXref, /startxref\n\d+/, 'startxref\nok'],
    [withXref, /startxref\n/, 'startxref\n0'],
    [withXref, /\d{10} 00000 n/, 'object 1 0 00000 n'],
  ]) {
    const edited = Buffer.from(bytes.toString('latin1').replace(pattern, replacement), 'latin1')
    assert.notEqual(fingerprint(edited).digest, fingerprint(bytes).digest)
  }
})

test('non-ASCII paths and empty documents can be unchanged or edited', async () => {
  for (const [name, original, edited] of [
    ['notes/résumé-日本語.txt', 'First draft.', 'Final draft.'],
    ['docs/café-笔记.docx', docx('First draft.'), docx('Final draft.')],
    ['empty.txt', '', 'First note.'],
    ['empty.docx', buildDocxBuffer(''), docx('First note.')],
  ]) {
    await checkBundle(name, original, original, 'unchanged')
    await checkBundle(name, original, edited, 'changed')
  }
})

test('same filenames do not hide content changes', async () => {
  await checkBundle('route.txt', 'Bridge closed.', 'Bridge open.', 'changed')
  await checkBundle('route.docx', docx('Bridge closed.'), docx('Bridge open.'), 'changed')
  await checkBundle('route.xlsx', xlsx(12), xlsx(13), 'changed')
  await checkBundle('route.pdf', pdf('Bridge closed.'), pdf('Bridge open.'), 'changed')
})

test('moving and renaming text or resaving a moved DOCX is not a content change', async () => {
  await checkBundle('drafts/walk.txt', prose, prose, 'renamed', 'guides/route.txt')
  await checkBundle('drafts/walk.docx', docx(prose, 0, 'ABC00123'), docx(prose, 9, 'ABC00124'),
    'renamed', 'guides/route.docx')
})

// Only for rebuilding the ordinary, all-DEFLATE Office samples (no extras or data descriptors).
function entries(zip) {
  const result = []
  let at = 0
  while (zip.readUInt32LE(at) === 0x04034b50) {
    const start = at + 30 + zip.readUInt16LE(at + 26)
    const end = start + zip.readUInt32LE(at + 18)
    result.push({ name: zip.toString('utf8', at + 30, start), data: inflateRawSync(zip.subarray(start, end)) })
    at = end
  }
  const versionMadeBy = zip.readUInt16LE(at + 4)
  return result.map((entry) => ({ ...entry, versionMadeBy }))
}

function editPart(zip, name, pattern, replacement) {
  const parts = entries(zip)
  assert.ok(makeRawZip(parts).equals(zip), 'round-trip before mutation')
  const part = parts.find((p) => p.name === name)
  assert.match(part.data.toString(), pattern)
  part.data = part.data.toString().replace(pattern, replacement)
  return makeRawZip(parts)
}

const editDocx = (zip) => editPart(zip, 'word/document.xml', /(<w:t [^>]*>)./, '$1#')

test('regeneration rejects changes to decoded data, ZIP structure, byte relations and answers', () => {
  const loaded = loadFrozenAcceptance()
  const corpus = buildAcceptanceCorpus()
  verifyRegeneratedAcceptance(loaded, corpus)
  const reject = (id, change, reason) => {
    const list = ['pairs', 'unreadCases', 'securityZips', 'bundleControls'].find((key) => corpus[key].some((r) => r.id === id))
    const rows = corpus[list].map((row) => row.id === id ? change(row) : row)
    assert.throws(() => verifyRegeneratedAcceptance(loaded, { ...corpus, [list]: rows }), reason, id)
  }
  // A generator change would also update the raw metadata. Only the fingerprint should catch it.
  const rejectFile = (id, change) => reject(id, (row) => {
    const edited = change(row)
    for (const side of ['before', 'after']) {
      const bytes = edited[`${side}Bytes`]
      edited[`${side}Sha256`] = sha256(bytes)
      if (`${side}ByteLength` in edited) edited[`${side}ByteLength`] = bytes.length
    }
    return edited
  }, /fingerprints.json/)
  const before = (edit) => (row) => ({ ...row, beforeBytes: edit(row.beforeBytes) })
  rejectFile('docx-01', before(editDocx))
  rejectFile('xlsx-05', before((z) => editPart(z, 'xl/worksheets/sheet1.xml', /<v>10<\/v>/, '<v>11</v>')))
  rejectFile('pdf-21', (row) => {
    const pages = row.meta.beforePageTexts.map((text) => ({ text }))
    assert.ok(buildXrefPdf(pages).equals(row.beforeBytes))
    pages[1].text += ' Revised.'
    return { ...row, beforeBytes: buildXrefPdf(pages) }
  })
  rejectFile('docx-01', before((z) => makeRawZip(entries(z).slice(0, -1))))
  rejectFile('docx-18', (row) => ({ ...row, afterBytes: makeRawZip(entries(row.afterBytes).reverse()) }))
  rejectFile('docx-01', before((z) => makeRawZip([...entries(z), entries(z)[0]])))
  rejectFile('docx-01', before((z) => makeRawZip(entries(z).map((e) => ({ ...e, method: 0 })))))

  const resaves = {
    'docx-20': (bytes) => makeRawZip(entries(bytes), { deflateLevel: 0 }),
    'unread-02': () => buildXrefPdf([{ text: 'Locked content placeholder.' }], { encrypt: true, level: 0 }),
    'unread-18': () => buildXrefPdf(['scan-eq-p1', 'scan-eq-p2'].map((imageSeed) => ({ imageOnly: true, imageSeed })), { level: 0 }),
    'unread-19': () => buildXrefPdf([{ text: 'Locked renamed content placeholder.' }], { encrypt: true, level: 0 }),
    'unread-20': () => buildXrefPdf([{ imageOnly: true, imageSeed: 'scan-renamed-unique' }], { level: 0 }),
  }
  for (const [id, resave] of Object.entries(resaves)) {
    rejectFile(id, (row) => {
      const afterBytes = resave(row.beforeBytes)
      assert.ok(row.beforeBytes.equals(row.afterBytes) && !afterBytes.equals(row.beforeBytes))
      assert.deepEqual(fingerprint(afterBytes), fingerprint(row.beforeBytes))
      return { ...row, afterBytes }
    })
  }
  for (const id of ['unread-13', 'unread-14', 'unread-15']) {
    rejectFile(id, (row) => ({ ...row, afterBytes: row.afterBytes.subarray(0, -1) }))
  }
  reject('unread-07', (row) => ({ ...row, expectUnreadSide: 'before' }), /expected.json/)
  reject('unread-07', (row) => ({ ...row, expectedReasons: ['scanned'] }), /expected.json/)
  for (const id of ['text-01', 'docx-01', 'unread-02', 'unread-09']) {
    reject(id, (row) => ({ ...row, afterSha256: '0'.repeat(64) }), /SHA-256 mismatch/)
  }
  reject('docx-01', (row) => ({ ...row, beforeSha256: row.afterSha256, afterSha256: row.beforeSha256 }), /SHA-256 mismatch/)
  reject('docx-01', (row) => ({ ...row, beforeByteLength: -5 }), /length mismatch/)
  reject('pdf-01', (row) => ({ ...row, afterByteLength: -1 }), /length mismatch/)
  reject('sec-06', (row) => ({ ...row, sha256: 'wrong' }), /SHA-256 mismatch/)
  reject('sec-06', (row) => ({ ...row, byteLength: null }), /length mismatch/)
  reject('ctrl-add-01', (row) => ({ ...row, bytes: Buffer.from('Changed') }), /SHA-256 mismatch/)
  reject('ctrl-add-01', (row) => ({ ...row, byteLength: -1 }), /length mismatch/)
  const altered = structuredClone(loaded)
  altered.expected.pairs.find((row) => row.id === 'text-01').beforeSha256 = '0'.repeat(64)
  assert.throws(() => verifyRegeneratedAcceptance(altered, corpus), /expected.json/)
  for (const list of ['pairs', 'bundleControls']) {
    const edited = { ...corpus, [list]: corpus[list].slice(1) }
    assert.throws(() => verifyRegeneratedAcceptance(loaded, edited), /regenerated acceptance/, list)
  }
})

test('security ZIP fingerprints preserve trailing bytes, symlink mode, encryption and bomb ratio', () => {
  const loaded = loadFrozenAcceptance()
  const corpus = buildAcceptanceCorpus()
  const reject = (id, edit) => {
    const securityZips = corpus.securityZips.map((row) => {
      if (row.id !== id) return row
      const zipBytes = edit(Buffer.from(row.zipBytes))
      return { ...row, zipBytes, sha256: sha256(zipBytes), byteLength: zipBytes.length }
    })
    assert.throws(() => verifyRegeneratedAcceptance(loaded, { ...corpus, securityZips }), /fingerprints.json/, id)
  }
  reject('sec-13', (z) => z.subarray(0, -'APPENDED-GARBAGE'.length))
  reject('sec-13', (z) => { z[z.length - 1] ^= 1; return z })
  reject('sec-14', (z) => {
    z.writeUInt32LE(0, z.lastIndexOf('PK\x01\x02', undefined, 'latin1') + 38)
    return z
  })
  reject('sec-15', (z) => {
    z.writeUInt16LE(0, z.lastIndexOf('PK\x03\x04', undefined, 'latin1') + 6)
    z.writeUInt16LE(0, z.lastIndexOf('PK\x01\x02', undefined, 'latin1') + 8)
    return z
  })
  reject('sec-06', () => makeRawZip([{ name: 'bomb.txt', data: Buffer.alloc(16 << 20), level: 1 }]))
})

const orchard = 'cases/01-exact-renames/after/orchard-pruning-guide.docx'
const draft = 'cases/01-exact-renames/before/orchard-draft.docx'
const csv = 'cases/01-exact-renames/after/harbor-point-june.csv'
const guide = 'cases/06-moved-edited-pdf-pages/before/field-guide.pdf'

test('reorganization checks reject file, mapping and equal-byte group changes', () => {
  const built = buildAllArtifacts()
  checkArtifacts(undefined, built)
  const files = built.files
  assert.equal(files.size, 150)
  assert.equal([...files.keys()].filter((name) => /\.(docx|pdf)$/.test(name)).length, 12)
  const reject = (edited, reason) => assert.throws(() => checkArtifacts(undefined, { ...built, ...edited }), reason)
  const withFiles = (files) => {
    const hashes = Object.fromEntries([...files.keys()].sort().map((name) => [name, sha256(files.get(name))]))
    const frozen = { ...built.frozen, files: hashes }
    return { files, frozen, frozenBuf: Buffer.from(`${JSON.stringify(frozen, null, 2)}\n`) }
  }
  const replace = (name, bytes) => reject(withFiles(new Map(files).set(name, bytes)), /content mismatch/)
  replace(orchard, editDocx(files.get(orchard)))
  const sets = JSON.parse(files.get('cases/06-moved-edited-pdf-pages/pdf-page-sets.json'))
  const pages = sets['field-guide.pdf'].before.pages.map((p) => p.text)
  assert.ok(tinyPdf(pages).equals(files.get(guide)))
  pages[0] += ' Revised.'
  replace(guide, tinyPdf(pages))
  const edited = Buffer.from(files.get(csv))
  edited[0] ^= 1
  replace(csv, edited)
  const answers = JSON.parse(built.expectedBuf)
  answers.cases[0].events[0].after = ['wrong.txt']
  reject({ expectedBuf: Buffer.from(`${JSON.stringify(answers, null, 2)}\n`) }, /expected.json mismatch/)
  const fewer = new Map(files)
  fewer.delete(csv)
  reject(withFiles(fewer), /case file list mismatch/)
  const resaved = makeRawZip(entries(files.get(orchard)), { deflateLevel: 0 })
  const one = new Map(files).set(orchard, resaved)
  reject(withFiles(one), /equal bytes mismatch/)
  const both = withFiles(one.set(draft, resaved))
  checkArtifacts(undefined, { ...built, ...both })
  reject({ frozen: { ...built.frozen, files: {} } }, /generated FROZEN.json mismatch/)
  reject({ frozen: both.frozen }, /generated FROZEN.json mismatch/)
  reject({ frozen: { ...built.frozen, 'expected.json': 'wrong' } }, /generated FROZEN.json mismatch/)
})

function fixtureCopy(t, name) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'oracle-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(path.join(ROOT, 'fixtures', name), dir, { recursive: true })
  return dir
}

function corrupt(dir, name, check) {
  const file = path.join(dir, name)
  const bytes = readFileSync(file)
  if (name === 'FROZEN.json') {
    const frozen = JSON.parse(bytes)
    frozen['expected.json'] = '0'.repeat(64)
    writeFileSync(file, JSON.stringify(frozen))
  } else writeFileSync(file, Buffer.concat([bytes, Buffer.from(' ')]))
  for (const verify of check) assert.throws(() => verify(dir), /SHA-256 mismatch/, name)
  writeFileSync(file, bytes)
}

test('committed bundle files are checked independently of regeneration', (t) => {
  const dir = fixtureCopy(t, 'bundle-eval')
  loadFrozenAcceptance(dir)
  for (const name of ['expected.json', 'fingerprints.json', 'FROZEN.json']) corrupt(dir, name, [loadFrozenAcceptance])
})

test('committed reorganization files must match their original raw hashes', (t) => {
  const dir = fixtureCopy(t, 'reorg')
  const checks = [verifyFrozenReorg, checkArtifacts]
  for (const verify of checks) verify(dir)
  for (const name of ['expected.json', csv, orchard, guide, 'FROZEN.json']) corrupt(dir, name, checks)
})

test('acceptance scoring keeps all denominators and rejects wrong or missing predictions', () => {
  const { expected } = loadFrozenAcceptance()
  const score = (pred) => scoreAcceptancePredictions(pred, expected)
  const baseline = score(buildOraclePredictions(expected))
  assert.ok(baseline.passed)
  const { tp, tn, fp, fn } = baseline.changeDetection
  assert.equal(tp + tn + fp + fn, 100)
  assert.equal(baseline.unreadClassification.tp, 20)
  assert.equal(baseline.securityZips.total, 16)
  assert.equal(baseline.matchedControls, 4)
  for (const mutate of [
    (p) => { p.unread[0].side = 'before' },
    (p) => { p.unread[0].reason = 'scanned' },
    (p) => { p.controls.pop() },
    (p) => { p.securityZips.pop() },
    (p) => { p.securityZips[0].code = 'INVALID_ARCHIVE' },
  ]) {
    const predictions = buildOraclePredictions(expected)
    mutate(predictions)
    assert.equal(score(predictions).passed, false)
  }
})

test('reorganization scoring keeps all 62 events and rejects incorrect mappings', () => {
  const expected = loadExpected()
  assert.equal(expected.cases.flatMap((c) => c.events).length, 62)
  const predictions = predictReorg(expected)
  assert.ok(scoreReorg(predictions, expected).passed)
  // Rotate three destinations: a single miss alone is within the benchmark tolerance.
  const [a, b, c] = predictions['01-exact-renames'].candidates
  ;[a.after, b.after, c.after] = [b.after, c.after, a.after]
  const score = scoreReorg(predictions, expected)
  assert.deepEqual([score.passed, score.fp, score.fn], [false, 3, 3])
})
