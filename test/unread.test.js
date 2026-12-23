import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { compare, comparePdfPages } from '../index.js'
import { extractDocx, extractPdf, extractXlsx } from '../src/adapters.js'
import { docxFiles, makeZip, rels, xlsxFiles } from './document-fixtures.js'
import { countHashedBytes, countRegexExecs } from './perf-harness.js'

// Files where something was not read, or was read wrongly, and the manifest once said nothing about it.
// Each case is the smallest form of a finding from the independent review of BD-15.
const sha = (text) => createHash('sha256').update(text, 'latin1').digest('hex')
const v = (n) => ({ scope: 's', bundle: 'file', version: `${n}` })
const read = (body, n = 1) => extractPdf(Buffer.from(body, 'latin1'), v(n))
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

test('BD-15 regression: objects that refer to each other hide neither damage nor an edit, on any page that reaches them', () => {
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
})

test('BD-15 regression: the key of a loop does not depend on object numbers, page order or the way in', () => {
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
})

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

test('BD-15 property: over 300 random object graphs, a page is unread exactly when it reaches damage, and edited when it reaches an edit', () => {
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
})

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

test('BD-15 regression: page content is never cut short without a word when its length is missing, wrong or stored elsewhere', () => {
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
  for (const [length, objects] of [[`/Length ${size}`, ''], ['/Length 20 0 R', obj(20, `${size}`)]]) {
    const [before, after] = [terms(100, length, objects), terms(999, length, objects, 2)]
    assert.deepEqual([before.complete, after.complete, changes(before, after)], [true, true, [['replaced', 0, 0]]], length)
  }
})

test('BD-15 regression: a length stored in an unusual place does not make a good file look damaged', () => {
  const content = (text, length, objects) => read(pdf(['/Contents 9 0 R'], `9 0 obj << /Length ${length} >>\nstream\n${text}endstream\nendobj\n`, objects))
  // The last line break is part of the content here, and the length says so.
  const direct = content('BT ET\n', 6, '')
  assert.equal(direct.complete, true)
  for (const objects of [obj(20, '6'), '20 0 obj % length\n6\nendobj\n', obj(20, '+6'), obj(21, flate('20 0 6', '/Type /ObjStm /N 1 /First 5'))]) {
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
