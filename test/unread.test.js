import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { compare, comparePdfPages } from '../index.js'
import { extractDocument, extractDocx, extractPdf, extractXlsx } from '../src/adapters.js'
import { docxFiles, makeZip, rels, xlsxFiles } from './document-fixtures.js'
import { countHashedBytes, countRegexExecs } from './perf-harness.js'

// Files where something was not read, or was read wrongly, and the manifest once said nothing about it.
// Each case is the smallest form of a finding from the independent review of BD-15.
const sha = (text) => createHash('sha256').update(text, 'latin1').digest('hex')
const v = (n) => ({ scope: 's', bundle: 'file', version: `${n}` })
let fontKeys = 'bytes'
const read = (body, n = 1) => extractPdf(Buffer.from(body, 'latin1'), { ...v(n), fontKeys })
/** Run a test with both kinds of page keys. */
const withBothKinds = (run) => () => {
  for (const kind of ['bytes', 'glyphs']) {
    fontKeys = kind
    try {
      run()
    } finally {
      fontKeys = 'bytes'
    }
  }
}
const kinds = (manifest) => manifest.unsupportedContent.map((u) => [u.kind, u.location])
const unread = (manifest) => manifest.unsupportedContent.filter((u) => u.coverage === 'none').map((u) => [u.kind, u.location])
const keys = (manifest) => manifest.pageSet.pages.map((page) => page.content)
const changes = (a, b) => {
  const diff = comparePdfPages(a.pageSet, b.pageSet)
  return [...diff.contentChanges, ...diff.layoutChanges].map((c) => [c.kind, c.beforeIndex, c.afterIndex])
}

const TRAILER = 'trailer << /Root 1 0 R >>\n'
const obj = (number, body) => `${number} 0 obj ${body} endobj\n`
const stream = (dict, data) => `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`
const flate = (text, dict = '') => stream(`${dict} /Filter /FlateDecode`, deflateSync(Buffer.from(text, 'latin1')).toString('latin1'))
/** `pages` holds what each page adds to its dictionary. Pages are objects 3, 4, ... */
const pdf = (pages, ...objects) => [
  '%PDF-1.5\n', obj(1, '<< /Type /Catalog /Pages 2 0 R >>'),
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i} 0 R`).join(' ')}] >>`),
  ...pages.map((page, i) => obj(3 + i, `<< /Type /Page /Parent 2 0 R ${page} >>`)), ...objects, TRAILER,
].join('')

test('BD-15 regression: objects that refer to each other hide neither damage nor an edit, on any page that reaches them', withBothKinds(() => {
  for (const key of ['Resources', 'Annots']) {
    // Page 1 enters the loop at object 10, page 2 at object 11. Only object 10 names the font.
    const loop = (font) => pdf([`/${key} 10 0 R`, `/${key} 11 0 R`], obj(10, '<< /A 11 0 R /Font << /F1 98 0 R >> >>'), obj(11, '<< /B 10 0 R >>'), font)
    const before = read(loop(obj(98, flate('good'))))
    assert.equal(before.complete, true)
    for (const [font, kind] of [[obj(98, stream('/Filter /FlateDecode', 'xxxx')), 'damagedStream'], ['', 'missingPart']]) {
      const after = read(loop(font), 2)
      assert.deepEqual([keys(after), after.outcome, unread(after)], [[null, null], 'unsupported', [[kind, 'page 1'], [kind, 'page 2']]])
      assert.deepEqual(changes(before, after), [['unknownAfter', 0, null], ['unknownAfter', 1, null]])
    }
    assert.deepEqual(changes(before, read(loop(obj(98, flate('edited'))), 2)), [['replaced', 0, 0], ['replaced', 1, 1]])
  }
}))

test('BD-15 regression: the key of a loop does not depend on object numbers, page order or the way in', withBothKinds(() => {
  // A ring of notes, where each one names the next and the one before it.
  const ring = (texts, first, enter) => pdf(enter.map((at) => `/Annots [${first + at} 0 R]`), ...texts.map((text, i) =>
    obj(first + i, `<< /Contents (${text}) /Next ${first + ((i + 1) % texts.length)} 0 R /Last ${first + ((i + texts.length - 1) % texts.length)} 0 R >>`)))
  const texts = ['a', 'b', 'c', 'c', 'c', 'd']
  const first = read(ring(texts, 10, [0, 1, 3]))
  assert.equal(new Set(keys(first)).size, 3)
  assert.deepEqual(keys(read(ring(texts, 60, [0, 1, 3]))), keys(first))
  assert.deepEqual(keys(read(ring(texts, 10, [3, 0, 1]))), [2, 0, 1].map((i) => keys(first)[i]))
  // The same notes in another order are another document.
  assert.ok(keys(read(ring(['a', 'c', 'b', 'c', 'c', 'd'], 10, [0, 1, 3]))).every((key) => !keys(first).includes(key)))
  // A long loop of equal notes, and one object that names itself.
  const long = (last) => read(ring([...Array(40).fill('x'), last], 10, [0, 20]))
  assert.deepEqual(keys(long('y')), keys(long('y')))
  assert.ok(keys(long('z')).every((key) => !keys(long('y')).includes(key)))
  // A loop that takes too many rounds is told apart by object numbers: too many changes, never too few.
  const oneWay = (last, first) => pdf([`/Annots [${first} 0 R]`], ...Array.from({ length: 45 }, (_, i) => obj(first + i, `<< /Contents (${i === 44 ? last : 'x'}) /Next ${first + ((i + 1) % 45)} 0 R >>`)))
  assert.deepEqual(keys(read(oneWay('y', 10))), keys(read(oneWay('y', 10))))
  assert.notDeepEqual(keys(read(oneWay('y', 10))), keys(read(oneWay('z', 10))))
  // Large values without references are read once, not once in every round.
  const heavy = pdf(['/Annots [10 0 R]'], ...Array.from({ length: 45 }, (_, i) => obj(10 + i, `<< ${i ? '' : '/First 1'} /Data [${'(x) '.repeat(500)}] /Next ${10 + ((i + 1) % 45)} 0 R >>`)))
  assert.ok(countHashedBytes(() => read(heavy)).hashedBytes < 4_000_000)
  const self = (text) => keys(read(pdf(['/Annots [10 0 R]'], obj(10, `<< /Contents (${text}) /Self 10 0 R >>`))))[0]
  assert.notEqual(self('x'), self('y'))
}))

test('BD-15 regression: a font or picture named like a link back is still read', () => {
  const page = (name, n, ...objects) => read(pdf([`/Resources << /Font << /${name} 9 0 R >> >>`], ...objects), n)
  for (const name of ['P', 'Parent', 'StructParent', 'F1']) {
    assert.deepEqual(changes(page(name, 1, obj(9, flate('good'))), page(name, 2, obj(9, flate('edited')))), [['replaced', 0, 0]], name)
    assert.deepEqual(unread(page(name, 1)), [['missingPart', 'page 1']], name)
  }
  // An annotation's link to its page or group says nothing new, and the page may be gone.
  const note = (links) => keys(read(pdf([`/Annots [<< /Subtype /Text /Contents (x) ${links} >>]`])))
  assert.deepEqual(note('/P 3 0 R /Parent 70 0 R /StructParent 4'), note(''))
})

test('BD-15 property: over 300 random object graphs, a page is unread exactly when it reaches damage, and edited when it reaches an edit', withBothKinds(() => {
  let seed = 1501
  const rand = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * n)
  }
  let loops = 0
  for (let trial = 0; trial < 300; trial += 1) {
    const size = 2 + rand(8)
    const links = Array.from({ length: size }, () => Array.from({ length: rand(4) }, () => rand(size)))
    const target = rand(size)
    const reach = (from, seen = new Set()) => {
      if (!seen.has(from)) links[seen.add(from), from].forEach((to) => reach(to, seen))
      return seen
    }
    const build = (leaf, first) => pdf(links.map((_, i) => `/Resources ${first + i} 0 R`), ...links.map((to, i) =>
      obj(first + i, `<< /Name (${i % 3}) /To [${to.map((n) => `${first + n} 0 R`).join(' ')}] ${i === target ? '/Leaf 500 0 R' : ''} >>`)), leaf)
    const before = read(build(obj(500, flate('one')), 100))
    const damaged = read(build(obj(500, stream('/Filter /FlateDecode', 'xxxx')), 100), 2)
    const edited = read(build(obj(500, flate('two')), 100), 2)
    const hit = links.map((_, i) => reach(i).has(target))
    loops += links.some((to, i) => to.some((n) => reach(n).has(i))) ? 1 : 0
    assert.deepEqual(keys(damaged).map((key) => key === null), hit, `trial ${trial}`)
    assert.deepEqual(keys(edited).map((key, i) => key !== keys(before)[i]), hit, `trial ${trial}`)
    assert.deepEqual(keys(read(build(obj(500, flate('one')), 200))), keys(before), `trial ${trial}`)
  }
  assert.ok(loops > 100, `${loops}`)
}))

test('BD-15 regression: a stream whose data is in another file is unread, whatever the bytes in this file say', () => {
  for (const file of ['(page-v1.dat)', '<< /Type /Filespec /F (page-v1.dat) >>', '50 0 R']) {
    const page = (target, dict) => pdf(['/Contents 9 0 R'], obj(9, flate('', `/F ${target} ${dict}`)), obj(50, `(page-${target.length}.dat)`))
    const [before, after] = [read(page(file, '')), read(page(file.replace('v1', 'v2'), ''), 2)]
    for (const manifest of [before, after]) {
      assert.deepEqual([manifest.complete, keys(manifest), unread(manifest)], [false, [null], [['externalStream', 'page 1']]], file)
      assert.ok(kinds(manifest).some(([kind]) => kind === 'externalLink'), file)
      assert.ok(!manifest.items.some((item) => item.id === 'pdf:pages'))
    }
    const { complete, unreadablePages } = comparePdfPages(before.pageSet, after.pageSet)
    assert.deepEqual([complete, unreadablePages], [false, { before: [0], after: [0] }])
  }
  // The same for a picture the page uses, and without any filter.
  const picture = read(pdf(['/Resources << /XObject << /X 9 0 R >> >>'], obj(9, stream('/F (scan.jpg)', ''))))
  assert.deepEqual([keys(picture), unread(picture)], [[null], [['externalStream', 'page 1']]])
})

test('BD-15 regression: one object number defined twice in a revision is damage, also inside an object stream', () => {
  const objects = (text, count, first) => obj(9, flate(text, `/Type /ObjStm /N ${count} /First ${first}`))
  const pages = '<< /Type /Pages /Count 1 /Kids [3 0 R] >>'
  const before = read(pdf(['', '']))
  for (const [name, body] of [
    ['redefined in a stream', pdf(['', ''], objects(`2 0 ${pages}`, 1, 4))],
    ['twice in one stream', pdf([''], objects('20 0 20 3 (a)(b)', 2, 10))],
    ['defined again after the stream', pdf([''], objects('20 0 (a)', 1, 5), obj(20, '(b)'))],
    // A changed count or offset would drop an object without a word.
    ['count too small', pdf(['/Annots [20 0 R]'], obj(20, '(old)'), TRAILER, objects('21 0 20 3 (a)(new)', 1, 10))],
    ['count below zero', pdf(['/Annots [20 0 R]'], obj(20, '(old)'), TRAILER, objects('20 0 (new)', -1, 5))],
  ]) {
    const after = read(body, 2)
    assert.deepEqual([after.complete, unread(after)], [false, [['damagedStructure', 'document']]], name)
    assert.ok(!changes(before, after).some(([kind]) => kind === 'removed'), name)
  }
  // A later revision may replace it.
  const update = read(pdf(['', ''], TRAILER, objects(`2 0 ${pages}`, 1, 4)), 2)
  assert.deepEqual([update.complete, changes(before, update)], [true, [['removed', 1, null]]])
})

test('BD-15 regression: comments never hide an object, and never make a good file look damaged', () => {
  const before = read(pdf(['/Contents 9 0 R'], obj(9, flate('Old terms'))))
  const next = flate('New terms')
  const update = (text) => read(pdf(['/Contents 9 0 R'], obj(9, flate('Old terms'))) + text + TRAILER, 2)
  for (const text of [`% trailer\n${obj(9, next)}`, `%%EOF\n% end of trailer\r${obj(9, next)}`, `9 0 obj % terms\n${next} % 100%\nendobj\n`, `9 0 obj ${next}${' '.repeat(40)}endobj\n`]) {
    const after = update(text)
    assert.deepEqual([after.complete, changes(before, after)], [true, [['replaced', 0, 0]]], text.slice(0, 30))
  }
  const plain = read(pdf(['/MediaBox [0 0 9 9]']).replaceAll(' endobj', ' % note (\nendobj').replace('1 0 obj <<', '1 0 obj << % open >>\n'))
  assert.deepEqual([plain.complete, keys(plain)], [true, keys(read(pdf(['/MediaBox [0 0 9 9]'])))])
  const spaced = read(pdf(['/Contents 9 0 R'], obj(9, next.replace('>>\nstream', '>> % data\nstream'))))
  assert.deepEqual([spaced.complete, keys(spaced)], [true, keys(read(pdf(['/Contents 9 0 R'], obj(9, next))))])
  // Another reader could take these as the new object. This one can't, so it says that the file is damaged.
  for (const text of [`trailer ${obj(9, next)}`, `% ${obj(9, next)}`, `9 % c\n0 obj ${next} endobj\n`, `9${' '.repeat(30)}0 obj ${next} endobj\n`, `9 0obj ${next} endobj\n`]) {
    assert.deepEqual(unread(update(text)), [['damagedStructure', 'document']], text.slice(0, 30))
  }
})

test('BD-15 regression: a page box, rotation or stream setting that is missing or malformed is unread, not an edit', () => {
  const box = obj(99, '[0 0 612 792]')
  const page = '/MediaBox 99 0 R /Rotate 98 0 R'
  const before = read(pdf([page], obj(98, '90'), box))
  assert.deepEqual(before.pageSet.pages.map((p) => [p.rotation, p.width, p.height]), [[90, 612, 792]])
  for (const [name, after, kind] of [
    ['both missing', pdf([page]), 'missingPart'],
    ['box missing', pdf([page], obj(98, '90')), 'missingPart'],
    ['rotation missing', pdf([page], box), 'missingPart'],
    ['crop box missing', pdf([`${page} /CropBox 97 0 R`], obj(98, '90'), box), 'missingPart'],
    ['corner missing', pdf(['/MediaBox [0 0 612 97 0 R] /Rotate 90']), 'missingPart'],
    ['unit missing', pdf([`${page} /UserUnit 97 0 R`], obj(98, '90'), box), 'missingPart'],
    ['three corners', pdf([page], obj(98, '90'), obj(99, '[0 0 612]')), 'damagedStructure'],
    ['a box that is a name', pdf([page], obj(98, '90'), obj(99, '/Box')), 'damagedStructure'],
    ['a rotation that is text', pdf([page], obj(98, '(90)'), box), 'damagedStructure'],
    ['a rotation of 45', pdf([page], obj(98, '45'), box), 'damagedStructure'],
    ['a unit that is text', pdf([`${page} /UserUnit (2)`], obj(98, '90'), box), 'damagedStructure'],
  ]) {
    const manifest = read(after, 2)
    assert.deepEqual([manifest.complete, unread(manifest), changes(before, manifest)], [false, [[kind, 'page 1']], [['unknownAfter', 0, null]]], name)
  }
  // Without the filter or its settings, the stored bytes would pass for new content.
  const contents = (dict, ...objects) => pdf(['/Contents 9 0 R'], obj(9, stream(dict, deflateSync(Buffer.from('BT ET')).toString('latin1'))), ...objects)
  assert.equal(read(contents('/Filter 97 0 R', obj(97, '/FlateDecode'))).complete, true)
  for (const dict of ['/Filter 97 0 R', '/Filter [97 0 R]', '/Filter /FlateDecode /DecodeParms 97 0 R', '/Filter [/FlateDecode] /DecodeParms [97 0 R]', '/Filter /FlateDecode /DecodeParms << /Predictor 97 0 R >>']) {
    const manifest = read(contents(dict))
    assert.deepEqual([keys(manifest), unread(manifest)], [[null], [['missingPart', 'page 1']]], dict)
  }
})

test('BD-15 regression: a filter that is not decoded still counts, with every other filter and setting of the page content', () => {
  const page = (dict, n = 1, ...objects) => read(pdf(['/Contents 9 0 R'], obj(9, stream(dict, '87cURD]i,"Ebo7')), ...objects), n)
  for (const [one, two] of [
    ['/Filter /LZWDecode /DecodeParms << /EarlyChange 0 >>', '/Filter /LZWDecode /DecodeParms << /EarlyChange 1 >>'],
    ['/Filter /LZWDecode', '/Filter /LZWDecode /DecodeParms << /EarlyChange 0 >>'],
    ['/Filter [/ASCII85Decode /FlateDecode]', '/Filter [/ASCII85Decode /ASCIIHexDecode]'],
    ['/Filter [/ASCII85Decode /FlateDecode]', '/Filter [/ASCII85Decode]'],
    ['/Filter [/ASCII85Decode /FlateDecode] /DecodeParms [null << /Predictor 12 >>]', '/Filter [/ASCII85Decode /FlateDecode] /DecodeParms [null << /Predictor 15 >>]'],
  ]) {
    const [before, after] = [page(one), page(two, 2)]
    assert.deepEqual([before.complete, after.complete, changes(before, after)], [true, true, [['replaced', 0, 0]]], two)
    assert.ok(compare(before, after).changes.some((change) => change.id === 'pdf:pages'), two)
    assert.deepEqual(kinds(after), [['streamFilter', 'page 1'], ['textNotExtracted', 'document']])
  }
  // The usual forms keep the key they had in 0.3.0. All other forms differ from them and from each other.
  const known = (data) => `sha256:${sha([sha(data), 'null', 'null'].join(' '))}`
  assert.deepEqual(['/Filter /LZWDecode', '/Filter [/ASCII85Decode /FlateDecode] /DecodeParms [null null]'].map((dict) => keys(page(dict))[0]), ['LZWDecode', 'ASCII85Decode'].map((name) => known(`${name} 87cURD]i,"Ebo7`)))
  const forms = ['/LZWDecode', '/ASCII85Decode', '[/ASCII85Decode /FlateDecode]', '[/ASCII85Decode /LZWDecode]', '[/FlateDecode /ASCII85Decode]', '[/ASCII85Decode /FlateDecode /FlateDecode]', '[/LZWDecode /FlateDecode]', '[/LZWDecode null]', '[/ASCII85Decode (FlateDecode)]']
  const data = deflateSync(Buffer.from('BT ET')).toString('latin1')
  assert.equal(new Set(forms.map((form) => keys(read(pdf(['/Contents 9 0 R'], obj(9, stream(`/Filter ${form}`, data)))))[0])).size, forms.length)
  // The same settings stored as another object are the same page, and an edit to that object is an edit.
  const stored = (value) => page('/Filter 20 0 R /DecodeParms 21 0 R', 2, obj(20, '/LZWDecode'), obj(21, `<< /EarlyChange ${value} >>`))
  assert.deepEqual(keys(stored(0)), keys(page('/Filter /LZWDecode /DecodeParms << /EarlyChange 0 >>')))
  assert.notDeepEqual(keys(stored(0)), keys(stored(1)))
  for (const dict of ['/Filter [/ASCII85Decode 99 0 R]', '/Filter /LZWDecode /DecodeParms 99 0 R', '/Filter [/ASCII85Decode /FlateDecode] /DecodeParms [null 99 0 R]', '/Filter [/ASCII85Decode /FlateDecode] /DecodeParms [null << /Predictor 99 0 R >>]']) {
    const manifest = page(dict)
    assert.deepEqual([manifest.complete, keys(manifest), unread(manifest)], [false, [null], [['missingPart', 'page 1']]], dict)
  }
})

// Stops where a reader stops that only looks for the word.
const CUT = 'BT (endstream endobj) Tj\n'
const TERMS = (price) => `${CUT}(Clause: pay $${price}) Tj ET`
/** A page whose content says how long it is in `length`, with the objects that hold the length. */
const terms = (price, length, objects = '', n = 1) => read(pdf(['/Contents 9 0 R'], `9 0 obj << ${length} >>\nstream\n${TERMS(price)}\nendstream\nendobj\n`, objects), n)

test('BD-15 regression: page content is never cut short without a word when its length is missing, wrong or stored elsewhere', withBothKinds(() => {
  const size = TERMS(100).length
  const wrong = [
    ['no length', '', ''], ['too long', `/Length ${size + 9}`, ''], ['too short', '/Length 5', ''], ['negative', '/Length -5', ''], ['a name', '/Length /Long', ''],
    ['a fraction', `/Length ${size}.5`, ''], ['beyond the file', '/Length 99999999', ''], ['a missing object', '/Length 20 0 R', ''], ['an object with text', '/Length 20 0 R', obj(20, `(${size})`)],
    ['an object that names itself', '/Length 20 0 R', obj(20, '20 0 R')],
    // The number says that the content ends at the first `endstream`. Then the second one belongs to nothing.
    ['the first of two ends', `/Length ${CUT.indexOf('endstream')}`, ''],
  ]
  const elsewhere = [
    ['after a comment', '/Length 20 0 R', `20 0 obj % length\n${size}\nendobj\n`], ['with a sign', '/Length 20 0 R', obj(20, `+${size}`)],
    ['in an object stream', '/Length 20 0 R', obj(21, flate(`20 0 ${size}`, '/Type /ObjStm /N 1 /First 5'))],
    ['replaced by a later revision', '/Length 20 0 R', `${obj(20, `${size}`)}${TRAILER}${obj(20, '1')}`],
  ]
  for (const [name, length, objects] of [...wrong, ...elsewhere]) {
    const [before, after] = [terms(100, length, objects), terms(999, length, objects, 2)]
    for (const manifest of [before, after]) assert.deepEqual([manifest.complete, keys(manifest), unread(manifest)], [false, [null], [['damagedStream', 'page 1'], ['damagedStructure', 'document']]], name)
    assert.deepEqual(comparePdfPages(before.pageSet, after.pageSet).unreadablePages, { before: [0], after: [0] }, name)
    assert.ok(!compare(before, after).changes.some((change) => change.kind === 'removed'), name)
  }
  // The same for a picture that the page uses, and for a filter that is not decoded.
  const picture = (dict) => read(pdf(['/Resources << /XObject << /X 9 0 R >> >>'], `9 0 obj << /Length 5 ${dict} >>\nstream\n${TERMS(100)}\nendstream\nendobj\n`))
  for (const dict of ['', '/Filter /DCTDecode']) assert.deepEqual([keys(picture(dict)), unread(picture(dict))[0]], [[null], ['damagedStream', 'page 1']], dict)
  // Inflated data has a checksum. The page can still be compared, but the file is reported.
  const packed = (length) => read(pdf(['/Contents 9 0 R'], obj(9, flate('BT ET').replace(/\/Length \d+/, length))))
  assert.deepEqual([keys(packed('/Length 5')), unread(packed('/Length 5'))], [keys(packed('/Length 13')), [['damagedStructure', 'document']]])
  assert.equal(packed('/Length 13').complete, true)
  for (const [length, objects] of [[`/Length ${size}`, ''], [`/Length ${size}.0`, ''], ['/Length 20 0 R', obj(20, `${size}`)]]) {
    const [before, after] = [terms(100, length, objects), terms(999, length, objects, 2)]
    assert.deepEqual([before.complete, after.complete, changes(before, after)], [true, true, [['replaced', 0, 0]]], length)
  }
}))

test('BD-15 regression: a length stored in an unusual place does not make a good file look damaged', () => {
  const content = (text, length, objects) => read(pdf(['/Contents 9 0 R'], `9 0 obj << /Length ${length} >>\nstream\n${text}endstream\nendobj\n`, objects))
  // The last line break is part of the content here, and the length says so.
  const direct = content('BT ET\n', 6, '')
  assert.equal(direct.complete, true)
  for (const objects of [obj(20, '6'), '20 0 obj % length\n6\nendobj\n', obj(20, '+6'), obj(20, '6.0'), obj(21, flate('20 0 6', '/Type /ObjStm /N 1 /First 5'))]) {
    const manifest = content('BT ET\n', '20 0 R', objects)
    assert.deepEqual([manifest.complete, keys(manifest)], [true, keys(direct)], objects)
  }
  // A program saves the content and its length again under the same numbers. Both revisions are sound.
  const save = (text) => `9 0 obj << /Length 20 0 R >>\nstream\n${text}\nendstream\nendobj\n${obj(20, `${text.length}`)}`
  const updated = read(pdf(['/Contents 9 0 R'], save('BT (Old) Tj ET')) + save('BT (Much newer) Tj ET') + TRAILER)
  assert.deepEqual([updated.complete, keys(updated)], [true, keys(read(pdf(['/Contents 9 0 R'], save('BT (Much newer) Tj ET'))))])
  // Many revisions do not make this slow: each stream is tried with a few lengths, not with all of them.
  const often = Array.from({ length: 1000 }, (_, i) => `${save('x'.repeat(i))}${TRAILER}`).join('')
  const { result, execCalls } = countRegexExecs(() => read(pdf(['/Contents 9 0 R'], often)))
  assert.deepEqual([result.complete, keys(result)], [true, keys(read(pdf(['/Contents 9 0 R'], save('x'.repeat(999)))))])
  assert.ok(execCalls < 40_000, `${execCalls}`)
})

test('BD-15 regression: an object stream whose numbers point outside its objects is damage', () => {
  const objects = (text, count, first) => read(pdf(['/Annots [20 0 R]'], obj(9, flate(text, `/Type /ObjStm /N ${count} /First ${first}`))))
  assert.equal(objects('20 0 (a)', 1, 5).complete, true)
  assert.equal(objects('20 1  (a)', 1, 5).complete, true)
  for (const [name, text, count, first] of [
    ['an offset back into the header', '20 -5', 1, 5], ['an offset past the end', '20 9 (a)', 1, 5], ['an offset at the end', '20 3 (a)', 1, 5],
    ['no offset', '20 x (a)', 1, 5], ['a number written as a power', '2e1 0 (a)', 1, 6], ['object zero', '0 0 (a)', 1, 4], ['a negative object', '-20 0 (a)', 1, 6],
    ['no count', '', 'null', 0], ['objects that start before the stream', '10 0 (a)', 0, -5], ['objects that start after its end', '', 0, 999],
  ]) {
    const manifest = objects(text, count, first)
    assert.equal(manifest.complete, false, name)
    assert.ok(unread(manifest).some(([kind]) => kind === 'damagedStructure'), name)
  }
})

test('BD-15 regression: a page size too large for a number is unread, and never breaks a comparison', () => {
  const big = `1${'0'.repeat(308)}`
  const huge = `1${'0'.repeat(400)}`
  const before = read(pdf(['/MediaBox [0 0 612 792]']))
  for (const page of [`/MediaBox [0 0 ${big} ${big}] /UserUnit 10`, `/MediaBox [-${big} 0 ${big} 100]`, `/MediaBox [0 0 100 ${huge}]`, `/UserUnit ${huge}`, `/MediaBox [0 0 9 9] /UserUnit ${huge}`]) {
    const after = read(pdf([page]), 2)
    assert.deepEqual([after.complete, unread(after)], [false, [['damagedStructure', 'page 1']]], page.slice(0, 20))
    assert.ok(after.pageSet.pages.every(({ width, height }) => [width, height].every((side) => side === null || Number.isFinite(side))))
    assert.deepEqual(JSON.parse(JSON.stringify(after)), after)
    assert.deepEqual(changes(before, after), [['unknownAfter', 0, null]])
  }
})

test('BD-15 regression: a negative stream length does not send the reader back', () => {
  const head = pdf([''], obj(9, stream('', 'hi'))).slice(0, -TRAILER.length)
  const tail = (length) => `10 0 obj << /Length ${length} >>\nstream\n`
  let length = -100
  for (let i = 0; i < 5; i += 1) length = head.indexOf('endstream') - head.length - tail(length).length
  const { result, error, execCalls } = countRegexExecs(() => read(`${head}${tail(length)}abc\nendstream endobj\n${TRAILER}`))
  assert.equal(error, null)
  assert.deepEqual([result.complete, unread(result), result.pageSet.pages.length], [false, [['damagedStructure', 'document']], 1])
  assert.ok(execCalls < 100, `${execCalls}`)
})

test('BD-15 regression: a PDF is never full, not even one without pages', () => {
  const manifest = read(pdf([]))
  assert.deepEqual([manifest.complete, manifest.outcome, manifest.unsupportedContent, manifest.pageSet.pages], [true, 'partial', [], []])
})

// --- What a page shows, and its key once left out ---------------------------

const TEXT = 'BT 20 700 Td (Price 100) Tj 0 -600 Td (Penalty 500) Tj ET'

test('BD-15 regression: a page that shows another part of the same content is a replaced page', withBothKinds(() => {
  const page = (boxes, n = 1) => read(pdf([`${boxes} /Contents 9 0 R`], obj(9, flate(TEXT))), n)
  const shown = '/MediaBox [0 0 612 792]'
  for (const [name, one, two] of [
    ['the crop box moved', `${shown} /CropBox [0 0 612 396]`, `${shown} /CropBox [0 396 612 792]`],
    ['the media box moved', '/MediaBox [0 0 612 396]', '/MediaBox [0 396 612 792]'],
    ['the media box moved below a larger crop box', `/MediaBox [0 0 612 396] /CropBox [0 0 612 792]`, `/MediaBox [0 396 612 792] /CropBox [0 0 612 792]`],
    ['boxes that do not meet', `/MediaBox [0 0 612 396] /CropBox [0 400 612 796]`, `/MediaBox [0 1 612 397] /CropBox [0 400 612 796]`],
    ['a unit without a box', '', '/UserUnit 2'],
  ]) {
    const [before, after] = [page(one), page(two, 2)]
    assert.deepEqual([before.complete, after.complete, changes(before, after)], [true, true, [['replaced', 0, 0]]], name)
    assert.ok(compare(before, after).changes.some((change) => change.id === 'pdf:pages'), name)
  }
  // The same place written in another way is the same page. So is a media box that changes outside the crop box.
  for (const [one, two] of [
    [`${shown} /CropBox [0 396 612 792]`, `${shown} /CropBox [612 792 0 396]`], [`${shown} /CropBox [0 9 612 792]`, `/MediaBox [0 0 700 900] /CropBox [0 9 612 792]`],
    [shown, `${shown} /CropBox [0 0 612 792]`], [shown, `/MediaBox [0 0 612 900] /CropBox [0 0 612 792]`],
  ]) assert.deepEqual(changes(page(one), page(two, 2)), [], two)
  // A box at 0 0 keeps the key it had in 0.4.0, and a smaller one still counts as another size.
  const known = `sha256:${sha([sha(TEXT), 'null', 'null'].join(' '))}`
  if (fontKeys === 'bytes') assert.deepEqual([keys(page(shown)), keys(page(''))], [[known], [known]])
  assert.deepEqual(keys(page(shown)), keys(page('')))
  assert.deepEqual(changes(page(shown), page(`${shown} /CropBox [0 0 300 400]`, 2)), [['resized', 0, 0]])
  // What a page shows is not known when its media box can't be read.
  assert.deepEqual(unread(page('/MediaBox [0 0 612] /CropBox [0 0 612 396]')), [['damagedStructure', 'page 1']])
  assert.deepEqual(unread(page('/MediaBox 70 0 R /CropBox [0 0 612 396]')), [['missingPart', 'page 1']])
}))

test('BD-15 regression: a page box counts where the sheet cuts it off, and a unit counts whatever the size is', withBothKinds(() => {
  const page = (boxes, n = 1) => read(pdf([`${boxes} /Contents 9 0 R`], obj(9, flate(TEXT))), n)
  const sheet = '/MediaBox [0 0 600 800]'
  // Twice the unit and half the box give the same size, but show a quarter of the content.
  for (const [one, two] of [[sheet, '/MediaBox [0 0 300 400] /UserUnit 2'], [`${sheet} /UserUnit 2`, '/MediaBox [0 0 1200 1600]'], ['/MediaBox [0 9 600 809]', '/MediaBox [0 9 300 409] /UserUnit 2']]) {
    const [before, after] = [page(one), page(two, 2)]
    assert.deepEqual([before.complete, after.complete, changes(before, after)], [true, true, [['replaced', 0, 0]]], two)
    assert.ok(compare(before, after).changes.some((change) => change.id === 'pdf:pages'), two)
  }
  // A box that goes over an edge of the sheet shows no more than the sheet holds.
  const size = (boxes) => page(boxes).pageSet.pages.map(({ width, height }) => [width, height])[0]
  for (const [box, expected] of [['-100 -100 500 700', [500, 700]], ['-100 0 500 800', [500, 800]], ['100 100 700 900', [500, 700]], ['0 0 900 900', [600, 800]], ['0 0 600 700', [600, 700]]]) {
    assert.deepEqual(size(`${sheet} /CropBox [${box}]`), expected, box)
    assert.deepEqual(size(`${sheet} /CropBox [${box}] /UserUnit 2`), expected.map((side) => 2 * side), box)
  }
  assert.deepEqual(changes(page(sheet), page(`${sheet} /CropBox [-100 -100 500 700]`, 2)), [['resized', 0, 0]])
  assert.deepEqual(changes(page(`${sheet} /CropBox [0 0 500 700]`), page(`${sheet} /CropBox [100 100 700 900]`, 2)), [['replaced', 0, 0]])
  // Two ways to show the same part are the same page.
  for (const box of ['0 0 900 900', '-5 -5 600 800']) assert.deepEqual(changes(page(sheet), page(`${sheet} /CropBox [${box}]`, 2)), [], box)
}))

test('BD-15 regression: a layer counts without the word that says it is one, and a view that is not in the file leaves its pages unread', withBothKinds(() => {
  // Only the name of a layer is required (ISO 32000-1, table 98). "other" is no layer, but looks like one.
  const file = (properties, n = 1, layer = '<< /Name (Watermark) >>') => read(pdf(['/Contents 9 0 R /Resources << /Properties << /L1 12 0 R >> >>', '/Resources << /Properties << /P1 13 0 R >> >>', '/Contents 9 0 R'],
    obj(9, flate('/OC /L1 BDC BT (Void) Tj ET EMC')), obj(12, layer), obj(13, '<< /Kind (Watermark) >>'), obj(14, '(Watermark)'),
    obj(1, `<< /Type /Catalog /Pages 2 0 R /OCProperties << ${properties} >> >>`)).replace(obj(1, '<< /Type /Catalog /Pages 2 0 R >>'), ''), n)
  const listed = '/OCGs [12 0 R]'
  for (const [one, two] of [
    [`${listed} /D << /ON [12 0 R] >>`, `${listed} /D << /OFF [12 0 R] >>`], [`${listed} /D << /BaseState /ON >>`, `${listed} /D << /BaseState /OFF >>`],
    // Named by the settings only.
    ['/D << >>', '/D << /OFF [12 0 R] >>'], ['/D << /BaseState /OFF /ON [12 0 R] >>', '/D << /BaseState /OFF /AS [<< /Event /View /Category [/View] /OCGs [12 0 R] >>] >>'],
  ]) {
    const [before, after] = [file(one), file(two, 2)]
    assert.deepEqual([before.complete, after.complete, changes(before, after)], [true, true, [['replaced', 0, 0]]], two)
  }
  const usage = (event) => `${listed} /D << /AS [<< ${event} /OCGs [12 0 R] >>] >>`
  for (const [properties, kind] of [
    [usage('/Event 99 0 R /Category [/View]'), 'missingPart'], [usage('/Event /View /Category 99 0 R'), 'missingPart'], [usage('/Event /View /Category [99 0 R]'), 'missingPart'],
    [usage('/Event (View) /Category [/View]'), 'damagedStructure'], [usage('/Event /View /Category /View'), 'damagedStructure'], [`${listed} /D << /Intent << /A 12 0 R >> >>`, 'damagedStructure'],
    ['/OCGs 99 0 R /D << >>', 'missingPart'], ['/OCGs 12 /D << >>', 'damagedStructure'], ['/D 99 0 R', 'missingPart'],
  ]) {
    // The name can be an object of its own.
    for (const layer of ['<< /Name (Watermark) >>', '<< /Name 14 0 R >>', '<< /Type /OCG /Name (Watermark) >>']) {
      const after = file(properties, 2, layer)
      assert.deepEqual([after.complete, keys(after).map((key) => key === null), unread(after)], [false, [true, false, false], [[kind, 'page 1']]], `${properties} ${layer}`)
    }
  }
  // A lost entry in the list of all layers says nothing about the others.
  assert.equal(file('/OCGs [12 0 R 99 0 R] /D << >>').complete, true)
}))

test('BD-15 regression: a layer that the document switches on or off changes the pages that use it, and no other page', withBothKinds(() => {
  const file = (settings, n = 1) => read(pdf(['/Contents 9 0 R /Resources << /Properties << /L1 12 0 R >> >>', '/Contents 10 0 R', '/Contents 16 0 R /Resources << /XObject << /X 14 0 R >> >>', '/Contents 17 0 R /Resources << /Properties << /M 15 0 R >> >>'],
    obj(9, flate('/OC /L1 BDC BT (Clause 7 is void) Tj ET EMC')), obj(10, flate('BT (Clause 8) Tj ET')),
    obj(12, '<< /Type /OCG /Name (Draft) >>'), obj(13, '<< /Type /OCG /Name (Other) >>'), obj(14, flate('BT ET', '/Subtype /Form /OC 12 0 R')), obj(15, '<< /Type /OCMD /OCGs [13 0 R 12 0 R] >>'), obj(16, flate('/X Do')), obj(17, flate('/OC /M BDC 0 0 9 9 re f EMC')),
    obj(1, `<< /Type /Catalog /Pages 2 0 R ${settings && `/OCProperties << /OCGs [12 0 R 13 0 R] ${settings} >>`} >>`)).replace(obj(1, '<< /Type /Catalog /Pages 2 0 R >>'), ''), n)
  const shown = file('/D << /ON [12 0 R] >>')
  const edited = [['replaced', 0, 0], ['replaced', 2, 2], ['replaced', 3, 3]]
  assert.equal(shown.complete, true)
  // A layer is shown unless something says otherwise.
  for (const settings of ['', '/D << >>', '/D << /BaseState /ON /Order [12 0 R] >>', '/D << /BaseState /OFF /ON [12 0 R 13 0 R] >>', '/D << /AS [] /Intent /View >>']) assert.deepEqual(changes(shown, file(settings, 2)), [], settings)
  for (const settings of ['/D << /OFF [12 0 R] >>', '/D << /ON [12 0 R] /OFF [12 0 R] >>', '/D << /BaseState /OFF /ON [13 0 R] >>', '/D << /AS [<< /Event /View /Category [/View] /OCGs [12 0 R] >>] >>']) {
    const after = file(settings, 2)
    assert.deepEqual([after.complete, changes(shown, after)], [true, edited], settings)
  }
  assert.deepEqual(changes(shown, file('/D << /OFF [13 0 R] >>', 2)), [['replaced', 3, 3]])
  assert.deepEqual(changes(file('/D << /OFF [12 0 R] >>'), file('/D << /BaseState /OFF /ON [13 0 R] >>', 2)), [])
  assert.deepEqual(changes(shown, file('/D << /Intent /Design >>', 2)), edited)
  // Without the settings, nothing says what these pages show.
  for (const [settings, kind] of [['/D 70 0 R', 'missingPart'], ['', 'damagedStructure'], ['/D [12 0 R]', 'damagedStructure'], ['/D << /OFF 12 >>', 'damagedStructure'], ['/D << /OFF [70 0 R] >>', 'missingPart'], ['/D << /BaseState (OFF) >>', 'damagedStructure']]) {
    const after = file(settings || ' ', 2)
    assert.deepEqual([keys(after).map((key) => key === null), unread(after)], [[true, false, true, true], [[kind, 'page 1'], [kind, 'page 3'], [kind, 'page 4']]], settings)
  }
}))

/** Flate data that a tool stored as differences, as ISO 32000-1, 7.4.4.4 defines them. `rows` holds the samples of each row. */
function differences(rows, { predictor, colors, bits }) {
  const size = Math.max(1, Math.floor((colors * bits) / 8))
  const pack = (row) => Buffer.from(row.map((sample) => sample.toString(2).padStart(bits, '0')).join('').replace(/.{1,8}/g, (byte) => `${byte.padEnd(8, '0')} `).trim().split(' ').map((byte) => parseInt(byte, 2)))
  const plain = rows.map(pack)
  const packed = rows.map((row, y) => {
    if (predictor === 2) return pack(row.map((sample, i) => (sample - (i >= colors ? row[i - colors] : 0) + 2 ** bits) % 2 ** bits))
    const kind = predictor === 15 ? y % 5 : predictor - 10
    const at = (line, i) => (i < 0 ? 0 : line?.[i] ?? 0)
    return Buffer.from([kind, ...plain[y].map((byte, i) => {
      const [left, up, corner] = [at(plain[y], i - size), at(plain[y - 1], i), at(plain[y - 1], i - size)]
      const nearest = [left, up, corner].map((value) => [Math.abs(left + up - corner - value), value]).sort((a, b) => a[0] - b[0])[0][1]
      return byte - [0, left, up, (left + up) >> 1, nearest][kind]
    })])
  })
  return { plain: Buffer.concat(plain), data: deflateSync(Buffer.concat(packed)).toString('latin1'), settings: `/DecodeParms << /Predictor ${predictor} /Colors ${colors} /BitsPerComponent ${bits} /Columns ${rows[0].length / colors} >>` }
}
const picture = (dict, data, n = 1) => read(pdf(['/Resources << /XObject << /X 9 0 R >> >>'], obj(9, stream(dict, data))), n)

test('BD-15 regression: a picture stored as differences is the same picture as one stored plainly', () => {
  let seed = 7
  const rand = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
  for (const predictor of [2, 10, 11, 12, 13, 14, 15]) {
    for (const [colors, bits, columns] of [[3, 8, 8], [1, 8, 5], [4, 8, 3], [3, 16, 4], [1, 1, 13], [3, 4, 5], [1, 2, 9]]) {
      const rows = Array.from({ length: 6 }, () => Array.from({ length: colors * columns }, () => rand(2 ** bits)))
      const { plain, data, settings } = differences(rows, { predictor, colors, bits })
      const name = `${predictor} ${colors} ${bits}`
      const manifest = picture(`/Filter /FlateDecode ${settings}`, data)
      assert.deepEqual([manifest.complete, keys(manifest)], [true, keys(picture('', plain.toString('latin1')))], name)
    }
  }
  // A row that is cut off, and a kind of row that does not exist, are damage.
  const settings = '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 3 >>'
  for (const bytes of [[2, 1, 1, 1, 2, 1], [5, 1, 1, 1]]) assert.deepEqual(unread(picture(settings, deflateSync(Buffer.from(bytes)).toString('latin1'))), [['damagedStream', 'page 1']])
})

test('BD-15 regression: a filter setting that is malformed leaves the page unread', () => {
  const page = (settings, bytes) => read(pdf(['/Contents 9 0 R'], obj(9, stream(`/Filter /FlateDecode /DecodeParms ${settings}`, deflateSync(Buffer.from(bytes)).toString('latin1')))))
  const words = 'BT (Hello) Tj ET'
  for (const [settings, bytes] of [
    ['/Bad', words], ['123', words], ['[123]', words], ['(12)', words], ['<< /Predictor (bad) >>', words], ['<< /Predictor 12.5 >>', words], ['<< /Predictor 0 >>', words], ['<< /Predictor -1 >>', words], ['<< /Predictor 7 >>', words],
    ['<< /Predictor 16 >>', [0, 65]], ['<< /Predictor 12 /Columns (bad) >>', [0, 65]], ['<< /Predictor 12 /Colors 1.5 >>', [0, 65]], ['<< /Predictor 12 /Colors -1 /Columns -2 >>', [0, 65, 66]],
    ['<< /Predictor 12 /BitsPerComponent 3 >>', [0, 65]], ['<< /Predictor 12 /BitsPerComponent /Eight >>', [0, 65]], ['<< /Predictor 12 /Colors 536870912 /BitsPerComponent 16 >>', [0, 65]], ['<< /Predictor 2 /Columns 0 >>', [65]],
  ]) {
    const manifest = page(settings, bytes)
    assert.deepEqual([manifest.complete, keys(manifest), unread(manifest)], [false, [null], [['damagedStream', 'page 1']]], settings)
  }
  // Settings left out, or given as null, have their usual values.
  const plain = keys(read(pdf(['/Contents 9 0 R'], obj(9, flate(words)))))
  for (const settings of ['null', '[null]', '<< >>', '<< /Predictor null >>', '<< /Predictor 1 /Columns 5 >>']) assert.deepEqual(keys(page(settings, words)), plain, settings)
})

test('BD-15 regression: the end of a stream that is left over always leaves the page unread, whatever stands before it', withBothKinds(() => {
  const file = (price, tail, n) => read(pdf(['/Contents 9 0 R', '/Contents 8 0 R'], obj(8, flate('BT (whole) Tj ET')), `9 0 obj << /Length 11 >>\nstream\nBT (ok) Tj\n${tail(price)}\nendobj\n`), n)
  for (const [name, tail] of [
    ['a word that holds "stream"', (price) => `endstream\nendobj\n(Upstream clause: pay $${price}) Tj ET\nendstream`],
    ['the same without endobj', (price) => `endstream\n(Upstream pay $${price}) Tj ET\nendstream`],
    ['a percent sign in the same line', (price) => `endstream\nendobj\n(100% discount: pay $${price}) Tj ET endstream`],
    ['a percent sign first, without endobj', (price) => `endstream\n% (off: pay $${price}) Tj ET endstream`],
    ['a percent sign first, after endobj', (price) => `endstream\nendobj\n% (off: pay $${price}) Tj ET endstream`],
    ['another object in between', (price) => `endstream\nendobj\n50 0 obj << /Length 4 >>\nstream\nABCD\nendstream\nendobj\n(pay $${price})\nendstream`],
    ['a trailer in between', (price) => `endstream\nendobj\n${TRAILER}(pay $${price})\nendstream`],
  ]) {
    const [before, after] = [file(100, tail, 1), file(999, tail, 2)]
    for (const manifest of [before, after]) assert.deepEqual([manifest.complete, keys(manifest).map((key) => key === null), unread(manifest)], [false, [true, false], [['damagedStream', 'page 1'], ['damagedStructure', 'document']]], name)
    assert.deepEqual(comparePdfPages(before.pageSet, after.pageSet).unreadablePages, { before: [0], after: [0] }, name)
  }
  // An object that can't be read has an end of its own, which is not left over.
  const sound = pdf(['/Contents 9 0 R'], obj(9, stream('', 'BT (ok) Tj')))
  const broken = read(sound.replace(TRAILER, `7 0 obj << /A ] /Length 2 >>\nstream\nhi\nendstream\nendobj\n${TRAILER}`))
  assert.deepEqual([keys(broken), unread(broken)], [keys(read(sound)), [['damagedStructure', 'document']]])
}))

test('BD-15 regression: a stream of an older revision is cut where its own length says, although a later one changed that length', withBothKinds(() => {
  const save = (text, end = '') => `9 0 obj << /Length 20 0 R >>\nstream\n${text}\nendstream\nendobj\n${obj(20, `${text.length}${end}`)}`
  const file = (...texts) => read(pdf(['/Contents 9 0 R'], ...texts.flatMap((text, i) => (i ? [TRAILER, save(text)] : [save(text)]))))
  const long = 'BT (endstream) Tj (Clause 1: long old text) Tj ET'
  for (const texts of [[long, 'BT (Short) Tj ET'], ['BT (Short) Tj ET', `${long} Tj`, long, 'BT (Last) Tj ET']]) {
    const manifest = file(...texts)
    assert.deepEqual([manifest.complete, keys(manifest)], [true, keys(file(texts.at(-1)))])
  }
  // A length with a decimal point is read like the same number without one.
  assert.equal(read(pdf(['/Contents 9 0 R'], save('BT (Old) Tj ET', '.0'), TRAILER, save('BT (Newer) Tj ET', '.0'))).complete, true)
  // The length may also stand before the stream.
  const first = read(pdf(['/Contents 9 0 R'], obj(20, `${long.length}`), save(long).slice(0, -obj(20, `${long.length}`).length), TRAILER, obj(20, '5'), `9 0 obj << /Length 20 0 R >>\nstream\nBT ET\nendstream\nendobj\n`))
  assert.equal(first.complete, true)
}))

test('BD-15 regression: an object of a loop that names itself is not the same as one that names its neighbor', withBothKinds(() => {
  const loop = (a, b, n = 1) => read(pdf(['/Annots [10 0 R]'], obj(10, a), obj(11, b)), n)
  const [before, after] = [loop('<< /A 10 0 R /B 11 0 R >>', '<< /A 11 0 R /B 10 0 R >>'), loop('<< /A 11 0 R /B 10 0 R >>', '<< /A 10 0 R /B 11 0 R >>', 2)]
  assert.deepEqual(changes(before, after), [['replaced', 0, 0]])
}))

test('BD-15 regression: a page stays out of the key of another page, also when its type is stored as another object', () => {
  const file = (text, n) => read(pdf(['/Contents 30 0 R', '/Annots [<< /Subtype /Link /Dest [3 0 R /Fit] >>]'], obj(21, '/Page'), obj(30, flate(text))).replace('3 0 obj << /Type /Page', '3 0 obj << /Type 21 0 R'), n)
  assert.deepEqual(changes(file('one', 1), file('two', 2)), [['replaced', 0, 0]])
})

test('BD-15 regression: stored bytes that are not decoded never pass for decoded content', () => {
  const page = (content, ...objects) => read(pdf([`/Contents ${content}`], ...objects))
  const one = (dict, data) => page('9 0 R', obj(9, stream(dict, data)))
  const long = ` ${sha('a')} ${sha('b')}`
  for (const [a, b] of [
    [one('/Filter /LZWDecode', 'abc'), one('', 'LZWDecode abc')], [one('/Filter /BT', '(x) Tj ET'), one('', 'BT (x) Tj ET')], [one('', long), one('', `decoded ${long}`)], [one('', 'LZWDecode abc'), one('', 'decoded LZWDecode abc')],
    [page('[9 0 R 10 0 R]', obj(9, stream('/Filter /LZWDecode', 'a')), obj(10, stream('', 'b'))), one('/Filter /LZWDecode', 'a\nb')],
    [page('[9 0 R 10 0 R]', obj(9, stream('', 'a')), obj(10, stream('/Filter /LZWDecode', 'b'))), one('', 'a\nLZWDecode b')],
  ]) assert.notDeepEqual(keys(a), keys(b))
  // Ordinary content, and one stream with a known filter, keep the keys they had.
  const known = (data) => [`sha256:${sha([sha(data), 'null', 'null'].join(' '))}`]
  assert.deepEqual([keys(one('', 'BT ET')), keys(page('[9 0 R 10 0 R]', obj(9, stream('', 'q')), obj(10, stream('', 'Q')))), keys(one('/Filter /LZWDecode', 'abc'))], [known('BT ET'), known('q\nQ'), known('LZWDecode abc')])
})

test('BD-15: rules for damage and text that no other test holds', () => {
  const pages = ['/Annots [20 0 R]', '']
  // An object without its end, and a number that follows other characters, may hide an object.
  for (const [name, body] of [
    ['no endobj', pdf(pages, '20 0 obj (a)\n', obj(21, '(b)'))], ['another word', pdf(pages, '20 0 obj (a) endobi\n')], ['a number after a letter', pdf(pages, obj(20, '(a)'), 'x21 0 obj (b) endobj\n')], ['a number after a bracket', pdf(pages, obj(20, '(a)'), '>21 0 obj (b) endobj\n')],
  ]) assert.deepEqual(unread(read(body)), [['damagedStructure', 'document']], name)
  assert.equal(read(pdf(pages, obj(20, '(a)').trim(), obj(21, '(b)'))).complete, true)
  // Escapes in a string are the characters they stand for.
  const note = (text) => keys(read(pdf([`/Annots [<< /Subtype /Text /Contents ${text} >>]`])))
  assert.deepEqual(note('(\\n\\r\\t\\b\\f\\(\\101\\\nB)'), note('<0A0D09080C284142>'))
  assert.notDeepEqual(note('(\\n)'), note('(n)'))
  // A page's content streams are one text with a break between them, as a viewer reads them.
  const contents = (parts) => keys(read(pdf([`/Contents [${parts.map((_, i) => `${9 + i} 0 R`).join(' ')}]`], ...parts.map((part, i) => obj(9 + i, stream('', part))))))
  assert.deepEqual(contents(['q', '1 0 0 1 0 0 cm']), contents(['q\n1 0 0 1 0 0 cm']))
  assert.notDeepEqual(contents(['q', '1 0 0 1 0 0 cm']), contents(['q1 0 0 1 0 0 cm']))
  // Forms and signatures are compared by their bytes, so they leave the manifest complete.
  const form = read(pdf([''], obj(20, '<< /XFA (form) >>'), obj(21, '<< /Type /Sig /Contents <00> >>')))
  assert.deepEqual([form.complete, form.unsupportedContent.map((u) => [u.kind, u.coverage])], [true, [['signature', 'bytes'], ['textNotExtracted', 'bytes'], ['xfa', 'bytes']]])
})

test('BD-15: a link that goes to another page is not a change of the page, which is a stated limit', () => {
  const file = (target, n) => read(pdf([`/Annots [<< /Subtype /Link /Dest [${target} 0 R /Fit] >>]`, '/Contents 9 0 R', '/Contents 10 0 R'], obj(9, flate('two')), obj(10, flate('three'))), n)
  assert.deepEqual([changes(file(4, 1), file(5, 2)), compare(file(4, 1), file(5, 2)).changes], [[], [{ id: 'pdf:file', kind: 'replaced' }]])
})

// --- Office ---------------------------------------------------------------

const p = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
const rename = (files, from, to) => Object.fromEntries(Object.entries(files).map(([name, data]) => [name === from ? to : name, data]))

test('BD-15 regression: Office part names match in any case and when percent-encoded', () => {
  const header = `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Head</w:t><w:sym w:char="F061"/></w:r><w:ins><w:r><w:t>er</w:t></w:r></w:ins></w:p></w:hdr>`
  for (const [part, target] of [['word/Header1.xml', 'Header1.xml'], ['word/header1.xml', 'HEADER1.xml'], ['word/parts/top.xml', 'parts/top.xml'], ['word/top of page.xml', 'top%20of%20page.xml']]) {
    const manifest = extractDocx(makeZip(docxFiles(p('Body'), { 'word/_rels/document.xml.RELS': rels([['r1', 'header', target], ['r2', 'hyperlink', 'https://example.com/', 'External']]), [part]: header })), v(1))
    assert.deepEqual(manifest.paragraphs.map((row) => [row.part, row.text]), [['word/document.xml', 'Body'], [part, 'Header']], part)
    assert.deepEqual(kinds(manifest), [['externalLink', 'word/_rels/document.xml.RELS'], ['textNotExtracted', part], ['trackedChange', part]], part)
  }
  const lost = extractDocx(makeZip(docxFiles(p('Body'), { 'word/_rels/document.xml.RELS': rels([['r1', 'header', 'header1.xml']]) })), v(1))
  assert.deepEqual([lost.complete, unread(lost)], [false, [['missingPart', 'word/header1.xml']]])

  const files = xlsxFiles([{ id: 1, name: 'S', rows: '<c r="A1" t="s"><v>0</v></c>' }], ['Rent'])
  const before = extractXlsx(makeZip(files), v(1))
  for (const [from, to] of [
    ['xl/worksheets/sheet1.xml', 'xl/worksheets/Sheet1.xml'], ['xl/sharedStrings.xml', 'xl/SharedStrings.xml'], ['xl/workbook.xml', 'xl/Workbook.xml'],
    ['xl/_rels/workbook.xml.rels', 'xl/_rels/workbook.xml.RELS'], ['_rels/.rels', '_RELS/.rels'], ['[Content_Types].xml', '[content_types].xml'],
  ]) {
    const after = extractXlsx(makeZip(rename(files, from, to)), v(2))
    assert.deepEqual(after.items.filter((item) => item.id.startsWith('sheet:')), before.items.filter((item) => item.id.startsWith('sheet:')), to)
    assert.ok(!after.items.some((item) => /sheets?\/|strings/i.test(item.id)), to)
    assert.equal(after.complete, true)
  }
  const spaced = { ...rename(files, 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet 1.xml'), 'xl/_rels/workbook.xml.rels': files['xl/_rels/workbook.xml.rels'].replace('sheet1.xml', 'sheet%201.xml') }
  assert.equal(extractXlsx(makeZip(spaced), v(2)).sheets[0].part, 'xl/worksheets/sheet 1.xml')
  // An exact name wins. If only looser matches are left and there are two, neither can be chosen.
  const both = (target) => makeZip({ ...spaced, 'xl/worksheets/sheet%201.xml': files['xl/worksheets/sheet1.xml'], 'xl/_rels/workbook.xml.rels': files['xl/_rels/workbook.xml.rels'].replace('sheet1.xml', target) })
  assert.equal(extractXlsx(both('sheet%201.xml'), v(2)).sheets[0].part, 'xl/worksheets/sheet%201.xml')
  assert.throws(() => extractXlsx(both('SHEET%201.xml'), v(2)), { message: 'invalid office document' })
  // Two sheets can't share one part under two spellings.
  const twice = xlsxFiles([{ id: 1, name: 'A', rows: '' }, { id: 2, name: 'B', rows: '' }])
  twice['xl/_rels/workbook.xml.rels'] = twice['xl/_rels/workbook.xml.rels'].replace('sheet2.xml', 'SHEET1.xml')
  assert.throws(() => extractXlsx(makeZip(twice), v(1)), { message: 'invalid office document' })
})

test('BD-15 regression: video, unlisted pictures, pivot tables and query tables are named', () => {
  const word = extractDocx(makeZip(docxFiles(p('x'), {
    'word/_rels/document.xml.rels': rels([['r1', 'video', 'media/clip.mp4'], ['r2', 'http://schemas.microsoft.com/office/2007/relationships/media', 'media/clip2.mp4']]),
    'word/media/clip.mp4': 'v', 'word/media/clip2.mp4': 'v', 'word/media/orphan.png': 'i', 'word/media/more/orphan.png': 'i',
  })), v(1))
  assert.deepEqual([word.outcome, kinds(word)], ['partial', [['image', 'word/media/more/orphan.png'], ['image', 'word/media/orphan.png'], ['richMedia', 'word/media/clip.mp4'], ['richMedia', 'word/media/clip2.mp4']]])
  const book = extractXlsx(makeZip(xlsxFiles([{ id: 1, name: 'S', rows: '' }], [], {
    'xl/worksheets/_rels/sheet1.xml.rels': rels([['r1', 'pivotTable', '../pivotTables/pivotTable1.xml'], ['r2', 'queryTable', '../queryTables/queryTable1.xml']]),
    'xl/pivotTables/_rels/pivotTable1.xml.rels': rels([['r1', 'pivotCacheDefinition', '../pivotCache/pivotCacheDefinition1.xml']]),
    'xl/pivotTables/pivotTable1.xml': '<p/>', 'xl/queryTables/queryTable1.xml': '<q/>', 'xl/pivotCache/pivotCacheDefinition1.xml': '<c/>',
  })), v(1))
  assert.deepEqual([book.outcome, kinds(book)], ['partial', [
    ['externalLink', 'xl/queryTables/queryTable1.xml'], ['textNotExtracted', 'xl/pivotCache/pivotCacheDefinition1.xml'], ['textNotExtracted', 'xl/pivotTables/pivotTable1.xml'],
  ]])
})

const word = (body, extra, n = 1) => extractDocx(makeZip(docxFiles(body, extra)), v(n))
const texts = (manifest) => manifest.paragraphs.map((row) => row.text)

test('BD-15 regression: paragraph text holds every character that reads as text, and none that does not', () => {
  const run = (inside) => `<w:r>${inside}</w:r>`
  for (const [body, text] of [
    // python-docx 1.2.0 reads the first six the same way.
    [`${run('<w:t>Balance </w:t><w:noBreakHyphen/><w:t>500</w:t>')}`, 'Balance -500'],
    ['<w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/><w:tab w:val="left" w:pos="1440"/></w:tabs></w:pPr><w:r><w:t>Total</w:t></w:r>', 'Total'],
    [run('<w:t>A</w:t><w:tab/><w:br/><w:t>B</w:t><w:cr/><w:t>C</w:t>'), 'A\t\nB\nC'],
    [run('<w:t>A</w:t><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/><w:t>B</w:t>'), 'A\tB'],
    [run('<w:t>micro</w:t><w:softHyphen/><w:t>scope</w:t>'), 'microscope'],
    [`<w:del>${run('<w:delText>Gone</w:delText><w:br/><w:tab/><w:noBreakHyphen/>')}</w:del>${run('<w:t>End</w:t>')}`, 'End'],
    [`${run('<w:t>Keep</w:t>')}<w:moveFrom>${run('<w:t>x</w:t><w:cr/><w:noBreakHyphen/>')}</w:moveFrom><w:ins><w:del>${run('<w:tab/>')}</w:del>${run('<w:t>!</w:t>')}</w:ins>`, 'Keep!'],
  ]) assert.deepEqual(texts(word(`<w:p>${body}</w:p>`)), [text], body)
  // The formatting a tracked change replaced is not the paragraph's style.
  const styled = word('<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:pPrChange w:id="1"><w:pPr><w:pStyle w:val="Normal"/><w:tabs><w:tab w:val="left" w:pos="9"/></w:tabs></w:pPr></w:pPrChange></w:pPr><w:r><w:t>Fees</w:t></w:r></w:p>')
  assert.deepEqual(styled.paragraphs.map((row) => [row.style, row.text]), [['Heading1', 'Fees']])
  // Page numbers and dates that Word fills in have no text to read, and the manifest says so.
  const filled = word(`<w:p>${run('<w:t>Page </w:t><w:pgNum/>')}${run('<w:yearLong/>')}</w:p>`)
  assert.deepEqual([filled.outcome, texts(filled), filled.unsupportedContent.map((u) => [u.kind, u.count])], ['partial', ['Page '], [['textNotExtracted', 2]]])
})

test('BD-15 regression: a Word text part with an unusual name is not edited by a save, and is found by its relationship in any case', () => {
  const header = (rsid, text = 'Top') => `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p w:rsidR="${rsid}"><w:r><w:t>${text}</w:t></w:r></w:p></w:hdr>`
  for (const [part, type] of [['word/header1.xml', 'header'], ['word/Header1.XML', 'header'], ['word/parts/top.xml', 'header'], ['word/custom.xml', 'Header'], ['top/first.xml', 'header']]) {
    const target = part.startsWith('word/') ? part.slice(5) : `/${part}`
    const file = (n, ...args) => word(p('Body'), { 'word/_rels/document.xml.rels': rels([['r1', type, target]]), [part]: header(...args) }, n)
    const before = file(1, '0A')
    assert.deepEqual(before.paragraphs.filter((row) => row.part === part).map((row) => row.text), ['Top'], part)
    assert.deepEqual(compare(before, file(2, 'FF')).changes, [], part)
    assert.deepEqual(compare(before, file(2, '0A', 'Tip')).changes, [{ id: `part:${part}`, kind: 'replaced' }], part)
  }
})

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const types = (...names) => `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>${names.map((name) => `<Override PartName="${name}" ContentType="x/y"/>`).join('')}</Types>`

test('BD-15 regression: a part that only the list of types names, or only an ID in the text points to, is not removed when it is lost', () => {
  const linked = `<w:p><w:r><w:t>x</w:t></w:r></w:p><w:sectPr><w:headerReference xmlns:r="${R}" w:type="default" r:id="r5"/></w:sectPr>`
  const all = { '[Content_Types].xml': types('/word/document.xml', '/word/custom%20one.xml', '/word/header1.xml'), 'word/_rels/document.xml.rels': rels([['r5', 'header', 'header1.xml']]), 'word/header1.xml': '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>', 'word/custom one.xml': '<c/>' }
  const before = word(linked, all)
  assert.deepEqual([before.complete, before.outcome], [true, 'full'])
  const without = (...names) => word(linked, Object.fromEntries(Object.entries(all).filter(([name]) => !names.includes(name))), 2)
  for (const [lost, entries] of [
    [['word/custom one.xml'], ['word/custom one.xml']], [['word/header1.xml'], ['word/header1.xml']],
    [['word/_rels/document.xml.rels'], ['word/_rels/document.xml.rels']], [['word/_rels/document.xml.rels', 'word/header1.xml'], ['word/_rels/document.xml.rels', 'word/header1.xml']],
  ]) {
    const after = without(...lost)
    assert.deepEqual([after.complete, after.unsupportedContent.filter((u) => u.coverage === 'none')], [false, entries.map((location) => ({ kind: 'missingPart', location, count: 1, coverage: 'none' }))], lost.join())
    assert.deepEqual(compare(before, after).changes, lost.map((name) => ({ id: `part:${name}`, kind: 'unknownAfter' })).sort((a, b) => (a.id < b.id ? -1 : 1)), lost.join())
  }
  // The list still names the relationship's own ID, but not where it leads.
  const other = word(linked, { ...all, 'word/_rels/document.xml.rels': rels([['r6', 'header', 'header1.xml']]) }, 2)
  assert.deepEqual(unread(other), [['missingPart', 'word/_rels/document.xml.rels']])
  // The same in a workbook, where a picture hangs on a sheet.
  const book = xlsxFiles([{ id: 1, name: 'S', rows: '' }], [], { 'xl/worksheets/_rels/sheet1.xml.rels': rels([['d1', 'drawing', '../drawings/drawing1.xml']]), 'xl/drawings/drawing1.xml': '<d/>' })
  book['xl/worksheets/sheet1.xml'] = book['xl/worksheets/sheet1.xml'].replace('<worksheet ', `<worksheet xmlns:rel="${R}" `).replace('</worksheet>', "<drawing rel:id='d1'/></worksheet>")
  assert.equal(extractXlsx(makeZip(book), v(1)).complete, true)
  delete book['xl/worksheets/_rels/sheet1.xml.rels']
  delete book['xl/drawings/drawing1.xml']
  assert.deepEqual(unread(extractXlsx(makeZip(book), v(2))), [['missingPart', 'xl/worksheets/_rels/sheet1.xml.rels']])
  // An empty ID points nowhere, and words that look like an ID are only words. A part that is not XML has no IDs.
  const plain = word(`<w:p><w:hyperlink xmlns:r="${R}" r:id=""><w:r><w:t>write r:id="r9" here</w:t></w:r></w:hyperlink></w:p>`, { 'word/notes.txt': `xmlns:r="${R}" r:id="r9"` })
  assert.deepEqual([plain.complete, plain.outcome], [true, 'full'])
  // A workbook without a listed sheet or string table has nothing to compare, so it is refused.
  const parts = xlsxFiles([{ id: 1, name: 'S', rows: '<c r="A1" t="s"><v>0</v></c>' }], ['Rent'])
  for (const lost of ['xl/worksheets/sheet1.xml', 'xl/sharedStrings.xml', 'xl/_rels/workbook.xml.rels']) assert.throws(() => extractXlsx(makeZip(Object.fromEntries(Object.entries(parts).filter(([name]) => name !== lost))), v(1)), { message: 'invalid office document' }, lost)
})

test('BD-15 regression: an ID that no relationship describes is found in every encoding that is read', () => {
  const swap = (bytes) => Buffer.from(bytes).swap16()
  const plain = docxFiles(`<w:p><w:hyperlink xmlns:r="${R}" r:id="r5"><w:r><w:t>合同 Hello</w:t></w:r></w:hyperlink></w:p>`)
  const text = plain['word/document.xml']
  const little = Buffer.from(`\ufeff${text}`, 'utf16le')
  for (const [name, bytes] of [['UTF-8', Buffer.from(text)], ['UTF-8 with a mark', Buffer.from(`\ufeff${text}`)], ['UTF-16LE', little], ['UTF-16BE', swap(little)]]) {
    const open = (more, n) => extractDocx(makeZip({ ...plain, 'word/document.xml': bytes, ...more }), v(n))
    const before = open({ 'word/_rels/document.xml.rels': rels([['r5', 'hyperlink', 'https://example.com/', 'External']]) }, 1)
    const after = open({}, 2)
    assert.deepEqual([before.complete, before.paragraphs[0].text], [true, '合同 Hello'], name)
    assert.deepEqual([after.complete, unread(after)], [false, [['missingPart', 'word/_rels/document.xml.rels']]], name)
    assert.ok(compare(before, after).changes.every((change) => change.kind !== 'removed'), name)
  }
  // A part that is only compared by its bytes may be written in any encoding, and is not refused for it.
  for (const bytes of [Buffer.from('<c>\xe9 /relationships</c>', 'latin1'), Buffer.concat([Buffer.from('\ufeff<c>/relationships</c>', 'utf16le'), Buffer.from('x')])]) {
    assert.equal(extractDocx(makeZip({ ...plain, 'word/document.xml': text.replace('r:id="r5"', ''), 'customXml/item1.xml': bytes }), v(1)).paragraphs.length, 1)
  }
})

test('BD-15 regression: an Office file that mentions a PDF near its start is still an Office file', () => {
  const files = { 'word/embeddings/%PDF-report.pdf': '%PDF-1.4', ...docxFiles(p('Read %PDF-1.7 first')) }
  const stored = makeZip(files, { patch: Object.fromEntries(Object.keys(files).map((name) => [name, { method: 0 }])) })
  assert.ok(stored.subarray(0, 1024).includes('%PDF-'))
  for (const bytes of [stored, makeZip(files)]) assert.deepEqual(extractDocument(bytes, v(1)), extractDocx(bytes, v(1)))
  const locked = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.from(' %PDF-1.7 '), Buffer.alloc(600), Buffer.from('EncryptedPackage', 'utf16le')])
  assert.equal(extractDocument(locked, v(1)).provenance.format, 'office-encrypted')
  // A PDF may have other bytes before its header.
  assert.equal(extractDocument(Buffer.from(`junk\n${pdf([''])}`, 'latin1'), v(1)).provenance.format, 'pdf')
})

test('BD-15: rules for Excel values and strings that no other test holds', () => {
  const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const file = (views, strings = '<si><t>Rent</t></si>', n = 1) => {
    const files = xlsxFiles([{ id: 1, name: 'S', rows: '<c r="A1" t="s"><v>0</v></c>' }], [])
    files['xl/worksheets/sheet1.xml'] = files['xl/worksheets/sheet1.xml'].replace('<sheetData>', `<sheetViews><sheetView ${views}</sheetView></sheetViews><sheetData>`)
    return extractXlsx(makeZip({ ...files, 'xl/sharedStrings.xml': `<sst xmlns="${S}">${strings}</sst>` }), v(n))
  }
  const sheet = (after) => compare(file('workbookViewId="0">'), after).changes.filter((change) => change.id === 'sheet:1').map((change) => change.kind)
  // Where the reader last looked is written by every save. The zoom is chosen.
  assert.deepEqual(sheet(file('workbookViewId="0" tabSelected="1" topLeftCell="A9"><selection activeCell="B2" sqref="B2"/>', undefined, 2)), [])
  assert.deepEqual(sheet(file('workbookViewId="0" zoomScale="80">', undefined, 2)), ['replaced'])
  // Formatting inside a shared string counts, and so does the text.
  const rich = (format) => `<si><r><rPr>${format}</rPr><t>Rent</t></r></si>`
  assert.deepEqual(sheet(file('workbookViewId="0">', rich('<b/>'), 2)), ['replaced'])
  assert.deepEqual(compare(file('workbookViewId="0">', rich('<b/>')), file('workbookViewId="0">', rich('<strike/>'), 2)).changes.filter((change) => change.id === 'sheet:1').length, 1)
})
